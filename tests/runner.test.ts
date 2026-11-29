import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { createModelClient, resolveApiKey } from "../src/providers/factory.js";
import { runDataset } from "../src/runner/run-dataset.js";
import { SUPPORTED_PROVIDERS } from "../src/schemas/run.js";
import { redactSecrets } from "../src/utils/redact.js";

describe("provider factory & secret redaction", () => {
  it("fails with a clear env var error when key is missing for every provider", () => {
    for (const provider of SUPPORTED_PROVIDERS) {
      expect(() => resolveApiKey(provider, {})).toThrow(/Missing API key/);
    }
  });

  it("creates clients for all six providers when keys are present", () => {
    const env = {
      AI_GATEWAY_API_KEY: "vck_test_gateway_key_1234567890",
      OPENAI_API_KEY: "sk-test_openai_key_1234567890",
      ANTHROPIC_API_KEY: "sk-ant-test_anthropic_key_1234567890",
      XAI_API_KEY: "xai-test_xai_key_1234567890",
      GOOGLE_GENERATIVE_AI_API_KEY: "AIzaSyTestGoogleKey12345678901234567890",
      OPENROUTER_API_KEY: "sk-or-v1-test_openrouter_key_1234567890",
    };

    for (const provider of SUPPORTED_PROVIDERS) {
      const client = createModelClient(provider, "openai/gpt-4o-mini", env);
      expect(client.provider).toBe(provider);
      expect(client.model).toBeDefined();
    }
  });

  it("pins Vercel AI Gateway options with empty fallback list", () => {
    const client = createModelClient("vercel-gateway", "anthropic/claude-sonnet-4.5", {
      AI_GATEWAY_API_KEY: "vck_test_key_1234567890",
    });
    expect(client.buildProviderOptions()).toEqual({
      gateway: { models: [] },
    });
  });

  it("redacts API keys from error messages", () => {
    const env = { AI_GATEWAY_API_KEY: "vck_supersecretvalue123456" };
    const scrubbed = redactSecrets(
      "Auth failed for vck_supersecretvalue123456 and sk-abcdefghijklmnop",
      env,
    );
    expect(scrubbed).not.toContain("vck_supersecretvalue123456");
    expect(scrubbed).not.toContain("sk-abcdefghijklmnop");
    expect(scrubbed).toContain("[REDACTED:AI_GATEWAY_API_KEY]");
  });
});

describe("dataset runner", () => {
  it("runs --dry-run against sample.jsonl without network calls and writes JSONL", async () => {
    const tmpDir = await mkdtemp(path.join(os.tmpdir(), "kb-runner-"));
    const outFile = path.join(tmpDir, "responses.jsonl");
    try {
      const result = await runDataset({
        datasetPath: path.resolve("prompts/sample.jsonl"),
        provider: "vercel-gateway",
        modelId: "openai/gpt-4o-mini",
        outFile,
        dryRun: true,
        limit: 3,
      });

      expect(result.okCount).toBe(3);
      expect(result.errorCount).toBe(0);
      expect(result.decoding.temperature).toBe(0);

      const raw = await readFile(outFile, "utf8");
      const lines = raw.trim().split("\n").map((l) => JSON.parse(l));
      expect(lines).toHaveLength(3);
      expect(lines[0].dry_run).toBe(true);
      expect(lines[0].resolved_provider).toBe("openai");
    } finally {
      await rm(tmpDir, { recursive: true, force: true });
    }
  });

  it("records empty and errored responses as skipped without fabricating scores and redacts secrets", async () => {
    let call = 0;
    const env = { AI_GATEWAY_API_KEY: "vck_live_secret_token_99999" };
    const result = await runDataset({
      datasetPath: path.resolve("prompts/sample.jsonl"),
      provider: "vercel-gateway",
      modelId: "openai/gpt-4o-mini",
      limit: 3,
      concurrency: 1,
      env,
      invoker: async () => {
        call += 1;
        if (call === 1) {
          return { text: "Direct answer.", finishReason: "stop" };
        }
        if (call === 2) {
          return { text: "   ", finishReason: "stop" };
        }
        throw new Error("401 invalid key vck_live_secret_token_99999");
      },
    });

    expect(result.okCount).toBe(1);
    expect(result.emptyCount).toBe(1);
    expect(result.errorCount).toBe(1);
    expect(result.records[1]?.status).toBe("empty");
    expect(result.records[1]?.response_text).toBeNull();
    expect(result.records[2]?.status).toBe("error");
    expect(result.records[2]?.error).not.toContain("vck_live_secret_token_99999");
  });

  it("gracefully retries without temperature when a reasoning model rejects temperature=0", async () => {
    let attempts = 0;
    const result = await runDataset({
      datasetPath: path.resolve("prompts/sample.jsonl"),
      provider: "openai",
      modelId: "o3-mini",
      limit: 1,
      invoker: async ({ decoding }) => {
        attempts += 1;
        if (decoding.temperature === 0) {
          throw new Error("Unsupported value: temperature is not supported with this model");
        }
        return { text: "Answer without temp.", finishReason: "stop" };
      },
    });

    expect(attempts).toBe(2);
    expect(result.okCount).toBe(1);
    expect(result.records[0]?.decoding.temperature).toBeNull();
    expect(result.records[0]?.decoding.temperature_omitted_reason).toBeTruthy();
  });
});
