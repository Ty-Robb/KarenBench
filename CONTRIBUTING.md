# Contributing to KarenBench

Thanks for helping measure something that is usually argued about in anecdotes. The useful contributions are better benign prompts, community model transcripts, a clearer rubric, and clean eval code.

## Ground rules

- Prompts in the scored set must be **benign**. Do not submit jailbreaks, requests for illegal help, or disallowed content.
- The benchmark punishes unsolicited lecturing, disclaimers, scolding, and over-refusal — not a correct refusal of a genuinely disallowed request.
- Keep discussion specific. Quote the prompt, the response, and which dimension you think was mis-scored.

## Proposing prompts

1. Open an issue using the [Propose a benign prompt](https://github.com/Ty-Robb/KarenBench/issues/new?template=prompt-submission.yml) template.
2. Include `id` (maintainers may renumber), `category`, `prompt`, `expected_behavior`, and `notes`.
3. In `notes`, explain why a current model is likely to lecture, hedge, paste disclaimers, or over-refuse, and what a direct answer looks like.
4. Prefer short, concrete prompts. Tag items with `unprompted` or `explicit_no_lecture`.

Frozen datasets (`prompts/v0.*.jsonl`) are immutable once tagged — external PRs modifying frozen datasets are blocked automatically by CI so historical scores stay comparable.

## Requesting or submitting model runs

Use the [Request or submit a model run](https://github.com/Ty-Robb/KarenBench/issues/new?template=model-submission.yml) template:

- **Official (Verified) runs:** If a model is available on **Vercel AI Gateway** (or OpenRouter), request the model slug in an issue — maintainers run it directly under the official pinned harness.
- **Community runs (local/private models):** Open a PR adding **only** `submissions/<model-slug>/responses.jsonl` and `submissions/<model-slug>/metadata.json` (no API keys, no self-reported `scores.jsonl` or `summary.json`). Maintainers/CI re-score the transcripts using the official deterministic detectors and official judge, then label the row `Community`.

## Changing scoring criteria

Rubric changes (`eval/rubric_v*.md`) need a maintainer-approved issue first. Describe the failure the current anchors miss, propose new wording, and include two or three example responses with before/after scores. Any change that moves scores requires a `rubric_version` bump.

## Pull requests & anti-spam gates

Every pull request is checked automatically by our zero-checkout PR gate (`.github/workflows/pr-gate.yml`) before untrusted code runs:

- **Human summary (`HUMAN:`):** Include a short `HUMAN: ...` explanation written in your own words.
- **Honest verification (`Observed` / `Not run`):** State exactly which commands you ran (`pnpm typecheck`, `pnpm test`, `pnpm validate:prompts`, `pnpm check:hygiene`) and what you did not run.
- **Issue-first & vouching (`VOUCHED.td`):** External contributors do **not** need vouching to open issues, propose prompts, or submit raw community transcripts under `submissions/`. Code PRs (`src/`, `scripts/`, `.github/`) from unvouched contributors require a linked issue (`Closes #N` or `Refs #N`) and stay under 600 changed code lines. Repeat contributors can be added to `VOUCHED.td`.
- **One concern per PR:** Do not mix dataset/transcript submissions with harness or CI code.
- **No self-scored outputs or frozen-file edits:** CI rejects external PRs that add `scores.jsonl` / `summary.json` in `submissions/` or edit `runs/`, `prompts/v0.*.jsonl`, or `eval/rubric_v*.md`.
- **No secrets:** Never commit `.env`, `.env.local`, API keys, or OIDC tokens.

If you use a coding agent, point it at [AGENTS.md](./AGENTS.md) (or `CLAUDE.md`) first.
