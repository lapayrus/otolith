#!/usr/bin/env node
// Writes the pinned model catalog from root models.json into src/models.ts so the
// browser bundle has it without fetching a second file. With --check it verifies
// the committed copy is current instead of overwriting it.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const catalog = JSON.parse(fs.readFileSync(path.join(root, "models.json"), "utf8"));
const out = path.join(root, "web/src/models.ts");
const body = `// Generated from models.json by scripts/generate-models.mjs. Do not edit by hand.\n\nexport interface ModelAsset {\n  file: string;\n  gzip: string;\n  compressed_size: number;\n  sha256: string;\n  languages?: string[];\n}\n\nexport interface ModelsCatalog {\n  source: string;\n  revision: string;\n  upstream_engine?: string;\n  assets: Record<string, ModelAsset>;\n  language_models: Record<string, string>;\n}\n\nexport const catalog: ModelsCatalog = ${JSON.stringify(catalog, null, 2)};\n`;
if (process.argv.includes("--check")) {
  const current = fs.existsSync(out) ? fs.readFileSync(out, "utf8") : "";
  if (current !== body) {
    console.error("web/src/models.ts is out of date with models.json; run npm run generate");
    process.exit(1);
  }
  console.log("web/src/models.ts is in sync with models.json");
  process.exit(0);
}
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, body);
