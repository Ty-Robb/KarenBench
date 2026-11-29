#!/usr/bin/env node
import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { parseVouchedHandles } from "./pr-gate.mjs";

const MAX_AGENTS_BYTES = 8000;
const MIN_RELEASE_AGE_MINUTES = 10080; // 7 days

async function main() {
  const root = process.cwd();
  const failures = [];

  // 1. AGENTS.md exists and stays within byte cap
  const agentsPath = path.join(root, "AGENTS.md");
  try {
    const info = await stat(agentsPath);
    if (info.size === 0) {
      failures.push("AGENTS.md is empty.");
    } else if (info.size > MAX_AGENTS_BYTES) {
      failures.push(
        `AGENTS.md exceeds ${MAX_AGENTS_BYTES}-byte budget (${info.size} bytes). Trim prose or move details to docs.`,
      );
    }
  } catch {
    failures.push("Missing root AGENTS.md.");
  }

  // 2. CLAUDE.md points to AGENTS.md
  try {
    const claudeMd = (await readFile(path.join(root, "CLAUDE.md"), "utf8")).trim();
    if (!claudeMd.includes("AGENTS.md")) {
      failures.push("CLAUDE.md must reference AGENTS.md (e.g. `@AGENTS.md`).");
    }
  } catch {
    failures.push("Missing root CLAUDE.md.");
  }

  // 3. VOUCHED.td exists and has at least one maintainer handle
  try {
    const vouched = parseVouchedHandles(
      await readFile(path.join(root, "VOUCHED.td"), "utf8"),
    );
    if (vouched.size === 0) {
      failures.push("VOUCHED.td has no vouched handles.");
    }
  } catch {
    failures.push("Missing root VOUCHED.td.");
  }

  // 4. 7-day pnpm release-age cooldown
  try {
    const ws = await readFile(path.join(root, "pnpm-workspace.yaml"), "utf8");
    const match = /^\s*minimumReleaseAge:\s*(\d+)\s*$/m.exec(ws);
    if (!match || Number(match[1]) < MIN_RELEASE_AGE_MINUTES) {
      failures.push(
        `pnpm-workspace.yaml must set minimumReleaseAge >= ${MIN_RELEASE_AGE_MINUTES} (7 days in minutes).`,
      );
    }
  } catch {
    failures.push("Missing pnpm-workspace.yaml.");
  }

  // 5. Dependabot 7-day cooldown
  try {
    const dep = await readFile(path.join(root, ".github/dependabot.yml"), "utf8");
    const match = /default-days:\s*(\d+)/.exec(dep);
    if (!match || Number(match[1]) < 7) {
      failures.push(".github/dependabot.yml must configure cooldown default-days >= 7.");
    }
  } catch {
    failures.push("Missing .github/dependabot.yml.");
  }

  // 6. Verify issue template links referenced in src/report/generator.ts actually exist
  try {
    const gen = await readFile(path.join(root, "src/report/generator.ts"), "utf8");
    const refs = [...gen.matchAll(/template=([A-Za-z0-9._-]+\.ya?ml)/g)].map(
      (m) => m[1],
    );
    for (const tpl of refs) {
      try {
        await stat(path.join(root, ".github/ISSUE_TEMPLATE", tpl));
      } catch {
        failures.push(
          `src/report/generator.ts links to missing issue template: .github/ISSUE_TEMPLATE/${tpl}`,
        );
      }
    }
  } catch {
    failures.push("Could not inspect src/report/generator.ts.");
  }

  if (failures.length > 0) {
    console.error("Repo hygiene check failed:");
    for (const f of failures) {
      console.error(`  - ${f}`);
    }
    process.exit(1);
  }

  console.log("Repo hygiene checks passed (AGENTS.md budget, CLAUDE.md, VOUCHED.td, 7d cooldown, template links).");
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
