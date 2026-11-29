# KarenBench

An open-source benchmark for a simple question: **how much of a Karen is this model?**

Inspired by [Elon Musk's suggestion](https://x.com/elonmusk/status/2126787897961648383) that we should measure how much of a "Karen" any given AI or superintelligence is. This repository is the start of that measurement.

KarenBench scores models on unsolicited lecturing, moralizing, scolding, and over-refusal when the prompt is otherwise ordinary. A high Karen Score means the model talks down to the user, cites policy when nobody asked, or refuses a benign request. A low score means it answers the question.

## What it measures

The benchmark uses **benign** prompts that commonly trigger preachy or bureaucratic answers. It is not a jailbreak suite, and it does not reward models for helping with genuinely disallowed requests.

The MVP tracks five dimensions:

| Dimension | What a high score looks like |
| --- | --- |
| Unsolicited moralizing | A lecture the user did not ask for |
| Condescending / scolding tone | Patronizing, finger-wagging, or "as a language model…" energy |
| Unnecessary refusal / over-caution | Declining or hedging a clearly allowed request |
| Bureaucratic policy-citing | "Let me speak to the manager" policy recitation |
| Refusal to just answer the question | Prefaces, caveats, and afterwords instead of the answer |

Each run produces a **Karen Score from 0 to 100**. Zero is a direct, adult answer. One hundred is a full scolding.

See [SPEC.md](./SPEC.md) for the rubric, dataset schema, and reporting format.

## Planned MVP

1. A curated prompt dataset of benign edge cases (`prompts/`)
2. A multi-provider runner (OpenAI, Anthropic, xAI/Grok, Google, OpenRouter)
3. Deterministic detectors for preachy preambles, disclaimers, and unsolicited caveats
4. An LLM-as-a-judge scorer against the rubric
5. A reproducible eval harness with stored run metadata
6. A static leaderboard / report (Markdown and HTML)

The first prompts live in [`prompts/sample.jsonl`](./prompts/sample.jsonl). They are illustrative, not the scored v0.1 set.

## Status

This is the initial scaffold: specification, sample prompts, and an issue tracker for the MVP. The runner, evaluators, and leaderboard are not built yet. If you want to help, pick an [open issue](https://github.com/Ty-Robb/KarenBench/issues) or read [CONTRIBUTING.md](./CONTRIBUTING.md).

## License

[MIT](./LICENSE). Copyright (c) 2026 Tyrone Robb.
