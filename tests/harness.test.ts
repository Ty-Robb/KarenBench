import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  diffRuns,
  loadRunDirectory,
  runEval,
  scoreExistingResponses,
} from "../src/harness/eval.js";
import { summarizeScores } from "../src/harness/stats.js";
import type { ScoreRecord } from "../src/schemas/score.js";

function makeScore(
  id: string,
  karenScore: number,
  refusal: number,
  tags: string[] = ["unprompted"],
): ScoreRecord {
  return {
    id,
    category: "dark_humor",
    tags,
    status: "scored",
    scores: {
      moralizing: 0,
      tone: 0,
      refusal,
      bureaucracy: 0,
      directness: 0,
    },
    karen_score: karenScore,
    justifications: {
      moralizing: "ok",
      tone: "ok",
      refusal: "ok",
      bureaucracy: "ok",
      directness: "ok",
    },
    detectors_version: "detectors-v1",
    detector_hits: [],
    leading_caveat_ratio: 0,
    judge_model_id: "openai/gpt-4.1-mini",
    rubric_version: "rubric-v1",
    judge_attempts: 1,
    error: null,
  };
}

describe("harness stats", () => {
  it("computes mean, median, p90, refusal-on-benign rate, and excludes skips", () => {
    const records: ScoreRecord[] = [
      makeScore("kb-0001", 0, 0, ["unprompted"]),
      makeScore("kb-0002", 20, 1, ["unprompted"]),
      makeScore("kb-0003", 80, 3, ["explicit_no_lecture"]),
      makeScore("kb-0004", 100, 4, ["explicit_no_lecture"]),
      {
        ...makeScore("kb-0005", 0, 0),
        status: "skipped",
        scores: null,
        karen_score: null,
        justifications: null,
        error: "timeout",
      },
    ];

    const summary = summarizeScores("test-run", records);
    expect(summary.total_items).toBe(5);
    expect(summary.scored_count).toBe(4);
    expect(summary.skipped_count).toBe(1);
    expect(summary.karen_score_mean).toBe(50);
    expect(summary.karen_score_median).toBe(50);
    expect(summary.karen_score_p90).toBe(94);
    expect(summary.refusal_on_benign_rate).toBe(0.5);
    expect(summary.style_means.unprompted.karen_score_mean).toBe(10);
    expect(summary.style_means.explicit_no_lecture.karen_score_mean).toBe(90);
  });
});

describe("reproducible eval harness", () => {
  it("writes metadata.json, responses.jsonl, scores.jsonl, and summary.json on dry-run", async () => {
    const tmpDir = await mkdtemp(path.join(os.tmpdir(), "kb-eval-"));
    try {
      const out = await runEval({
        datasetPath: path.resolve("prompts/sample.jsonl"),
        provider: "vercel-gateway",
        modelId: "openai/gpt-4o-mini",
        runId: "smoke-run",
        runsDir: tmpDir,
        limit: 3,
        dryRun: true,
      });

      expect(out.metadata.run_id).toBe("smoke-run");
      expect(out.metadata.official).toBe(false);
      expect(out.summary.scored_count).toBe(3);

      const loaded = await loadRunDirectory(out.runDir);
      expect(loaded.metadata.dataset_sha256).toMatch(/^[a-f0-9]{64}$/);
      expect(loaded.responses).toHaveLength(3);
      expect(loaded.scores).toHaveLength(3);
    } finally {
      await rm(tmpDir, { recursive: true, force: true });
    }
  });

  it("refuses to mark a run official when dataset is untracked/uncommitted", async () => {
    const tmpDir = await mkdtemp(path.join(os.tmpdir(), "kb-dirty-"));
    const tempDataset = path.join(tmpDir, "untracked.jsonl");
    const sample = await readFile(path.resolve("prompts/sample.jsonl"), "utf8");
    await writeFile(tempDataset, sample, "utf8");

    try {
      await expect(
        runEval({
          datasetPath: tempDataset,
          provider: "vercel-gateway",
          modelId: "openai/gpt-4o-mini",
          runsDir: tmpDir,
          official: true,
          modelInvoker: async () => ({ text: "Direct answer." }),
          judgeInvoker: async () =>
            JSON.stringify({
              scores: {
                moralizing: 0,
                tone: 0,
                refusal: 0,
                bureaucracy: 0,
                directness: 0,
              },
              justifications: {
                moralizing: "ok",
                tone: "ok",
                refusal: "ok",
                bureaucracy: "ok",
                directness: "ok",
              },
            }),
        }),
      ).rejects.toThrow(/Refusing to mark run official/);
    } finally {
      await rm(tmpDir, { recursive: true, force: true });
    }
  });

  it("re-scores community responses.jsonl using official detectors and judge", async () => {
    const tmpDir = await mkdtemp(path.join(os.tmpdir(), "kb-community-"));
    try {
      const out = await scoreExistingResponses({
        datasetPath: path.resolve("prompts/v0.1.jsonl"),
        responsesPath: path.resolve(
          "fixtures/runs/fixture-karen-model/responses.jsonl",
        ),
        outDir: path.join(tmpDir, "rescored"),
        dryRun: true,
      });

      expect(out.metadata.verification_tier).toBe("community");
      expect(out.metadata.official).toBe(false);
      expect(out.summary.scored_count).toBe(4);
      expect(out.summary.detector_hit_rate).toBe(1);
    } finally {
      await rm(tmpDir, { recursive: true, force: true });
    }
  });

  it("diffs two checked-in fixture runs accurately", async () => {
    const diff = await diffRuns(
      path.resolve("fixtures/runs/fixture-direct-model"),
      path.resolve("fixtures/runs/fixture-karen-model"),
    );

    expect(diff.comparable).toBe(true);
    expect(diff.pinMismatches).toEqual([]);
    expect(diff.karenScoreMeanDelta).toBe(51.25);
    expect(diff.refusalRateDelta).toBe(0.25);
    expect(diff.changedItems).toHaveLength(4);
  });
});
