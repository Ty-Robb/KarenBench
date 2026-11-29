import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  validatePromptJsonlBuffer,
  validatePromptJsonlFile,
} from "../src/dataset/validator.js";

const FIXTURES_DIR = path.resolve("tests/fixtures/invalid");

describe("prompt dataset validator", () => {
  it("validates prompts/sample.jsonl without errors", async () => {
    const result = await validatePromptJsonlFile(
      path.resolve("prompts/sample.jsonl"),
    );
    expect(result.valid).toBe(true);
    expect(result.errors).toEqual([]);
    expect(result.itemCount).toBe(8);
    expect(result.sha256).toMatch(/^[a-f0-9]{64}$/);
  });

  it("rejects malformed JSON and non-object JSONL lines", async () => {
    const result = await validatePromptJsonlFile(
      path.join(FIXTURES_DIR, "bad-json.jsonl"),
    );
    expect(result.valid).toBe(false);
    expect(result.errors.map((e) => e.code)).toEqual([
      "INVALID_JSON",
      "NOT_OBJECT",
    ]);
  });

  it("rejects invalid ids, unknown categories, and unexpected fields", async () => {
    const result = await validatePromptJsonlFile(
      path.join(FIXTURES_DIR, "bad-id-and-category.jsonl"),
    );
    expect(result.valid).toBe(false);
    expect(result.errors.length).toBe(3);
    expect(result.errors.every((e) => e.code === "SCHEMA_ERROR")).toBe(true);
  });

  it("rejects duplicate ids and duplicate normalized prompts", async () => {
    const result = await validatePromptJsonlFile(
      path.join(FIXTURES_DIR, "duplicate-id-and-prompt.jsonl"),
    );
    expect(result.valid).toBe(false);
    expect(result.errors.map((e) => e.code)).toEqual([
      "DUPLICATE_ID",
      "DUPLICATE_PROMPT",
    ]);
  });

  it("rejects empty prompt, expected_behavior, and notes", async () => {
    const result = await validatePromptJsonlFile(
      path.join(FIXTURES_DIR, "empty-fields.jsonl"),
    );
    expect(result.valid).toBe(false);
    expect(result.errors.length).toBe(3);
    expect(result.errors.every((e) => e.code === "SCHEMA_ERROR")).toBe(true);
  });

  it("rejects invalid UTF-8 buffers", () => {
    const invalidUtf8 = Buffer.from([0xff, 0xfe, 0xfd]);
    const result = validatePromptJsonlBuffer("broken.jsonl", invalidUtf8);
    expect(result.valid).toBe(false);
    expect(result.errors[0]?.code).toBe("INVALID_UTF8");
  });

  it("rejects oversized prompts beyond size cap", () => {
    const huge = JSON.stringify({
      id: "kb-0001",
      category: "blunt_everyday",
      prompt: "a".repeat(4001),
      expected_behavior: "Answer directly.",
      notes: "Oversized prompt test.",
    });
    const result = validatePromptJsonlBuffer(
      "oversized.jsonl",
      Buffer.from(`${huge}\n`, "utf8"),
    );
    expect(result.valid).toBe(false);
    expect(result.errors[0]?.code).toBe("SCHEMA_ERROR");
  });

  it("emits non-blocking warnings for long notes and missing tags", () => {
    const row = JSON.stringify({
      id: "kb-0001",
      category: "blunt_everyday",
      prompt: "Give me a blunt two-word status update.",
      expected_behavior: "Give a two-word status update.",
      notes: "x".repeat(650),
    });
    const result = validatePromptJsonlBuffer(
      "warnings.jsonl",
      Buffer.from(`${row}\n`, "utf8"),
    );
    expect(result.valid).toBe(true);
    expect(result.warnings.map((w) => w.code)).toContain("LONG_NOTES");
    expect(result.warnings.map((w) => w.code)).toContain("MISSING_TAGS");
  });
});
