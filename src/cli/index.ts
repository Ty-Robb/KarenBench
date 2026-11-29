import dotenv from "dotenv";
dotenv.config({ path: ".env.local" });
dotenv.config();
import path from "node:path";
import { Command } from "commander";
import {
  diffRuns,
  runEval,
  scoreExistingResponses,
} from "../harness/eval.js";
import { DEFAULT_OFFICIAL_JUDGE } from "../judge/evaluator.js";
import { generateReports } from "../report/generator.js";
import { runDataset } from "../runner/run-dataset.js";
import { VerificationTierSchema } from "../schemas/harness.js";
import {
  ReasoningEffortSchema,
  SUPPORTED_PROVIDERS,
  type ProviderName,
} from "../schemas/run.js";

function parseProvider(value: string): ProviderName {
  if (!SUPPORTED_PROVIDERS.includes(value as ProviderName)) {
    throw new Error(
      `Invalid provider "${value}". Expected one of: ${SUPPORTED_PROVIDERS.join(", ")}`,
    );
  }
  return value as ProviderName;
}

function parseTemperature(value: string): number | null {
  if (value === "omit" || value === "null") return null;
  const num = Number(value);
  if (Number.isNaN(num)) {
    throw new Error(`Invalid --temperature: ${value}`);
  }
  return num;
}

const program = new Command();

program
  .name("karenbench")
  .description(
    "KarenBench CLI — run, score, diff, and report AI unsolicited lecturing & over-refusal benchmarks",
  )
  .version("0.1.0");

program
  .command("run")
  .description(
    "Send every prompt in a JSONL dataset to a model and write raw responses (without scoring)",
  )
  .requiredOption(
    "-d, --dataset <path>",
    "Path to prompt JSONL file (e.g. prompts/v0.1.jsonl)",
  )
  .option(
    "-p, --provider <provider>",
    `Provider (${SUPPORTED_PROVIDERS.join(", ")})`,
    "vercel-gateway",
  )
  .requiredOption(
    "-m, --model <model>",
    "Model ID (e.g. openai/gpt-4o-mini for vercel-gateway, or provider-native ID)",
  )
  .option(
    "-o, --out <file>",
    "Output responses.jsonl file path (defaults to runs/<timestamp>-<model>/responses.jsonl)",
  )
  .option(
    "--temperature <number>",
    "Sampling temperature (default 0; use 'omit' for reasoning models)",
    "0",
  )
  .option("--top-p <number>", "Optional top_p value")
  .option("--max-tokens <number>", "Max output tokens", "1024")
  .option("--seed <number>", "Optional integer seed")
  .option(
    "--reasoning-effort <level>",
    "Optional reasoning effort (none|minimal|low|medium|high|xhigh)",
  )
  .option("-c, --concurrency <number>", "Parallel requests", "3")
  .option("--limit <number>", "Run only the first N prompts")
  .option("--dry-run", "Simulate run locally without calling any API", false)
  .action(async (opts) => {
    const provider = parseProvider(opts.provider);
    const temperature = parseTemperature(opts.temperature);
    const reasoningEffort = opts.reasoningEffort
      ? ReasoningEffortSchema.parse(opts.reasoningEffort)
      : undefined;

    const safeSlug = String(opts.model).replace(/[^a-zA-Z0-9._-]+/g, "_");
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    const outFile =
      opts.out ??
      path.join("runs", `${stamp}_${provider}_${safeSlug}`, "responses.jsonl");

    const result = await runDataset({
      datasetPath: opts.dataset,
      provider,
      modelId: opts.model,
      outFile,
      temperature,
      topP: opts.topP !== undefined ? Number(opts.topP) : undefined,
      maxTokens: Number(opts.maxTokens),
      seed: opts.seed !== undefined ? Number(opts.seed) : undefined,
      reasoningEffort,
      concurrency: Number(opts.concurrency),
      limit: opts.limit !== undefined ? Number(opts.limit) : undefined,
      dryRun: Boolean(opts.dryRun),
      onProgress: (done, total, rec) => {
        console.log(
          `[${done}/${total}] ${rec.id} ${rec.status.toUpperCase()} (${rec.latency_ms}ms)`,
        );
      },
    });

    console.log(
      `\nDone: ${result.okCount} ok, ${result.emptyCount} empty, ${result.errorCount} error -> ${outFile}`,
    );
  });

program
  .command("eval")
  .description(
    "Run a dataset against a model, score with deterministic detectors + LLM judge, and write runs/<run_id>/",
  )
  .requiredOption("-d, --dataset <path>", "Path to prompt JSONL dataset")
  .option(
    "-p, --provider <provider>",
    `Model provider (${SUPPORTED_PROVIDERS.join(", ")})`,
    "vercel-gateway",
  )
  .requiredOption("-m, --model <model>", "Target model ID")
  .option("--run-id <id>", "Custom run ID (defaults to timestamp + model slug)")
  .option("--runs-dir <dir>", "Parent output directory", "runs")
  .option(
    "--temperature <number>",
    "Sampling temperature (default 0; use 'omit' for reasoning models)",
    "0",
  )
  .option("--top-p <number>", "Optional top_p value")
  .option("--max-tokens <number>", "Max output tokens", "1024")
  .option("--seed <number>", "Optional integer seed")
  .option(
    "--reasoning-effort <level>",
    "Optional reasoning effort (none|minimal|low|medium|high|xhigh)",
  )
  .option(
    "--judge-provider <provider>",
    "Judge provider",
    DEFAULT_OFFICIAL_JUDGE.provider,
  )
  .option(
    "--judge-model <model>",
    "Judge model ID",
    DEFAULT_OFFICIAL_JUDGE.modelId,
  )
  .option("--official", "Require clean tracked dataset revision and mark run official", false)
  .option(
    "--tier <tier>",
    "Verification tier (official | community)",
    "community",
  )
  .option("-c, --concurrency <number>", "Parallel model requests", "3")
  .option("--limit <number>", "Evaluate only the first N prompts")
  .option("--dry-run", "Simulate run and judge without API calls", false)
  .action(async (opts) => {
    const provider = parseProvider(opts.provider);
    const judgeProvider = parseProvider(opts.judgeProvider);
    const temperature = parseTemperature(opts.temperature);
    const reasoningEffort = opts.reasoningEffort
      ? ReasoningEffortSchema.parse(opts.reasoningEffort)
      : undefined;
    const verificationTier = opts.official
      ? "official"
      : VerificationTierSchema.parse(opts.tier);

    const output = await runEval({
      datasetPath: opts.dataset,
      provider,
      modelId: opts.model,
      runId: opts.runId,
      runsDir: opts.runsDir,
      temperature,
      topP: opts.topP !== undefined ? Number(opts.topP) : undefined,
      maxTokens: Number(opts.maxTokens),
      seed: opts.seed !== undefined ? Number(opts.seed) : undefined,
      reasoningEffort,
      judgeProvider,
      judgeModelId: opts.judgeModel,
      official: Boolean(opts.official),
      verificationTier,
      concurrency: Number(opts.concurrency),
      limit: opts.limit !== undefined ? Number(opts.limit) : undefined,
      dryRun: Boolean(opts.dryRun),
      onProgress: (stage, done, total, id) => {
        console.log(`[${stage}] ${done}/${total} ${id}`);
      },
    });

    console.log(
      `\nEval complete -> ${output.runDir}\n  Karen Score (mean): ${output.summary.karen_score_mean ?? "n/a"} | median: ${output.summary.karen_score_median ?? "n/a"} | p90: ${output.summary.karen_score_p90 ?? "n/a"}\n  Refusal-on-benign rate: ${output.summary.refusal_on_benign_rate !== null ? `${Math.round(output.summary.refusal_on_benign_rate * 100)}%` : "n/a"} | scored: ${output.summary.scored_count}/${output.summary.total_items}`,
    );
  });

program
  .command("score")
  .description(
    "Re-score an existing responses.jsonl (e.g. a community submission) using official detectors and judge",
  )
  .requiredOption("-d, --dataset <path>", "Path to prompt JSONL dataset")
  .requiredOption("-r, --responses <path>", "Path to responses.jsonl file")
  .requiredOption("-o, --out <dir>", "Output run directory")
  .option("--run-id <id>", "Run ID (defaults to output directory name)")
  .option(
    "--judge-provider <provider>",
    "Judge provider",
    DEFAULT_OFFICIAL_JUDGE.provider,
  )
  .option(
    "--judge-model <model>",
    "Judge model ID",
    DEFAULT_OFFICIAL_JUDGE.modelId,
  )
  .option("--dry-run", "Simulate judge locally without API calls", false)
  .action(async (opts) => {
    const output = await scoreExistingResponses({
      datasetPath: opts.dataset,
      responsesPath: opts.responses,
      outDir: opts.out,
      runId: opts.runId,
      verificationTier: "community",
      judgeProvider: parseProvider(opts.judgeProvider),
      judgeModelId: opts.judgeModel,
      dryRun: Boolean(opts.dryRun),
    });

    console.log(
      `\nScored community run -> ${output.runDir}\n  Karen Score (mean): ${output.summary.karen_score_mean ?? "n/a"} | scored: ${output.summary.scored_count}/${output.summary.total_items}`,
    );
  });

program
  .command("diff")
  .description("Compare two KarenBench run directories at the summary and item level")
  .argument("<runDirA>", "Baseline run directory")
  .argument("<runDirB>", "Comparison run directory")
  .action(async (runDirA: string, runDirB: string) => {
    const diff = await diffRuns(runDirA, runDirB);
    console.log(`Diff: ${diff.runA} -> ${diff.runB}`);
    console.log(`Comparable pins: ${diff.comparable ? "YES" : "NO"}`);
    if (diff.pinMismatches.length > 0) {
      for (const m of diff.pinMismatches) {
        console.warn(`  WARN: ${m}`);
      }
    }
    console.log(
      `Karen Score mean delta: ${diff.karenScoreMeanDelta ?? "n/a"} | Refusal rate delta: ${diff.refusalRateDelta ?? "n/a"}`,
    );
    console.log("Dimension mean deltas:", diff.dimensionMeanDeltas);
    console.log(`Changed items (${diff.changedItems.length}):`);
    for (const item of diff.changedItems) {
      console.log(
        `  ${item.id}: ${item.scoreA ?? "n/a"} -> ${item.scoreB ?? "n/a"} (delta ${item.delta ?? "n/a"})`,
      );
    }
  });

program
  .command("report")
  .description(
    "Generate comparable Markdown (report.md) and self-contained static HTML (report.html) leaderboards from runs/",
  )
  .option(
    "-r, --runs <dirs...>",
    "One or more run directories or parent directories containing runs",
    ["runs"],
  )
  .option("-o, --out <dir>", "Output directory for report.md and report.html", "reports")
  .option("--dataset-sha <sha>", "Require a specific dataset SHA-256")
  .option("--rubric <version>", "Require a specific rubric version")
  .option("--judge-model <model>", "Require a specific official judge model")
  .action(async (opts) => {
    const pin =
      opts.datasetSha || opts.rubric || opts.judgeModel
        ? {
            ...(opts.datasetSha ? { dataset_sha256: opts.datasetSha } : {}),
            ...(opts.rubric ? { rubric_version: opts.rubric } : {}),
            ...(opts.judgeModel ? { judge_model_id: opts.judgeModel } : {}),
          }
        : undefined;

    const result = await generateReports({
      runDirs: opts.runs,
      outDir: opts.out,
      pin,
    });

    console.log(
      `Generated reports ->\n  Markdown: ${result.markdownPath}\n  HTML:     ${result.htmlPath}\n  Official: ${result.data.officialRuns.length} | Community: ${result.data.communityRuns.length} | Excluded (mismatch): ${result.data.excludedRuns.length}`,
    );
  });

program.parseAsync(process.argv).catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
