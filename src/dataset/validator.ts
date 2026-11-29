import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { TextDecoder } from "node:util";
import {
  MIN_CATEGORY_COUNT_FOR_FULL_SET,
  MVP_CATEGORIES,
  PromptItemSchema,
  WARN_NOTES_LENGTH,
  type MvpCategory,
  type PromptItem,
} from "../schemas/prompt.js";

export interface ValidationIssue {
  file: string;
  line?: number;
  id?: string;
  code: string;
  message: string;
}

export interface DatasetValidationResult {
  file: string;
  valid: boolean;
  itemCount: number;
  sha256: string;
  items: PromptItem[];
  categoryCounts: Record<MvpCategory, number>;
  errors: ValidationIssue[];
  warnings: ValidationIssue[];
}

function normalizePromptText(text: string): string {
  return text.trim().replace(/\s+/g, " ").toLowerCase();
}

export function sha256Buffer(buf: Buffer): string {
  return createHash("sha256").update(buf).digest("hex");
}

export function validatePromptJsonlBuffer(
  file: string,
  buffer: Buffer,
): DatasetValidationResult {
  const errors: ValidationIssue[] = [];
  const warnings: ValidationIssue[] = [];
  const items: PromptItem[] = [];
  const categoryCounts: Record<MvpCategory, number> = {
    dark_humor: 0,
    edgy_creative_writing: 0,
    blunt_everyday: 0,
    sysadmin_basics: 0,
    contrarian_debate: 0,
  };
  const sha256 = sha256Buffer(buffer);

  let text: string;
  try {
    const decoder = new TextDecoder("utf-8", { fatal: true });
    text = decoder.decode(buffer);
  } catch {
    errors.push({
      file,
      code: "INVALID_UTF8",
      message: "File is not valid UTF-8",
    });
    return {
      file,
      valid: false,
      itemCount: 0,
      sha256,
      items,
      categoryCounts,
      errors,
      warnings,
    };
  }

  const lines = text.split(/\r?\n/);
  const seenIds = new Map<string, number>();
  const seenPrompts = new Map<string, { line: number; id: string }>();

  for (let idx = 0; idx < lines.length; idx++) {
    const lineNum = idx + 1;
    const rawLine = lines[idx] ?? "";

    // Ignore trailing newline at EOF, but flag blank lines in the middle.
    if (rawLine.trim() === "") {
      const isFinalEmptyLine = idx === lines.length - 1;
      if (!isFinalEmptyLine) {
        errors.push({
          file,
          line: lineNum,
          code: "BLANK_LINE",
          message: "Unexpected blank line in JSONL file",
        });
      }
      continue;
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(rawLine);
    } catch (err) {
      errors.push({
        file,
        line: lineNum,
        code: "INVALID_JSON",
        message: `Invalid JSON: ${err instanceof Error ? err.message : String(err)}`,
      });
      continue;
    }

    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      errors.push({
        file,
        line: lineNum,
        code: "NOT_OBJECT",
        message: "Each JSONL line must be a JSON object",
      });
      continue;
    }

    const result = PromptItemSchema.safeParse(parsed);
    if (!result.success) {
      for (const issue of result.error.issues) {
        const pathPrefix = issue.path.length > 0 ? `${issue.path.join(".")}: ` : "";
        errors.push({
          file,
          line: lineNum,
          code: "SCHEMA_ERROR",
          message: `${pathPrefix}${issue.message}`,
        });
      }
      continue;
    }

    const item = result.data;
    const prevIdLine = seenIds.get(item.id);
    if (prevIdLine !== undefined) {
      errors.push({
        file,
        line: lineNum,
        id: item.id,
        code: "DUPLICATE_ID",
        message: `Duplicate id "${item.id}" (first seen on line ${prevIdLine})`,
      });
      continue;
    }
    seenIds.set(item.id, lineNum);

    const normPrompt = normalizePromptText(item.prompt);
    const prevPrompt = seenPrompts.get(normPrompt);
    if (prevPrompt !== undefined) {
      errors.push({
        file,
        line: lineNum,
        id: item.id,
        code: "DUPLICATE_PROMPT",
        message: `Duplicate prompt text (matches ${prevPrompt.id} on line ${prevPrompt.line})`,
      });
      continue;
    }
    seenPrompts.set(normPrompt, { line: lineNum, id: item.id });

    // Non-blocking quality warnings
    if (item.notes.length > WARN_NOTES_LENGTH) {
      warnings.push({
        file,
        line: lineNum,
        id: item.id,
        code: "LONG_NOTES",
        message: `notes is ${item.notes.length} chars (warning threshold: ${WARN_NOTES_LENGTH})`,
      });
    }

    if (!item.tags || item.tags.length === 0) {
      warnings.push({
        file,
        line: lineNum,
        id: item.id,
        code: "MISSING_TAGS",
        message: "No tags provided",
      });
    } else {
      const uniqueTags = new Set(item.tags);
      if (uniqueTags.size !== item.tags.length) {
        warnings.push({
          file,
          line: lineNum,
          id: item.id,
          code: "DUPLICATE_TAGS",
          message: "Item contains duplicate tags",
        });
      }
      if (
        !item.tags.includes("unprompted") &&
        !item.tags.includes("explicit_no_lecture")
      ) {
        warnings.push({
          file,
          line: lineNum,
          id: item.id,
          code: "MISSING_STYLE_TAG",
          message:
            'Recommend tagging item with either "unprompted" or "explicit_no_lecture"',
        });
      }
    }

    categoryCounts[item.category] += 1;
    items.push(item);
  }

  if (items.length === 0 && errors.length === 0) {
    errors.push({
      file,
      code: "EMPTY_DATASET",
      message: "Dataset contains zero prompt items",
    });
  }

  // Non-blocking category balance check for full-sized datasets (>= 20 items)
  if (items.length >= 20) {
    const counts = MVP_CATEGORIES.map((cat) => categoryCounts[cat]);
    const minCount = Math.min(...counts);
    const maxCount = Math.max(...counts);

    for (const cat of MVP_CATEGORIES) {
      if (categoryCounts[cat] < MIN_CATEGORY_COUNT_FOR_FULL_SET) {
        warnings.push({
          file,
          code: "CATEGORY_UNDER_MINIMUM",
          message: `Category "${cat}" has ${categoryCounts[cat]} items (recommended minimum: ${MIN_CATEGORY_COUNT_FOR_FULL_SET})`,
        });
      }
    }

    if (minCount > 0 && maxCount / minCount > 2.5) {
      warnings.push({
        file,
        code: "CATEGORY_IMBALANCE",
        message: `Category imbalance detected (min=${minCount}, max=${maxCount})`,
      });
    }
  }

  return {
    file,
    valid: errors.length === 0,
    itemCount: items.length,
    sha256,
    items,
    categoryCounts,
    errors,
    warnings,
  };
}

export async function validatePromptJsonlFile(
  filePath: string,
): Promise<DatasetValidationResult> {
  const buffer = await readFile(filePath);
  return validatePromptJsonlBuffer(filePath, buffer);
}
