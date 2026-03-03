import "dotenv/config";
import { readFileSync, existsSync } from "node:fs";
import { parsePRUrl, BitbucketClient } from "./bitbucket.js";
import { formatInlineComment, formatSummaryComment } from "./formatting.js";
import type { ReviewResult } from "./types.js";

const prUrl = process.argv[2];
if (!prUrl) {
  console.error("Usage: npx tsx src/post-comments.ts <bitbucket-pr-url>");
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
const reviewPath = `.reviews/${pr.prId}/review.json`;

if (!existsSync(reviewPath)) {
  console.error(`Review file not found: ${reviewPath}`);
  console.error(`Run the review step first to create ${reviewPath}`);
  process.exit(1);
}

const raw = readFileSync(reviewPath, "utf-8");
let review: ReviewResult;
try {
  review = JSON.parse(raw);
} catch {
  console.error(`Invalid JSON in ${reviewPath}`);
  process.exit(1);
  throw new Error("unreachable");
}

if (!review.summary || !Array.isArray(review.comments)) {
  console.error(`Invalid review format: must have "summary" and "comments" array`);
  process.exit(1);
  throw new Error("unreachable");
}

console.log(`Posting review for PR #${pr.prId}...`);
console.log(`  ${review.comments.length} inline comment(s) + 1 summary comment\n`);

let posted = 0;
let failed = 0;

for (const comment of review.comments) {
  console.log(`  Posting: ${comment.file}:${comment.line} [${comment.severity}]`);
  const ok = await client.postInlineComment(pr, comment.file, comment.line, formatInlineComment(comment));
  ok ? posted++ : failed++;
  await new Promise((r) => setTimeout(r, 100));
}

console.log(`\n  Posting summary comment...`);
await client.postSummaryComment(pr, formatSummaryComment(review));

console.log(`\nDone!`);
console.log(`  Posted:  ${posted} inline comment(s)`);
if (failed > 0) {
  console.log(`  Failed:  ${failed} inline comment(s)`);
}
console.log(`  Summary: posted`);
