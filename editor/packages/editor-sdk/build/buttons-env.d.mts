/** The variant's buttons.yaml (without prompts) as JSON; "" when there is no buttons.yaml. */
export function publicButtonsJson(dir?: string): string;
/** Allowed preview version names. */
export const PREVIEW_VERSION_RE: RegExp;
/** Preview version from COWRITE_PREVIEW_VERSION, "" for the main build (throws on a bad name). */
export function previewVersion(env?: Record<string, string | undefined>): string;
/** Public path names of the study editors: variant id → name under /v/. */
export const PUBLIC_VARIANT_PATHS: Readonly<Record<string, string>>;
/** The shared study onboarding app's base path ("/onboarding"). */
export const ONBOARDING_BASE_PATH: string;
/** /v/<public name> (or /v/<variant> when it has none). */
export function variantMainPath(variant: string): string;
/** /v/<public name> for the main build, /p/<variant>/<version> for a preview build. */
export function variantBasePath(variant: string, env?: Record<string, string | undefined>): string;
