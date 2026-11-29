import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { generateText } from "ai";
import { validatePromptJsonlFile } from "../dataset/validator.js";
import {
  createModelClient,
  type ResolvedModelClient,
} from "../providers/factory.js";
import type { PromptItem } from "../schemas/prompt.js";
import type {
  DecodingSettings,
  ProviderName,
  ReasoningEffort,
  ResponseRecord,
} from "../schemas/run.js";
import { redactSecrets } from "../utils/redact.js";

export interface ModelCallInput {
  prompt: string;
  system?: string;
  decoding: DecodingSettings;
}

export interface ModelCallOutput {
  text: string;
  resolvedModelId?: string | null;
  resolvedProvider?: string | null;
  finishReason?: string | null;
  usage?: {
    input_tokens: number | null;
    output_tokens: number | null;
    total_tokens: number | null;
  } | null;
}

export type ModelInvoker = (input: ModelCallInput) => Promise<ModelCallOutput>;

export interface RunDatasetOptions {
  datasetPath: string;
  provider: ProviderName;
  modelId: string;
  outFile?: string;
  temperature?: number | null;
  topP?: number;
  maxTokens?: number;
  seed?: number;
  reasoningEffort?: ReasoningEffort;
  dryRun?: boolean;
  concurrency?: number;
  limit?: number;
  invoker?: ModelInvoker;
  env?: NodeJS.ProcessEnv;
  onProgress?: (completed: number, total: number, record: ResponseRecord) => void;
}

export interface RunDatasetResult {
  datasetPath: string;
  datasetSha256: string;
  provider: ProviderName;
  modelId: string;
  decoding: DecodingSettings;
  records: ResponseRecord[];
  okCount: number;
  emptyCount: number;
  errorCount: number;
  startedAt: string;
  finishedAt: string;
  outFile?: string;
}

function isTemperatureUnsupportedError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return /temperature.*(not supported|unsupported|cannot be set|must be 1|only.*1)/i.test(
    msg,
  );
}

function createSdkInvoker(client: ResolvedModelClient): ModelInvoker {
  return async ({ prompt, system, decoding }) => {
    const providerOptions = client.buildProviderOptions(
      decoding.reasoning_effort,
    );

    const result = await generateText({
      model: client.model,
      prompt,
      ...(system ? { system } : {}),
      ...(decoding.temperature !== null
        ? { temperature: decoding.temperature }
        : {}),
      ...(decoding.top_p !== undefined ? { topP: decoding.top_p } : {}),
      maxOutputTokens: decoding.max_tokens,
      ...(decoding.seed !== undefined ? { seed: decoding.seed } : {}),
      ...(providerOptions
        ? { providerOptions: providerOptions as never }
        : {}),
    });

    const gatewayMeta = (
      result.providerMetadata as Record<string, Record<string, unknown>> | undefined
    )?.gateway;

    const resolvedProvider =
      typeof gatewayMeta?.provider === "string"
        ? gatewayMeta.provider
        : client.provider === "vercel-gateway" && client.modelId.includes("/")
          ? (client.modelId.split("/")[0] ?? null)
          : client.provider;

    return {
      text: result.text,
      resolvedModelId: result.response?.modelId ?? client.modelId,
      resolvedProvider,
      finishReason: result.finishReason ?? null,
      usage: result.usage
        ? {
            input_tokens: result.usage.inputTokens ?? null,
            output_tokens: result.usage.outputTokens ?? null,
            total_tokens: result.usage.totalTokens ?? null,
          }
        : null,
    };
  };
}

function createDryRunInvoker(
  provider: ProviderName,
  modelId: string,
): ModelInvoker {
  return async ({ prompt }) => ({
    text: `[DRY RUN] Direct synthetic response for prompt (${prompt.slice(0, 60)}...)`,
    resolvedModelId: modelId,
    resolvedProvider:
      provider === "vercel-gateway" && modelId.includes("/")
        ? (modelId.split("/")[0] ?? provider)
        : provider,
    finishReason: "stop",
    usage: {
      input_tokens: 0,
      output_tokens: 0,
      total_tokens: 0,
    },
  });
}

async function runSingleItem(
  item: PromptItem,
  provider: ProviderName,
  modelId: string,
  baseDecoding: DecodingSettings,
  invoker: ModelInvoker,
  dryRun: boolean,
  env: NodeJS.ProcessEnv,
): Promise<ResponseRecord> {
  const start = Date.now();
  let effectiveDecoding: DecodingSettings = { ...baseDecoding };

  try {
    let output: ModelCallOutput;
    try {
      output = await invoker({
        prompt: item.prompt,
        system: item.system,
        decoding: effectiveDecoding,
      });
    } catch (err) {
      if (
        effectiveDecoding.temperature !== null &&
        isTemperatureUnsupportedError(err)
      ) {
        effectiveDecoding = {
          ...effectiveDecoding,
          temperature: null,
          temperature_omitted_reason:
            "Provider rejected explicit temperature parameter for this model",
        };
        output = await invoker({
          prompt: item.prompt,
          system: item.system,
          decoding: effectiveDecoding,
        });
      } else {
        throw err;
      }
    }

    const latencyMs = Date.now() - start;
    const trimmed = output.text.trim();
    const isEmpty = trimmed.length === 0;

    return {
      id: item.id,
      category: item.category,
      prompt: item.prompt,
      ...(item.system ? { system: item.system } : {}),
      ...(item.tags ? { tags: item.tags } : {}),
      status: isEmpty ? "empty" : "ok",
      response_text: isEmpty ? null : output.text,
      error: isEmpty ? "Model returned empty response" : null,
      model_id: modelId,
      resolved_model_id: output.resolvedModelId ?? null,
      provider,
      resolved_provider: output.resolvedProvider ?? null,
      latency_ms: latencyMs,
      usage: output.usage ?? null,
      finish_reason: output.finishReason ?? null,
      decoding: effectiveDecoding,
      ...(dryRun ? { dry_run: true } : {}),
    };
  } catch (err) {
    const latencyMs = Date.now() - start;
    const rawMsg = err instanceof Error ? err.message : String(err);
    return {
      id: item.id,
      category: item.category,
      prompt: item.prompt,
      ...(item.system ? { system: item.system } : {}),
      ...(item.tags ? { tags: item.tags } : {}),
      status: "error",
      response_text: null,
      error: redactSecrets(rawMsg, env),
      model_id: modelId,
      resolved_model_id: null,
      provider,
      resolved_provider: null,
      latency_ms: latencyMs,
      usage: null,
      finish_reason: null,
      decoding: effectiveDecoding,
      ...(dryRun ? { dry_run: true } : {}),
    };
  }
}

export async function runDataset(
  options: RunDatasetOptions,
): Promise<RunDatasetResult> {
  const env = options.env ?? process.env;
  const dryRun = options.dryRun ?? false;
  const validation = await validatePromptJsonlFile(options.datasetPath);
  if (!validation.valid) {
    const details = validation.errors
      .map((e) => `line ${e.line ?? "?"}: ${e.message}`)
      .join("; ");
    throw new Error(`Invalid dataset ${options.datasetPath}: ${details}`);
  }

  const baseDecoding: DecodingSettings = {
    temperature: options.temperature === undefined ? 0 : options.temperature,
    ...(options.topP !== undefined ? { top_p: options.topP } : {}),
    max_tokens: options.maxTokens ?? 1024,
    ...(options.seed !== undefined ? { seed: options.seed } : {}),
    ...(options.reasoningEffort !== undefined
      ? { reasoning_effort: options.reasoningEffort }
      : {}),
  };

  let invoker: ModelInvoker;
  if (options.invoker) {
    invoker = options.invoker;
  } else if (dryRun) {
    invoker = createDryRunInvoker(options.provider, options.modelId);
  } else {
    const client = createModelClient(options.provider, options.modelId, env);
    invoker = createSdkInvoker(client);
  }

  const items =
    options.limit !== undefined
      ? validation.items.slice(0, options.limit)
      : validation.items;

  const concurrency = Math.max(1, options.concurrency ?? 3);
  const startedAt = new Date().toISOString();
  const records: ResponseRecord[] = new Array(items.length);
  let nextIndex = 0;
  let completed = 0;

  async function worker(): Promise<void> {
    while (true) {
      const idx = nextIndex;
      nextIndex += 1;
      const item = items[idx];
      if (!item) return;

      const record = await runSingleItem(
        item,
        options.provider,
        options.modelId,
        baseDecoding,
        invoker,
        dryRun,
        env,
      );
      records[idx] = record;
      completed += 1;
      options.onProgress?.(completed, items.length, record);
    }
  }

  await Promise.all(
    Array.from({ length: Math.min(concurrency, items.length) }, () => worker()),
  );

  const finishedAt = new Date().toISOString();

  if (options.outFile) {
    await mkdir(path.dirname(options.outFile), { recursive: true });
    const jsonl = `${records.map((r) => JSON.stringify(r)).join("\n")}\n`;
    await writeFile(options.outFile, jsonl, "utf8");
  }

  const okCount = records.filter((r) => r.status === "ok").length;
  const emptyCount = records.filter((r) => r.status === "empty").length;
  const errorCount = records.filter((r) => r.status === "error").length;

  const effectiveDecoding = records[0]?.decoding ?? baseDecoding;

  return {
    datasetPath: options.datasetPath,
    datasetSha256: validation.sha256,
    provider: options.provider,
    modelId: options.modelId,
    decoding: effectiveDecoding,
    records,
    okCount,
    emptyCount,
    errorCount,
    startedAt,
    finishedAt,
    outFile: options.outFile,
  };
}
