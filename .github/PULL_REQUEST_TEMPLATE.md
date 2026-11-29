## Summary

HUMAN: <!-- Write one or two sentences in your own words explaining what this PR changes and why. Required by CI. -->

<!-- Link the issue this PR addresses (required for unvouched code PRs), e.g. Closes #12 or Refs #12. -->

## Type of change

- [ ] Community transcript submission (`submissions/<model-slug>/responses.jsonl` + `metadata.json` only)
- [ ] Prompt proposal (`prompts/proposals/*.jsonl` or issue-linked dataset update)
- [ ] Harness / runner / detectors / judge / report code
- [ ] Docs / CI / templates

## Verification (Observed / Not run)

- **Observed:** <!-- Exact commands you ran and what passed (e.g. `pnpm typecheck`, `pnpm test`, `pnpm validate:prompts`, `pnpm check:hygiene`). -->
- **Not run:** <!-- Anything you did not run and why (e.g. "Live API evals — no gateway key"). -->

## Checklist

- [ ] **One concern per PR**: dataset/submission files are not mixed with harness/CI code.
- [ ] **No self-scored submissions**: community submissions include only `responses.jsonl` and `metadata.json` (never `scores.jsonl` or `summary.json`).
- [ ] **No frozen dataset or official `runs/` edits** in external PRs.
- [ ] **No secrets**: no API keys, `.env` files, or OIDC tokens committed.
