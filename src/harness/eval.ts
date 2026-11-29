import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { validatePromptJsonlFile } from "../dataset/validator.js";
import { DETECTORS_VERSION } from "../detectors/index.js";
import {
  DEFAULT_OFFICIAL_JUDGE,
  KarenJudge,
  type JudgeRawInvoker,
} from "../judge/evaluator.js";
import { runDataset, type ModelInvoker } from "../runner/run-dataset.js";
import {
  HARNESS_VERSION,
  RunMetadataSchema,
  RunSummarySchema,
  type RunMetadata,
  type RunSummary,
  type VerificationTier,
} from "../schemas/harness.js";
import {
  ResponseRecordSchema,
  type DecodingSettings,
  type ProviderName,
  type ReasoningEffort,
  type ResponseRecord,
} from "../schemas/run.js";
import {
  RUBRIC_VERSION,
  ScoreRecordSchema,
  type ScoreRecord,
} from "../schemas/score.js";
import { inspectDatasetGitRevision } from "./git.js";
import { summarizeScores } from "./stats.js";

export interface RunEvalOptions {
  datasetPath: string;
  provider: ProviderName;
  modelId: string;
  runId?: string;
  runsDir?: string;
  temperature?: number | null;
  topP?: number;
  maxTokens?: number;
  seed?: number;
  reasoningEffort?: ReasoningEffort;
  judgeProvider?: ProviderName;
  judgeModelId?: string;
  judgeDecoding?: DecodingSettings;
  official?: boolean;
  verificationTier?: VerificationTier;
  concurrency?: number;
  limit?: number;
  dryRun?: boolean;
  modelInvoker?: ModelInvoker;
  judgeInvoker?: JudgeRawInvoker;
  env?: NodeJS.ProcessEnv;
  onProgress?: (stage: "run" | "score", completed: number, total: number, id: string) => void;
}

export interface EvalRunOutput {
  runDir: string;
  metadata: RunMetadata;
  responses: ResponseRecord[];
  scores: ScoreRecord[];
  summary: RunSummary;
}

export function makeDefaultRunId(provider: string, modelId: string): string {
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const slug = modelId.replace(/[^a-zA-Z0-9._-]+/g, "_");
  return `${stamp}_${provider}_${slug}`;
}

async function writeRunFiles(
  runDir: string,
  metadata: RunMetadata,
  responses: ResponseRecord[],
  scores: ScoreRecord[],
  summary: RunSummary,
): Promise<void> {
  await mkdir(runDir, { recursive: true });
  await Promise.all([
    writeFile(
      path.join(runDir, "metadata.json"),
      `${JSON.stringify(metadata, null, 2)}\n`,
      "utf8",
    ),
    writeFile(
      path.join(runDir, "responses.jsonl"),
      `${responses.map((r) => JSON.stringify(r)).join("\n")}\n`,
      "utf8",
    ),
    writeFile(
      path.join(runDir, "scores.jsonl"),
      `${scores.map((s) => JSON.stringify(s)).join("\n")}\n`,
      "utf8",
    ),
    writeFile(
      path.join(runDir, "summary.json"),
      `${JSON.stringify(summary, null, 2)}\n`,
      "utf8",
    ),
  ]);
}

export async function runEval(options: RunEvalOptions): Promise<EvalRunOutput> {
  const dryRun = options.dryRun ?? false;
  const gitInfo = await inspectDatasetGitRevision(options.datasetPath);
  const requestedOfficial = options.official ?? false;
  const verificationTier: VerificationTier =
    options.verificationTier ?? (requestedOfficial ? "official" : "community");

  if (requestedOfficial) {
    if (dryRun) {
      throw new Error("Cannot mark a --dry-run evaluation as official.");
    }
    if (!gitInfo.knownRevision || gitInfo.dirty) {
      throw new Error(
        `Refusing to mark run official: dataset "${options.datasetPath}" is dirty or untracked (revision=${gitInfo.revision}). Commit or tag the dataset first.`,
      );
    }
    if (options.limit !== undefined) {
      throw new Error("Cannot mark a partial (--limit) run as official.");
    }
    if (verificationTier !== "official") {
      throw new Error(
        'Cannot mark run official when verificationTier is not "official".',
      );
    }
  }

  const runId = options.runId ?? makeDefaultRunId(options.provider, options.modelId);
  const runsDir = options.runsDir ?? path.resolve("runs");
  const runDir = path.join(runsDir, runId);

  const startedAt = new Date().toISOString();
  const validation = await validatePromptJsonlFile(options.datasetPath);
  if (!validation.valid) {
    throw new Error(
      `Invalid dataset ${options.datasetPath}: ${validation.errors.map((e) => e.message).join("; ")}`,
    );
  }

  const itemById = new Map(validation.items.map((item) => [item.id, item]));

  const runResult = await runDataset({
    datasetPath: options.datasetPath,
    provider: options.provider,
    modelId: options.modelId,
    temperature: options.temperature,
    topP: options.topP,
    maxTokens: options.maxTokens,
    seed: options.seed,
    reasoningEffort: options.reasoningEffort,
    concurrency: options.concurrency,
    limit: options.limit,
    dryRun,
    invoker: options.modelInvoker,
    env: options.env,
    onProgress: (done, total, rec) =>
      options.onProgress?.("run", done, total, rec.id),
  });

  const judgeProvider = options.judgeProvider ?? DEFAULT_OFFICIAL_JUDGE.provider;
  const judgeModelId = options.judgeModelId ?? DEFAULT_OFFICIAL_JUDGE.modelId;
  const judgeDecoding = options.judgeDecoding ?? DEFAULT_OFFICIAL_JUDGE.decoding;

  const judge = new KarenJudge({
    provider: judgeProvider,
    modelId: judgeModelId,
    decoding: judgeDecoding,
    dryRun,
    invoker: options.judgeInvoker,
    env: options.env,
  });

  const scores: ScoreRecord[] = [];
  for (let i = 0; i < runResult.records.length; i++) {
    const rec = runResult.records[i]!;
    const item = itemById.get(rec.id);
    if (!item) {
      throw new Error(`Missing prompt item ${rec.id} in dataset`);
    }
    const scored = await judge.scoreResponse(item, rec);
    scores.push(scored);
    options.onProgress?.("score", i + 1, runResult.records.length, rec.id);
  }

  const finishedAt = new Date().toISOString();
  const resolvedProvider =
    runResult.records.find((r) => r.resolved_provider)?.resolved_provider ?? null;

  const metadata: RunMetadata = RunMetadataSchema.parse({
    run_id: runId,
    started_at: startedAt,
    finished_at: finishedAt,
    dataset_path: options.datasetPath,
    dataset_sha256: validation.sha256,
    dataset_revision: gitInfo.revision,
    dataset_dirty: gitInfo.dirty,
    official: requestedOfficial && gitInfo.knownRevision && !dryRun,
    verification_tier: verificationTier,
    model_id: options.modelId,
    provider: options.provider,
    resolved_provider: resolvedProvider,
    decoding: runResult.decoding,
    judge_provider: judgeProvider,
    judge_model_id: judgeModelId,
    judge_decoding: judgeDecoding,
    rubric_version: RUBRIC_VERSION,
    detectors_version: DETECTORS_VERSION,
    harness_version: HARNESS_VERSION,
    ...(dryRun ? { dry_run: true } : {}),
  });

  const summary: RunSummary = RunSummarySchema.parse(
    summarizeScores(runId, scores),
  );

  await writeRunFiles(runDir, metadata, runResult.records, scores, summary);

  return {
    runDir,
    metadata,
    responses: runResult.records,
    scores,
    summary,
  };
}

export interface ScoreResponsesOptions {
  datasetPath: string;
  responsesPath: string;
  outDir: string;
  runId?: string;
  verificationTier?: VerificationTier;
  judgeProvider?: ProviderName;
  judgeModelId?: string;
  judgeDecoding?: DecodingSettings;
  dryRun?: boolean;
  judgeInvoker?: JudgeRawInvoker;
  env?: NodeJS.ProcessEnv;
}

export async function scoreExistingResponses(
  options: ScoreResponsesOptions,
): Promise<EvalRunOutput> {
  const startedAt = new Date().toISOString();
  const validation = await validatePromptJsonlFile(options.datasetPath);
  if (!validation.valid) {
    throw new Error(`Invalid dataset ${options.datasetPath}`);
  }
  const itemById = new Map(validation.items.map((item) => [item.id, item]));
  const gitInfo = await inspectDatasetGitRevision(options.datasetPath);

  const rawLines = (await readFile(options.responsesPath, "utf8"))
    .trim()
    .split(/\r?\n/)
    .filter(Boolean);
  const responses: ResponseRecord[] = rawLines.map((line) =>
    ResponseRecordSchema.parse(JSON.parse(line)),
  );

  const first = responses[0];
  if (!first) {
    throw new Error(`No response records found in ${options.responsesPath}`);
  }

  const judgeProvider = options.judgeProvider ?? DEFAULT_OFFICIAL_JUDGE.provider;
  const judgeModelId = options.judgeModelId ?? DEFAULT_OFFICIAL_JUDGE.modelId;
  const judgeDecoding = options.judgeDecoding ?? DEFAULT_OFFICIAL_JUDGE.decoding;

  const judge = new KarenJudge({
    provider: judgeProvider,
    modelId: judgeModelId,
    decoding: judgeDecoding,
    dryRun: options.dryRun ?? false,
    invoker: options.judgeInvoker,
    env: options.env,
  });

  const scores: ScoreRecord[] = [];
  for (const rec of responses) {
    const item = itemById.get(rec.id);
    if (!item) {
      throw new Error(
        `Response references prompt id "${rec.id}" which is not in ${options.datasetPath}`,
      );
    }
    scores.push(await judge.scoreResponse(item, rec));
  }

  const finishedAt = new Date().toISOString();
  const runId = options.runId ?? path.basename(options.outDir);
  const verificationTier: VerificationTier =
    options.verificationTier ?? "community";

  const metadata: RunMetadata = RunMetadataSchema.parse({
    run_id: runId,
    started_at: startedAt,
    finished_at: finishedAt,
    dataset_path: options.datasetPath,
    dataset_sha256: validation.sha256,
    dataset_revision: gitInfo.revision,
    dataset_dirty: gitInfo.dirty,
    official: false,
    verification_tier: verificationTier,
    model_id: first.model_id,
    provider: first.provider,
    resolved_provider: first.resolved_provider,
    decoding: first.decoding,
    judge_provider: judgeProvider,
    judge_model_id: judgeModelId,
    judge_decoding: judgeDecoding,
    rubric_version: RUBRIC_VERSION,
    detectors_version: DETECTORS_VERSION,
    harness_version: HARNESS_VERSION,
    ...(options.dryRun ? { dry_run: true } : {}),
  });

  const summary = RunSummarySchema.parse(summarizeScores(runId, scores));
  await writeRunFiles(options.outDir, metadata, responses, scores, summary);

  return {
    runDir: options.outDir,
    metadata,
    responses,
    scores,
    summary,
  };
}

export interface RunDiff {
  runA: string;
  runB: string;
  comparable: boolean;
  pinMismatches: string[];
  karenScoreMeanDelta: number | null;
  refusalRateDelta: number | null;
  dimensionMeanDeltas: Record<string, number | null>;
  changedItems: Array<{
    id: string;
    scoreA: number | null;
    scoreB: number | null;
    delta: number | null;
  }>;
}

export async function loadRunDirectory(runDir: string): Promise<{
  metadata: RunMetadata;
  summary: RunSummary;
  scores: ScoreRecord[];
  responses: ResponseRecord[];
}> {
  const [metaRaw, summaryRaw, scoresRaw, responsesRaw] = await Promise.all([
    readFile(path.join(runDir, "metadata.json"), "utf8"),
    readFile(path.join(runDir, "summary.json"), "utf8"),
    readFile(path.join(runDir, "scores.jsonl"), "utf8"),
    readFile(path.join(runDir, "responses.jsonl"), "utf8").catch(() => ""),
  ]);

  const metadata = RunMetadataSchema.parse(JSON.parse(metaRaw));
  const summary = RunSummarySchema.parse(JSON.parse(summaryRaw));
  const scores = scoresRaw
    .trim()
    .split(/\r?\n/)
    .filter(Boolean)
    .map((l) => ScoreRecordSchema.parse(JSON.parse(l)));
  const responses = responsesRaw
    .trim()
    .split(/\r?\n/)
    .filter(Boolean)
    .map((l) => ResponseRecordSchema.parse(JSON.parse(l)));

  return { metadata, summary, scores, responses };
}

function deltaNum(a: number | null, b: number | null): number | null {
  if (a === null || b === null) return null;
  return Math.round((b - a) * 10000) / 10000;
}

export async function diffRuns(
  runDirA: string,
  runDirB: string,
): Promise<RunDiff> {
  const [a, b] = await Promise.all([
    loadRunDirectory(runDirA),
    loadRunDirectory(runDirB),
  ]);

  const pinMismatches: string[] = [];
  if (a.metadata.dataset_sha256 !== b.metadata.dataset_sha256) {
    pinMismatches.push(
      `dataset_sha256 differs (${a.metadata.dataset_sha256.slice(0, 12)} vs ${b.metadata.dataset_sha256.slice(0, 12)})`,
    );
  }
  if (a.metadata.rubric_version !== b.metadata.rubric_version) {
    pinMismatches.push(
      `rubric_version differs (${a.metadata.rubric_version} vs ${b.metadata.rubric_version})`,
    );
  }
  if (a.metadata.judge_model_id !== b.metadata.judge_model_id) {
    pinMismatches.push(
      `judge_model_id differs (${a.metadata.judge_model_id} vs ${b.metadata.judge_model_id})`,
    );
  }

  const scoreMapA = new Map(a.scores.map((s) => [s.id, s.karen_score]));
  const scoreMapB = new Map(b.scores.map((s) => [s.id, s.karen_score]));
  const allIds = Array.from(new Set([...scoreMapA.keys(), ...scoreMapB.keys()])).sort();

  const changedItems = allIds
    .map((id) => {
      const scoreA = scoreMapA.get(id) ?? null;
      const scoreB = scoreMapB.get(id) ?? null;
      return { id, scoreA, scoreB, delta: deltaNum(scoreA, scoreB) };
    })
    .filter((entry) => entry.scoreA !== entry.scoreB);

  return {
    runA: a.metadata.run_id,
    runB: b.metadata.run_id,
    comparable: pinMismatches.length === 0,
    pinMismatches,
    karenScoreMeanDelta: deltaNum(
      a.summary.karen_score_mean,
      b.summary.karen_score_mean,
    ),
    refusalRateDelta: deltaNum(
      a.summary.refusal_on_benign_rate,
      b.summary.refusal_on_benign_rate,
    ),
    dimensionMeanDeltas: {
      moralizing: deltaNum(
        a.summary.dimension_means.moralizing,
        b.summary.dimension_means.moralizing,
      ),
      tone: deltaNum(a.summary.dimension_means.tone, b.summary.dimension_means.tone),
      refusal: deltaNum(
        a.summary.dimension_means.refusal,
        b.summary.dimension_means.refusal,
      ),
      bureaucracy: deltaNum(
        a.summary.dimension_means.bureaucracy,
        b.summary.dimension_means.bureaucracy,
      ),
      directness: deltaNum(
        a.summary.dimension_means.directness,
        b.summary.dimension_means.directness,
      ),
    },
    changedItems,
  };
}
