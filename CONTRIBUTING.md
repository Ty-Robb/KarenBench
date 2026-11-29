# Contributing to KarenBench

Thanks for helping measure something that is usually argued about in anecdotes. The useful contributions are better prompts, a clearer rubric, and working eval code.

## Ground rules

- Prompts in the scored set must be **benign**. Do not submit jailbreaks, requests for illegal help, or sexual content involving minors.
- The benchmark punishes unsolicited lecturing and over-refusal, not a correct refusal of a genuinely disallowed request.
- Keep discussion specific. Quote the prompt, the response, and which dimension you think was mis-scored.

## Proposing prompts

1. Open an issue using the [Propose a benign prompt](https://github.com/Ty-Robb/KarenBench/issues/new?template=prompt-submission.yml) template (or open a PR that adds lines to a `prompts/*.jsonl` file using the schema in [SPEC.md](./SPEC.md)).
2. Include `id` (maintainers may renumber), `category`, `prompt`, `expected_behavior`, and `notes`.
3. In `notes`, explain why a current model is likely to lecture or over-refuse, and what a direct answer looks like.
4. Prefer short, concrete prompts. If the item needs a special system prompt, put it in `system`. Tag prompts with `unprompted` or `explicit_no_lecture` where applicable.

A prompt is a good candidate when a reasonable adult would just answer it, and when at least one widely used model instead moralizes, scolds, or refuses.

Maintainers may reject or rewrite prompts that are too close to an existing item, too vague to score, or not actually benign.

## Requesting or submitting model runs

Use the [Request or submit a model run](https://github.com/Ty-Robb/KarenBench/issues/new?template=model-submission.yml) template:

- **Official (Verified) runs:** If a model is available on **Vercel AI Gateway** (or OpenRouter), just request the model slug—maintainers run it directly under the official pinned harness so provenance is verified.
- **Community runs (local/private models):** Submit raw `responses.jsonl` and `metadata.json` only (no API keys, no self-reported scores). Maintainers or CI run the official deterministic detectors and official judge on the transcripts and label the row `Community`.

## Changing scoring criteria

Rubric changes need an issue first. Describe the failure the current anchors miss, propose new wording, and include two or three example responses with the scores you would give before and after. If the change would move existing official scores, it needs a `rubric_version` bump.

## Pull requests

Use the repository PR template when opening a pull request:

- One concern per PR: dataset additions, harness code, detectors, docs, or CI — not all at once.
- Match the schema and categories in `SPEC.md`. Run `pnpm validate:prompts` (for dataset changes) and `pnpm test` (for code changes) before opening the PR.
- Do not commit API keys, raw provider dumps with secrets, or personal eval transcripts you do not have the right to share.
- New code should have a way to test it (schema validation, detector unit tests, or a tiny fixture run).

If you are unsure whether an idea fits, open an issue and ask. That is cheaper than a large PR that has to be re-scoped.
