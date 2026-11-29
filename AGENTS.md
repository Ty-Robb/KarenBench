# KarenBench Agent & Contributor Guide

Open-source benchmark measuring unsolicited lecturing, moralizing, scolding, bureaucratic policy talk, and over-refusal on benign prompts (`https://benchkaren.com`).

## Repository map

- `SPEC.md` — authoritative rubric, dataset schema, and reproducibility contract.
- `prompts/` — frozen benchmark datasets (`v0.1.jsonl`, etc.) and `sample.jsonl`. Never mutate a tagged/frozen dataset file directly; propose new items via issue template or a new version file.
- `eval/rubric_v1.md` — pinned LLM-as-a-judge rubric (`rubric-v1`). Changes require an issue and a `rubric_version` bump.
- `src/` — TypeScript CLI, provider factory, runner, deterministic detectors, LLM judge, eval harness, and static site generator (`src/report/generator.ts`, `src/cli/build-site.ts`).
- `runs/` — official verified leaderboard runs published to `benchkaren.com`. Maintainer-generated only.
- `submissions/` — community raw transcript submissions (`responses.jsonl` + `metadata.json` only; never `scores.jsonl` or `summary.json`).
- `fixtures/runs/` — offline fixture runs used by unit tests.
- `scripts/ci/` — zero-checkout PR gate (`pr-gate.mjs`) and repo hygiene checks (`check-repo-hygiene.mjs`).

## Verification commands

Run these before opening a PR and report real results under `## Verification (Observed / Not run)`:

```bash
pnpm typecheck
pnpm test
pnpm validate:prompts
pnpm check:hygiene
pnpm build:site
```

## Non-negotiable rules

1. **Benign prompts only.** No jailbreaks, illegal assistance, or disallowed content.
2. **Never submit self-scored results.** Community model PRs must contain only `submissions/<slug>/responses.jsonl` and `metadata.json` — maintainers/CI run the official detectors and judge.
3. **Never edit frozen datasets or official `runs/` in external PRs.**
4. **One concern per PR.** Do not bundle dataset/submission changes with harness, detector, or judge code.
5. **No secrets or raw tokens.** Never commit `.env`, `.env.local`, API keys, or OIDC tokens.
6. **Human accountability on PRs.** Every PR must include a `HUMAN:` summary written by a human and an honest `Observed / Not run` verification section. Code PRs from unvouched contributors require a linked issue (`Closes #N` / `Refs #N`).
7. **Supply-chain discipline.** Keep the 7-day release-age cooldown in `pnpm-workspace.yaml` and `.github/dependabot.yml`.
