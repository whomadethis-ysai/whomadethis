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
    // Same as the server's public_buttons: present only on instruction buttons (contract 2.15.0).
    ...(b.instruction === true ? { instruction: true } : {}),
    // Review buttons (answer only after PRE), same as public_buttons (contract 2.15.0).
    ...(b.phase === "review" ? { phase: "review" } : {}),
  }));
  return JSON.stringify(buttons);
}

/** Version name of a preview build: lowercase letters, digits, hyphens (1-32, no edge hyphen). */
export const PREVIEW_VERSION_RE = /^[a-z0-9](?:[a-z0-9-]{0,30}[a-z0-9])?$/;

/**
 * Preview build (git branch preview/<variant>/<version>, editor SPEC 8.7): the version from
 * COWRITE_PREVIEW_VERSION, or "" for the main build. A bad name stops the build.
 */
export function previewVersion(env = process.env) {
  const v = env.COWRITE_PREVIEW_VERSION ?? "";
  if (v && !PREVIEW_VERSION_RE.test(v)) {
    throw new Error(`COWRITE_PREVIEW_VERSION "${v}": use lowercase letters, digits and hyphens (1-32)`);
  }
  return v;
}

/**
 * Public path names of the study editors (lead decision 2026-11-30): participants see
 * /v/continue/ (이어쓰기형) and /v/chat/ (대화형). The folder name stays the variant id everywhere
 * else (NEXT_PUBLIC_VARIANT, session records, buttons.yaml, preview paths /p/<variant>/<version>/).
 * A variant name always has a hyphen (or is _template), so these names cannot collide with one.
 * Same table as src/session.ts PUBLIC_VARIANT_PATHS (test/public-paths.test.ts).
 */
export const PUBLIC_VARIANT_PATHS = Object.freeze({ "junhyun-review": "continue", "rubric-copyright": "chat" });

/** The shared study onboarding (editor/apps/onboarding), outside every variant. */
export const ONBOARDING_BASE_PATH = "/onboarding";

/** Main build path of a variant: /v/<public name>, or /v/<variant> when it has none. */
export function variantMainPath(variant) {
  return `/v/${PUBLIC_VARIANT_PATHS[variant] ?? variant}`;
}

/** Where the variant is served: /v/<public name> (main build) or /p/<variant>/<version> (preview). */
export function variantBasePath(variant, env = process.env) {
  const v = previewVersion(env);
  return v ? `/p/${variant}/${v}` : variantMainPath(variant);
}
