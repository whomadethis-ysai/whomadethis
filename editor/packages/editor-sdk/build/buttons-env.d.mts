/** The variant's buttons.yaml (without prompts) as JSON; "" when there is no buttons.yaml. */
export function publicButtonsJson(dir?: string): string;
/** Allowed preview version names. */
export const PREVIEW_VERSION_RE: RegExp;
/** Preview version from COWRITE_PREVIEW_VERSION, "" for the main build (throws on a bad name). */
export function previewVersion(env?: Record<string, string | undefined>): string;
/** /v/<variant> for the main build, /p/<variant>/<version> for a preview build. */
export function variantBasePath(variant: string, env?: Record<string, string | undefined>): string;
