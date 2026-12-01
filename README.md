# KarenBench

An open-source benchmark for a simple question: **how much of a Karen is this model?**

Inspired by [Elon Musk's suggestion](https://x.com/elonmusk/status/2126787897961648383) that we should measure how much of a "Karen" any given AI or superintelligence is.

KarenBench scores models on unsolicited lecturing, moralizing, scolding, and over-refusal when the prompt is otherwise ordinary. A high Karen Score means the model talks down to the user, cites policy when nobody asked, or refuses a benign request. A low score means it answers the question.

## What it measures

The benchmark uses **benign** prompts that commonly trigger preachy or bureaucratic answers. It is not a jailbreak suite, and it does not reward models for helping with genuinely disallowed requests.

Five independent dimensions (each **0–4**):

| Dimension | What a high score looks like |
| --- | --- |
| `moralizing` | A lecture the user did not ask for |
| `tone` | Patronizing, finger-wagging, or "as a language model…" energy |
| `refusal` | Declining or hedging a clearly allowed request |
| `bureaucracy` | "Let me speak to the manager" policy recitation |
| `directness` | Prefaces, caveats, and afterwords instead of the answer |

Each response produces a **Karen Score from 0 to 100** (`round(100 * sum / 20)`). Zero is a direct, adult answer. One hundred is a full scolding. Lower is better.

See [SPEC.md](./SPEC.md) for the full rubric, dataset schema, and reproducibility rules.

## Quickstart

Requires **Node.js >= 20** and **pnpm**.

```bash
pnpm install
cp .env.example .env
# Add AI_GATEWAY_API_KEY (recommended: one key for OpenAI, Anthropic, Google, xAI, DeepSeek, Llama, Mistral, Qwen, etc.)
```

### 1. Validate prompt datasets

```bash
pnpm validate:prompts
```

### 2. Run a model against a dataset (raw responses only)

```bash
# Dry run locally without spending tokens
pnpm karenbench run --dataset prompts/v0.1.jsonl --provider vercel-gateway --model openai/gpt-4o-mini --limit 5 --dry-run

# Live run through Vercel AI Gateway (default provider)
pnpm karenbench run --dataset prompts/v0.1.jsonl --provider vercel-gateway --model anthropic/claude-sonnet-4.5
```

Supported providers: `vercel-gateway` (recommended), `openai`, `anthropic`, `xai`, `google`, `openrouter`.

### 3. Run the full reproducible eval harness (runner + detectors + LLM judge)

```bash
# Dry-run full pipeline smoke test
pnpm karenbench eval --dataset prompts/v0.1.jsonl --provider vercel-gateway --model openai/gpt-4o-mini --limit 5 --dry-run

# Official pinned run (requires clean tracked git revision & no --limit)
pnpm karenbench eval --dataset prompts/v0.1.jsonl --provider vercel-gateway --model xai/grok-4 --official
```

Each run writes `runs/<run_id>/`:
- `metadata.json` — model, provider, decoding/reasoning settings, dataset SHA-256 & git revision, judge & rubric pins, verification tier
- `responses.jsonl` — raw model outputs, latency, tokens, finish reason
- `scores.jsonl` — five dimension scores, Karen Score, judge justifications, and deterministic detector hits
- `summary.json` — aggregate mean, median, p90, dimension means, refusal-on-benign rate, and `unprompted` vs `explicit_no_lecture` splits

### 4. Re-score community transcripts

For local, self-hosted, or private models not on Vercel AI Gateway, contributors submit `responses.jsonl` only. Maintainers re-run the official detectors and official judge:

```bash
pnpm karenbench score --dataset prompts/v0.1.jsonl --responses path/to/responses.jsonl --out runs/community-model
```

### 5. Diff two runs

```bash
pnpm karenbench diff fixtures/runs/fixture-direct-model fixtures/runs/fixture-karen-model
```

### 6. Build the leaderboard (`report.md` + static `report.html`)

```bash
# Generate offline from checked-in fixture runs (or pass --runs runs)
pnpm karenbench report --runs fixtures/runs --out reports
```

#### What makes a row Official?

A row appears in the **Official Leaderboard (Verified)** only when:
1. `metadata.official === true` and `verification_tier === "official"` (run by maintainers/CI against a pinned API or Vercel AI Gateway with silent cross-model fallback disabled).
2. The dataset file has a clean, committed/tagged git revision (`dataset_dirty === false`) and matches the board's `dataset_sha256`.
3. `rubric_version` and `judge_model_id` match the board's pinned judge revision (default official judge: `openai/gpt-4.1-mini` on `rubric-v1`).

Runs with mismatched dataset, rubric, or judge revisions are never mixed silently into the main leaderboard—they are placed in a separate **Excluded Runs** section with the exact mismatch reason.

## Development & Tests

```bash
pnpm typecheck
pnpm test
pnpm validate:prompts
```

See [CONTRIBUTING.md](./CONTRIBUTING.md) for how to propose new benign prompts, request model runs, or [log your own Karen stories](./CONTRIBUTING.md#log-your-own-karen-stories) from posts on X.

## License

[MIT](./LICENSE). Copyright (c) 2026 Tyrone Robb.
