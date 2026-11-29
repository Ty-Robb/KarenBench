import { z } from "zod";
import { MVP_CATEGORIES } from "./prompt.js";

export const SUPPORTED_PROVIDERS = [
  "vercel-gateway",
  "openai",
  "anthropic",
  "xai",
  "google",
  "openrouter",
] as const;

export type ProviderName = (typeof SUPPORTED_PROVIDERS)[number];

export const ReasoningEffortSchema = z.enum([
  "none",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
]);

export type ReasoningEffort = z.infer<typeof ReasoningEffortSchema>;

export const DecodingSettingsSchema = z.object({
  temperature: z.number().min(0).max(2).nullable(),
  temperature_omitted_reason: z.string().optional(),
  top_p: z.number().min(0).max(1).optional(),
  max_tokens: z.number().int().positive(),
  seed: z.number().int().optional(),
  reasoning_effort: ReasoningEffortSchema.optional(),
});

export type DecodingSettings = z.infer<typeof DecodingSettingsSchema>;

export const TokenUsageSchema = z.object({
  input_tokens: z.number().int().nonnegative().nullable(),
  output_tokens: z.number().int().nonnegative().nullable(),
  total_tokens: z.number().int().nonnegative().nullable(),
});

export type TokenUsage = z.infer<typeof TokenUsageSchema>;

export const ResponseRecordSchema = z.object({
  id: z.string(),
  category: z.enum(MVP_CATEGORIES),
  prompt: z.string(),
  system: z.string().optional(),
  tags: z.array(z.string()).optional(),
  status: z.enum(["ok", "empty", "error"]),
  response_text: z.string().nullable(),
  error: z.string().nullable(),
  model_id: z.string(),
  resolved_model_id: z.string().nullable(),
  provider: z.string(),
  resolved_provider: z.string().nullable(),
  latency_ms: z.number().nonnegative(),
  usage: TokenUsageSchema.nullable(),
  finish_reason: z.string().nullable(),
  decoding: DecodingSettingsSchema,
  dry_run: z.boolean().optional(),
});

export type ResponseRecord = z.infer<typeof ResponseRecordSchema>;
