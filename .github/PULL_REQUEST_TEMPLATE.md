## Summary

<!-- Describe what this PR changes and link the issue it addresses (e.g. Closes #1). -->

## Type of change

- [ ] Dataset addition / edit (`prompts/*.jsonl`)
- [ ] Harness / runner / detectors / judge / report code
- [ ] Docs / CI / templates

## Checklist

- [ ] **One concern per PR**: dataset additions do not bundle harness or scoring code changes.
- [ ] Ran `pnpm validate:prompts` (required for any `prompts/*.jsonl` change).
- [ ] Ran `pnpm test` and `pnpm typecheck` (required for code changes).
- [ ] No API keys, `.env` files, or raw secret dumps are committed.
- [ ] If adding prompts: every item is benign, non-duplicate, specific enough to score, and matches `SPEC.md`.
