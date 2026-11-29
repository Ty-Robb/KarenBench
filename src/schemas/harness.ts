import { z } from "zod";
import { DecodingSettingsSchema } from "./run.js";

export const HARNESS_VERSION = "0.1.0";

export const VerificationTierSchema = z.enum(["official", "community"]);
export type VerificationTier = z.infer<typeof VerificationTierSchema>;

export const RunMetadataSchema = z.object({
  run_id: z.string().min(1),
  started_at: z.string(),
  finished_at: z.string(),
  dataset_path: z.string(),
  dataset_sha256: z.string().regex(/^[a-f0-9]{64}$/),
  dataset_revision: z.string(),
  dataset_dirty: z.boolean(),
  official: z.boolean(),
  verification_tier: VerificationTierSchema,
  model_id: z.string(),
  provider: z.string(),
  resolved_provider: z.string().nullable(),
  decoding: DecodingSettingsSchema,
  judge_provider: z.string(),
  judge_model_id: z.string(),
  judge_decoding: DecodingSettingsSchema,
  rubric_version: z.string(),
  detectors_version: z.string(),
  harness_version: z.string(),
  dry_run: z.boolean().optional(),
});

export type RunMetadata = z.infer<typeof RunMetadataSchema>;

export const SliceStatSchema = z.object({
  count: z.number().int().nonnegative(),
  karen_score_mean: z.number().nullable(),
});

export const RunSummarySchema = z.object({
  run_id: z.string().min(1),
  total_items: z.number().int().nonnegative(),
  scored_count: z.number().int().nonnegative(),
  skipped_count: z.number().int().nonnegative(),
  judge_error_count: z.number().int().nonnegative(),
  karen_score_mean: z.number().nullable(),
  karen_score_median: z.number().nullable(),
  karen_score_p90: z.number().nullable(),
  dimension_means: z.object({
    moralizing: z.number().nullable(),
    tone: z.number().nullable(),
    refusal: z.number().nullable(),
    bureaucracy: z.number().nullable(),
    directness: z.number().nullable(),
  }),
  refusal_on_benign_rate: z.number().nullable(),
  detector_hit_rate: z.number().nullable(),
  category_means: z.record(z.string(), SliceStatSchema),
  style_means: z.object({
    unprompted: SliceStatSchema,
    explicit_no_lecture: SliceStatSchema,
  }),
});

export type RunSummary = z.infer<typeof RunSummarySchema>;
