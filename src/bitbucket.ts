import type { PRIdentifier, PRInfo, BitbucketComment } from "./types.js";

const PR_URL_PATTERN = /bitbucket\.org\/([^/]+)\/([^/]+)\/pull-requests\/(\d+)/;
const API_BASE = "https://api.bitbucket.org/2.0";

export function parsePRUrl(url: string): PRIdentifier {
  const match = url.match(PR_URL_PATTERN);
  if (!match) {
    throw new Error(
      `Invalid Bitbucket PR URL: ${url}\nExpected format: https://bitbucket.org/{workspace}/{repo}/pull-requests/{id}`
    );
  }
  return {
    workspace: match[1],
    repoSlug: match[2],
    prId: parseInt(match[3], 10),
  };
}

export class BitbucketClient {
  private authHeader: string;

  constructor(username: string, apiToken: string) {
    // Basic auth with username:token — works for both Bitbucket App Passwords
    // and Atlassian API tokens used with Bitbucket.
    this.authHeader = "Basic " + Buffer.from(`${username}:${apiToken}`).toString("base64");
  }

  private async request(path: string, options: RequestInit = {}): Promise<Response> {
    const url = `${API_BASE}${path}`;
    const response = await fetch(url, {
      ...options,
      headers: {
        Authorization: this.authHeader,
        "Content-Type": "application/json",
        ...options.headers,
      },
    });

    if (!response.ok) {
      const body = await response.text();
      throw new Error(`Bitbucket API error ${response.status}: ${body}`);
    }

    return response;
  }

  async getPullRequest(pr: PRIdentifier): Promise<PRInfo> {
    const path = `/repositories/${pr.workspace}/${pr.repoSlug}/pullrequests/${pr.prId}`;
    const response = await this.request(path);
    const data = await response.json();

    return {
      id: data.id,
      title: data.title,
      description: data.description ?? "",
      sourceBranch: data.source?.branch?.name ?? "unknown",
      destBranch: data.destination?.branch?.name ?? "unknown",
      author: data.author?.display_name ?? "unknown",
      url: data.links?.html?.href ?? "",
    };
  }

  async getPullRequestDiff(pr: PRIdentifier): Promise<string> {
    const path = `/repositories/${pr.workspace}/${pr.repoSlug}/pullrequests/${pr.prId}/diff`;
    const url = `${API_BASE}${path}`;

    // Try manual redirect first — the diff endpoint often returns a 302 to a
    // pre-signed URL on a different host.
    const initial = await fetch(url, {
      headers: { Authorization: this.authHeader },
      redirect: "manual",
    });

    if (initial.status === 302 || initial.status === 301) {
      const location = initial.headers.get("location");
      if (!location) {
        throw new Error("Diff endpoint returned redirect with no Location header");
      }
      // Forward auth header — the redirect URL may still require authentication
      const redirected = await fetch(location, {
        headers: { Authorization: this.authHeader },
      });
      if (!redirected.ok) {
        const body = await redirected.text();
        throw new Error(`Failed to fetch diff from redirect (${redirected.status}): ${body}`);
      }
      return redirected.text();
    }

    // If no redirect, check for success
    if (initial.ok) {
      return initial.text();
    }

    // If 401 with manual redirect, retry with auto-follow
    if (initial.status === 401) {
      const retry = await fetch(url, {
        headers: { Authorization: this.authHeader },
        redirect: "follow",
      });
      if (retry.ok) {
        return retry.text();
      }
      const body = await retry.text();
      throw new Error(`Failed to fetch diff (${retry.status}): ${body}`);
    }

    const body = await initial.text();
    throw new Error(`Failed to fetch diff (${initial.status}): ${body}`);
  }

  async getLatestSprintBranch(workspace: string, repoSlug: string): Promise<string | null> {
    // Find the latest branch matching sprint-* pattern, sorted by target date
    const path = `/repositories/${workspace}/${repoSlug}/refs/branches?sort=-target.date&pagelen=50`;
    try {
      const response = await this.request(path);
      const data = await response.json();
      const branches: { name: string }[] = data.values || [];
      const sprint = branches.find((b) =>
        /sprint[-_]?/i.test(b.name) || /master/i.test(b.name) || /main/i.test(b.name)
      );
      return sprint?.name ?? branches[0]?.name ?? null;
    } catch {
      return null;
    }
  }

  async getFileContent(workspace: string, repoSlug: string, branch: string, filePath: string): Promise<string | null> {
    const path = `/repositories/${workspace}/${repoSlug}/src/${encodeURIComponent(branch)}/${filePath}`;
    try {
      const response = await this.request(path);
      return response.text();
    } catch {
      return null;
    }
  }

  async searchCode(workspace: string, repoSlug: string, query: string, branch?: string): Promise<string[]> {
    // Use the code search API to find relevant files
    const branchFilter = branch ? `+branch:${branch}` : "";
    const path = `/repositories/${workspace}/${repoSlug}/search/code?search_query=${encodeURIComponent(query + branchFilter)}&pagelen=5`;
    try {
      const response = await this.request(path);
      const data = await response.json();
      return (data.values || []).map((v: { file?: { path: string } }) => v.file?.path).filter(Boolean);
    } catch {
      return [];
    }
  }

  async getComments(pr: PRIdentifier): Promise<BitbucketComment[]> {
    const comments: BitbucketComment[] = [];
    let nextUrl: string | null = `/repositories/${pr.workspace}/${pr.repoSlug}/pullrequests/${pr.prId}/comments?pagelen=100`;

    while (nextUrl) {
      const response = await this.request(nextUrl);
      const data = await response.json();
      for (const v of data.values || []) {
        comments.push({
          id: v.id,
          content: v.content?.raw ?? "",
        });
      }
      // Bitbucket pagination: next page URL is absolute, extract path+query
      if (data.next) {
        const url = new URL(data.next);
        nextUrl = url.pathname.replace("/2.0", "") + url.search;
      } else {
        nextUrl = null;
      }
    }

    return comments;
  }

  async deleteComment(pr: PRIdentifier, commentId: number): Promise<boolean> {
    const path = `/repositories/${pr.workspace}/${pr.repoSlug}/pullrequests/${pr.prId}/comments/${commentId}`;
    try {
      await this.request(path, { method: "DELETE" });
      return true;
    } catch {
      return false;
    }
  }

  async postInlineComment(
    pr: PRIdentifier,
    file: string,
    line: number,
    text: string
  ): Promise<boolean> {
    const path = `/repositories/${pr.workspace}/${pr.repoSlug}/pullrequests/${pr.prId}/comments`;
    try {
      await this.request(path, {
        method: "POST",
        body: JSON.stringify({
          content: { raw: text },
          inline: {
            to: line,
            path: file,
          },
        }),
      });
      return true;
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      console.warn(`  Failed to post inline comment on ${file}:${line}: ${msg}`);
      return false;
    }
  }

  async postSummaryComment(pr: PRIdentifier, text: string): Promise<void> {
    const path = `/repositories/${pr.workspace}/${pr.repoSlug}/pullrequests/${pr.prId}/comments`;
    await this.request(path, {
      method: "POST",
      body: JSON.stringify({
        content: { raw: text },
      }),
    });
  }
}
