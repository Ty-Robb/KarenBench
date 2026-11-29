import { readdir } from "node:fs/promises";
import path from "node:path";
import { validatePromptJsonlFile } from "../dataset/validator.js";

async function discoverPromptFiles(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true });
  return entries
    .filter((entry) => entry.isFile() && entry.name.endsWith(".jsonl"))
    .map((entry) => path.join(dir, entry.name))
    .sort();
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const files =
    args.length > 0 ? args : await discoverPromptFiles(path.resolve("prompts"));

  if (files.length === 0) {
    console.error("Error: No .jsonl prompt files found.");
    process.exit(1);
  }

  let hasErrors = false;

  for (const file of files) {
    const result = await validatePromptJsonlFile(file);
    const rel = path.relative(process.cwd(), file) || file;
    const status = result.valid ? "PASS" : "FAIL";

    console.log(
      `[${status}] ${rel} (${result.itemCount} items, sha256=${result.sha256.slice(0, 12)})`,
    );

    for (const warning of result.warnings) {
      const loc = warning.line ? `:${warning.line}` : "";
      const id = warning.id ? ` (${warning.id})` : "";
      console.warn(`  WARN  ${rel}${loc}${id} [${warning.code}] ${warning.message}`);
    }

    for (const error of result.errors) {
      const loc = error.line ? `:${error.line}` : "";
      const id = error.id ? ` (${error.id})` : "";
      console.error(`  ERROR ${rel}${loc}${id} [${error.code}] ${error.message}`);
      hasErrors = true;
    }
  }

  if (hasErrors) {
    process.exit(1);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
