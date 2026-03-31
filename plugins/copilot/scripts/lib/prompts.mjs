// Derived from codex-plugin-cc by OpenAI (Apache 2.0). Adapted for Copilot SDK.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const COPILOT_PROMPTS_DIR = fileURLToPath(new URL("../../prompts/", import.meta.url));

export function loadPromptTemplate(rootDir, name) {
  const preferredPath = path.join(COPILOT_PROMPTS_DIR, `${name}.md`);
  if (fs.existsSync(preferredPath)) {
    return fs.readFileSync(preferredPath, "utf8");
  }

  const promptPath = path.join(rootDir, "prompts", `${name}.md`);
  return fs.readFileSync(promptPath, "utf8");
}

export function interpolateTemplate(template, variables) {
  return template.replace(/\{\{([A-Z_]+)\}\}/g, (_, key) => {
    return Object.prototype.hasOwnProperty.call(variables, key) ? variables[key] : "";
  });
}
