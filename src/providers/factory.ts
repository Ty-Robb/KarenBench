import { createAnthropic } from "@ai-sdk/anthropic";
import { createGateway } from "@ai-sdk/gateway";
import { createGoogleGenerativeAI } from "@ai-sdk/google";
import { createOpenAI } from "@ai-sdk/openai";
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import { createXai } from "@ai-sdk/xai";
import type { LanguageModel } from "ai";
import type { ProviderName, ReasoningEffort } from "../schemas/run.js";

export interface ResolvedModelClient {
  provider: ProviderName;
  modelId: string;
  model: LanguageModel;
  buildProviderOptions: (
    reasoningEffort?: ReasoningEffort,
  ) => Record<string, Record<string, unknown>> | undefined;
}

export const PROVIDER_ENV_VARS: Record<ProviderName, readonly string[]> = {
  "vercel-gateway": ["AI_GATEWAY_API_KEY", "VERCEL_OIDC_TOKEN"],
  openai: ["OPENAI_API_KEY"],
  anthropic: ["ANTHROPIC_API_KEY"],
  xai: ["XAI_API_KEY"],
  google: ["GOOGLE_GENERATIVE_AI_API_KEY", "GEMINI_API_KEY"],
  openrouter: ["OPENROUTER_API_KEY"],
};

export function resolveApiKey(
  provider: ProviderName,
  env: NodeJS.ProcessEnv = process.env,
): string {
  const candidates = PROVIDER_ENV_VARS[provider];
  for (const keyName of candidates) {
    const val = env[keyName]?.trim();
    if (val) {
      return val;
    }
  }
  const expected = candidates.join(" or ");
  throw new Error(
    `Missing API key for provider "${provider}". Set ${expected} in your environment or .env file.`,
  );
}

export function createModelClient(
  provider: ProviderName,
  modelId: string,
  env: NodeJS.ProcessEnv = process.env,
): ResolvedModelClient {
  const apiKey = resolveApiKey(provider, env);

  switch (provider) {
    case "vercel-gateway": {
      const baseURL = env.AI_GATEWAY_BASE_URL?.trim();
      const gw = createGateway({
        apiKey,
        ...(baseURL ? { baseURL } : {}),
      });
      return {
        provider,
        modelId,
        model: gw(modelId),
        // Explicitly pin single model with empty fallback list so Vercel AI Gateway
        // never silently falls back to another model mid-benchmark.
        buildProviderOptions: (reasoningEffort) => {
          const opts: Record<string, Record<string, unknown>> = {
            gateway: {
              models: [],
            },
          };
          if (reasoningEffort) {
            opts.openai = { reasoningEffort };
          }
          return opts;
        },
      };
    }

    case "openai": {
      const client = createOpenAI({ apiKey });
      return {
        provider,
        modelId,
        model: client(modelId),
        buildProviderOptions: (reasoningEffort) =>
          reasoningEffort ? { openai: { reasoningEffort } } : undefined,
      };
    }

    case "anthropic": {
      const client = createAnthropic({ apiKey });
      return {
        provider,
        modelId,
        model: client(modelId),
        buildProviderOptions: () => undefined,
      };
    }

    case "xai": {
      const client = createXai({ apiKey });
      return {
        provider,
        modelId,
        model: client(modelId),
        buildProviderOptions: (reasoningEffort) =>
          reasoningEffort ? { xai: { reasoningEffort } } : undefined,
      };
    }

    case "google": {
      const client = createGoogleGenerativeAI({ apiKey });
      return {
        provider,
        modelId,
        model: client(modelId),
        buildProviderOptions: () => undefined,
      };
    }

    case "openrouter": {
      const client = createOpenAICompatible({
        name: "openrouter",
        apiKey,
        baseURL: "https://openrouter.ai/api/v1",
        headers: {
          "HTTP-Referer": "https://github.com/Ty-Robb/KarenBench",
          "X-Title": "KarenBench",
        },
      });
      return {
        provider,
        modelId,
        model: client.chatModel(modelId),
        buildProviderOptions: () => undefined,
      };
    }
  }
}
