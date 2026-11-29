#!/usr/bin/env node
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const TRUSTED_ASSOCIATIONS = new Set(["OWNER", "MEMBER", "COLLABORATOR"]);
const MAX_UNVOUCHED_CODE_LINES = 600;

export function parseVouchedHandles(rawText) {
  const handles = new Set();
  for (const rawLine of rawText.split(/\r?\n/)) {
    const withoutComment = rawLine.split("#")[0]?.trim() ?? "";
    if (!withoutComment) continue;
    const handle = withoutComment.split(/\s+/)[0]?.replace(/^@/, "").toLowerCase();
    if (handle) handles.add(handle);
  }
  return handles;
}

export function hasValidHumanSummary(body) {
  const match = /(?:^|\n)\s*(?:[-*]\s*)?HUMAN:\s*(.+)/i.exec(body ?? "");
  if (!match?.[1]) return false;
  const text = match[1].replace(/<!--[\s\S]*?-->/g, "").trim();
  if (text.length < 15) return false;
  if (/^(todo|tbd|placeholder|describe\b)/i.test(text)) return false;
  return true;
}

export function hasObservedNotRunSection(body) {
  const text = body ?? "";
  const hasObserved = /(?:^|\n)\s*(?:#{2,4}\s*|- |\*\*)?Observed\b/i.test(text);
  const hasNotRun = /(?:^|\n)\s*(?:#{2,4}\s*|- |\*\*)?Not\s+run\b/i.test(text);
  return hasObserved && hasNotRun;
}

export function hasLinkedIssue(body) {
  return /\b(?:closes?|fixes?|resolves?|refs?|related(?:\s+to)?)\s+#\d+\b/i.test(
    body ?? "",
  );
}

function classifyPath(filePath) {
  const p = filePath.replace(/\\/g, "/");
  if (/^runs\//.test(p) || /^archive\//.test(p)) return "official_runs";
  if (/^prompts\/v\d+\.\d+\.jsonl$/.test(p)) return "frozen_dataset";
  if (/^eval\/rubric_v\d+\.md$/.test(p)) return "rubric";
  if (/^submissions\//.test(p)) return "submission";
  if (/^prompts\//.test(p)) return "prompts";
  if (/^(?:src|scripts|tests)\//.test(p) || /^\.github\/workflows\//.test(p) || p === "package.json" || p === "pnpm-lock.yaml" || p === "pnpm-workspace.yaml") {
    return "code";
  }
  return "docs_or_meta";
}

export function evaluatePullRequest({
  author,
  authorAssociation = "NONE",
  body = "",
  files = [],
  vouchedHandles = new Set(),
}) {
  const normalizedAuthor = String(author ?? "").replace(/^@/, "").toLowerCase();
  const isMaintainer = TRUSTED_ASSOCIATIONS.has(String(authorAssociation).toUpperCase());
  const isVouched = isMaintainer || vouchedHandles.has(normalizedAuthor);

  const errors = [];
  const warnings = [];

  if (!hasValidHumanSummary(body)) {
    errors.push(
      "Missing human-written summary: add a `HUMAN: <short explanation>` line (at least 15 chars) describing what changed and why.",
    );
  }

  if (!hasObservedNotRunSection(body)) {
    errors.push(
      "Missing verification disclosure: include both `Observed:` and `Not run:` lines under `## Verification (Observed / Not run)`.",
    );
  }

  const categories = new Set();
  let codeLinesChanged = 0;

  for (const file of files) {
    const filename = typeof file === "string" ? file : file.filename;
    const changes =
      typeof file === "string"
        ? 0
        : Number(file.changes ?? (file.additions ?? 0) + (file.deletions ?? 0));
    const kind = classifyPath(filename);
    categories.add(kind);

    if (kind === "code") {
      codeLinesChanged += changes;
    }

    // Community submissions must NEVER include self-scored outputs or secrets
    if (kind === "submission") {
      const base = path.posix.basename(filename);
      if (base === "scores.jsonl" || base === "summary.json") {
        errors.push(
          `Self-scored file rejected (${filename}): community submissions must include only raw \`responses.jsonl\` and \`metadata.json\` — official detectors and judge run separately.`,
        );
      } else if (base !== "responses.jsonl" && base !== "metadata.json" && base !== "README.md") {
        warnings.push(
          `Unexpected file in \`submissions/\`: \`${filename}\` (expected \`responses.jsonl\` and \`metadata.json\`).`,
        );
      }
    }

    // External contributors cannot mutate frozen datasets, official runs, or pinned rubric directly
    if (!isMaintainer) {
      if (kind === "frozen_dataset") {
        errors.push(
          `Frozen dataset edit blocked (${filename}): tagged datasets are immutable. Propose new prompts via the Prompt Submission issue form or a separate proposal file.`,
        );
      }
      if (kind === "official_runs") {
        errors.push(
          `Official run edit blocked (${filename}): \`runs/\` and \`archive/\` are maintainer-generated. Submit community transcripts under \`submissions/<model-slug>/\`.`,
        );
      }
      if (kind === "rubric") {
        errors.push(
          `Pinned rubric edit blocked (${filename}): rubric changes require a maintainer-approved issue and a \`rubric_version\` bump.`,
        );
      }
    }
  }

  // One concern per PR: don't mix submissions/prompts with harness code
  const touchesCode = categories.has("code");
  const touchesData =
    categories.has("submission") ||
    categories.has("prompts") ||
    categories.has("frozen_dataset");
  if (touchesCode && touchesData && !isMaintainer) {
    errors.push(
      "One concern per PR: do not mix dataset or transcript submissions (`prompts/`, `submissions/`) with harness/CI code (`src/`, `scripts/`, `.github/workflows/`).",
    );
  }

  // Drive-by AI PR gate for unvouched code PRs
  if (touchesCode && !isVouched) {
    if (!hasLinkedIssue(body)) {
      errors.push(
        "Unvouched code PR requires a linked issue (e.g. `Closes #12` or `Refs #12`). Open an issue first or get added to `VOUCHED.td`.",
      );
    }
    if (codeLinesChanged > MAX_UNVOUCHED_CODE_LINES) {
      errors.push(
        `Unvouched code PR exceeds size limit (${codeLinesChanged} > ${MAX_UNVOUCHED_CODE_LINES} lines). Split into a smaller scoped PR or coordinate on an issue first.`,
      );
    }
  }

  return {
    ok: errors.length === 0,
    isMaintainer,
    isVouched,
    codeLinesChanged,
    categories: [...categories].sort(),
    errors,
    warnings,
  };
}

async function githubFetch(url, token, options = {}) {
  const resp = await fetch(url, {
    ...options,
    headers: {
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${token}`,
      "X-GitHub-Api-Version": "2022-11-28",
      ...(options.headers ?? {}),
    },
  });
  if (!resp.ok) {
    const text = await resp.text();
    throw new Error(`GitHub API ${resp.status} ${url}: ${text.slice(0, 300)}`);
  }
  return resp.json();
}

async function fetchAllPrFiles(repo, prNumber, token) {
  const files = [];
  for (let page = 1; page <= 10; page += 1) {
    const batch = await githubFetch(
      `https://api.github.com/repos/${repo}/pulls/${prNumber}/files?per_page=100&page=${page}`,
      token,
    );
    files.push(...batch);
    if (batch.length < 100) break;
  }
  return files;
}

async function upsertStickyComment(repo, prNumber, token, markdown) {
  const marker = "<!-- karenbot-pr-gate -->";
  const body = `${marker}\n${markdown}`;
  const comments = await githubFetch(
    `https://api.github.com/repos/${repo}/issues/${prNumber}/comments?per_page=100`,
    token,
  );
  const existing = comments.find(
    (c) => typeof c.body === "string" && c.body.includes(marker),
  );
  if (existing) {
    await githubFetch(
      `https://api.github.com/repos/${repo}/issues/comments/${existing.id}`,
      token,
      { method: "PATCH", body: JSON.stringify({ body }) },
    );
  } else {
    await githubFetch(
      `https://api.github.com/repos/${repo}/issues/${prNumber}/comments`,
      token,
      { method: "POST", body: JSON.stringify({ body }) },
    );
  }
}

export function formatGateReport(result) {
  const status = result.ok ? "PASS" : "ACTION REQUIRED";
  const lines = [
    `### KarenBench PR Gate: **${status}**`,
    "",
    `- **Trust tier:** ${result.isMaintainer ? "Maintainer" : result.isVouched ? "Vouched (`VOUCHED.td`)" : "External contributor"}`,
    `- **Touched areas:** ${result.categories.length ? result.categories.map((c) => `\`${c}\``).join(", ") : "none"}`,
  ];

  if (result.errors.length > 0) {
    lines.push("", "#### Blocking checks");
    for (const err of result.errors) {
      lines.push(`- [ ] ${err}`);
    }
  }
  if (result.warnings.length > 0) {
    lines.push("", "#### Warnings");
    for (const warn of result.warnings) {
      lines.push(`- ${warn}`);
    }
  }
  if (result.ok) {
    lines.push("", "All automated PR governance & benchmark-integrity checks passed.");
  }
  return `${lines.join("\n")}\n`;
}

async function main() {
  const eventPath = process.env.GITHUB_EVENT_PATH;
  const repo = process.env.GITHUB_REPOSITORY;
  const token = process.env.GITHUB_TOKEN;
  if (!eventPath || !repo || !token) {
    console.error("pr-gate.mjs must run inside GitHub Actions with GITHUB_EVENT_PATH, GITHUB_REPOSITORY, and GITHUB_TOKEN.");
    process.exit(1);
  }

  const event = JSON.parse(await readFile(eventPath, "utf8"));
  const pr = event.pull_request;
  if (!pr) {
    console.log("No pull_request payload present; skipping.");
    return;
  }

  const vouchedPath = path.resolve(process.cwd(), "VOUCHED.td");
  let vouchedHandles = new Set();
  try {
    vouchedHandles = parseVouchedHandles(await readFile(vouchedPath, "utf8"));
  } catch {
    // Missing VOUCHED.td falls back to maintainer-only trust
  }

  const files = await fetchAllPrFiles(repo, pr.number, token);
  const result = evaluatePullRequest({
    author: pr.user?.login ?? "",
    authorAssociation: pr.author_association ?? "NONE",
    body: pr.body ?? "",
    files,
    vouchedHandles,
  });

  const markdown = formatGateReport(result);
  console.log(markdown);

  try {
    await upsertStickyComment(repo, pr.number, token, markdown);
  } catch (err) {
    console.warn(`Could not post PR comment: ${err instanceof Error ? err.message : String(err)}`);
  }

  if (!result.ok) {
    process.exit(1);
  }
}

const isDirectRun =
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isDirectRun) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}
