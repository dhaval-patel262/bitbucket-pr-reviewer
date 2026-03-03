export interface PRIdentifier {
  workspace: string;
  repoSlug: string;
  prId: number;
}

export interface PRInfo {
  id: number;
  title: string;
  description: string;
  sourceBranch: string;
  destBranch: string;
  author: string;
  url: string;
}

export interface DiffLine {
  type: "add" | "delete" | "context";
  content: string;
  oldLineNumber?: number;
  newLineNumber?: number;
}

export interface DiffHunk {
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
  lines: DiffLine[];
}

export type FileStatus = "added" | "deleted" | "modified" | "renamed";

export interface FileDiff {
  oldPath: string;
  newPath: string;
  status: FileStatus;
  hunks: DiffHunk[];
  rawDiff: string;
}

export interface BitbucketComment {
  id: number;
  content: string;
}

export interface ReviewComment {
  file: string;
  line: number;
  severity: "error" | "warning" | "info";
  category: "bug" | "security" | "performance" | "best-practice" | "code-quality";
  comment: string;
}

export interface ReviewResult {
  summary: string;
  overallRating: "approve" | "needs-work" | "critical-issues";
  comments: ReviewComment[];
}
