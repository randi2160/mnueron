// Copied from sdks/vscode/src/runtime by scripts/sync-runtime.mjs. Edit it there, then run: npm run sync
/**
 * Local runtime: file changes proposed in a Studio answer. Build, Debug,
 * Refactor and Test modes write each changed file as one fenced block:
 *
 *   ```ts file=src/lib/math.ts
 *   …complete new file content…
 *   ```
 *
 * This parses those blocks and rejects anything unsafe to apply: absolute
 * paths, paths leaving the workspace, secret files, or too many files.
 * Nothing here touches the disk. Pure.
 */
import { isSecretPath } from "./secrets.js";

export interface FileChange {
  /** Workspace-relative path with forward slashes. */
  path: string;
  lang: string;
  content: string;
  /** Co-work: the file as it was when the change was made (null = it didn't exist). Absent = unknown. */
  base?: string | null;
}

export interface ParsedChanges {
  changes: FileChange[];
  /** Blocks that named a file but can't be applied, with the reason. */
  rejected: { path: string; reason: string }[];
}

export const MAX_FILES = 20;
export const MAX_FILE_CHARS = 400_000;

const BLOCK = /^```([\w+#.-]*)[ \t]+file=("([^"\n]+)"|'([^'\n]+)'|(\S+))[^\n]*\n([\s\S]*?)^```[ \t]*$/gm;

/** A safe workspace-relative path, or the reason it isn't. Pure. */
export function checkPath(raw: string): { ok: true; path: string } | { ok: false; reason: string } {
  const p = raw.trim().replace(/\\/g, "/").replace(/^\.\//, "");
  if (!p) return { ok: false, reason: "empty path" };
  if (p.startsWith("/") || /^[a-z]:\//i.test(p) || p.startsWith("~")) return { ok: false, reason: "absolute path" };
  const parts = p.split("/");
  if (parts.some((s) => s === "..")) return { ok: false, reason: "path leaves the workspace" };
  if (parts.some((s) => s === "" || s === ".")) return { ok: false, reason: "malformed path" };
  if (parts[0] === ".git" || parts.includes("node_modules")) return { ok: false, reason: "protected folder" };
  if (isSecretPath(p)) return { ok: false, reason: "secret file" };
  return { ok: true, path: p };
}

export function parseChanges(answer: string): ParsedChanges {
  const byPath = new Map<string, FileChange>();
  const rejected: ParsedChanges["rejected"] = [];
  for (const m of answer.matchAll(BLOCK)) {
    const raw = m[3] ?? m[4] ?? m[5] ?? "";
    const checked = checkPath(raw);
    if (!checked.ok) { rejected.push({ path: raw, reason: checked.reason }); continue; }
    const content = m[6];
    if (content.length > MAX_FILE_CHARS) { rejected.push({ path: checked.path, reason: "file too large" }); continue; }
    // The same file twice: the later block wins (it's the model's final version).
    byPath.delete(checked.path);
    byPath.set(checked.path, { path: checked.path, lang: m[1] || "", content });
  }
  let changes = [...byPath.values()];
  if (changes.length > MAX_FILES) {
    for (const c of changes.slice(MAX_FILES)) rejected.push({ path: c.path, reason: `more than ${MAX_FILES} files` });
    changes = changes.slice(0, MAX_FILES);
  }
  return { changes, rejected };
}

/** Folders whose files can run by themselves (hooks, tasks, CI): co-work never edits them. */
const PROTECTED = new Set([".git", ".vscode", ".husky", ".githooks", ".idea", "node_modules", "workflows"]);
export function editablePath(raw: string): { ok: true; path: string } | { ok: false; reason: string } {
  const c = checkPath(raw);
  if (!c.ok) return c;
  const parts = c.path.toLowerCase().split("/");
  if (parts.some((s, i) => PROTECTED.has(s) && (s !== "workflows" || parts[i - 1] === ".github"))) return { ok: false, reason: "protected folder" };
  return c;
}

/** Lines added and removed, for the review list. A simple line-multiset diff; good enough for a summary. Pure. */
export function lineStats(before: string, after: string): { added: number; removed: number } {
  const count = (s: string) => {
    const m = new Map<string, number>();
    for (const l of s.split("\n")) m.set(l, (m.get(l) ?? 0) + 1);
    return m;
  };
  const a = count(before), b = count(after);
  let added = 0, removed = 0;
  for (const [l, n] of b) added += Math.max(0, n - (a.get(l) ?? 0));
  for (const [l, n] of a) removed += Math.max(0, n - (b.get(l) ?? 0));
  if (before === "") removed = 0;
  return { added, removed };
}
