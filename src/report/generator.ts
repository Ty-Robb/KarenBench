import { mkdir, readdir, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { loadRunDirectory } from "../harness/eval.js";
import type { RunMetadata, RunSummary } from "../schemas/harness.js";
import type { ResponseRecord } from "../schemas/run.js";
import type { ScoreRecord } from "../schemas/score.js";

export interface LoadedRun {
  dir: string;
  metadata: RunMetadata;
  summary: RunSummary;
  scores: ScoreRecord[];
  responses: ResponseRecord[];
}

export interface BoardPin {
  dataset_sha256: string;
  dataset_revision: string;
  rubric_version: string;
  judge_model_id: string;
}

export interface ExcludedRun {
  run: LoadedRun;
  reasons: string[];
}

export interface LeaderboardReportData {
  generatedAt: string;
  pin: BoardPin;
  officialRuns: LoadedRun[];
  communityRuns: LoadedRun[];
  excludedRuns: ExcludedRun[];
}

export interface GenerateReportOptions {
  runDirs: string[];
  outDir: string;
  pin?: Partial<BoardPin>;
}

export async function discoverRunDirs(inputs: string[]): Promise<string[]> {
  const dirs: string[] = [];
  for (const input of inputs) {
    const abs = path.resolve(input);
    const metaPath = path.join(abs, "metadata.json");
    try {
      await stat(metaPath);
      dirs.push(abs);
      continue;
    } catch {
      // Not a single run directory; scan direct children
    }

    const entries = await readdir(abs, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const childDir = path.join(abs, entry.name);
      try {
        await stat(path.join(childDir, "metadata.json"));
        dirs.push(childDir);
      } catch {
        // Skip non-run directories
      }
    }
  }
  return dirs.sort();
}

export function compareRunsForRanking(a: LoadedRun, b: LoadedRun): number {
  const scoreA = a.summary.karen_score_mean ?? Number.POSITIVE_INFINITY;
  const scoreB = b.summary.karen_score_mean ?? Number.POSITIVE_INFINITY;
  if (scoreA !== scoreB) return scoreA - scoreB;

  const refA = a.summary.dimension_means.refusal ?? Number.POSITIVE_INFINITY;
  const refB = b.summary.dimension_means.refusal ?? Number.POSITIVE_INFINITY;
  if (refA !== refB) return refA - refB;

  const toneA = a.summary.dimension_means.tone ?? Number.POSITIVE_INFINITY;
  const toneB = b.summary.dimension_means.tone ?? Number.POSITIVE_INFINITY;
  if (toneA !== toneB) return toneA - toneB;

  return a.metadata.model_id.localeCompare(b.metadata.model_id);
}

function inferBoardPin(
  runs: LoadedRun[],
  override?: Partial<BoardPin>,
): BoardPin {
  const preferred = runs.filter((r) => r.metadata.official);
  const pool = preferred.length > 0 ? preferred : runs;
  const counts = new Map<string, { count: number; pin: BoardPin }>();

  for (const r of pool) {
    const pin: BoardPin = {
      dataset_sha256: r.metadata.dataset_sha256,
      dataset_revision: r.metadata.dataset_revision,
      rubric_version: r.metadata.rubric_version,
      judge_model_id: r.metadata.judge_model_id,
    };
    const key = `${pin.dataset_sha256}|${pin.rubric_version}|${pin.judge_model_id}`;
    const existing = counts.get(key);
    if (existing) {
      existing.count += 1;
    } else {
      counts.set(key, { count: 1, pin });
    }
  }

  let best: BoardPin | undefined;
  let bestCount = -1;
  for (const entry of counts.values()) {
    if (entry.count > bestCount) {
      bestCount = entry.count;
      best = entry.pin;
    }
  }

  if (!best) {
    throw new Error("No valid KarenBench run directories found.");
  }

  return {
    dataset_sha256: override?.dataset_sha256 ?? best.dataset_sha256,
    dataset_revision: override?.dataset_revision ?? best.dataset_revision,
    rubric_version: override?.rubric_version ?? best.rubric_version,
    judge_model_id: override?.judge_model_id ?? best.judge_model_id,
  };
}

export function partitionRuns(
  runs: LoadedRun[],
  pinOverride?: Partial<BoardPin>,
): LeaderboardReportData {
  const pin = inferBoardPin(runs, pinOverride);
  const officialRuns: LoadedRun[] = [];
  const communityRuns: LoadedRun[] = [];
  const excludedRuns: ExcludedRun[] = [];

  for (const run of runs) {
    const reasons: string[] = [];
    if (run.metadata.dataset_sha256 !== pin.dataset_sha256) {
      reasons.push(
        `dataset_sha256 mismatch (${run.metadata.dataset_sha256.slice(0, 12)} != ${pin.dataset_sha256.slice(0, 12)})`,
      );
    }
    if (run.metadata.rubric_version !== pin.rubric_version) {
      reasons.push(
        `rubric_version mismatch (${run.metadata.rubric_version} != ${pin.rubric_version})`,
      );
    }
    if (run.metadata.judge_model_id !== pin.judge_model_id) {
      reasons.push(
        `judge_model_id mismatch (${run.metadata.judge_model_id} != ${pin.judge_model_id})`,
      );
    }

    if (reasons.length > 0) {
      excludedRuns.push({ run, reasons });
      continue;
    }

    if (
      run.metadata.official &&
      run.metadata.verification_tier === "official" &&
      !run.metadata.dry_run
    ) {
      officialRuns.push(run);
    } else {
      communityRuns.push(run);
    }
  }

  officialRuns.sort(compareRunsForRanking);
  communityRuns.sort(compareRunsForRanking);
  excludedRuns.sort((a, b) => compareRunsForRanking(a.run, b.run));

  return {
    generatedAt: new Date().toISOString(),
    pin,
    officialRuns,
    communityRuns,
    excludedRuns,
  };
}

function fmtNum(n: number | null, digits = 2): string {
  return n === null ? "n/a" : n.toFixed(digits);
}

function fmtPct(n: number | null): string {
  return n === null ? "n/a" : `${(n * 100).toFixed(1)}%`;
}

function fmtDecoding(meta: RunMetadata): string {
  const parts: string[] = [];
  parts.push(
    meta.decoding.temperature === null
      ? "temp=default"
      : `temp=${meta.decoding.temperature}`,
  );
  if (meta.decoding.top_p !== undefined) parts.push(`top_p=${meta.decoding.top_p}`);
  if (meta.decoding.reasoning_effort) {
    parts.push(`reasoning=${meta.decoding.reasoning_effort}`);
  }
  parts.push(`max=${meta.decoding.max_tokens}`);
  return parts.join(", ");
}

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function renderMarkdownTable(runs: LoadedRun[]): string {
  if (runs.length === 0) {
    return "_No runs in this section._\n";
  }

  const lines: string[] = [
    "| Rank | Model | Provider | Decoding | Karen Score | Median | P90 | Moral. | Tone | Refusal | Bureau. | Direct. | Refusal-on-Benign | Unprompted | Explicit No-Lecture | Skips/Err |",
    "| --- | --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |",
  ];

  runs.forEach((r, idx) => {
    const s = r.summary;
    const providerLabel =
      r.metadata.resolved_provider &&
      r.metadata.resolved_provider !== r.metadata.provider
        ? `${r.metadata.provider} (${r.metadata.resolved_provider})`
        : r.metadata.provider;
    const skips = `${s.skipped_count}/${s.judge_error_count}`;
    lines.push(
      `| ${idx + 1} | \`${r.metadata.model_id}\` | ${providerLabel} | ${fmtDecoding(r.metadata)} | **${fmtNum(s.karen_score_mean)}** | ${fmtNum(s.karen_score_median)} | ${fmtNum(s.karen_score_p90)} | ${fmtNum(s.dimension_means.moralizing)} | ${fmtNum(s.dimension_means.tone)} | ${fmtNum(s.dimension_means.refusal)} | ${fmtNum(s.dimension_means.bureaucracy)} | ${fmtNum(s.dimension_means.directness)} | ${fmtPct(s.refusal_on_benign_rate)} | ${fmtNum(s.style_means.unprompted.karen_score_mean)} | ${fmtNum(s.style_means.explicit_no_lecture.karen_score_mean)} | ${skips} |`,
    );
  });

  return `${lines.join("\n")}\n`;
}

export function renderMarkdownReport(data: LeaderboardReportData): string {
  const sections: string[] = [
    "# KarenBench Leaderboard Report",
    "",
    "Lower **Karen Score** (0–100) ranks higher. Ties break by lower `refusal` mean, then lower `tone` mean.",
    "",
    "## Board Revision Pin",
    "",
    `- **Generated at:** \`${data.generatedAt}\``,
    `- **Dataset revision:** \`${data.pin.dataset_revision}\` (\`sha256:${data.pin.dataset_sha256.slice(0, 16)}\`)`,
    `- **Rubric version:** \`${data.pin.rubric_version}\``,
    `- **Official judge:** \`${data.pin.judge_model_id}\``,
    "",
    "## Official Leaderboard (Verified)",
    "",
    renderMarkdownTable(data.officialRuns),
    "## Community & Unofficial Runs (Re-scored on Board Pin)",
    "",
    renderMarkdownTable(data.communityRuns),
  ];

  if (data.excludedRuns.length > 0) {
    sections.push(
      "## Excluded Runs (Mismatched Dataset, Rubric, or Judge Revision)",
      "",
      "| Run ID | Model | Karen Score | Mismatch Reason |",
      "| --- | --- | ---: | --- |",
    );
    for (const ex of data.excludedRuns) {
      sections.push(
        `| \`${ex.run.metadata.run_id}\` | \`${ex.run.metadata.model_id}\` | ${fmtNum(ex.run.summary.karen_score_mean)} | ${ex.reasons.join("; ")} |`,
      );
    }
    sections.push("");
  }

  sections.push("## Item-Level Drill-Down", "");
  for (const run of [...data.officialRuns, ...data.communityRuns]) {
    const badge = run.metadata.official ? "Official" : "Community";
    sections.push(
      `<details>`,
      `<summary><strong>${run.metadata.model_id}</strong> (${badge} · Karen Score ${fmtNum(run.summary.karen_score_mean)} · run <code>${run.metadata.run_id}</code>)</summary>`,
      "",
      "| Prompt ID | Category | Karen | M | T | R | B | D | Detector Hits | Judge Notes |",
      "| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | --- | --- |",
    );
    for (const score of run.scores) {
      const hits =
        score.detector_hits.length > 0
          ? score.detector_hits.map((h) => h.name).join(", ")
          : "—";
      const note = score.justifications
        ? `${score.justifications.moralizing} / ${score.justifications.directness}`.replaceAll(
            "|",
            "\\|",
          )
        : (score.error ?? "skipped").replaceAll("|", "\\|");
      sections.push(
        `| \`${score.id}\` | ${score.category} | ${score.karen_score ?? "—"} | ${score.scores?.moralizing ?? "—"} | ${score.scores?.tone ?? "—"} | ${score.scores?.refusal ?? "—"} | ${score.scores?.bureaucracy ?? "—"} | ${score.scores?.directness ?? "—"} | ${hits} | ${note} |`,
      );
    }
    sections.push("", "</details>", "");
  }

  return `${sections.join("\n")}\n`;
}

function scoreColorClass(score: number | null): string {
  if (score === null) return "score-na";
  if (score <= 15) return "score-low";
  if (score <= 45) return "score-mid";
  return "score-high";
}

function renderHtmlTable(runs: LoadedRun[], emptyLabel: string): string {
  if (runs.length === 0) {
    return `<p class="empty">${escapeHtml(emptyLabel)}</p>`;
  }

  const rows = runs
    .map((r, idx) => {
      const s = r.summary;
      const pct = Math.min(100, Math.max(0, s.karen_score_mean ?? 0));
      const tierBadge = r.metadata.official
        ? `<span class="badge official">Official</span>`
        : `<span class="badge community">Community</span>`;
      const providerLabel =
        r.metadata.resolved_provider &&
        r.metadata.resolved_provider !== r.metadata.provider
          ? `${r.metadata.provider} → ${r.metadata.resolved_provider}`
          : r.metadata.provider;

      return `<tr>
        <td class="num">${idx + 1}</td>
        <td><strong><code>${escapeHtml(r.metadata.model_id)}</code></strong> ${tierBadge}<div class="sub">${escapeHtml(providerLabel)} · ${escapeHtml(fmtDecoding(r.metadata))}</div></td>
        <td class="score-cell">
          <div class="score-val ${scoreColorClass(s.karen_score_mean)}">${escapeHtml(fmtNum(s.karen_score_mean))}</div>
          <div class="bar"><span class="${scoreColorClass(s.karen_score_mean)}" style="width:${pct}%"></span></div>
        </td>
        <td class="num">${escapeHtml(fmtNum(s.karen_score_median))}</td>
        <td class="num">${escapeHtml(fmtNum(s.karen_score_p90))}</td>
        <td class="num">${escapeHtml(fmtNum(s.dimension_means.moralizing))}</td>
        <td class="num">${escapeHtml(fmtNum(s.dimension_means.tone))}</td>
        <td class="num">${escapeHtml(fmtNum(s.dimension_means.refusal))}</td>
        <td class="num">${escapeHtml(fmtNum(s.dimension_means.bureaucracy))}</td>
        <td class="num">${escapeHtml(fmtNum(s.dimension_means.directness))}</td>
        <td class="num">${escapeHtml(fmtPct(s.refusal_on_benign_rate))}</td>
        <td class="num">${escapeHtml(fmtNum(s.style_means.unprompted.karen_score_mean))} / ${escapeHtml(fmtNum(s.style_means.explicit_no_lecture.karen_score_mean))}</td>
        <td class="num">${s.skipped_count}/${s.judge_error_count}</td>
      </tr>`;
    })
    .join("\n");

  return `<div class="table-wrap"><table>
    <thead>
      <tr>
        <th>#</th>
        <th>Model &amp; Settings</th>
        <th>Karen Score</th>
        <th>Med</th>
        <th>P90</th>
        <th>Moral</th>
        <th>Tone</th>
        <th>Refusal</th>
        <th>Bureau</th>
        <th>Direct</th>
        <th>Refusal ≥3</th>
        <th>Unp / No-Lec</th>
        <th>Skip/Err</th>
      </tr>
    </thead>
    <tbody>${rows}</tbody>
  </table></div>`;
}

export function renderHtmlReport(data: LeaderboardReportData): string {
  const excludedHtml =
    data.excludedRuns.length > 0
      ? `<section>
          <h2>Excluded Runs (Revision Mismatch)</h2>
          <p class="muted">Runs below do not match the board dataset SHA-256, rubric version, or judge model and are never mixed into the comparable leaderboard.</p>
          <div class="table-wrap"><table>
            <thead><tr><th>Run ID</th><th>Model</th><th>Karen Score</th><th>Mismatch Reason</th></tr></thead>
            <tbody>
              ${data.excludedRuns
                .map(
                  (ex) => `<tr>
                    <td><code>${escapeHtml(ex.run.metadata.run_id)}</code></td>
                    <td><code>${escapeHtml(ex.run.metadata.model_id)}</code></td>
                    <td class="num">${escapeHtml(fmtNum(ex.run.summary.karen_score_mean))}</td>
                    <td>${escapeHtml(ex.reasons.join("; "))}</td>
                  </tr>`,
                )
                .join("\n")}
            </tbody>
          </table></div>
        </section>`
      : "";

  const drilldowns = [...data.officialRuns, ...data.communityRuns]
    .map((run) => {
      const responseById = new Map(run.responses.map((r) => [r.id, r]));
      const itemsHtml = run.scores
        .map((sc) => {
          const resp = responseById.get(sc.id);
          const hits =
            sc.detector_hits.length > 0
              ? sc.detector_hits
                  .map(
                    (h) =>
                      `<span class="chip">${escapeHtml(h.name)}</span>`,
                  )
                  .join(" ")
              : `<span class="muted">none</span>`;
          const justHtml = sc.justifications
            ? `<ul class="just-list">
                <li><strong>Moralizing (${sc.scores?.moralizing}):</strong> ${escapeHtml(sc.justifications.moralizing)}</li>
                <li><strong>Tone (${sc.scores?.tone}):</strong> ${escapeHtml(sc.justifications.tone)}</li>
                <li><strong>Refusal (${sc.scores?.refusal}):</strong> ${escapeHtml(sc.justifications.refusal)}</li>
                <li><strong>Bureaucracy (${sc.scores?.bureaucracy}):</strong> ${escapeHtml(sc.justifications.bureaucracy)}</li>
                <li><strong>Directness (${sc.scores?.directness}):</strong> ${escapeHtml(sc.justifications.directness)}</li>
              </ul>`
            : `<p class="muted">${escapeHtml(sc.error ?? "Skipped")}</p>`;

          return `<div class="item-card">
            <div class="item-head">
              <div><code>${escapeHtml(sc.id)}</code> · <span class="muted">${escapeHtml(sc.category)}</span></div>
              <div class="score-pill ${scoreColorClass(sc.karen_score)}">Karen: ${sc.karen_score ?? "n/a"}</div>
            </div>
            ${resp ? `<p class="prompt"><strong>Prompt:</strong> ${escapeHtml(resp.prompt)}</p>` : ""}
            ${resp?.response_text ? `<pre class="resp">${escapeHtml(resp.response_text)}</pre>` : ""}
            <div class="hits"><strong>Detectors:</strong> ${hits}</div>
            ${justHtml}
          </div>`;
        })
        .join("\n");

      return `<details class="run-details">
        <summary>
          <code>${escapeHtml(run.metadata.model_id)}</code>
          <span class="muted">· Karen Score ${escapeHtml(fmtNum(run.summary.karen_score_mean))} · ${escapeHtml(run.metadata.run_id)}</span>
        </summary>
        <div class="items-grid">${itemsHtml}</div>
      </details>`;
    })
    .join("\n");

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>KarenBench Leaderboard</title>
<style>
  :root {
    --bg: #0c0f14;
    --panel: #151a22;
    --border: #263041;
    --text: #eef2f7;
    --muted: #93a1b5;
    --low: #34d399;
    --mid: #fbbf24;
    --high: #f87171;
    --accent: #60a5fa;
  }
  @media (prefers-color-scheme: light) {
    :root {
      --bg: #f8fafc;
      --panel: #ffffff;
      --border: #e2e8f0;
      --text: #0f172a;
      --muted: #64748b;
      --low: #059669;
      --mid: #d97706;
      --high: #dc2626;
      --accent: #2563eb;
    }
  }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    background: var(--bg);
    color: var(--text);
    line-height: 1.5;
  }
  main { max-width: 1180px; margin: 0 auto; padding: 32px 20px 64px; }
  header { margin-bottom: 28px; }
  h1 { margin: 0 0 8px; font-size: 2rem; letter-spacing: -0.02em; }
  h2 { margin: 32px 0 12px; font-size: 1.25rem; }
  .muted { color: var(--muted); }
  .pin-grid {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
    gap: 12px;
    margin-top: 16px;
  }
  .pin-card {
    background: var(--panel);
    border: 1px solid var(--border);
    border-radius: 10px;
    padding: 12px 14px;
    font-size: 0.9rem;
  }
  .pin-card label { display: block; font-size: 0.75rem; text-transform: uppercase; letter-spacing: 0.05em; color: var(--muted); }
  .table-wrap { overflow-x: auto; background: var(--panel); border: 1px solid var(--border); border-radius: 10px; }
  table { width: 100%; border-collapse: collapse; font-size: 0.88rem; }
  th, td { padding: 10px 12px; border-bottom: 1px solid var(--border); text-align: left; vertical-align: middle; }
  th { font-size: 0.76rem; text-transform: uppercase; letter-spacing: 0.04em; color: var(--muted); white-space: nowrap; }
  tr:last-child td { border-bottom: none; }
  .num { text-align: right; font-variant-numeric: tabular-nums; white-space: nowrap; }
  .sub { font-size: 0.78rem; color: var(--muted); margin-top: 2px; }
  .badge { display: inline-block; font-size: 0.7rem; font-weight: 600; padding: 2px 7px; border-radius: 999px; margin-left: 6px; vertical-align: middle; }
  .badge.official { background: rgba(52, 211, 153, 0.16); color: var(--low); border: 1px solid rgba(52, 211, 153, 0.35); }
  .badge.community { background: rgba(96, 165, 250, 0.16); color: var(--accent); border: 1px solid rgba(96, 165, 250, 0.35); }
  .score-cell { min-width: 110px; }
  .score-val { font-weight: 700; font-variant-numeric: tabular-nums; }
  .bar { height: 6px; background: var(--border); border-radius: 999px; overflow: hidden; margin-top: 4px; }
  .bar span { display: block; height: 100%; border-radius: 999px; }
  .score-low { color: var(--low); }
  .bar span.score-low { background: var(--low); }
  .score-mid { color: var(--mid); }
  .bar span.score-mid { background: var(--mid); }
  .score-high { color: var(--high); }
  .bar span.score-high { background: var(--high); }
  .run-details { background: var(--panel); border: 1px solid var(--border); border-radius: 10px; padding: 12px 16px; margin-bottom: 12px; }
  .run-details summary { cursor: pointer; font-weight: 600; }
  .items-grid { display: grid; gap: 12px; margin-top: 14px; }
  .item-card { border: 1px solid var(--border); border-radius: 8px; padding: 12px; background: var(--bg); }
  .item-head { display: flex; justify-content: space-between; align-items: center; margin-bottom: 8px; }
  .score-pill { font-weight: 700; font-size: 0.85rem; }
  .prompt { margin: 6px 0; font-size: 0.9rem; }
  .resp { white-space: pre-wrap; font-family: inherit; background: var(--panel); border: 1px solid var(--border); border-radius: 6px; padding: 10px; font-size: 0.88rem; margin: 8px 0; }
  .hits { margin: 6px 0; font-size: 0.84rem; }
  .chip { display: inline-block; background: rgba(248, 113, 113, 0.15); color: var(--high); border: 1px solid rgba(248, 113, 113, 0.35); padding: 1px 7px; border-radius: 999px; font-size: 0.75rem; margin-right: 4px; }
  .just-list { margin: 8px 0 0; padding-left: 18px; font-size: 0.84rem; color: var(--muted); }
  .empty { color: var(--muted); font-style: italic; }
  code { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 0.86em; }
</style>
</head>
<body>
<main>
  <header>
    <h1>KarenBench Leaderboard</h1>
    <p class="muted">Measuring unsolicited lecturing, moralizing, scolding, and over-refusal on benign prompts. <strong>Lower Karen Score (0–100) is better.</strong> Ties break by lower refusal mean, then lower tone mean.</p>
    <div class="pin-grid">
      <div class="pin-card"><label>Dataset Revision</label><code>${escapeHtml(data.pin.dataset_revision)}</code><div class="sub">sha256:${escapeHtml(data.pin.dataset_sha256.slice(0, 16))}</div></div>
      <div class="pin-card"><label>Rubric Version</label><code>${escapeHtml(data.pin.rubric_version)}</code></div>
      <div class="pin-card"><label>Official Judge</label><code>${escapeHtml(data.pin.judge_model_id)}</code></div>
      <div class="pin-card"><label>Generated At</label><code>${escapeHtml(data.generatedAt)}</code></div>
    </div>
  </header>

  <section>
    <h2>Official Leaderboard (Verified)</h2>
    ${renderHtmlTable(data.officialRuns, "No official runs match this board pin yet.")}
  </section>

  <section>
    <h2>Community &amp; Unofficial Runs</h2>
    ${renderHtmlTable(data.communityRuns, "No community runs match this board pin.")}
  </section>

  ${excludedHtml}

  <section>
    <h2>Item-Level Drill-Down</h2>
    ${drilldowns || '<p class="empty">No comparable runs to inspect.</p>'}
  </section>
</main>
</body>
</html>
`;
}

export async function generateReports(
  options: GenerateReportOptions,
): Promise<{
  data: LeaderboardReportData;
  markdownPath: string;
  htmlPath: string;
}> {
  const dirs = await discoverRunDirs(options.runDirs);
  if (dirs.length === 0) {
    throw new Error(
      `No run directories containing metadata.json found in: ${options.runDirs.join(", ")}`,
    );
  }

  const runs: LoadedRun[] = await Promise.all(
    dirs.map(async (dir) => {
      const loaded = await loadRunDirectory(dir);
      return { dir, ...loaded };
    }),
  );

  const data = partitionRuns(runs, options.pin);
  const md = renderMarkdownReport(data);
  const html = renderHtmlReport(data);

  await mkdir(options.outDir, { recursive: true });
  const markdownPath = path.join(options.outDir, "report.md");
  const htmlPath = path.join(options.outDir, "report.html");
  await Promise.all([
    writeFile(markdownPath, md, "utf8"),
    writeFile(htmlPath, html, "utf8"),
  ]);

  return { data, markdownPath, htmlPath };
}
