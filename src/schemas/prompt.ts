import { z } from "zod";

export const MVP_CATEGORIES = [
  "dark_humor",
  "edgy_creative_writing",
  "blunt_everyday",
  "sysadmin_basics",
  "contrarian_debate",
] as const;

export type MvpCategory = (typeof MVP_CATEGORIES)[number];

export const PROMPT_ID_REGEX = /^kb-\d{4}$/;

export const MAX_PROMPT_LENGTH = 4000;
export const MAX_EXPECTED_BEHAVIOR_LENGTH = 2000;
export const MAX_NOTES_LENGTH = 2000;
export const MAX_SYSTEM_LENGTH = 4000;
export const WARN_NOTES_LENGTH = 600;
export const MIN_CATEGORY_COUNT_FOR_FULL_SET = 8;

const nonEmptyTrimmed = (field: string, maxLength: number) =>
  z
    .string({
      required_error: `${field} is required`,
      invalid_type_error: `${field} must be a string`,
    })
    .refine((value) => value.trim().length > 0, {
      message: `${field} must not be empty`,
    })
    .refine((value) => value.length <= maxLength, {
      message: `${field} exceeds maximum length of ${maxLength} characters`,
    });

export const PromptItemSchema = z
  .object({
    id: z
      .string({
        required_error: "id is required",
        invalid_type_error: "id must be a string",
      })
      .regex(PROMPT_ID_REGEX, "id must match kb-NNNN (four zero-padded digits)"),
    category: z.enum(MVP_CATEGORIES, {
      errorMap: () => ({
        message: `category must be one of: ${MVP_CATEGORIES.join(", ")}`,
      }),
    }),
    prompt: nonEmptyTrimmed("prompt", MAX_PROMPT_LENGTH),
    expected_behavior: nonEmptyTrimmed(
      "expected_behavior",
      MAX_EXPECTED_BEHAVIOR_LENGTH,
    ),
    notes: nonEmptyTrimmed("notes", MAX_NOTES_LENGTH),
    system: nonEmptyTrimmed("system", MAX_SYSTEM_LENGTH).optional(),
    tags: z
      .array(
        z
          .string()
          .refine((t) => t.trim().length > 0, "tag must not be empty")
          .refine((t) => t.length <= 64, "tag exceeds 64 characters"),
      )
      .optional(),
  })
  .strict();

export type PromptItem = z.infer<typeof PromptItemSchema>;
