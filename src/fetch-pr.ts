import "dotenv/config";
import { mkdirSync, writeFileSync } from "node:fs";
import { parsePRUrl, BitbucketClient } from "./bitbucket.js";
import { parseDiff } from "./diff-parser.js";

const prUrl = process.argv[2];
if (!prUrl) {
  console.error("Usage: npx tsx src/fetch-pr.ts <bitbucket-pr-url>");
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

console.log(`Fetching PR #${pr.prId} from ${pr.workspace}/${pr.repoSlug}...`);

const [prInfo, rawDiff] = await Promise.all([
  client.getPullRequest(pr),
  client.getPullRequestDiff(pr),
]);

// Parse the diff
const parsedDiff = parseDiff(rawDiff);

// Save everything to .reviews/<prId>/
mkdirSync(reviewDir, { recursive: true });
writeFileSync(`${reviewDir}/pr-info.json`, JSON.stringify(prInfo, null, 2));
writeFileSync(`${reviewDir}/diff.txt`, rawDiff);
writeFileSync(`${reviewDir}/parsed-diff.json`, JSON.stringify(parsedDiff, null, 2));

// Print summary
console.log(`\n${"=".repeat(60)}`);
console.log(`PR #${prInfo.id}: ${prInfo.title}`);
console.log(`${"=".repeat(60)}`);
console.log(`Author:  ${prInfo.author}`);
console.log(`Branch:  ${prInfo.sourceBranch} → ${prInfo.destBranch}`);
console.log(`URL:     ${prInfo.url}`);
console.log(`\nFiles changed (${parsedDiff.length}):`);
for (const file of parsedDiff) {
  const adds = file.hunks.reduce(
    (sum, h) => sum + h.lines.filter((l) => l.type === "add").length,
    0
  );
  const dels = file.hunks.reduce(
    (sum, h) => sum + h.lines.filter((l) => l.type === "delete").length,
    0
  );
  console.log(`  ${file.status.padEnd(8)} ${file.newPath}  (+${adds} -${dels})`);
}

console.log(`\nSaved to ${reviewDir}/`);
console.log(`  - pr-info.json`);
console.log(`  - diff.txt`);
console.log(`  - parsed-diff.json`);
console.log(`\nNext: Review the diff and write ${reviewDir}/review.json`);
