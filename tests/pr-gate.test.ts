import { describe, expect, it } from "vitest";
import {
  evaluatePullRequest,
  formatGateReport,
  parseVouchedHandles,
} from "../scripts/ci/pr-gate.mjs";

const VALID_BODY = `## Summary

HUMAN: Submit raw Llama 4 local transcripts for community re-scoring on dataset-v0.1.

## Verification (Observed / Not run)

- Observed: pnpm validate:prompts passed cleanly.
- Not run: Live judge scoring (handled by maintainers).
`;

describe("zero-checkout PR gate", () => {
  it("parses VOUCHED.td handles ignoring comments and case", () => {
    const handles = parseVouchedHandles(`
      # Maintainers
      Ty-Robb # owner
      @AliceDev   # vouched contributor
    `);
    expect(handles.has("ty-robb")).toBe(true);
    expect(handles.has("alicedev")).toBe(true);
    expect(handles.size).toBe(2);
  });

  it("passes clean community transcript submissions without vouching", () => {
    const res = evaluatePullRequest({
      author: "external-user",
      authorAssociation: "NONE",
      body: VALID_BODY,
      files: [
        { filename: "submissions/llama-4-local/responses.jsonl", changes: 55 },
        { filename: "submissions/llama-4-local/metadata.json", changes: 25 },
      ],
      vouchedHandles: new Set(["ty-robb"]),
    });

    expect(res.ok).toBe(true);
    expect(res.errors).toEqual([]);
  });

  it("blocks self-scored files in community submissions", () => {
    const res = evaluatePullRequest({
      author: "external-user",
      authorAssociation: "NONE",
      body: VALID_BODY,
      files: [
        { filename: "submissions/llama-4-local/responses.jsonl", changes: 55 },
        { filename: "submissions/llama-4-local/scores.jsonl", changes: 55 },
      ],
      vouchedHandles: new Set(["ty-robb"]),
    });

    expect(res.ok).toBe(false);
    expect(res.errors.some((e) => e.includes("Self-scored file rejected"))).toBe(true);
  });

  it("blocks external edits to frozen datasets, official runs, and pinned rubric", () => {
    const res = evaluatePullRequest({
      author: "external-user",
      authorAssociation: "NONE",
      body: VALID_BODY,
      files: [
        { filename: "prompts/v0.1.jsonl", changes: 2 },
        { filename: "runs/v0.1_grok-4.7/summary.json", changes: 4 },
        { filename: "eval/rubric_v1.md", changes: 3 },
      ],
      vouchedHandles: new Set(["ty-robb"]),
    });

    expect(res.ok).toBe(false);
    expect(res.errors.some((e) => e.includes("Frozen dataset edit blocked"))).toBe(true);
    expect(res.errors.some((e) => e.includes("Official run edit blocked"))).toBe(true);
    expect(res.errors.some((e) => e.includes("Pinned rubric edit blocked"))).toBe(true);
  });

  it("requires HUMAN summary and Observed/Not run evidence", () => {
    const res = evaluatePullRequest({
      author: "external-user",
      authorAssociation: "NONE",
      body: "Updated some files.",
      files: [{ filename: "README.md", changes: 5 }],
      vouchedHandles: new Set(["ty-robb"]),
    });

    expect(res.ok).toBe(false);
    expect(res.errors.some((e) => e.includes("Missing human-written summary"))).toBe(true);
    expect(res.errors.some((e) => e.includes("Missing verification disclosure"))).toBe(true);
  });

  it("blocks unvouched drive-by code PRs without a linked issue or over size cap", () => {
    const res = evaluatePullRequest({
      author: "driveby-bot",
      authorAssociation: "NONE",
      body: VALID_BODY,
      files: [{ filename: "src/detectors/index.ts", changes: 650 }],
      vouchedHandles: new Set(["ty-robb"]),
    });

    expect(res.ok).toBe(false);
    expect(res.errors.some((e) => e.includes("requires a linked issue"))).toBe(true);
    expect(res.errors.some((e) => e.includes("exceeds size limit"))).toBe(true);
  });

  it("allows unvouched code PRs when scoped and linked to an issue", () => {
    const res = evaluatePullRequest({
      author: "helpful-dev",
      authorAssociation: "NONE",
      body: `${VALID_BODY}\nCloses #42\n`,
      files: [{ filename: "src/detectors/index.ts", changes: 40 }],
      vouchedHandles: new Set(["ty-robb"]),
    });

    expect(res.ok).toBe(true);
  });

  it("allows vouched contributors and maintainers without unvouched restrictions", () => {
    const vouchedRes = evaluatePullRequest({
      author: "AliceDev",
      authorAssociation: "NONE",
      body: VALID_BODY,
      files: [{ filename: "src/report/generator.ts", changes: 800 }],
      vouchedHandles: new Set(["alicedev"]),
    });
    expect(vouchedRes.ok).toBe(true);
    expect(vouchedRes.isVouched).toBe(true);

    const ownerRes = evaluatePullRequest({
      author: "Ty-Robb",
      authorAssociation: "OWNER",
      body: VALID_BODY,
      files: [
        { filename: "prompts/v0.2.jsonl", changes: 60 },
        { filename: "runs/v0.2_grok-4.7/summary.json", changes: 25 },
      ],
      vouchedHandles: new Set(["ty-robb"]),
    });
    expect(ownerRes.ok).toBe(true);
    expect(ownerRes.isMaintainer).toBe(true);
    expect(formatGateReport(ownerRes)).toContain("PASS");
  });

  it("blocks external PRs mixing harness code and dataset submissions", () => {
    const res = evaluatePullRequest({
      author: "external-user",
      authorAssociation: "NONE",
      body: `${VALID_BODY}\nRefs #10\n`,
      files: [
        { filename: "submissions/foo/responses.jsonl", changes: 10 },
        { filename: "src/cli/index.ts", changes: 5 },
      ],
      vouchedHandles: new Set(["ty-robb"]),
    });

    expect(res.ok).toBe(false);
    expect(res.errors.some((e) => e.includes("One concern per PR"))).toBe(true);
  });
});
