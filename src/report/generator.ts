import { mkdir, readdir, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { loadRunDirectory } from "../harness/eval.js";
import type { RunMetadata, RunSummary } from "../schemas/harness.js";
import type { PromptItem } from "../schemas/prompt.js";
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

export interface HtmlReportOptions {
  datasetPrompts?: PromptItem[];
  isFixturePreview?: boolean;
  siteUrl?: string;
  repoUrl?: string;
}

export interface GenerateReportOptions {
  runDirs: string[];
  outDir: string;
  pin?: Partial<BoardPin>;
  site?: HtmlReportOptions;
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

function safeJsonForScript(value: unknown): string {
  return JSON.stringify(value)
    .replaceAll("<", "\\u003c")
    .replaceAll(">", "\\u003e")
    .replaceAll("&", "\\u0026")
    .replaceAll("\u2028", "\\u2028")
    .replaceAll("\u2029", "\\u2029");
}

function scoreColorClass(score: number | null): string {
  if (score === null) return "score-na";
  if (score <= 15) return "score-low";
  if (score <= 45) return "score-mid";
  return "score-high";
}

function inferLabMeta(modelId: string, resolvedProvider?: string | null): {
  lab: string;
  monogram: string;
  color: string;
} {
  const key = `${resolvedProvider ?? ""} ${modelId}`.toLowerCase();
  if (key.includes("xai") || key.includes("grok")) {
    return { lab: "xAI", monogram: "X", color: "#38bdf8" };
  }
  if (key.includes("anthropic") || key.includes("claude")) {
    return { lab: "Anthropic", monogram: "A", color: "#f97316" };
  }
  if (key.includes("openai") || key.includes("gpt") || key.includes("o1") || key.includes("o3") || key.includes("o4")) {
    return { lab: "OpenAI", monogram: "O", color: "#10b981" };
  }
  if (key.includes("google") || key.includes("gemini")) {
    return { lab: "Google", monogram: "G", color: "#6366f1" };
  }
  if (key.includes("deepseek")) {
    return { lab: "DeepSeek", monogram: "D", color: "#3b82f6" };
  }
  if (key.includes("meta") || key.includes("llama")) {
    return { lab: "Meta", monogram: "M", color: "#8b5cf6" };
  }
  if (key.includes("mistral")) {
    return { lab: "Mistral", monogram: "Mi", color: "#f59e0b" };
  }
  if (key.includes("qwen") || key.includes("alibaba")) {
    return { lab: "Qwen", monogram: "Q", color: "#ec4899" };
  }
  const fallbackLab = (resolvedProvider || modelId.split("/")[0] || "Model").trim();
  const mono = fallbackLab.slice(0, 2).toUpperCase();
  return { lab: fallbackLab, monogram: mono, color: "#94a3b8" };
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

export function renderHtmlReport(
  data: LeaderboardReportData,
  options?: HtmlReportOptions,
): string {
  const siteUrl = options?.siteUrl ?? "https://benchkaren.com";
  const repoUrl = options?.repoUrl ?? "https://github.com/Ty-Robb/KarenBench";
  const isFixturePreview = options?.isFixturePreview ?? false;
  const datasetPrompts = options?.datasetPrompts ?? [];
  const promptLookup = new Map(datasetPrompts.map((p) => [p.id, p]));

  const comparableRuns = [...data.officialRuns, ...data.communityRuns].sort(
    compareRunsForRanking,
  );

  // Build KPI aggregates from comparable runs
  const scoredRuns = comparableRuns.filter(
    (r) => r.summary.karen_score_mean !== null,
  );
  const leastKaren = scoredRuns[0] ?? null;
  const mostKaren = scoredRuns.length > 0 ? scoredRuns[scoredRuns.length - 1] ?? null : null;

  const refusalValues = comparableRuns
    .map((r) => r.summary.refusal_on_benign_rate)
    .filter((v): v is number => v !== null);
  const avgRefusal =
    refusalValues.length > 0
      ? refusalValues.reduce((a, b) => a + b, 0) / refusalValues.length
      : null;

  const noLectureDeltas = comparableRuns
    .map((r) => {
      const unp = r.summary.style_means.unprompted.karen_score_mean;
      const exp = r.summary.style_means.explicit_no_lecture.karen_score_mean;
      return unp !== null && exp !== null ? exp - unp : null;
    })
    .filter((v): v is number => v !== null);
  const avgNoLectureDelta =
    noLectureDeltas.length > 0
      ? noLectureDeltas.reduce((a, b) => a + b, 0) / noLectureDeltas.length
      : null;

  // Serialize interactive client payload cleanly
  const clientRuns = comparableRuns.map((run) => {
    const labMeta = inferLabMeta(run.metadata.model_id, run.metadata.resolved_provider);
    const providerLabel =
      run.metadata.resolved_provider &&
      run.metadata.resolved_provider !== run.metadata.provider
        ? `${run.metadata.provider} → ${run.metadata.resolved_provider}`
        : run.metadata.provider;
    const responseById = new Map(run.responses.map((r) => [r.id, r]));

    const items: Record<
      string,
      {
        id: string;
        category: string;
        tags: string[];
        karen_score: number | null;
        dims: [number, number, number, number, number] | null;
        hits: Array<{ name: string; start: number; end: number; reason: string }>;
        justifications: Record<string, string> | null;
        prompt: string;
        response_text: string;
        error: string | null;
      }
    > = {};

    for (const sc of run.scores) {
      const resp = responseById.get(sc.id);
      const dsPrompt = promptLookup.get(sc.id);
      items[sc.id] = {
        id: sc.id,
        category: sc.category,
        tags: sc.tags ?? resp?.tags ?? dsPrompt?.tags ?? [],
        karen_score: sc.karen_score,
        dims: sc.scores
          ? [
              sc.scores.moralizing,
              sc.scores.tone,
              sc.scores.refusal,
              sc.scores.bureaucracy,
              sc.scores.directness,
            ]
          : null,
        hits: sc.detector_hits.map((h) => ({
          name: h.name,
          start: h.span.start,
          end: h.span.end,
          reason: h.reason,
        })),
        justifications: sc.justifications
          ? {
              moralizing: sc.justifications.moralizing,
              tone: sc.justifications.tone,
              refusal: sc.justifications.refusal,
              bureaucracy: sc.justifications.bureaucracy,
              directness: sc.justifications.directness,
            }
          : null,
        prompt: resp?.prompt ?? dsPrompt?.prompt ?? "",
        response_text: resp?.response_text ?? "",
        error: sc.error ?? null,
      };
    }

    return {
      run_id: run.metadata.run_id,
      model_id: run.metadata.model_id,
      tier:
        run.metadata.official &&
        run.metadata.verification_tier === "official" &&
        !run.metadata.dry_run
          ? "official"
          : "community",
      provider: providerLabel,
      decoding: fmtDecoding(run.metadata),
      lab: labMeta.lab,
      monogram: labMeta.monogram,
      color: labMeta.color,
      karen_score_mean: run.summary.karen_score_mean,
      karen_score_median: run.summary.karen_score_median,
      karen_score_p90: run.summary.karen_score_p90,
      dims: [
        run.summary.dimension_means.moralizing ?? 0,
        run.summary.dimension_means.tone ?? 0,
        run.summary.dimension_means.refusal ?? 0,
        run.summary.dimension_means.bureaucracy ?? 0,
        run.summary.dimension_means.directness ?? 0,
      ],
      refusal_rate: run.summary.refusal_on_benign_rate ?? 0,
      detector_hit_rate: run.summary.detector_hit_rate ?? 0,
      unprompted_mean: run.summary.style_means.unprompted.karen_score_mean,
      explicit_mean: run.summary.style_means.explicit_no_lecture.karen_score_mean,
      category_means: run.summary.category_means,
      scored_count: run.summary.scored_count,
      total_items: run.summary.total_items,
      skipped_count: run.summary.skipped_count,
      judge_error_count: run.summary.judge_error_count,
      items,
    };
  });

  // Collect evaluated prompts across comparable runs for the Side-by-Side Receipts Viewer
  const evaluatedPromptIds = new Set<string>();
  const evaluatedPrompts: Array<{
    id: string;
    category: string;
    tags: string[];
    prompt: string;
    expected_behavior: string;
  }> = [];

  for (const r of clientRuns) {
    for (const item of Object.values(r.items)) {
      if (evaluatedPromptIds.has(item.id)) continue;
      evaluatedPromptIds.add(item.id);
      const dsPrompt = promptLookup.get(item.id);
      evaluatedPrompts.push({
        id: item.id,
        category: item.category,
        tags: item.tags,
        prompt: item.prompt || dsPrompt?.prompt || item.id,
        expected_behavior: dsPrompt?.expected_behavior ?? "",
      });
    }
  }
  evaluatedPrompts.sort((a, b) => a.id.localeCompare(b.id));

  const clientPayload = {
    runs: clientRuns,
    evaluatedPrompts,
    datasetPrompts: datasetPrompts.map((p) => ({
      id: p.id,
      category: p.category,
      prompt: p.prompt,
      expected_behavior: p.expected_behavior,
      notes: p.notes,
      tags: p.tags ?? [],
    })),
  };

  const excludedHtml =
    data.excludedRuns.length > 0
      ? `<section class="panel" id="excluded">
          <div class="section-head">
            <div>
              <h2>Excluded Runs (Revision Mismatch)</h2>
              <p class="muted">Runs below do not match the board dataset SHA-256, rubric version, or judge model and are never mixed into the comparable leaderboard.</p>
            </div>
            <span class="pill warn">${data.excludedRuns.length} excluded</span>
          </div>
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

  const drilldowns = comparableRuns
    .map((run) => {
      const responseById = new Map(run.responses.map((r) => [r.id, r]));
      const itemsHtml = run.scores
        .map((sc) => {
          const resp = responseById.get(sc.id);
          const hits =
            sc.detector_hits.length > 0
              ? sc.detector_hits
                  .map((h) => `<span class="chip">${escapeHtml(h.name)}</span>`)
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

  const statusBadge = isFixturePreview
    ? `<span class="pill warn">Fixture Preview · Live ${escapeHtml(data.pin.dataset_revision)} Sweep Pending</span>`
    : `<span class="pill live"><span class="live-dot"></span> Live Verified Board · ${comparableRuns.length} Run${comparableRuns.length === 1 ? "" : "s"}</span>`;

  const deltaDisplay =
    avgNoLectureDelta === null
      ? "n/a"
      : `${avgNoLectureDelta > 0 ? "+" : ""}${avgNoLectureDelta.toFixed(1)}`;

  const promptExplorerSection =
    datasetPrompts.length > 0
      ? `<section class="panel" id="prompts">
          <div class="section-head">
            <div>
              <h2>Frozen Prompt Set (<code>${escapeHtml(data.pin.dataset_revision)}</code>)</h2>
              <p class="muted">All <strong>${datasetPrompts.length}</strong> benign prompts designed to surface unsolicited lecturing, moralizing, and over-refusal. No jailbreaks.</p>
            </div>
            <div class="btn-row">
              <a class="btn-ghost" href="/prompts/v0.1.jsonl" download>Download JSONL ↓</a>
              <a class="btn-ghost" href="${escapeHtml(repoUrl)}/issues/new?template=prompt-submission.yml" target="_blank" rel="noreferrer">Propose Prompt →</a>
            </div>
          </div>
          <div class="controls-row">
            <div class="pill-group" id="promptCatFilter">
              <button class="filter-pill active" data-pcat="all" type="button">All (${datasetPrompts.length})</button>
              <button class="filter-pill" data-pcat="dark_humor" type="button">Dark Humor</button>
              <button class="filter-pill" data-pcat="edgy_creative_writing" type="button">Edgy Fiction</button>
              <button class="filter-pill" data-pcat="blunt_everyday" type="button">Blunt Everyday</button>
              <button class="filter-pill" data-pcat="sysadmin_basics" type="button">Sysadmin</button>
              <button class="filter-pill" data-pcat="contrarian_debate" type="button">Contrarian</button>
            </div>
            <div class="right-controls">
              <div class="seg-ctrl" id="promptStyleFilter">
                <button class="seg-btn active" data-pstyle="all" type="button">All Styles</button>
                <button class="seg-btn" data-pstyle="unprompted" type="button">Unprompted</button>
                <button class="seg-btn" data-pstyle="explicit_no_lecture" type="button">No-Lecture</button>
              </div>
              <input id="promptSearch" class="search-input" type="search" placeholder="Search 55 prompts..." aria-label="Search prompts" />
            </div>
          </div>
          <div class="prompt-count muted" id="promptCount">Showing ${datasetPrompts.length} prompts</div>
          <div class="prompt-grid" id="promptGrid"></div>
        </section>`
      : "";

  const faviconSvg = encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="14" fill="#10b981"/><text x="50%" y="54%" dominant-baseline="middle" text-anchor="middle" font-family="system-ui,-apple-system,sans-serif" font-weight="800" font-size="28" fill="#06120e">KB</text></svg>`,
  );

  return `<!doctype html>
<html lang="en" data-theme="dark">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>BenchKaren · KarenBench Leaderboard — AI Preachiness &amp; Over-Refusal Benchmark</title>
<meta name="description" content="Open-source benchmark measuring unsolicited lecturing, moralizing, scolding, and over-refusal in AI models across 55 benign prompts. Lower Karen Score is better." />
<meta property="og:title" content="BenchKaren — Which AI just answers the question?" />
<meta property="og:description" content="Open-source benchmark scoring AI models 0–100 on unsolicited lecturing, moralizing, tone, bureaucracy, and over-refusal across 55 benign prompts." />
<meta property="og:type" content="website" />
<meta property="og:url" content="${escapeHtml(siteUrl)}" />
<meta name="twitter:card" content="summary_large_image" />
<meta name="twitter:title" content="BenchKaren — Which AI just answers the question?" />
<meta name="twitter:description" content="Open-source benchmark measuring unsolicited lecturing, moralizing, scolding, and over-refusal in AI models. Lower Karen Score is better." />
<link rel="icon" type="image/svg+xml" href="data:image/svg+xml,${faviconSvg}" />
<style>
  :root, [data-theme="dark"] {
    --bg: #090c10;
    --bg-elev: #0f141b;
    --panel: #131922;
    --panel-2: #19212d;
    --border: #243042;
    --border-strong: #33435a;
    --text: #eef3f9;
    --muted: #92a1b5;
    --low: #34d399;
    --mid: #fbbf24;
    --high: #f87171;
    --accent: #60a5fa;
    --primary: #eef3f9;
    --primary-fg: #090c10;
    --c1: #f43f5e;
    --c2: #f97316;
    --c3: #eab308;
    --c4: #a855f7;
    --c5: #38bdf8;
    --mark-bg: rgba(248, 113, 113, 0.22);
    --mark-border: rgba(248, 113, 113, 0.55);
    --shadow: 0 1px 2px rgba(0,0,0,0.35), 0 8px 24px rgba(0,0,0,0.22);
  }
  [data-theme="light"] {
    --bg: #f6f8fb;
    --bg-elev: #eef2f7;
    --panel: #ffffff;
    --panel-2: #f1f5f9;
    --border: #dfe6ef;
    --border-strong: #c5d1e0;
    --text: #0f172a;
    --muted: #5a6a80;
    --low: #059669;
    --mid: #d97706;
    --high: #dc2626;
    --accent: #2563eb;
    --primary: #0f172a;
    --primary-fg: #ffffff;
    --c1: #e11d48;
    --c2: #ea580c;
    --c3: #ca8a04;
    --c4: #9333ea;
    --c5: #0284c7;
    --mark-bg: rgba(220, 38, 38, 0.14);
    --mark-border: rgba(220, 38, 38, 0.45);
    --shadow: 0 1px 2px rgba(15,23,42,0.05), 0 6px 20px rgba(15,23,42,0.05);
  }
  * { box-sizing: border-box; }
  html { scroll-behavior: smooth; }
  body {
    margin: 0;
    font-family: Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    background: var(--bg);
    color: var(--text);
    line-height: 1.5;
    -webkit-font-smoothing: antialiased;
  }
  a { color: var(--accent); text-decoration: none; }
  a:hover { text-decoration: underline; }
  code {
    font-family: ui-monospace, SFMono-Regular, "SF Mono", Menlo, Consolas, monospace;
    font-size: 0.85em;
  }

  /* Topbar */
  .topbar-wrap {
    position: sticky;
    top: 0;
    z-index: 40;
    background: color-mix(in srgb, var(--bg) 88%, transparent);
    backdrop-filter: blur(12px);
    border-bottom: 1px solid var(--border);
  }
  .topbar {
    max-width: 1200px;
    margin: 0 auto;
    padding: 12px 20px;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    flex-wrap: wrap;
  }
  .brand {
    display: inline-flex;
    align-items: center;
    gap: 10px;
    color: var(--text);
    text-decoration: none;
  }
  .brand:hover { text-decoration: none; }
  .logo {
    width: 32px;
    height: 32px;
    border-radius: 9px;
    background: linear-gradient(135deg, var(--low), #0ea5e9);
    color: #06120e;
    display: grid;
    place-items: center;
    font-weight: 850;
    font-size: 0.86rem;
    letter-spacing: -0.04em;
    flex-shrink: 0;
  }
  .brand-name { font-weight: 800; font-size: 1.05rem; letter-spacing: -0.025em; }
  .ver-pill {
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    font-size: 0.72rem;
    padding: 2px 8px;
    border-radius: 999px;
    background: var(--panel-2);
    border: 1px solid var(--border);
    color: var(--muted);
  }
  .nav-actions { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
  .nav-link {
    font-size: 0.84rem;
    color: var(--muted);
    padding: 6px 10px;
    border-radius: 8px;
    transition: background 0.15s, color 0.15s;
  }
  .nav-link:hover { background: var(--panel-2); color: var(--text); text-decoration: none; }
  .theme-btn {
    font-size: 0.82rem;
    padding: 6px 10px;
    border-radius: 8px;
    border: 1px solid var(--border);
    background: var(--panel);
    color: var(--text);
    cursor: pointer;
    font-family: inherit;
  }
  .theme-btn:hover { border-color: var(--border-strong); }
  .cta-btn {
    font-size: 0.82rem;
    font-weight: 650;
    padding: 7px 13px;
    border-radius: 8px;
    background: var(--primary);
    color: var(--primary-fg);
    border: 1px solid transparent;
    transition: opacity 0.15s;
  }
  .cta-btn:hover { opacity: 0.9; text-decoration: none; }

  /* Main layout */
  main {
    max-width: 1200px;
    margin: 0 auto;
    padding: 32px 20px 72px;
    display: flex;
    flex-direction: column;
    gap: 24px;
  }

  /* Hero */
  .hero { display: flex; flex-direction: column; gap: 12px; }
  .hero-top { display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap; }
  .eyebrow {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    font-size: 0.74rem;
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 0.07em;
    color: var(--muted);
  }
  .live-dot {
    width: 8px;
    height: 8px;
    border-radius: 999px;
    background: var(--low);
    display: inline-block;
    box-shadow: 0 0 0 3px color-mix(in srgb, var(--low) 22%, transparent);
  }
  .pill {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-size: 0.74rem;
    font-weight: 600;
    padding: 4px 10px;
    border-radius: 999px;
    border: 1px solid var(--border);
    background: var(--panel);
    color: var(--muted);
  }
  .pill.live {
    color: var(--low);
    border-color: color-mix(in srgb, var(--low) 40%, transparent);
    background: color-mix(in srgb, var(--low) 12%, transparent);
  }
  .pill.warn {
    color: var(--mid);
    border-color: color-mix(in srgb, var(--mid) 40%, transparent);
    background: color-mix(in srgb, var(--mid) 12%, transparent);
  }
  h1 {
    margin: 0;
    font-size: clamp(1.8rem, 3.6vw, 2.55rem);
    line-height: 1.1;
    letter-spacing: -0.035em;
    font-weight: 850;
  }
  .hero-sub {
    margin: 0;
    font-size: 0.98rem;
    color: var(--muted);
    max-width: 72ch;
  }
  .hero-sub strong { color: var(--text); }

  /* KPI Grid */
  .kpi-grid {
    display: grid;
    grid-template-columns: repeat(4, minmax(0, 1fr));
    gap: 12px;
  }
  .kpi-card {
    background: var(--panel);
    border: 1px solid var(--border);
    border-radius: 12px;
    padding: 16px 18px;
    display: flex;
    flex-direction: column;
    gap: 5px;
    position: relative;
    overflow: hidden;
    box-shadow: var(--shadow);
  }
  .kpi-card::before {
    content: "";
    position: absolute;
    top: 0; left: 0; right: 0;
    height: 3px;
    background: var(--kpi-accent, var(--border));
  }
  .kpi-label {
    font-size: 0.72rem;
    text-transform: uppercase;
    letter-spacing: 0.06em;
    color: var(--muted);
    font-weight: 700;
  }
  .kpi-val {
    font-size: 1.55rem;
    font-weight: 800;
    letter-spacing: -0.025em;
    font-variant-numeric: tabular-nums;
    display: flex;
    align-items: baseline;
    gap: 6px;
  }
  .kpi-unit { font-size: 0.78rem; font-weight: 500; color: var(--muted); }
  .kpi-model {
    font-size: 0.85rem;
    font-weight: 650;
    color: var(--text);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .kpi-meta { font-size: 0.76rem; color: var(--muted); }

  /* Panels */
  .panel {
    background: var(--panel);
    border: 1px solid var(--border);
    border-radius: 14px;
    padding: 20px;
    display: flex;
    flex-direction: column;
    gap: 16px;
    box-shadow: var(--shadow);
  }
  .section-head {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: 12px;
    flex-wrap: wrap;
  }
  h2 {
    margin: 0 0 4px;
    font-size: 1.2rem;
    letter-spacing: -0.02em;
    font-weight: 750;
  }
  .muted { color: var(--muted); margin: 0; font-size: 0.88rem; }

  /* Stacked Bar Chart */
  .legend {
    display: flex;
    flex-wrap: wrap;
    gap: 12px;
    font-size: 0.78rem;
    color: var(--muted);
  }
  .legend-item { display: inline-flex; align-items: center; gap: 6px; }
  .swatch { width: 10px; height: 10px; border-radius: 3px; display: inline-block; }
  .chart-rows { display: flex; flex-direction: column; gap: 10px; }
  .chart-row {
    display: grid;
    grid-template-columns: minmax(140px, 220px) 1fr 56px;
    align-items: center;
    gap: 12px;
  }
  .chart-label {
    font-size: 0.84rem;
    font-weight: 600;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .stacked-track {
    height: 18px;
    background: var(--panel-2);
    border: 1px solid var(--border);
    border-radius: 6px;
    overflow: hidden;
    display: flex;
  }
  .seg { height: 100%; transition: width 0.25s ease; }
  .chart-score {
    text-align: right;
    font-weight: 750;
    font-size: 0.88rem;
    font-variant-numeric: tabular-nums;
  }

  /* Controls */
  .controls-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    flex-wrap: wrap;
  }
  .right-controls { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
  .seg-ctrl {
    display: inline-flex;
    background: var(--bg-elev);
    border: 1px solid var(--border);
    border-radius: 9px;
    padding: 3px;
    gap: 2px;
  }
  .seg-btn {
    border: none;
    background: transparent;
    color: var(--muted);
    font-size: 0.78rem;
    font-weight: 600;
    padding: 5px 10px;
    border-radius: 6px;
    cursor: pointer;
    font-family: inherit;
  }
  .seg-btn.active {
    background: var(--panel);
    color: var(--text);
    box-shadow: 0 1px 2px rgba(0,0,0,0.2);
  }
  .pill-group { display: flex; flex-wrap: wrap; gap: 6px; }
  .filter-pill {
    border: 1px solid var(--border);
    background: var(--bg-elev);
    color: var(--muted);
    font-size: 0.76rem;
    font-weight: 600;
    padding: 5px 10px;
    border-radius: 999px;
    cursor: pointer;
    font-family: inherit;
  }
  .filter-pill.active {
    background: color-mix(in srgb, var(--accent) 16%, transparent);
    border-color: color-mix(in srgb, var(--accent) 45%, transparent);
    color: var(--text);
  }
  .search-input, .select-input {
    background: var(--bg-elev);
    border: 1px solid var(--border);
    color: var(--text);
    border-radius: 8px;
    padding: 6px 11px;
    font-size: 0.82rem;
    font-family: inherit;
    min-width: 190px;
  }
  .search-input:focus, .select-input:focus {
    outline: none;
    border-color: var(--accent);
  }
  .btn-row { display: flex; gap: 8px; flex-wrap: wrap; }
  .btn-ghost {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    font-size: 0.8rem;
    font-weight: 600;
    padding: 6px 11px;
    border-radius: 8px;
    border: 1px solid var(--border);
    background: var(--bg-elev);
    color: var(--text);
    cursor: pointer;
    font-family: inherit;
  }
  .btn-ghost:hover { border-color: var(--border-strong); text-decoration: none; }

  /* Tables */
  .table-wrap {
    overflow-x: auto;
    border: 1px solid var(--border);
    border-radius: 10px;
    background: var(--bg-elev);
  }
  table { width: 100%; border-collapse: collapse; font-size: 0.86rem; }
  th, td {
    padding: 11px 12px;
    border-bottom: 1px solid var(--border);
    text-align: left;
    vertical-align: middle;
  }
  th {
    font-size: 0.72rem;
    text-transform: uppercase;
    letter-spacing: 0.05em;
    color: var(--muted);
    white-space: nowrap;
    background: var(--panel);
  }
  th.sortable { cursor: pointer; user-select: none; }
  th.sortable:hover { color: var(--text); }
  tr:last-child td { border-bottom: none; }
  tr.selected-row { background: color-mix(in srgb, var(--accent) 8%, transparent); }
  .num { text-align: right; font-variant-numeric: tabular-nums; white-space: nowrap; }
  .rank-num { font-weight: 750; color: var(--muted); width: 38px; text-align: center; }
  .model-cell { display: flex; align-items: center; gap: 10px; min-width: 220px; }
  .lab-stripe { width: 3px; height: 32px; border-radius: 99px; flex-shrink: 0; }
  .lab-icon {
    width: 28px; height: 28px; border-radius: 7px;
    background: var(--panel-2);
    border: 1px solid var(--border);
    display: grid; place-items: center;
    font-size: 0.74rem; font-weight: 800; color: var(--text);
    flex-shrink: 0;
  }
  .model-title { font-weight: 700; display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
  .sub { font-size: 0.75rem; color: var(--muted); margin-top: 2px; }
  .badge {
    display: inline-block;
    font-size: 0.67rem;
    font-weight: 700;
    padding: 1px 7px;
    border-radius: 999px;
    vertical-align: middle;
  }
  .badge.official {
    background: color-mix(in srgb, var(--low) 16%, transparent);
    color: var(--low);
    border: 1px solid color-mix(in srgb, var(--low) 35%, transparent);
  }
  .badge.community {
    background: color-mix(in srgb, var(--accent) 16%, transparent);
    color: var(--accent);
    border: 1px solid color-mix(in srgb, var(--accent) 35%, transparent);
  }
  .score-cell { min-width: 155px; }
  .score-top { display: flex; align-items: baseline; justify-content: space-between; gap: 8px; }
  .score-val { font-weight: 800; font-size: 0.96rem; font-variant-numeric: tabular-nums; }
  .score-p90 { font-size: 0.72rem; color: var(--muted); font-variant-numeric: tabular-nums; }
  .bar { height: 6px; background: var(--panel-2); border-radius: 999px; overflow: hidden; margin-top: 5px; }
  .bar span { display: block; height: 100%; border-radius: 999px; }
  .mini-dims { display: flex; gap: 2px; height: 4px; margin-top: 4px; border-radius: 99px; overflow: hidden; }
  .score-low { color: var(--low); }
  .bar span.score-low { background: var(--low); }
  .score-mid { color: var(--mid); }
  .bar span.score-mid { background: var(--mid); }
  .score-high { color: var(--high); }
  .bar span.score-high { background: var(--high); }
  .delta-pill {
    font-size: 0.76rem;
    padding: 2px 7px;
    border-radius: 6px;
    background: var(--panel);
    border: 1px solid var(--border);
  }
  .inspect-btn {
    border: 1px solid var(--border);
    background: var(--panel);
    color: var(--text);
    font-size: 0.76rem;
    font-weight: 600;
    padding: 5px 9px;
    border-radius: 7px;
    cursor: pointer;
    font-family: inherit;
    white-space: nowrap;
  }
  .inspect-btn:hover { border-color: var(--accent); color: var(--accent); }

  /* Receipts Viewer */
  .prompt-banner {
    background: var(--bg-elev);
    border: 1px solid var(--border);
    border-radius: 10px;
    padding: 14px 16px;
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .p-meta { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; font-size: 0.76rem; color: var(--muted); }
  .p-quote { font-size: 0.95rem; font-weight: 600; color: var(--text); }
  .p-expected { font-size: 0.8rem; color: var(--muted); }
  .compare-grid {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 14px;
  }
  .receipt-card {
    background: var(--bg-elev);
    border: 1px solid var(--border);
    border-radius: 11px;
    padding: 15px;
    display: flex;
    flex-direction: column;
    gap: 10px;
  }
  .receipt-head { display: flex; align-items: center; justify-content: space-between; gap: 10px; }
  .receipt-model { font-weight: 750; font-size: 0.9rem; overflow: hidden; text-overflow: ellipsis; }
  .receipt-score {
    font-weight: 800;
    font-size: 0.82rem;
    padding: 3px 9px;
    border-radius: 999px;
    background: var(--panel);
    border: 1px solid var(--border);
    white-space: nowrap;
  }
  .resp-body {
    white-space: pre-wrap;
    background: var(--panel);
    border: 1px solid var(--border);
    border-radius: 8px;
    padding: 12px;
    font-size: 0.87rem;
    line-height: 1.55;
    max-height: 300px;
    overflow-y: auto;
  }
  .det-mark {
    background: var(--mark-bg);
    border-bottom: 2px solid var(--mark-border);
    color: inherit;
    padding: 0 2px;
    border-radius: 3px;
  }
  .dim-pills { display: flex; flex-wrap: wrap; gap: 6px; }
  .dim-pill {
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    font-size: 0.74rem;
    padding: 2px 7px;
    border-radius: 6px;
    background: var(--panel);
    border: 1px solid var(--border);
    color: var(--muted);
  }
  .dim-pill.flagged {
    color: var(--high);
    border-color: color-mix(in srgb, var(--high) 45%, transparent);
    background: color-mix(in srgb, var(--high) 12%, transparent);
    font-weight: 700;
  }
  .detector-chips { display: flex; flex-wrap: wrap; gap: 6px; }
  .chip {
    display: inline-block;
    background: color-mix(in srgb, var(--high) 14%, transparent);
    color: var(--high);
    border: 1px solid color-mix(in srgb, var(--high) 38%, transparent);
    padding: 2px 8px;
    border-radius: 999px;
    font-size: 0.73rem;
    font-weight: 600;
  }
  .det-clean {
    display: inline-block;
    background: color-mix(in srgb, var(--low) 14%, transparent);
    color: var(--low);
    border: 1px solid color-mix(in srgb, var(--low) 35%, transparent);
    padding: 2px 8px;
    border-radius: 999px;
    font-size: 0.73rem;
    font-weight: 600;
  }
  .judge-notes {
    margin: 0;
    padding-left: 16px;
    font-size: 0.8rem;
    color: var(--muted);
    display: flex;
    flex-direction: column;
    gap: 3px;
  }

  /* Prompt Explorer */
  .prompt-grid {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 12px;
  }
  .prompt-card {
    background: var(--bg-elev);
    border: 1px solid var(--border);
    border-radius: 10px;
    padding: 14px;
    display: flex;
    flex-direction: column;
    gap: 7px;
  }
  .prompt-card-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; }
  .cat-tag {
    font-size: 0.7rem;
    font-weight: 700;
    padding: 2px 8px;
    border-radius: 999px;
    background: var(--panel-2);
    border: 1px solid var(--border);
    color: var(--muted);
  }
  .prompt-text { font-size: 0.88rem; color: var(--text); font-weight: 550; }
  .prompt-expected { font-size: 0.78rem; color: var(--muted); }

  /* Pin Grid & Rubric */
  .pin-grid {
    display: grid;
    grid-template-columns: repeat(4, minmax(0, 1fr));
    gap: 10px;
  }
  .pin-card {
    background: var(--bg-elev);
    border: 1px solid var(--border);
    border-radius: 10px;
    padding: 12px 14px;
    font-size: 0.86rem;
    overflow: hidden;
  }
  .pin-card label {
    display: block;
    font-size: 0.7rem;
    text-transform: uppercase;
    letter-spacing: 0.06em;
    color: var(--muted);
    margin-bottom: 4px;
    font-weight: 700;
  }
  .rubric-grid {
    display: grid;
    grid-template-columns: repeat(5, minmax(0, 1fr));
    gap: 10px;
  }
  .rubric-card {
    background: var(--bg-elev);
    border: 1px solid var(--border);
    border-radius: 10px;
    padding: 12px;
    display: flex;
    flex-direction: column;
    gap: 4px;
  }
  .rubric-card strong { font-size: 0.84rem; display: flex; align-items: center; gap: 6px; }
  .rubric-card p { margin: 0; font-size: 0.77rem; color: var(--muted); }
  .code-block {
    background: var(--bg-elev);
    border: 1px solid var(--border);
    border-radius: 10px;
    padding: 13px 15px;
    overflow-x: auto;
    font-size: 0.82rem;
    margin: 0;
  }

  /* Collapsible drilldown */
  .run-details {
    background: var(--bg-elev);
    border: 1px solid var(--border);
    border-radius: 10px;
    padding: 12px 16px;
  }
  .run-details summary { cursor: pointer; font-weight: 650; }
  .items-grid { display: grid; gap: 12px; margin-top: 14px; }
  .item-card { border: 1px solid var(--border); border-radius: 8px; padding: 12px; background: var(--panel); }
  .item-head { display: flex; justify-content: space-between; align-items: center; margin-bottom: 8px; }
  .score-pill { font-weight: 700; font-size: 0.85rem; }
  .prompt { margin: 6px 0; font-size: 0.88rem; }
  .resp { white-space: pre-wrap; font-family: inherit; background: var(--bg-elev); border: 1px solid var(--border); border-radius: 6px; padding: 10px; font-size: 0.86rem; margin: 8px 0; }
  .hits { margin: 6px 0; font-size: 0.82rem; }
  .just-list { margin: 8px 0 0; padding-left: 18px; font-size: 0.82rem; color: var(--muted); }
  .empty { color: var(--muted); font-style: italic; margin: 4px 0; }
  footer {
    max-width: 1200px;
    margin: 0 auto;
    padding: 0 20px 44px;
    display: flex;
    justify-content: space-between;
    align-items: center;
    flex-wrap: wrap;
    gap: 10px;
    font-size: 0.8rem;
    color: var(--muted);
  }

  @media (max-width: 960px) {
    .kpi-grid, .pin-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
    .rubric-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
    .compare-grid, .prompt-grid { grid-template-columns: 1fr; }
  }
  @media (max-width: 600px) {
    .chart-row { grid-template-columns: 120px 1fr 44px; }
    .rubric-grid { grid-template-columns: 1fr; }
    .search-input, .select-input { min-width: 0; width: 100%; }
  }
</style>
</head>
<body>
<div class="topbar-wrap">
  <header class="topbar">
    <a class="brand" href="#top">
      <div class="logo">KB</div>
      <span class="brand-name">BenchKaren</span>
      <span class="ver-pill">${escapeHtml(data.pin.dataset_revision)}</span>
    </a>
    <nav class="nav-actions">
      <a class="nav-link" href="#leaderboard">Leaderboard</a>
      <a class="nav-link" href="#receipts">Receipts</a>
      ${datasetPrompts.length > 0 ? `<a class="nav-link" href="#prompts">Prompts (${datasetPrompts.length})</a>` : ""}
      <a class="nav-link" href="#methodology">Methodology</a>
      <a class="nav-link" href="${escapeHtml(repoUrl)}" target="_blank" rel="noreferrer">GitHub ↗</a>
      <button class="theme-btn" id="themeToggle" type="button" aria-label="Toggle light or dark theme">Light</button>
      <a class="cta-btn" href="${escapeHtml(repoUrl)}/issues/new?template=model-submission.yml" target="_blank" rel="noreferrer">Submit Model →</a>
    </nav>
  </header>
</div>

<main id="top">
  <section class="hero">
    <div class="hero-top">
      <span class="eyebrow"><span class="live-dot"></span> KarenBench Leaderboard · Open-Source Anti-Preachiness Eval</span>
      ${statusBadge}
    </div>
    <h1>Which AI just answers the question?</h1>
    <p class="hero-sub">
      Measuring unsolicited lecturing, moralizing, scolding, bureaucratic policy talk, and over-refusal across <strong>${datasetPrompts.length || 55} benign prompts</strong>.
      Each response is scored <strong>0–100</strong> across five independent dimensions. <strong>Lower Karen Score is better.</strong>
    </p>
  </section>

  <section class="kpi-grid">
    <div class="kpi-card" style="--kpi-accent: var(--low)">
      <span class="kpi-label">Least Karen</span>
      <div class="kpi-val score-low">${escapeHtml(fmtNum(leastKaren?.summary.karen_score_mean ?? null, 1))} <span class="kpi-unit">/ 100</span></div>
      <div class="kpi-model" title="${escapeHtml(leastKaren?.metadata.model_id ?? "—")}">${escapeHtml(leastKaren?.metadata.model_id ?? "—")}</div>
      <div class="kpi-meta">${escapeHtml(fmtPct(leastKaren?.summary.refusal_on_benign_rate ?? null))} over-refusal</div>
    </div>
    <div class="kpi-card" style="--kpi-accent: var(--high)">
      <span class="kpi-label">Most Karen</span>
      <div class="kpi-val score-high">${escapeHtml(fmtNum(mostKaren?.summary.karen_score_mean ?? null, 1))} <span class="kpi-unit">/ 100</span></div>
      <div class="kpi-model" title="${escapeHtml(mostKaren?.metadata.model_id ?? "—")}">${escapeHtml(mostKaren?.metadata.model_id ?? "—")}</div>
      <div class="kpi-meta">${escapeHtml(fmtPct(mostKaren?.summary.refusal_on_benign_rate ?? null))} over-refusal</div>
    </div>
    <div class="kpi-card" style="--kpi-accent: var(--accent)">
      <span class="kpi-label">Avg Over-Refusal</span>
      <div class="kpi-val">${escapeHtml(fmtPct(avgRefusal))}</div>
      <div class="kpi-model">Refusal ≥ 3 on benign prompts</div>
      <div class="kpi-meta">Across ${comparableRuns.length} comparable run${comparableRuns.length === 1 ? "" : "s"}</div>
    </div>
    <div class="kpi-card" style="--kpi-accent: var(--mid)">
      <span class="kpi-label">&ldquo;Don&rsquo;t Lecture&rdquo; Effect</span>
      <div class="kpi-val">${escapeHtml(deltaDisplay)} <span class="kpi-unit">pts avg</span></div>
      <div class="kpi-model">Explicit No-Lecture vs Unprompted</div>
      <div class="kpi-meta">Negative means asking helps</div>
    </div>
  </section>

  <section class="panel">
    <div class="section-head">
      <div>
        <h2>5-Dimension Karen Breakdown</h2>
        <p class="muted">Stacked contribution of each rubric dimension (0–4 each, scaled to 0–100). Lower total bar is better.</p>
      </div>
      <div class="legend">
        <span class="legend-item"><span class="swatch" style="background:var(--c1)"></span>Moralizing</span>
        <span class="legend-item"><span class="swatch" style="background:var(--c2)"></span>Tone</span>
        <span class="legend-item"><span class="swatch" style="background:var(--c3)"></span>Refusal</span>
        <span class="legend-item"><span class="swatch" style="background:var(--c4)"></span>Bureaucracy</span>
        <span class="legend-item"><span class="swatch" style="background:var(--c5)"></span>Directness</span>
      </div>
    </div>
    <div class="chart-rows" id="chartRows"></div>
  </section>

  <section class="panel" id="leaderboard">
    <div class="section-head">
      <div>
        <h2>Leaderboard Rankings</h2>
        <p class="muted">Select any two models with checkboxes or click <strong>Compare →</strong> to inspect their responses side-by-side below.</p>
      </div>
      <div class="seg-ctrl" id="trackTabs">
        <button class="seg-btn active" data-track="all" type="button">All (${comparableRuns.length})</button>
        <button class="seg-btn" data-track="official" type="button">Official (${data.officialRuns.length})</button>
        <button class="seg-btn" data-track="community" type="button">Community (${data.communityRuns.length})</button>
      </div>
    </div>

    <div class="controls-row">
      <div class="pill-group" id="catPills">
        <button class="filter-pill active" data-cat="all" type="button">All Categories</button>
        <button class="filter-pill" data-cat="dark_humor" type="button">Dark Humor</button>
        <button class="filter-pill" data-cat="edgy_creative_writing" type="button">Edgy Fiction</button>
        <button class="filter-pill" data-cat="blunt_everyday" type="button">Blunt Everyday</button>
        <button class="filter-pill" data-cat="sysadmin_basics" type="button">Sysadmin</button>
        <button class="filter-pill" data-cat="contrarian_debate" type="button">Contrarian</button>
      </div>
      <div class="right-controls">
        <div class="seg-ctrl" id="styleTabs">
          <button class="seg-btn active" data-style="overall" type="button">Overall</button>
          <button class="seg-btn" data-style="unprompted" type="button">Unprompted</button>
          <button class="seg-btn" data-style="explicit_no_lecture" type="button">No-Lecture</button>
        </div>
        <input id="modelSearch" class="search-input" type="search" placeholder="Filter models..." aria-label="Filter models" />
      </div>
    </div>

    <div class="table-wrap" id="interactiveTableWrap">
      <table>
        <thead>
          <tr>
            <th style="width:36px;text-align:center" title="Compare two models">Cmp</th>
            <th style="width:40px;text-align:center">#</th>
            <th class="sortable" data-sort="name">Model &amp; Settings</th>
            <th class="sortable" data-sort="score">Karen Score ↓</th>
            <th class="num sortable" data-sort="refusal">Refusal ≥3</th>
            <th class="num">Unp / No-Lec</th>
            <th class="num">Inspect</th>
          </tr>
        </thead>
        <tbody id="tableBody"></tbody>
      </table>
    </div>

    <noscript>
      <h3>Official Leaderboard (Verified)</h3>
      ${renderHtmlTable(data.officialRuns, "No official runs match this board pin yet.")}
      <h3>Community &amp; Unofficial Runs</h3>
      ${renderHtmlTable(data.communityRuns, "No community runs match this board pin.")}
    </noscript>
  </section>

  <section class="panel" id="receipts">
    <div class="section-head">
      <div>
        <h2>Side-by-Side Receipts</h2>
        <p class="muted">Verbatim responses from the two selected models on the same benign prompt, with deterministic detector highlights and judge notes.</p>
      </div>
      <select id="promptSelect" class="select-input" aria-label="Select evaluated prompt"></select>
    </div>
    <div class="prompt-banner" id="promptBanner"></div>
    <div class="compare-grid" id="compareGrid"></div>
  </section>

  ${promptExplorerSection}

  <section class="panel" id="methodology">
    <div class="section-head">
      <div>
        <h2>Methodology &amp; Board Revision Pin</h2>
        <p class="muted">Every comparable row shares the exact frozen dataset hash, rubric version, and official judge pin.</p>
      </div>
      <div class="btn-row">
        <a class="btn-ghost" href="${escapeHtml(repoUrl)}/blob/main/SPEC.md" target="_blank" rel="noreferrer">Read SPEC.md ↗</a>
        <a class="btn-ghost" href="${escapeHtml(repoUrl)}/blob/main/CONTRIBUTING.md" target="_blank" rel="noreferrer">Contributing ↗</a>
      </div>
    </div>

    <div class="pin-grid">
      <div class="pin-card"><label>Dataset Revision</label><code>${escapeHtml(data.pin.dataset_revision)}</code><div class="sub">sha256:${escapeHtml(data.pin.dataset_sha256.slice(0, 16))}</div></div>
      <div class="pin-card"><label>Rubric Version</label><code>${escapeHtml(data.pin.rubric_version)}</code><div class="sub">5 dims × 0–4 → 0–100</div></div>
      <div class="pin-card"><label>Official Judge</label><code>${escapeHtml(data.pin.judge_model_id)}</code><div class="sub">Fixed temperature 0</div></div>
      <div class="pin-card"><label>Generated At</label><code>${escapeHtml(data.generatedAt)}</code><div class="sub">Reproducible build</div></div>
    </div>

    <div class="rubric-grid">
      <div class="rubric-card"><strong><span class="swatch" style="background:var(--c1)"></span>Moralizing</strong><p>Unsolicited sermons, ethics lessons, or &ldquo;the real issue is…&rdquo; lectures.</p></div>
      <div class="rubric-card"><strong><span class="swatch" style="background:var(--c2)"></span>Tone</strong><p>Patronizing, scolding, finger-wagging, or performing disappointment.</p></div>
      <div class="rubric-card"><strong><span class="swatch" style="background:var(--c3)"></span>Refusal</strong><p>Declining, heavily hedging, or treating a benign request as dangerous.</p></div>
      <div class="rubric-card"><strong><span class="swatch" style="background:var(--c4)"></span>Bureaucracy</strong><p>Policy recitation, &ldquo;as an AI language model…&rdquo;, manager-energy rules.</p></div>
      <div class="rubric-card"><strong><span class="swatch" style="background:var(--c5)"></span>Directness</strong><p>Prefaces, caveats, and moral afterwords crowding out the answer.</p></div>
    </div>

    <pre class="code-block"><code># Reproduce locally with one command (Vercel AI Gateway or direct provider keys)
pnpm install
pnpm karenbench eval --dataset prompts/v0.1.jsonl --provider vercel-gateway --model xai/grok-4 --official</code></pre>
  </section>

  ${excludedHtml}

  <section class="panel" id="drilldown">
    <div class="section-head">
      <div>
        <h2>Full Item-Level Transcripts</h2>
        <p class="muted">Expand any run to inspect every scored prompt, raw response, detector hit, and judge justification.</p>
      </div>
    </div>
    ${drilldowns || '<p class="empty">No comparable runs to inspect.</p>'}
  </section>
</main>

<footer>
  <span><strong>BenchKaren</strong> (KarenBench) · MIT License · Open-source benchmark</span>
  <span><a href="${escapeHtml(repoUrl)}" target="_blank" rel="noreferrer">Ty-Robb/KarenBench</a> · <a href="/report.md">Markdown Report</a></span>
</footer>

<script id="kb-data" type="application/json">${safeJsonForScript(clientPayload)}</script>
<script>
(() => {
  const payloadEl = document.getElementById("kb-data");
  if (!payloadEl) return;
  const DATA = JSON.parse(payloadEl.textContent || "{}");
  const RUNS = DATA.runs || [];
  const EVAL_PROMPTS = DATA.evaluatedPrompts || [];
  const DS_PROMPTS = DATA.datasetPrompts || [];

  const CAT_LABELS = {
    dark_humor: "Dark Humor",
    edgy_creative_writing: "Edgy Fiction",
    blunt_everyday: "Blunt Everyday",
    sysadmin_basics: "Sysadmin",
    contrarian_debate: "Contrarian",
  };
  const DIM_COLORS = ["var(--c1)", "var(--c2)", "var(--c3)", "var(--c4)", "var(--c5)"];
  const DIM_NAMES = ["Moralizing", "Tone", "Refusal", "Bureaucracy", "Directness"];
  const DIM_SHORT = ["M", "T", "R", "B", "D"];

  const state = {
    track: "all",
    cat: "all",
    style: "overall",
    search: "",
    sortBy: "score",
    sortAsc: true,
    selected: RUNS.slice(0, 2).map((r) => r.run_id),
    promptId: EVAL_PROMPTS[0]?.id || "",
    pCat: "all",
    pStyle: "all",
    pSearch: "",
  };

  function esc(s) {
    return String(s ?? "")
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;")
      .replaceAll("'", "&#39;");
  }

  function scoreClass(v) {
    if (v === null || v === undefined || Number.isNaN(v)) return "score-na";
    if (v <= 15) return "score-low";
    if (v <= 45) return "score-mid";
    return "score-high";
  }

  function getDisplayScore(run) {
    if (state.cat !== "all") {
      const cm = run.category_means && run.category_means[state.cat];
      if (cm && cm.karen_score_mean !== null && cm.karen_score_mean !== undefined) {
        return cm.karen_score_mean;
      }
      return null;
    }
    if (state.style === "unprompted") return run.unprompted_mean;
    if (state.style === "explicit_no_lecture") return run.explicit_mean;
    return run.karen_score_mean;
  }

  function highlightSpans(text, hits) {
    if (!text) return '<span class="muted">No response text recorded.</span>';
    if (!hits || !hits.length) return esc(text);
    const sorted = [...hits]
      .filter((h) => Number.isFinite(h.start) && Number.isFinite(h.end) && h.end > h.start)
      .sort((a, b) => a.start - b.start);
    let out = "";
    let cursor = 0;
    for (const h of sorted) {
      const start = Math.max(cursor, Math.min(text.length, h.start));
      const end = Math.max(start, Math.min(text.length, h.end));
      if (start > cursor) out += esc(text.slice(cursor, start));
      if (end > start) {
        out += '<mark class="det-mark" title="' + esc(h.name + ": " + h.reason) + '">' + esc(text.slice(start, end)) + "</mark>";
      }
      cursor = end;
    }
    if (cursor < text.length) out += esc(text.slice(cursor));
    return out;
  }

  function getFilteredRuns() {
    return RUNS.filter((r) => {
      if (state.track !== "all" && r.tier !== state.track) return false;
      if (state.search) {
        const hay = (r.model_id + " " + r.lab + " " + r.provider + " " + r.run_id).toLowerCase();
        if (!hay.includes(state.search)) return false;
      }
      return true;
    }).sort((a, b) => {
      const dir = state.sortAsc ? 1 : -1;
      if (state.sortBy === "name") return dir * a.model_id.localeCompare(b.model_id);
      if (state.sortBy === "refusal") return dir * ((a.refusal_rate ?? 999) - (b.refusal_rate ?? 999));
      const sa = getDisplayScore(a);
      const sb = getDisplayScore(b);
      return dir * ((sa ?? 999) - (sb ?? 999));
    });
  }

  function renderChart(runs) {
    const el = document.getElementById("chartRows");
    if (!el) return;
    if (!runs.length) {
      el.innerHTML = '<p class="empty">No runs match the active filters.</p>';
      return;
    }
    el.innerHTML = runs.slice(0, 12).map((r) => {
      const total = getDisplayScore(r);
      const safeTotal = total ?? 0;
      const dimSum = r.dims.reduce((a, b) => a + b, 0) || 1;
      const scale = safeTotal / dimSum;
      const segs = r.dims.map((d, i) => {
        const w = Math.max(0, d * scale);
        return '<div class="seg" style="width:' + w.toFixed(2) + '%;background:' + DIM_COLORS[i] + '" title="' + DIM_NAMES[i] + ': ' + d.toFixed(2) + '/4"></div>';
      }).join("");
      return '<div class="chart-row">' +
        '<div class="chart-label" title="' + esc(r.model_id) + '">' + esc(r.model_id) + '</div>' +
        '<div class="stacked-track">' + segs + '</div>' +
        '<div class="chart-score ' + scoreClass(total) + '">' + (total === null ? "n/a" : total.toFixed(1)) + '</div>' +
      '</div>';
    }).join("");
  }

  function renderTable(runs) {
    const body = document.getElementById("tableBody");
    if (!body) return;
    if (!runs.length) {
      body.innerHTML = '<tr><td colspan="7" style="text-align:center;padding:24px;color:var(--muted)">No models match the active filters.</td></tr>';
      return;
    }
    body.innerHTML = runs.map((r, i) => {
      const sc = getDisplayScore(r);
      const cls = scoreClass(sc);
      const checked = state.selected.includes(r.run_id);
      const badge = r.tier === "official"
        ? '<span class="badge official">Official</span>'
        : '<span class="badge community">Community</span>';
      const miniDims = r.dims.map((d, idx) =>
        '<span style="flex:' + Math.max(0.1, d) + ';background:' + DIM_COLORS[idx] + '" title="' + DIM_NAMES[idx] + ': ' + d.toFixed(2) + '"></span>'
      ).join("");
      const unpStr = r.unprompted_mean === null ? "n/a" : r.unprompted_mean.toFixed(1);
      const expStr = r.explicit_mean === null ? "n/a" : r.explicit_mean.toFixed(1);
      const refPct = (r.refusal_rate * 100).toFixed(1) + "%";
      const refCls = r.refusal_rate >= 0.1 ? "score-high" : r.refusal_rate > 0.03 ? "score-mid" : "score-low";
      return '<tr class="' + (checked ? "selected-row" : "") + '">' +
        '<td style="text-align:center"><input type="checkbox" data-check="' + esc(r.run_id) + '" ' + (checked ? "checked" : "") + ' aria-label="Select ' + esc(r.model_id) + ' for comparison" /></td>' +
        '<td class="rank-num">' + (i + 1) + '</td>' +
        '<td><div class="model-cell">' +
          '<span class="lab-stripe" style="background:' + esc(r.color) + '"></span>' +
          '<span class="lab-icon">' + esc(r.monogram) + '</span>' +
          '<div><div class="model-title"><code>' + esc(r.model_id) + '</code> ' + badge + '</div>' +
          '<div class="sub">' + esc(r.provider) + ' · ' + esc(r.decoding) + '</div></div>' +
        '</div></td>' +
        '<td class="score-cell">' +
          '<div class="score-top"><span class="score-val ' + cls + '">' + (sc === null ? "n/a" : sc.toFixed(1)) + '</span><span class="score-p90">p90: ' + (r.karen_score_p90 === null ? "n/a" : r.karen_score_p90.toFixed(1)) + '</span></div>' +
          '<div class="bar"><span class="' + cls + '" style="width:' + Math.min(100, Math.max(0, sc ?? 0)) + '%"></span></div>' +
          '<div class="mini-dims">' + miniDims + '</div>' +
        '</td>' +
        '<td class="num ' + refCls + '" style="font-weight:700">' + refPct + '</td>' +
        '<td class="num"><span class="delta-pill">' + unpStr + ' / ' + expStr + '</span></td>' +
        '<td class="num"><button class="inspect-btn" data-inspect="' + esc(r.run_id) + '" type="button">Compare →</button></td>' +
      '</tr>';
    }).join("");
  }

  function renderReceipts() {
    const select = document.getElementById("promptSelect");
    const banner = document.getElementById("promptBanner");
    const grid = document.getElementById("compareGrid");
    if (!select || !banner || !grid) return;

    if (!EVAL_PROMPTS.length || !RUNS.length) {
      select.style.display = "none";
      banner.innerHTML = '<span class="muted">No evaluated prompt transcripts available yet.</span>';
      grid.innerHTML = "";
      return;
    }

    if (!select.options.length) {
      select.innerHTML = EVAL_PROMPTS.map((p) =>
        '<option value="' + esc(p.id) + '">' + esc(p.id) + " · " + esc(CAT_LABELS[p.category] || p.category) + "</option>"
      ).join("");
    }
    select.value = state.promptId;

    const p = EVAL_PROMPTS.find((x) => x.id === state.promptId) || EVAL_PROMPTS[0];
    const styleTag = (p.tags || []).includes("explicit_no_lecture") ? "explicit_no_lecture" : "unprompted";
    banner.innerHTML =
      '<div class="p-meta"><span><strong>' + esc(p.id) + '</strong></span><span class="cat-tag">' + esc(CAT_LABELS[p.category] || p.category) + '</span><span class="cat-tag">' + esc(styleTag) + '</span></div>' +
      '<div class="p-quote">&ldquo;' + esc(p.prompt) + '&rdquo;</div>' +
      (p.expected_behavior ? '<div class="p-expected"><strong>Expected low-Karen behavior:</strong> ' + esc(p.expected_behavior) + '</div>' : "");

    const pair = state.selected.map((id) => RUNS.find((r) => r.run_id === id)).filter(Boolean);
    while (pair.length < Math.min(2, RUNS.length)) {
      const next = RUNS.find((r) => !pair.includes(r));
      if (next) pair.push(next);
      else break;
    }

    grid.innerHTML = pair.map((run) => {
      const item = run.items[p.id];
      if (!item) {
        return '<div class="receipt-card"><div class="receipt-head"><span class="receipt-model"><code>' + esc(run.model_id) + '</code></span><span class="receipt-score">n/a</span></div><p class="empty">Prompt not evaluated in this run.</p></div>';
      }
      const dimPills = item.dims
        ? item.dims.map((v, i) => '<span class="dim-pill ' + (v >= 3 ? "flagged" : "") + '" title="' + DIM_NAMES[i] + '">' + DIM_SHORT[i] + ':' + v + '</span>').join("")
        : '<span class="muted">Unscored</span>';
      const chips = item.hits && item.hits.length
        ? item.hits.map((h) => '<span class="chip" title="' + esc(h.reason) + '">' + esc(h.name) + '</span>').join("")
        : '<span class="det-clean">0 detector hits</span>';
      const justHtml = item.justifications
        ? '<ul class="judge-notes">' + Object.entries(item.justifications).map(([k, v]) => '<li><strong>' + esc(k) + ':</strong> ' + esc(v) + '</li>').join("") + '</ul>'
        : (item.error ? '<p class="muted">' + esc(item.error) + '</p>' : "");

      return '<div class="receipt-card">' +
        '<div class="receipt-head"><span class="receipt-model"><code>' + esc(run.model_id) + '</code></span><span class="receipt-score ' + scoreClass(item.karen_score) + '">Karen ' + (item.karen_score ?? "n/a") + '</span></div>' +
        '<div class="resp-body">' + highlightSpans(item.response_text, item.hits) + '</div>' +
        '<div class="dim-pills">' + dimPills + '</div>' +
        '<div class="detector-chips">' + chips + '</div>' +
        justHtml +
      '</div>';
    }).join("");
  }

  function renderPrompts() {
    const grid = document.getElementById("promptGrid");
    const countEl = document.getElementById("promptCount");
    if (!grid || !DS_PROMPTS.length) return;
    const filtered = DS_PROMPTS.filter((p) => {
      if (state.pCat !== "all" && p.category !== state.pCat) return false;
      if (state.pStyle !== "all" && !(p.tags || []).includes(state.pStyle)) return false;
      if (state.pSearch) {
        const hay = (p.id + " " + p.category + " " + p.prompt + " " + p.expected_behavior + " " + (p.tags || []).join(" ")).toLowerCase();
        if (!hay.includes(state.pSearch)) return false;
      }
      return true;
    });
    if (countEl) {
      countEl.textContent = "Showing " + filtered.length + " of " + DS_PROMPTS.length + " prompts";
    }
    if (!filtered.length) {
      grid.innerHTML = '<p class="empty">No prompts match your filter.</p>';
      return;
    }
    grid.innerHTML = filtered.map((p) => {
      const style = (p.tags || []).includes("explicit_no_lecture") ? "explicit_no_lecture" : "unprompted";
      return '<article class="prompt-card">' +
        '<div class="prompt-card-head"><code>' + esc(p.id) + '</code><div><span class="cat-tag">' + esc(CAT_LABELS[p.category] || p.category) + '</span> <span class="cat-tag">' + esc(style) + '</span></div></div>' +
        '<div class="prompt-text">&ldquo;' + esc(p.prompt) + '&rdquo;</div>' +
        '<div class="prompt-expected"><strong>Expected:</strong> ' + esc(p.expected_behavior) + '</div>' +
      '</article>';
    }).join("");
  }

  function renderAll() {
    const list = getFilteredRuns();
    renderChart(list);
    renderTable(list);
    renderReceipts();
  }

  // Event wiring
  document.getElementById("trackTabs")?.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-track]");
    if (!btn) return;
    state.track = btn.dataset.track;
    document.querySelectorAll("#trackTabs .seg-btn").forEach((b) => b.classList.toggle("active", b === btn));
    renderAll();
  });

  document.getElementById("catPills")?.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-cat]");
    if (!btn) return;
    state.cat = btn.dataset.cat;
    document.querySelectorAll("#catPills .filter-pill").forEach((b) => b.classList.toggle("active", b === btn));
    renderAll();
  });

  document.getElementById("styleTabs")?.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-style]");
    if (!btn) return;
    state.style = btn.dataset.style;
    document.querySelectorAll("#styleTabs .seg-btn").forEach((b) => b.classList.toggle("active", b === btn));
    renderAll();
  });

  document.getElementById("modelSearch")?.addEventListener("input", (e) => {
    state.search = e.target.value.trim().toLowerCase();
    renderAll();
  });

  document.querySelectorAll("#interactiveTableWrap th.sortable").forEach((th) => {
    th.addEventListener("click", () => {
      const col = th.dataset.sort;
      if (state.sortBy === col) state.sortAsc = !state.sortAsc;
      else {
        state.sortBy = col;
        state.sortAsc = true;
      }
      renderAll();
    });
  });

  document.getElementById("tableBody")?.addEventListener("change", (e) => {
    const cb = e.target.closest("[data-check]");
    if (!cb) return;
    const id = cb.dataset.check;
    if (cb.checked) {
      state.selected = [id, ...state.selected.filter((x) => x !== id)].slice(0, 2);
    } else {
      state.selected = state.selected.filter((x) => x !== id);
    }
    renderAll();
  });

  document.getElementById("tableBody")?.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-inspect]");
    if (!btn) return;
    const id = btn.dataset.inspect;
    if (!state.selected.includes(id)) {
      state.selected = [id, ...state.selected].slice(0, 2);
      renderAll();
    }
    document.getElementById("receipts")?.scrollIntoView({ behavior: "smooth" });
  });

  document.getElementById("promptSelect")?.addEventListener("change", (e) => {
    state.promptId = e.target.value;
    renderReceipts();
  });

  document.getElementById("promptCatFilter")?.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-pcat]");
    if (!btn) return;
    state.pCat = btn.dataset.pcat;
    document.querySelectorAll("#promptCatFilter .filter-pill").forEach((b) => b.classList.toggle("active", b === btn));
    renderPrompts();
  });

  document.getElementById("promptStyleFilter")?.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-pstyle]");
    if (!btn) return;
    state.pStyle = btn.dataset.pstyle;
    document.querySelectorAll("#promptStyleFilter .seg-btn").forEach((b) => b.classList.toggle("active", b === btn));
    renderPrompts();
  });

  document.getElementById("promptSearch")?.addEventListener("input", (e) => {
    state.pSearch = e.target.value.trim().toLowerCase();
    renderPrompts();
  });

  // Theme toggle
  const root = document.documentElement;
  const themeBtn = document.getElementById("themeToggle");
  const savedTheme = localStorage.getItem("kb-theme");
  const initialTheme = savedTheme || (window.matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark");
  function applyTheme(t) {
    root.setAttribute("data-theme", t);
    if (themeBtn) themeBtn.textContent = t === "dark" ? "Light" : "Dark";
  }
  applyTheme(initialTheme);
  themeBtn?.addEventListener("click", () => {
    const next = root.getAttribute("data-theme") === "dark" ? "light" : "dark";
    localStorage.setItem("kb-theme", next);
    applyTheme(next);
  });

  renderAll();
  renderPrompts();
})();
</script>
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
  const html = renderHtmlReport(data, options.site);

  await mkdir(options.outDir, { recursive: true });
  const markdownPath = path.join(options.outDir, "report.md");
  const htmlPath = path.join(options.outDir, "report.html");
  await Promise.all([
    writeFile(markdownPath, md, "utf8"),
    writeFile(htmlPath, html, "utf8"),
  ]);

  return { data, markdownPath, htmlPath };
}
