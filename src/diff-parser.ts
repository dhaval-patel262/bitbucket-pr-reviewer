import type { FileDiff, DiffHunk, DiffLine, FileStatus } from "./types.js";

const DIFF_HEADER = /^diff --git a\/(.+) b\/(.+)$/;
const HUNK_HEADER = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;

function detectStatus(oldPath: string, newPath: string, lines: string[]): FileStatus {
  for (const line of lines) {
    if (line.startsWith("new file mode")) return "added";
    if (line.startsWith("deleted file mode")) return "deleted";
    if (line.startsWith("rename from") || line.startsWith("similarity index")) return "renamed";
  }
  if (oldPath === "/dev/null") return "added";
  if (newPath === "/dev/null") return "deleted";
  return "modified";
}

function parseHunks(diffBody: string): DiffHunk[] {
  const hunks: DiffHunk[] = [];
  const lines = diffBody.split("\n");

  let currentHunk: DiffHunk | null = null;
  let oldLine = 0;
  let newLine = 0;

  for (const line of lines) {
    const hunkMatch = line.match(HUNK_HEADER);
    if (hunkMatch) {
      currentHunk = {
        oldStart: parseInt(hunkMatch[1], 10),
        oldLines: parseInt(hunkMatch[2] ?? "1", 10),
        newStart: parseInt(hunkMatch[3], 10),
        newLines: parseInt(hunkMatch[4] ?? "1", 10),
        lines: [],
      };
      hunks.push(currentHunk);
      oldLine = currentHunk.oldStart;
      newLine = currentHunk.newStart;
      continue;
    }

    if (!currentHunk) continue;
    if (line === "\\ No newline at end of file") continue;

    if (line.startsWith("+")) {
      const diffLine: DiffLine = {
        type: "add",
        content: line.slice(1),
        newLineNumber: newLine,
      };
      currentHunk.lines.push(diffLine);
      newLine++;
    } else if (line.startsWith("-")) {
      const diffLine: DiffLine = {
        type: "delete",
        content: line.slice(1),
        oldLineNumber: oldLine,
      };
      currentHunk.lines.push(diffLine);
      oldLine++;
    } else if (line.startsWith(" ")) {
      const diffLine: DiffLine = {
        type: "context",
        content: line.slice(1),
        oldLineNumber: oldLine,
        newLineNumber: newLine,
      };
      currentHunk.lines.push(diffLine);
      oldLine++;
      newLine++;
    }
  }

  return hunks;
}

export function parseDiff(rawDiff: string): FileDiff[] {
  const files: FileDiff[] = [];

  // Split by diff headers, keeping the header in each chunk
  const chunks = rawDiff.split(/(?=^diff --git )/m);

  for (const chunk of chunks) {
    const trimmed = chunk.trim();
    if (!trimmed) continue;

    const firstLineEnd = trimmed.indexOf("\n");
    const firstLine = firstLineEnd === -1 ? trimmed : trimmed.slice(0, firstLineEnd);
    const headerMatch = firstLine.match(DIFF_HEADER);
    if (!headerMatch) continue;

    const oldPath = headerMatch[1];
    const newPath = headerMatch[2];

    // Get the metadata lines between the diff header and first hunk
    const metaLines = trimmed.split("\n").slice(1);
    const status = detectStatus(oldPath, newPath, metaLines);
    const hunks = parseHunks(trimmed);

    files.push({
      oldPath,
      newPath,
      status,
      hunks,
      rawDiff: trimmed,
    });
  }

  return files;
}
