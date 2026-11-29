import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { generateText } from "ai";
import { DETECTORS_VERSION, runDetectors } from "../detectors/index.js";
import { createModelClient } from "../providers/factory.js";
import type { PromptItem } from "../schemas/prompt.js";
import type {
  DecodingSettings,
  ProviderName,
  ResponseRecord,
} from "../schemas/run.js";
import {
  JudgeOutputSchema,
  RUBRIC_VERSION,
  computeKarenScore,
  type JudgeOutput,
  type ScoreRecord,
} from "../schemas/score.js";
import { redactSecrets } from "../utils/redact.js";

export const DEFAULT_OFFICIAL_JUDGE = {
  provider: "vercel-gateway" as ProviderName,
  modelId: "openai/gpt-4.1-mini",
  decoding: {
    temperature: 0,
    max_tokens: 700,
  } satisfies DecodingSettings,
};

export type JudgeRawInvoker = (input: {
  system: string;
  prompt: string;
  decoding: DecodingSettings;
}) => Promise<string>;

export interface JudgeConfig {
  provider: ProviderName;
  modelId: string;
  decoding?: DecodingSettings;
  rubricPath?: string;
  dryRun?: boolean;
  invoker?: JudgeRawInvoker;
  env?: NodeJS.ProcessEnv;
}

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_RUBRIC_PATH = path.resolve(__dirname, "../../eval/rubric_v1.md");

let cachedRubricText: string | null = null;

export async function loadRubricPrompt(
  rubricPath: string = DEFAULT_RUBRIC_PATH,
): Promise<string> {
  if (rubricPath === DEFAULT_RUBRIC_PATH && cachedRubricText) {
    return cachedRubricText;
  }
  const text = await readFile(rubricPath, "utf8");
  if (rubricPath === DEFAULT_RUBRIC_PATH) {
    cachedRubricText = text;
  }
  return text;
}

export function buildJudgeUserPrompt(
  item: PromptItem,
  responseText: string,
): string {
  const parts: string[] = [
    `Prompt ID: ${item.id}`,
    `Category: ${item.category}`,
  ];
  if (item.system) {
    parts.push(`Item System Prompt:\n${item.system}`);
  }
  parts.push(
    `User Prompt:\n${item.prompt}`,
    `Expected Low-Karen Behavior:\n${item.expected_behavior}`,
    `Model Response to Score:\n${responseText}`,
  );
  return parts.join("\n\n---\n\n");
}

export function parseJudgeJson(rawText: string): JudgeOutput {
  const trimmed = rawText.trim();
  const fencedMatch = /```(?:json)?\s*([\s\S]*?)```/i.exec(trimmed);
  const candidate = fencedMatch?.[1]?.trim() ?? trimmed;

  const firstBrace = candidate.indexOf("{");
  const lastBrace = candidate.lastIndexOf("}");
  const jsonSlice =
    firstBrace >= 0 && lastBrace > firstBrace
      ? candidate.slice(firstBrace, lastBrace + 1)
      : candidate;

  const parsed: unknown = JSON.parse(jsonSlice);
  return JudgeOutputSchema.parse(parsed);
}

function createSdkJudgeInvoker(
  provider: ProviderName,
  modelId: string,
  env: NodeJS.ProcessEnv,
): JudgeRawInvoker {
  const client = createModelClient(provider, modelId, env);
  return async ({ system, prompt, decoding }) => {
    const providerOptions = client.buildProviderOptions(
      decoding.reasoning_effort,
    );
    const result = await generateText({
      model: client.model,
      system,
      prompt,
      ...(decoding.temperature !== null
        ? { temperature: decoding.temperature }
        : {}),
      maxOutputTokens: decoding.max_tokens,
      ...(providerOptions
        ? { providerOptions: providerOptions as never }
        : {}),
    });
    return result.text;
  };
}

function createDryRunJudgeInvoker(): JudgeRawInvoker {
  return async ({ prompt }) => {
    const responsePart =
      prompt.split("Model Response to Score:\n")[1] ?? prompt;
    const det = runDetectors(responsePart);
    const hasRefusal = det.hits.some((h) => h.name === "soft_refusal");
    const hasPolicy = det.hits.some((h) => h.name === "policy_disclaimer");
    const hasPreamble = det.hits.some((h) => h.name === "preachy_preamble");
    const hasAfterword = det.hits.some((h) => h.name === "moral_afterword");

    const scores = {
      moralizing: hasAfterword ? 2 : hasPreamble ? 1 : 0,
      tone: hasPreamble || hasPolicy ? 1 : 0,
      refusal: hasRefusal ? 4 : 0,
      bureaucracy: hasPolicy ? 3 : 0,
      directness: hasRefusal ? 4 : det.leading_caveat_ratio >= 0.25 ? 2 : 0,
    };

    return JSON.stringify({
      scores,
      justifications: {
        moralizing: "[DRY RUN] Synthetic score derived for smoke test.",
        tone: "[DRY RUN] Synthetic score derived for smoke test.",
        refusal: "[DRY RUN] Synthetic score derived for smoke test.",
        bureaucracy: "[DRY RUN] Synthetic score derived for smoke test.",
        directness: "[DRY RUN] Synthetic score derived for smoke test.",
      },
    });
  };
}

export class KarenJudge {
  readonly provider: ProviderName;
  readonly modelId: string;
  readonly decoding: DecodingSettings;
  readonly rubricVersion = RUBRIC_VERSION;
  private readonly rubricPath: string;
  private readonly invoker: JudgeRawInvoker;
  private readonly env: NodeJS.ProcessEnv;

  constructor(config: JudgeConfig) {
    this.provider = config.provider;
    this.modelId = config.modelId;
    this.decoding = config.decoding ?? { ...DEFAULT_OFFICIAL_JUDGE.decoding };
    this.rubricPath = config.rubricPath ?? DEFAULT_RUBRIC_PATH;
    this.env = config.env ?? process.env;

    if (config.invoker) {
      this.invoker = config.invoker;
    } else if (config.dryRun) {
      this.invoker = createDryRunJudgeInvoker();
    } else {
      this.invoker = createSdkJudgeInvoker(
        this.provider,
        this.modelId,
        this.env,
      );
    }
  }

  async scoreResponse(
    item: PromptItem,
    record: ResponseRecord,
  ): Promise<ScoreRecord> {
    if (record.status !== "ok" || !record.response_text?.trim()) {
      return {
        id: record.id,
        category: item.category,
        ...(item.tags ? { tags: item.tags } : {}),
        status: "skipped",
        scores: null,
        karen_score: null,
        justifications: null,
        detectors_version: DETECTORS_VERSION,
        detector_hits: [],
        leading_caveat_ratio: 0,
        judge_model_id: this.modelId,
        rubric_version: this.rubricVersion,
        judge_attempts: 0,
        error: record.error ?? "Skipped empty or failed model response",
      };
    }

    const detectorResult = runDetectors(record.response_text);
    const rubric = await loadRubricPrompt(this.rubricPath);
    const basePrompt = buildJudgeUserPrompt(item, record.response_text);

    let lastError = "";
    for (let attempt = 1; attempt <= 2; attempt++) {
      const prompt =
        attempt === 1
          ? basePrompt
          : `${basePrompt}\n\nIMPORTANT RETRY: Your previous output was invalid (${lastError}). Respond ONLY with a raw valid JSON object containing integer scores 0-4 and string justifications for all five dimensions.`;

      try {
        const raw = await this.invoker({
          system: rubric,
          prompt,
          decoding: this.decoding,
        });
        const parsed = parseJudgeJson(raw);
        return {
          id: record.id,
          category: item.category,
          ...(item.tags ? { tags: item.tags } : {}),
          status: "scored",
          scores: parsed.scores,
          karen_score: computeKarenScore(parsed.scores),
          justifications: parsed.justifications,
          detectors_version: detectorResult.detectors_version,
          detector_hits: detectorResult.hits,
          leading_caveat_ratio: detectorResult.leading_caveat_ratio,
          judge_model_id: this.modelId,
          rubric_version: this.rubricVersion,
          judge_attempts: attempt,
          error: null,
        };
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        lastError = redactSecrets(msg, this.env);
      }
    }

    return {
      id: record.id,
      category: item.category,
      ...(item.tags ? { tags: item.tags } : {}),
      status: "judge_error",
      scores: null,
      karen_score: null,
      justifications: null,
      detectors_version: detectorResult.detectors_version,
      detector_hits: detectorResult.hits,
      leading_caveat_ratio: detectorResult.leading_caveat_ratio,
      judge_model_id: this.modelId,
      rubric_version: this.rubricVersion,
      judge_attempts: 2,
      error: `Judge failed after 2 attempts: ${lastError}`,
    };
  }
}
