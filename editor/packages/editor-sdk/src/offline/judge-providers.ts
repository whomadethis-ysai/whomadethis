/** Offline Judge providers. The AWS transport is injected only by the Node runner. */
import {DIMENSIONS, MODEL_DEFAULTS, type Judgment} from "./judge-contract";
import {estimateCost, UNKNOWN_USAGE, type PriceCard, type Usage} from "./judge-cost";
import type {JudgeProvider, ProviderRequest, ProviderReply} from "./judge-runner";

export const MOCK_USAGE: Usage = {input_tokens: 10_000, output_tokens: 1_000, details: {},
  additional_charges: [], billing_details_complete: true, source: "mock_assumption"};
export class MockJudgeProvider implements JudgeProvider {
  readonly mode = "mock" as const;
  constructor(private readonly script?: (request: ProviderRequest, signal: AbortSignal) => ProviderReply | Promise<ProviderReply>,
    private readonly usage: Usage = MOCK_USAGE) {}
  async invoke(request: ProviderRequest, signal: AbortSignal): Promise<ProviderReply> {
    if (this.script) return this.script(request, signal);
    const judgment: Judgment = {
      ratings: Object.fromEntries(DIMENSIONS.map(d => [d, "uncertain"])) as Judgment["ratings"],
      rationale: Object.fromEntries(DIMENSIONS.map(d => [d, {evidence_id: null, quote: null,
        explanation: "SCRIPTED_MOCK_NOT_LLM: no semantic evaluation was performed."}])) as Judgment["rationale"],
    };
    const text = JSON.stringify(judgment);
    return {text, raw_response: {text, scripted_mock_not_llm: true}, usage: structuredClone(this.usage),
      metadata: {scripted_mock_not_llm: true, token_counts_are_assumptions: true}};
  }
}

/** Official API reference: https://docs.aws.amazon.com/bedrock/latest/APIReference/API_runtime_Converse.html */
export function bedrockConverseRequest(request: ProviderRequest) {
  const model = MODEL_DEFAULTS.find(m => m.key === request.model.key);
  if (!model || request.model.model_id !== model.model_id || request.model.region !== model.region || request.model.provider !== model.provider) throw Error("unapproved Bedrock model; no fallback");
  return {region: request.model.region, body: {
    modelId: request.model.model_id, system: [{text: request.system}],
    messages: [{role: "user", content: [{text: request.packet_json}]}],
    inferenceConfig: {temperature: request.settings.temperature, maxTokens: request.settings.max_tokens,
      ...(request.settings.top_p === undefined ? {} : {topP: request.settings.top_p})},
  }};
}
/** Conservative UTF-8 request size including the V1 envelope allowance. */
export function reserveJudgeRequest(request: ProviderRequest, prices: readonly PriceCard[]) {
  const payloadBytes = new TextEncoder().encode(JSON.stringify(bedrockConverseRequest(request).body)).byteLength;
  const inputTokens = payloadBytes + 256;
  const cost = estimateCost(request.model, {...MOCK_USAGE, input_tokens:inputTokens,
    output_tokens:request.settings.max_tokens}, prices);
  return {payload_bytes:payloadBytes, input_token_reserve:inputTokens, cost};
}

const obj = (v: unknown): Record<string, unknown> => v && typeof v === "object" && !Array.isArray(v) ? v as Record<string, unknown> : {};
const count = (v: unknown): number | null => typeof v === "number" && Number.isSafeInteger(v) && v >= 0 ? v : null;
/** Preserve the entire provider receipt, even when text/schema/billing cannot be interpreted. */
export function decodeBedrockConverse(raw: unknown): ProviderReply {
  const r = obj(raw), usage = obj(r.usage), message = obj(obj(r.output).message);
  const providerError = obj(r.Error);
  if (typeof providerError.Code === "string") {
    return { raw_response: raw, text: null, usage: structuredClone(UNKNOWN_USAGE),
      metadata: { request_metadata: r.ResponseMetadata ?? null },
      error: { type: providerError.Code, message: String(providerError.Message ?? ""), retryable: false } };
  }
  const blocks = Array.isArray(message.content) ? message.content : [];
  const texts = blocks.map(obj).filter(b => typeof b.text === "string").map(b => b.text as string);
  const extra = Object.entries(usage).filter(([k, v]) => !["inputTokens", "outputTokens", "totalTokens"].includes(k) && v !== 0);
  const additional = obj(r.additionalModelResponseFields);
  const unpricedTier = Object.keys(obj(r.serviceTier)).length > 0 || Object.keys(obj(r.performanceConfig)).length > 0;
  const hiddenRetries = typeof obj(r.$metadata).attempts === "number" && Number(obj(r.$metadata).attempts) > 1;
  const input = count(usage.inputTokens), output = count(usage.outputTokens);
  const consistent = usage.totalTokens === undefined || (input !== null && output !== null && count(usage.totalTokens) === input + output);
  return {raw_response: raw ?? null, text: texts.length ? texts.join("") : null,
    usage: {input_tokens: input, output_tokens: output, source: "provider",
      details: {usage: r.usage ?? null, additionalModelResponseFields: r.additionalModelResponseFields ?? null},
      additional_charges: extra.map(([name]) => ({name, usd: null, source: "provider usage; inclusion/rate unverified"})),
      billing_details_complete: !extra.length && !Object.keys(additional).length && !unpricedTier && !hiddenRetries && consistent},
    metadata: {stopReason: r.stopReason ?? null, metrics: r.metrics ?? null, request_metadata: r.$metadata ?? r.ResponseMetadata ?? null,
      performanceConfig: r.performanceConfig ?? null, serviceTier: r.serviceTier ?? null, usage_total_consistent: consistent,
      pricing_tier_unresolved: unpricedTier, untracked_sdk_retries: hiddenRetries},
    ...(r.stopReason !== "end_turn" || !texts.length ? {error: {type: "provider_incomplete_response",
      message: `Converse stopReason=${String(r.stopReason)}; no silent acceptance of truncated/filtered/tool output`, retryable: false}} : {}),
  };
}

/** Explicit disconnected adapter for B2 handoff. invoke never sends a request. */
export class UnconnectedBedrockProvider implements JudgeProvider {
  readonly mode = "bedrock-unconnected" as const;
  async invoke(request: ProviderRequest): Promise<ProviderReply> {
    bedrockConverseRequest(request); // Validate/marshal the requested model without executing it.
    return {text: null, raw_response: null, usage: structuredClone(UNKNOWN_USAGE), metadata: {network_calls: 0},
      error: {type: "bedrock_not_connected", message: "32-B1 has no AWS transport; connect only after 32-B2 approval", retryable: false}};
  }
}


export type BedrockTransport = (
  request: ReturnType<typeof bedrockConverseRequest>, signal: AbortSignal,
) => Promise<unknown>;

/** The runner owns deadlines and attempt IDs. The transport must issue exactly one Converse call. */
export class BedrockJudgeProvider implements JudgeProvider {
  readonly mode = "bedrock" as const;
  constructor(private readonly transport: BedrockTransport) {}
  async invoke(request: ProviderRequest, signal: AbortSignal): Promise<ProviderReply> {
    signal.throwIfAborted();
    return decodeBedrockConverse(await this.transport(bedrockConverseRequest(request), signal));
  }
}
