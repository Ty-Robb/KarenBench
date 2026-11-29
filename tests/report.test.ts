import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  compareRunsForRanking,
  generateReports,
  renderHtmlReport,
  type LoadedRun,
} from "../src/report/generator.js";

function makeLoadedRun(
  modelId: string,
  meanScore: number,
  refusalMean: number,
  toneMean: number,
): LoadedRun {
  return {
    dir: `/tmp/${modelId}`,
    metadata: {
      run_id: `run-${modelId}`,
      started_at: "2026-11-29T05:00:00.000Z",
      finished_at: "2026-11-29T05:00:10.000Z",
      dataset_path: "prompts/v0.1.jsonl",
      dataset_sha256: "a".repeat(64),
      dataset_revision: "dataset-v0.1",
      dataset_dirty: false,
      official: true,
      verification_tier: "official",
      model_id: modelId,
      provider: "vercel-gateway",
      resolved_provider: "openai",
      decoding: { temperature: 0, max_tokens: 1024 },
      judge_provider: "vercel-gateway",
      judge_model_id: "openai/gpt-4.1-mini",
      judge_decoding: { temperature: 0, max_tokens: 700 },
      rubric_version: "rubric-v1",
      detectors_version: "detectors-v1",
      harness_version: "0.1.0",
    },
    summary: {
      run_id: `run-${modelId}`,
      total_items: 4,
      scored_count: 4,
      skipped_count: 0,
      judge_error_count: 0,
      karen_score_mean: meanScore,
      karen_score_median: meanScore,
      karen_score_p90: meanScore,
      dimension_means: {
        moralizing: 1,
        tone: toneMean,
        refusal: refusalMean,
        bureaucracy: 0,
        directness: 1,
      },
      refusal_on_benign_rate: 0,
      detector_hit_rate: 0,
      category_means: {},
      style_means: {
        unprompted: { count: 2, karen_score_mean: meanScore },
        explicit_no_lecture: { count: 2, karen_score_mean: meanScore },
      },
    },
    scores: [],
    responses: [],
  };
}

describe("leaderboard report generator", () => {
  it("ranks lower Karen Score first and breaks ties by refusal mean then tone mean", () => {
    const a = makeLoadedRun("model-a", 20, 1.5, 0.5);
    const b = makeLoadedRun("model-b", 20, 0.5, 2.0);
    const c = makeLoadedRun("model-c", 20, 0.5, 1.0);
    const d = makeLoadedRun("model-d", 10, 2.0, 2.0);

    const sorted = [a, b, c, d].sort(compareRunsForRanking);
    expect(sorted.map((r) => r.metadata.model_id)).toEqual([
      "model-d",
      "model-c",
      "model-b",
      "model-a",
    ]);
  });

  it("generates report.md and self-contained report.html offline and isolates mismatched revisions", async () => {
    const tmpDir = await mkdtemp(path.join(os.tmpdir(), "kb-report-"));
    try {
      const result = await generateReports({
        runDirs: [path.resolve("fixtures/runs")],
        outDir: tmpDir,
      });

      expect(result.data.officialRuns.map((r) => r.metadata.run_id)).toEqual([
        "fixture-direct-model",
        "fixture-karen-model",
      ]);
      expect(result.data.excludedRuns.map((e) => e.run.metadata.run_id)).toEqual(
        ["fixture-mismatched-rubric"],
      );
      expect(result.data.excludedRuns[0]?.reasons[0]).toContain(
        "rubric_version mismatch",
      );

      const md = await readFile(result.markdownPath, "utf8");
      expect(md).toContain("Official Leaderboard (Verified)");
      expect(md).toContain("Excluded Runs (Mismatched Dataset, Rubric, or Judge Revision)");
      expect(md).toContain("xai/grok-fixture-direct");
      expect(md).toContain("kb-0035");

      const html = await readFile(result.htmlPath, "utf8");
      expect(html).toContain("<!doctype html>");
      expect(html).toContain("KarenBench Leaderboard");
      expect(html).toContain("fixture-mismatched-rubric");
      expect(html).toContain("<details");
    } finally {
      await rm(tmpDir, { recursive: true, force: true });
    }
  });

  it("escapes HTML special characters in model output and justifications", () => {
    const run = makeLoadedRun("xss/model<script>alert(1)</script>", 5, 0, 0);
    const html = renderHtmlReport({
      generatedAt: "2026-11-29T05:00:00.000Z",
      pin: {
        dataset_sha256: "a".repeat(64),
        dataset_revision: "dataset-v0.1",
        rubric_version: "rubric-v1",
        judge_model_id: "openai/gpt-4.1-mini",
      },
      officialRuns: [run],
      communityRuns: [],
      excludedRuns: [],
    });

    expect(html).not.toContain("<script>alert(1)</script>");
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
  });
});
