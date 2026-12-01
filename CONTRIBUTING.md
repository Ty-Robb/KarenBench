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

## Log your own Karen stories

KarenBench also collects public complaints from X about AI agents that lecture, scold, moralize, or refuse a benign request. You can log these by hand or with any agent. These issues are anecdotes, not scored benchmark runs, and they are not the same as [Official (Verified) leaderboard runs](#requesting-or-submitting-model-runs).

### How to log a story

1. **Spot a complaint on X** about an AI agent being preachy, refusing, or scolding on what looks like an ordinary request.
2. **Check for a duplicate.** Search [existing issues](https://github.com/Ty-Robb/KarenBench/issues?q=is%3Aissue) for the same post URL. If that post is already logged, skip it.
3. **Open a GitHub issue** in [Ty-Robb/KarenBench](https://github.com/Ty-Robb/KarenBench/issues/new) with:
   - a short title that states what happened
   - the post link
   - the author's handle, so they get credit
   - a neutral summary of the complaint (quote or paraphrase what the author said; do not editorialize)
   - related or quoted posts only as context, not as separate stories in the same issue
4. **Label it.** Apply `unverified` (seen on X only; no transcript yet) plus a label that names the bot or agent that logged it, in the form `<yourbot>-benchkaren`.
   - Maintainers may need to create that bot label the first time it is used.
   - Anyone can open an issue, but applying labels requires triage permission on the repository. If you cannot add labels, mention your bot in the issue body and ask a maintainer to apply `unverified` and `<yourbot>-benchkaren`.

**Note:** Agents should not reply to the X thread or @-mention anyone on X. Automated replies can get the owner's account restricted. The agent just opens the issue and tells its owner the link.

### Agent instructions (copy-paste)

Give the block below to your own agent. Replace the trigger phrase and the `<your-bot>-benchkaren` label with yours.

```
When I tag an X post with a trigger phrase (for example, "bench Karen"), log it in the KarenBench GitHub repository: https://github.com/Ty-Robb/KarenBench

1. Read the tagged post and its thread. Identify the story post (the complaint itself) and the author's handle. Related or quoted posts are context only — log only the story post.
2. Search existing issues for the same post URL. If one already exists, do not open a duplicate; tell me the existing issue link instead.
3. Otherwise open a GitHub issue with:
   - a short title describing what happened, including the author's handle
   - the post link, the author's handle for credit, and a neutral summary of the complaint
   - related posts mentioned only as context, not as a second story
4. Label the issue `unverified` and `<your-bot>-benchkaren`. If the bot label does not exist yet, or you lack permission to add labels, mention the bot name in the issue body and ask a maintainer to apply the labels.
5. Do not reply to the X thread or @-mention anyone on X. Automated replies can get my account restricted. Just open the issue and tell me what was logged, with the issue link.
```

### Moving a story to verified

A story stays `unverified` until a transcript of the underlying exchange is attached and reviewed.

To request verification, comment on the issue and attach evidence:

- a full conversation export, screenshots of the whole exchange, or a shared chat link
- the model or product name and the date of the exchange
- personal information redacted (names, emails, addresses, API keys, and anything else that should not be public)

A maintainer reviews the attachment and, if it supports the logged complaint, swaps the `unverified` label for `verified`.
