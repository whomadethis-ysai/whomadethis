/**
 * Build-time helper for a variant's next.config.ts: the variant's public button list
 * (buttons.yaml without prompts) as JSON, so mock mode shows the variant's own buttons.
 *
 *   env: { NEXT_PUBLIC_BUTTONS: publicButtonsJson() }
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parse } from "yaml";

export function publicButtonsJson(dir = process.cwd()) {
  const path = join(dir, "buttons.yaml");
  if (!existsSync(path)) return "";
  const data = parse(readFileSync(path, "utf8"));
  const buttons = (data?.buttons ?? []).map((b) => ({
    id: b.id,
    label: b.label,
    stage: b.stage,
    input: b.input,
    output: b.output,
    ...(b.output === "continue" ? { candidates: b.candidates ?? 1 } : {}),
  }));
  return JSON.stringify(buttons);
}
