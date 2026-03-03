import { readFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import type { PRInfo } from "./types.js";
import type { PRIdentifier } from "./types.js";
import { getProjectContext, formatSiblingContext, type SiblingContext } from "./project-context.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const AGENTS_DIR = resolve(__dirname, "../.claude/agents");

const promptCache = new Map<string, string>();

function loadAgentPrompt(name: string): string {
  const cached = promptCache.get(name);
  if (cached) return cached;

  const content = readFileSync(`${AGENTS_DIR}/${name}.md`, "utf-8");
  // Strip YAML frontmatter
  const match = content.match(/^---\n[\s\S]*?\n---\n([\s\S]*)$/);
  const prompt = match ? match[1].trim() : content.trim();
  promptCache.set(name, prompt);
  return prompt;
}

export interface PromptContext {
  prInfo: PRInfo;
  prIdentifier: PRIdentifier;
  rawDiff: string;
  siblingContext?: SiblingContext[];
}

function buildContext(ctx: PromptContext): string {
  const projectCtx = getProjectContext(ctx.prIdentifier.repoSlug);
  const siblingCtx = ctx.siblingContext ? formatSiblingContext(ctx.siblingContext) : "";
  return `${projectCtx}${siblingCtx}
PR Title: ${ctx.prInfo.title}
PR Description: ${ctx.prInfo.description || "(none)"}
Branch: ${ctx.prInfo.sourceBranch} → ${ctx.prInfo.destBranch}

Diff:
${ctx.rawDiff}`;
}

export interface ReviewAgent {
  name: string;
  label: string;
  buildPrompt: (ctx: PromptContext) => string;
}

export const agents: ReviewAgent[] = [
  {
    name: "general",
    label: "General Review",
    buildPrompt: (ctx) => `You are a senior code reviewer. Review this pull request diff and output ONLY valid JSON matching this exact schema (no markdown, no explanation, just JSON):

{
  "summary": "Overall assessment of the PR",
  "overallRating": "approve" | "needs-work" | "critical-issues",
  "comments": [
    {
      "file": "path/to/file",
      "line": <line number in new file>,
      "severity": "error" | "warning" | "info",
      "category": "bug" | "security" | "performance" | "best-practice" | "code-quality",
      "comment": "Explanation and suggested fix"
    }
  ]
}

Rules:
- "line" must be a line number from the NEW version of the file (lines with + prefix in the diff)
- Only comment on meaningful issues, not style nitpicks
- Be concise but specific in comments
- If the PR looks good, use "approve" with few or no comments
${buildContext(ctx)}`,
  },
  {
    name: "bug-hunter",
    label: "Bug Hunter",
    buildPrompt: (ctx) => {
      const agentPrompt = loadAgentPrompt("bug-hunter");
      return `${agentPrompt}
${buildContext(ctx)}`;
    },
  },
  {
    name: "perf-reviewer",
    label: "Performance Review",
    buildPrompt: (ctx) => {
      const agentPrompt = loadAgentPrompt("perf-reviewer");
      return `${agentPrompt}
${buildContext(ctx)}`;
    },
  },
];
