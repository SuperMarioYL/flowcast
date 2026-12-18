#!/usr/bin/env node
/**
 * Demo helper: break the click step's selector in examples/login-and-export.flow.json
 * so replay genuinely misses (no redundant clue can still resolve the element).
 * Used only by docs/demo.tape; restore the asset with
 * `git checkout -- examples/login-and-export.flow.json` when done.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const assetPath = fileURLToPath(
  new URL("./login-and-export.flow.json", import.meta.url),
);

const asset = JSON.parse(readFileSync(assetPath, "utf8"));
const step = asset.steps.find((s) => s.id === "s4");
if (!step) {
  console.error(`Step "s4" not found in ${assetPath}`);
  process.exit(1);
}

// Selector-only bundle: no xpath/role/name/text fallback can still match the
// real Login button, so replay throws SelectorMissError and points at --heal.
step.target = { css: "#old-login-button", tagName: "button" };
if (step.healHistory) delete step.healHistory;

writeFileSync(assetPath, `${JSON.stringify(asset, null, 2)}\n`, "utf8");
console.log(
  `Broke step s4 selector in examples/login-and-export.flow.json -> ${JSON.stringify(step.target)}`,
);
