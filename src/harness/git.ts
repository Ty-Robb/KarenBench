import { execFile } from "node:child_process";
import path from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export interface DatasetGitInfo {
  revision: string;
  dirty: boolean;
  knownRevision: boolean;
}

async function runGit(args: string[], cwd: string): Promise<string | null> {
  try {
    const { stdout } = await execFileAsync("git", args, { cwd });
    return stdout.trim();
  } catch {
    return null;
  }
}

export async function inspectDatasetGitRevision(
  datasetPath: string,
  cwd: string = process.cwd(),
): Promise<DatasetGitInfo> {
  const absPath = path.resolve(cwd, datasetPath);
  const repoRoot = await runGit(["rev-parse", "--show-toplevel"], path.dirname(absPath));
  if (!repoRoot) {
    return { revision: "unknown", dirty: true, knownRevision: false };
  }

  const relPath = path.relative(repoRoot, absPath);
  const tracked = await runGit(["ls-files", "--error-unmatch", relPath], repoRoot);
  if (tracked === null) {
    return { revision: "untracked", dirty: true, knownRevision: false };
  }

  const status = await runGit(["status", "--porcelain", "--", relPath], repoRoot);
  const dirty = Boolean(status && status.length > 0);

  const exactTag = await runGit(["describe", "--tags", "--exact-match", "HEAD"], repoRoot);
  const commit = await runGit(["rev-parse", "--short=12", "HEAD"], repoRoot);
  const revision = exactTag ?? commit ?? "unknown";

  return {
    revision: dirty ? `${revision}-dirty` : revision,
    dirty,
    knownRevision: !dirty && revision !== "unknown",
  };
}
