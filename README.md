# Bitbucket PR Reviewer

AI-powered code review for Bitbucket pull requests using [Claude Code](https://docs.anthropic.com/en/docs/claude-code).

Fetches a PR diff from Bitbucket, runs it through **3 parallel Claude review agents** (general review, bug hunting, performance analysis), deduplicates findings, and posts inline comments + a summary directly on the PR.

## How It Works

```
PR URL ──> Fetch diff from Bitbucket API
              │
              ├──> General Review Agent (summary + rating + comments)
              ├──> Bug Hunter Agent (bugs, edge cases, logic errors)
              └──> Performance Agent (N+1 queries, re-renders, etc.)
              │
              v
         Merge & deduplicate comments
              │
              v
         Post inline comments + summary to Bitbucket PR
```

### Review Agents

| Agent | Focus |
|---|---|
| **General Review** | Overall code quality, best practices, security |
| **Bug Hunter** | Bugs, null pointers, race conditions, edge cases (Java + React/Next.js) |
| **Performance** | N+1 queries, unnecessary re-renders, bundle size, missing caching (Java + React/Next.js) |

### Cross-Service Context

For known project groups, the tool automatically fetches related code from sibling repositories (e.g., the backend API for a frontend PR) so the reviewer can verify API contracts and cross-service compatibility.

## Prerequisites

- **Node.js** 18+
- **Claude Code CLI** installed and authenticated (`claude` command available in PATH)
- **Bitbucket API token** with repository and pull request read/write scopes

## Setup

```bash
git clone https://github.com/dhaval-patel262/bitbucket-pr-reviewer.git
cd bitbucket-pr-reviewer
npm install
```

Create a `.env` file (see `.env.example`):

```
BITBUCKET_USERNAME=your-email@example.com
BITBUCKET_API_TOKEN=your-api-token-here
```

**(Optional)** To enable cross-service context, copy the example config and fill in your project groups:

```bash
cp project-context.config.example.json project-context.config.json
```

Edit `project-context.config.json` with your repository mappings (see [Project Context](#project-context) below). This file is gitignored.

Your Bitbucket API token needs these scopes:
- `read:repository:bitbucket`
- `read:pullrequest:bitbucket`
- `write:pullrequest:bitbucket`

## Usage

### One-Command Review

```bash
npx tsx src/review-pr.ts <bitbucket-pr-url>
```

Example:

```bash
npx tsx src/review-pr.ts https://bitbucket.org/myworkspace/myrepo/pull-requests/42
```

This will:
1. Fetch the PR metadata and diff
2. Run 3 Claude review agents in parallel
3. Clean up any previous bot comments on the PR
4. Post new inline comments and a summary comment

### Standalone Scripts

For more control, you can run the fetch and post steps separately:

```bash
# Fetch PR diff only
npx tsx src/fetch-pr.ts <bitbucket-pr-url>

# Post a previously generated review
npx tsx src/post-comments.ts <bitbucket-pr-url>
```

## Project Structure

```
src/
  review-pr.ts        # Main entry — fetch, review, post (single command)
  bitbucket.ts        # Bitbucket API client (auth, diff, comments)
  diff-parser.ts      # Unified diff parser
  prompts.ts          # Review agent definitions and prompt builders
  project-context.ts  # Cross-service context (sibling repo lookup)
  formatting.ts       # Comment formatting (markdown, severity icons)
  types.ts            # TypeScript interfaces
  fetch-pr.ts         # Standalone: fetch PR data
  post-comments.ts    # Standalone: post review comments
.claude/
  agents/
    bug-hunter.md     # Bug hunter agent system prompt
    perf-reviewer.md  # Performance reviewer agent system prompt
```

## Customization

### Adding Review Agents

Add a new agent prompt in `.claude/agents/` and register it in `src/prompts.ts`.

### Project Context

Copy `project-context.config.example.json` to `project-context.config.json` and define your project groups. Each group lists its sibling repositories so the reviewer can fetch related code for cross-service context. If the config file is missing, cross-service context is silently skipped.

## License

MIT
