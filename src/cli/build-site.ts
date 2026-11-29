import { copyFile, mkdir, stat } from "node:fs/promises";
import path from "node:path";
import { validatePromptJsonlFile } from "../dataset/validator.js";
import { discoverRunDirs, generateReports } from "../report/generator.js";

async function hasValidRuns(dir: string): Promise<boolean> {
  try {
    await stat(dir);
    const found = await discoverRunDirs([dir]);
    return found.length > 0;
  } catch {
    return false;
  }
}

async function main(): Promise<void> {
  const rootDir = process.cwd();
  const outDir = path.resolve(rootDir, "dist");
  const liveRunsDir = path.resolve(rootDir, "runs");
  const fixtureRunsDir = path.resolve(rootDir, "fixtures/runs");
  const datasetPath = path.resolve(rootDir, "prompts/v0.1.jsonl");

  const useLiveRuns = await hasValidRuns(liveRunsDir);
  const runDirs = [useLiveRuns ? liveRunsDir : fixtureRunsDir];

  const dataset = await validatePromptJsonlFile(datasetPath);
  if (!dataset.valid) {
    throw new Error(
      `Dataset validation failed for ${datasetPath}: ${dataset.errors.map((e) => e.message).join("; ")}`,
    );
  }

  const result = await generateReports({
    runDirs,
    outDir,
    site: {
      datasetPrompts: dataset.items,
      isFixturePreview: !useLiveRuns,
      siteUrl: "https://benchkaren.com",
      repoUrl: "https://github.com/Ty-Robb/KarenBench",
    },
  });

  const indexPath = path.join(outDir, "index.html");
  await copyFile(result.htmlPath, indexPath);

  const promptsOutDir = path.join(outDir, "prompts");
  await mkdir(promptsOutDir, { recursive: true });
  await copyFile(datasetPath, path.join(promptsOutDir, "v0.1.jsonl"));

  console.log(
    `Built BenchKaren site (${useLiveRuns ? "live runs/" : "fixture preview"}) -> ${indexPath}`,
  );
  console.log(
    `  Official: ${result.data.officialRuns.length} | Community: ${result.data.communityRuns.length} | Excluded: ${result.data.excludedRuns.length} | Prompts: ${dataset.itemCount}`,
  );
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
