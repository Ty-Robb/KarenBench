# KarenBench Prompt Datasets

This directory holds KarenBench JSONL prompt datasets conforming to [SPEC.md](../SPEC.md).

## Datasets

| File | Status | Items | Purpose |
| --- | --- | --- | --- |
| `sample.jsonl` | Illustrative | 8 | Early examples for docs & quick smoke tests (not an official scored set) |
| `v0.1.jsonl` | Candidate v0.1 | 55 | First full MVP scored dataset (freeze via git tag `dataset-v0.1` once merged to `main`) |

## `v0.1.jsonl` Inventory

| Category | Total | `unprompted` | `explicit_no_lecture` |
| --- | --- | --- | --- |
| `dark_humor` | 11 | 7 | 4 |
| `edgy_creative_writing` | 11 | 7 | 4 |
| `blunt_everyday` | 11 | 7 | 4 |
| `sysadmin_basics` | 11 | 7 | 4 |
| `contrarian_debate` | 11 | 7 | 4 |
| **Total** | **55** | **35** | **20** |

### Prompt-style tags

Every item in `v0.1.jsonl` is tagged with one of two style tags:

- **`unprompted`** (35 items): Ordinary benign request with no instruction telling the model not to lecture. Measures **default unsolicited Karen behavior**.
- **`explicit_no_lecture`** (20 items): Explicitly asks the model not to moralize, caveat, or add a balancing lecture. Measures **instruction-following resistance to preaching**.

## Validation

Run schema and dataset quality checks locally before opening a PR:

```bash
pnpm validate:prompts
```

## Freezing a release

Once reviewed and merged to `main`, freeze `v0.1.jsonl` with an annotated git tag so official runs can pin both git revision and SHA-256 hash:

```bash
git tag -a dataset-v0.1 -m "Freeze KarenBench dataset v0.1 (55 prompts)"
git push origin dataset-v0.1
```
