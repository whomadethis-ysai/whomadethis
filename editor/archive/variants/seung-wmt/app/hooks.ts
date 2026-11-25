import type { VariantHooks } from "@whomade/editor-sdk";

/**
 * Variant hooks (SPEC 5.2). The template uses none. In your own variant you can, for example:
 *
 *   postprocess: (proposed) => proposed.replace(/\[수정\]/g, ""),
 *   computeMetrics: (doc, events) => ({ formula_version: "my-1", ai_requests: events.length }),
 *
 * postprocess changes the AI text before it is shown (recorded as x_postprocess);
 * computeMetrics adds "변형 자체 지표" to the results screen.
 */
export const variantHooks: VariantHooks = {};
