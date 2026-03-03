import "dotenv/config";
import { mkdirSync, writeFileSync } from "node:fs";
import { exec } from "node:child_process";
import { promisify } from "node:util";
import { parsePRUrl, BitbucketClient } from "./bitbucket.js";
import { parseDiff } from "./diff-parser.js";
import { agents } from "./prompts.js";
import { fetchSiblingContext } from "./project-context.js";
import { formatInlineComment, formatSummaryComment, BOT_MARKER } from "./formatting.js";
import type { ReviewResult, ReviewComment } from "./types.js";

const execAsync = promisify(exec);

const prUrl = process.argv[2];
if (!prUrl) {
  console.error("Usage: npx tsx src/review-pr.ts <bitbucket-pr-url>");
  process.exit(1);
}

const username = process.env.BITBUCKET_USERNAME;
const token = process.env.BITBUCKET_API_TOKEN;
if (!username || !token) {
  console.error("Missing BITBUCKET_USERNAME or BITBUCKET_API_TOKEN in .env");
  process.exit(1);
}

const pr = parsePRUrl(prUrl);
const client = new BitbucketClient(username, token);
const reviewDir = `.reviews/${pr.prId}`;

// ── Step 1: Fetch ──────────────────────────────────────────────────────
console.log(`\n[1/3] Fetching PR #${pr.prId} from ${pr.workspace}/${pr.repoSlug}...`);

const [prInfo, rawDiff] = await Promise.all([
  client.getPullRequest(pr),
  client.getPullRequestDiff(pr),
]);
const parsedDiff = parseDiff(rawDiff);

mkdirSync(reviewDir, { recursive: true });
writeFileSync(`${reviewDir}/pr-info.json`, JSON.stringify(prInfo, null, 2));
writeFileSync(`${reviewDir}/diff.txt`, rawDiff);

console.log(`  PR: ${prInfo.title}`);
console.log(`  Branch: ${prInfo.sourceBranch} → ${prInfo.destBranch}`);
console.log(`  Files: ${parsedDiff.length} changed`);

// Fetch code from sibling repos for cross-service context
console.log(`\n  Fetching cross-service context...`);
const siblingContext = await fetchSiblingContext(client, pr.workspace, pr.repoSlug, rawDiff);
if (siblingContext.length > 0) {
  for (const sib of siblingContext) {
    console.log(`  Found ${sib.files.length} related file(s) in ${sib.repo} (${sib.branch})`);
  }
} else {
  console.log(`  No cross-service references detected in diff`);
}

// ── Step 2: Review via 3 Claude agents in parallel ─────────────────────
console.log(`\n[2/3] Reviewing with Claude (3 agents in parallel)...`);

const env = { ...process.env };
delete env.CLAUDECODE;

function extractJson(claudeOutput: string): string {
  let text: string;
  try {
    const parsed = JSON.parse(claudeOutput);
    text = parsed.result ?? parsed.text ?? parsed.content ?? claudeOutput;
  } catch {
    text = claudeOutput;
  }
  const match = text.match(/\{[\s\S]*\}/);
  if (!match) throw new Error("No JSON found in Claude output");
  return match[0];
}

async function runAgent(name: string, label: string, prompt: string): Promise<{ comments: ReviewComment[]; summary?: string; rating?: string }> {
  const promptFile = `${reviewDir}/prompt-${name}.txt`;
  writeFileSync(promptFile, prompt);

  try {
    const { stdout } = await execAsync(
      `cat '${promptFile}' | claude -p --output-format json`,
      { encoding: "utf-8", maxBuffer: 10 * 1024 * 1024, timeout: 180_000, env }
    );

    const json = extractJson(stdout);
    const result = JSON.parse(json);
    const comments: ReviewComment[] = result.comments || [];
    console.log(`  ✓ ${label}: ${comments.length} comment(s)`);

    return {
      comments,
      summary: result.summary,
      rating: result.overallRating,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`  ✗ ${label} failed: ${msg.split("\n")[0]}`);
    return { comments: [] };
  }
}

const ctx = { prInfo, prIdentifier: pr, rawDiff, siblingContext };
const results = await Promise.all(
  agents.map((a) => runAgent(a.name, a.label, a.buildPrompt(ctx)))
);

// Merge: general agent provides summary/rating, all agents contribute comments
const generalResult = results[0];
const allComments = results.flatMap((r) => r.comments);

// Deduplicate: normalize by file + line + full comment hash
const seen = new Set<string>();
const deduped: ReviewComment[] = [];
for (const c of allComments) {
  // Use a simple hash of the full comment to avoid false dedup from truncation
  let hash = 0;
  for (let i = 0; i < c.comment.length; i++) {
    hash = ((hash << 5) - hash + c.comment.charCodeAt(i)) | 0;
  }
  const key = `${c.file}:${c.line}:${hash}`;
  if (!seen.has(key)) {
    seen.add(key);
    deduped.push(c);
  }
}

const review: ReviewResult = {
  summary: generalResult.summary || "Review complete.",
  overallRating: (generalResult.rating as ReviewResult["overallRating"]) || "needs-work",
  comments: deduped,
};

writeFileSync(`${reviewDir}/review.json`, JSON.stringify(review, null, 2));
console.log(`\n  Merged: ${deduped.length} unique comment(s), rating: ${review.overallRating}`);

// ── Step 3: Clean up old bot comments & post new ones ─────────────────
console.log(`\n[3/3] Posting review to Bitbucket...`);

// Delete old bot comments from previous review runs
console.log("  Checking for old review comments...");
const existingComments = await client.getComments(pr);
const botComments = existingComments.filter((c) => c.content.includes(BOT_MARKER));

if (botComments.length > 0) {
  console.log(`  Deleting ${botComments.length} old bot comment(s)...`);
  let deleted = 0;
  for (const old of botComments) {
    if (await client.deleteComment(pr, old.id)) deleted++;
  }
  console.log(`  Deleted ${deleted}/${botComments.length}`);
} else {
  console.log("  No old bot comments found");
}

let posted = 0;
let failed = 0;

for (const comment of review.comments) {
  process.stdout.write(`  ${comment.file}:${comment.line} [${comment.severity}] ... `);
  const ok = await client.postInlineComment(pr, comment.file, comment.line, formatInlineComment(comment));
  console.log(ok ? "✓" : "✗");
  ok ? posted++ : failed++;

  await new Promise((r) => setTimeout(r, 100));
}

const agentBreakdown = results
  .map((r, i) => `${agents[i].label}: ${r.comments.length}`)
  .join(", ");

process.stdout.write("  Summary comment ... ");
await client.postSummaryComment(pr, formatSummaryComment(review, `*Agents: ${agentBreakdown}*`));
console.log("✓");

console.log(`\nDone! ${posted} posted, ${failed} failed.`);
console.log(`Review saved: ${reviewDir}/review.json`);
