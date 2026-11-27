/** Exact decimal USD estimates, never invoices. Missing usage never becomes free usage. */
import {sha256Json} from "../hash";
import type {JudgeModel} from "./judge-contract";

export interface Usage {
  input_tokens: number | null; output_tokens: number | null;
  /** Preserve provider reasoning/cache/other usage verbatim; do not guess billing semantics. */
  details: Record<string, unknown>;
  additional_charges: {name: string; usd: string | null; source: string}[];
  billing_details_complete: boolean;
  source: "mock_assumption" | "provider" | "unknown";
}
export const UNKNOWN_USAGE: Usage = {input_tokens: null, output_tokens: null, details: {}, additional_charges: [], billing_details_complete: false, source: "unknown"};
export interface PriceCard {
  version: string; model_id: string; region: string;
  input_usd_per_million: string; output_usd_per_million: string;
  source: string; source_url: string; configured_on: string;
  official_effective_date: string | null; verified_on: string | null; status: "provisional" | "verified";
}
export const PROVISIONAL_PRICES: readonly PriceCard[] = [
  {model_id: "global.amazon.nova-2-lite-v1:0", region: "ap-northeast-2", input_usd_per_million: "0.30", output_usd_per_million: "2.50"},
  {model_id: "deepseek.v3.2", region: "us-east-1", input_usd_per_million: "0.62", output_usd_per_million: "1.85"},
].map(p => ({...p, version: "user-provisional-2026-11-18-v1", source: "user-supplied provisional example; not verified against AWS",
  source_url: "https://aws.amazon.com/bedrock/pricing/", configured_on: "2026-11-18", official_effective_date: null, verified_on: null, status: "provisional"}));

const decimal = (s: string, scale: number) => {
  if (!new RegExp(`^\\d+(?:\\.\\d{1,${scale}})?$`).test(s)) throw Error("invalid nonnegative decimal price");
  const [a, b = ""] = s.split("."); return BigInt(a) * 10n ** BigInt(scale) + BigInt(b.padEnd(scale, "0"));
};
export function usdFromPico(n: bigint): string {
  const s = n.toString().padStart(13, "0"); return `${s.slice(0, -12)}.${s.slice(-12)}`.replace(/\.?0+$/, "") || "0";
}
export function sumUsd(values: readonly string[]): string {return usdFromPico(values.reduce((n, s) => n + decimal(s, 12), 0n));}
/** A calendar date YYYY-MM-DD (the shell's judge_worker/config.py check_prices uses the same rule). */
export function isPriceDate(value: unknown): boolean {
  if (typeof value !== "string" || !/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(value)) return false;
  const day = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(day.getTime()) && day.toISOString().slice(0, 10) === value;
}
export function validatePriceCards(prices: readonly PriceCard[]): void {
  const seen = new Set<string>();
  for (const p of prices) {
    decimal(p.input_usd_per_million, 6); decimal(p.output_usd_per_million, 6);
    const id = `${p.model_id}/${p.region}`;
    if (seen.has(id) || !p.version || !p.region || !p.source || !p.source_url || !isPriceDate(p.configured_on)
      || !["provisional", "verified"].includes(p.status)
      || (p.status === "verified" && (!p.verified_on || !p.official_effective_date))
      || (p.verified_on !== null && !isPriceDate(p.verified_on))
      || (p.official_effective_date !== null && !isPriceDate(p.official_effective_date))) throw Error("invalid or ambiguous price metadata");
    seen.add(id);
  }
}
export interface CostEstimate {
  estimated_usd: string | null; known_subtotal_usd: string; unknown_reasons: string[];
  price_version: string | null; price_sha256: string | null; provisional: boolean;
  category: "estimate_not_invoice";
  status: "known_estimate" | "unknown";
}
export function estimateCost(model: JudgeModel, usage: Usage, prices: readonly PriceCard[] = PROVISIONAL_PRICES): CostEstimate {
  const matches = prices.filter(p => p.model_id === model.model_id && p.region === model.region);
  if (matches.length > 1) throw Error("ambiguous price cards");
  const price = matches[0]; const reasons: string[] = []; let pico = 0n;
  if (!price) reasons.push("missing_model_region_price");
  for (const [name, tokens, rate] of [["input", usage.input_tokens, price?.input_usd_per_million], ["output", usage.output_tokens, price?.output_usd_per_million]] as const) {
    if (!Number.isSafeInteger(tokens) || tokens === null || tokens < 0) reasons.push(`${name}_tokens_unknown_or_invalid`);
    else if (rate) pico += BigInt(tokens) * decimal(rate, 6); // microUSD per million = picoUSD per token
  }
  for (const charge of usage.additional_charges) {
    if (charge.usd === null) reasons.push(`unpriced_charge:${charge.name}`);
    else {try {pico += decimal(charge.usd, 12);} catch {reasons.push(`invalid_charge:${charge.name}`);}}
  }
  if (!usage.billing_details_complete) reasons.push("provider_billing_details_unresolved");
  return {estimated_usd: reasons.length ? null : usdFromPico(pico), known_subtotal_usd: usdFromPico(pico), unknown_reasons: reasons,
    price_version: price?.version ?? null, price_sha256: price ? sha256Json(price) : null, provisional: price?.status !== "verified", category: "estimate_not_invoice", status: reasons.length ? "unknown" : "known_estimate"};
}
export interface CostedAttempt {cost: CostEstimate; usage: Usage; independent_call_id: string; attempt_id: string; model_key: string; unit_id: string; document_id: string}
export function aggregateCosts(attempts: readonly CostedAttempt[]) {
  const tokens = (rows: readonly CostedAttempt[], key: "input_tokens" | "output_tokens") => {
    const values = rows.map(r => r.usage[key]);
    if (values.some(n => n === null || !Number.isSafeInteger(n) || n < 0)) return null;
    const n = values.reduce<number>((a, b) => a + b!, 0); return Number.isSafeInteger(n) ? n : null;
  };
  const total = (rows: readonly CostedAttempt[]) => ({
    attempts: rows.length, independent_calls: new Set(rows.map(r => r.independent_call_id)).size,
    retry_attempts: rows.length - new Set(rows.map(r => r.independent_call_id)).size,
    estimated_usd: rows.every(r => r.cost.estimated_usd !== null) ? sumUsd(rows.map(r => r.cost.estimated_usd!)) : null,
    known_subtotal_usd: sumUsd(rows.map(r => r.cost.known_subtotal_usd)), unknown_attempts: rows.filter(r => r.cost.estimated_usd === null).length,
    input_tokens: tokens(rows, "input_tokens"), output_tokens: tokens(rows, "output_tokens"),
  });
  const group = (key: "model_key" | "unit_id" | "document_id" | "independent_call_id") =>
    Object.fromEntries([...new Set(attempts.map(r => r[key]))].sort().map(id => [id, total(attempts.filter(r => r[key] === id))]));
  return {total: total(attempts), by_call: group("independent_call_id"), by_model: group("model_key"), by_chapter: group("unit_id"), by_document: group("document_id"),
    by_chapter_model: Object.fromEntries([...new Set(attempts.map(r => `${r.unit_id}/${r.model_key}`))].sort()
      .map(id => [id, total(attempts.filter(r => `${r.unit_id}/${r.model_key}` === id))]))};
}
