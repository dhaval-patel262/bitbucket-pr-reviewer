import { readFileSync } from "fs";
import { join } from "path";
import type { BitbucketClient } from "./bitbucket.js";

interface Project {
  repo: string;
  description: string;
  tech: string;
  group: string;
}

interface ProjectGroup {
  name: string;
  description: string;
  projects: Project[];
}

function loadConfig(): ProjectGroup[] {
  try {
    const configPath = join(process.cwd(), "project-context.config.json");
    const raw = readFileSync(configPath, "utf-8");
    return JSON.parse(raw) as ProjectGroup[];
  } catch {
    return [];
  }
}

const groups: ProjectGroup[] = loadConfig();
const allProjects = groups.flatMap((g) => g.projects);

export function getProjectContext(repoSlug: string): string {
  const project = allProjects.find((p) => p.repo === repoSlug);
  if (!project) return "";

  const group = groups.find((g) => g.name === project.group)!;
  const siblings = group.projects.filter((p) => p.repo !== repoSlug);
  const gateway = group.projects.find((p) => p.repo.includes("benevolve-g"));

  return `
## Project Context

**Repository**: ${project.repo}
**Role**: ${project.description}
**Tech stack**: ${project.tech}
**Product group**: ${group.name} — ${group.description}

**Connected services** (changes here may affect or depend on these):
${siblings.map((s) => `- **${s.repo}** (${s.tech}): ${s.description}`).join("\n")}

Keep this architecture in mind when reviewing:
- Frontend repos (admin-fe, employee-fe) consume APIs from the management backend
- The gateway (${gateway?.repo}) routes and proxies requests between frontends and backend
- Changes to API contracts, shared types, or auth flows may need coordinated updates across these repos
- Flag if a change assumes an API shape or behavior that might not exist in the connected services
`;
}

/**
 * Extract API-related keywords from the diff to search in sibling repos.
 * Looks for API endpoints, function names, type names, etc.
 */
function extractSearchTerms(rawDiff: string): string[] {
  const terms = new Set<string>();

  // API endpoint paths: /api/something, /v1/something
  const apiPaths = rawDiff.match(/['"`]\/api\/[^'"`\s]+['"`]/g) || [];
  for (const p of apiPaths) terms.add(p.replace(/['"`]/g, ""));

  // fetch/axios calls with URL patterns
  const fetchUrls = rawDiff.match(/(?:fetch|axios|get|post|put|delete)\s*\(\s*['"`]([^'"`]+)['"`]/gi) || [];
  for (const u of fetchUrls) {
    const match = u.match(/['"`]([^'"`]+)['"`]/);
    if (match) terms.add(match[1]);
  }

  // Java-style @RequestMapping, @GetMapping, etc.
  const mappings = rawDiff.match(/@(?:Request|Get|Post|Put|Delete|Patch)Mapping\s*\(\s*(?:value\s*=\s*)?['"`]([^'"`]+)['"`]/g) || [];
  for (const m of mappings) {
    const match = m.match(/['"`]([^'"`]+)['"`]/);
    if (match) terms.add(match[1]);
  }

  return [...terms].slice(0, 5); // Limit to 5 most relevant
}

export interface SiblingContext {
  repo: string;
  branch: string;
  files: { path: string; content: string }[];
}

/**
 * Fetch relevant code from sibling repos to give the reviewer cross-service context.
 * Searches for API endpoints/types referenced in the diff.
 */
export async function fetchSiblingContext(
  client: BitbucketClient,
  workspace: string,
  repoSlug: string,
  rawDiff: string
): Promise<SiblingContext[]> {
  const project = allProjects.find((p) => p.repo === repoSlug);
  if (!project) return [];

  const group = groups.find((g) => g.name === project.group)!;
  const siblings = group.projects.filter((p) => p.repo !== repoSlug);
  const searchTerms = extractSearchTerms(rawDiff);

  if (searchTerms.length === 0) return [];

  console.log(`  Searching siblings for: ${searchTerms.join(", ")}`);

  const MAX_FILE_CONTENT = parseInt(process.env.SIBLING_CONTEXT_MAX_CHARS ?? "3000", 10);

  // Resolve all sibling branches in parallel
  const siblingBranches = await Promise.all(
    siblings.map(async (sibling) => ({
      sibling,
      branch: await client.getLatestSprintBranch(workspace, sibling.repo),
    }))
  );

  // For each sibling with a valid branch, search all terms in parallel
  const siblingResults = await Promise.all(
    siblingBranches
      .filter((sb) => sb.branch !== null)
      .map(async ({ sibling, branch }) => {
        const termResults = await Promise.all(
          searchTerms.map((term) => client.searchCode(workspace, sibling.repo, term, branch!))
        );
        const matchedFiles = [...new Set(termResults.flat())].slice(0, 3);
        if (matchedFiles.length === 0) return null;

        // Fetch matched file contents in parallel
        const fileContents = (
          await Promise.all(
            matchedFiles.map(async (filePath) => {
              const content = await client.getFileContent(workspace, sibling.repo, branch!, filePath);
              if (!content) return null;
              const truncated = content.length > MAX_FILE_CONTENT
                ? content.slice(0, MAX_FILE_CONTENT) + "\n\n... (truncated)"
                : content;
              return { path: filePath, content: truncated };
            })
          )
        ).filter((f): f is { path: string; content: string } => f !== null);

        if (fileContents.length === 0) return null;
        return { repo: sibling.repo, branch: branch!, files: fileContents } as SiblingContext;
      })
  );

  return siblingResults.filter((r): r is SiblingContext => r !== null);
}

export function formatSiblingContext(siblings: SiblingContext[]): string {
  if (siblings.length === 0) return "";

  let ctx = "\n## Related Code from Connected Services\n\n";
  ctx += "The following code was found in sibling repositories that may relate to the changes in this PR.\n";
  ctx += "Use this to verify API contracts, shared types, and cross-service compatibility.\n\n";

  for (const sib of siblings) {
    ctx += `### ${sib.repo} (branch: ${sib.branch})\n\n`;
    for (const file of sib.files) {
      ctx += `**${file.path}**:\n\`\`\`\n${file.content}\n\`\`\`\n\n`;
    }
  }

  return ctx;
}
