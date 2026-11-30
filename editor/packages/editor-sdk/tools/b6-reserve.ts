/**
 * Offline helper for the M6 real-size test (server/backend/tests/test_judge_b6_real_size.py).
 * For each B6 wire on stdin, the worker's own reservation per model: the same judgeRequest,
 * DEFAULT_SETTINGS and reserveJudgeRequest the Runner uses (tools/judge-worker-run.ts), with the
 * P-noexample system prompt and the verified price cards.
 *
 *   node --import tsx tools/b6-reserve.ts <prices.verified.json> <P-noexample.system.txt> < {"wires": [...]}
 *   -> [[{model_key, model_id, body_json, payload_bytes, input_token_reserve, estimated_usd}, ...per model], ...per wire]
 *
 * No model calls, no writes. body_json is the exact Converse body the reservation measured.
 */
import {readFileSync} from "node:fs";
import {approvedInstructionsFor, DEFAULT_SETTINGS, JUDGE_METHODS, MODEL_DEFAULTS} from "../src/offline/judge-contract";
import {validatePriceCards, type PriceCard} from "../src/offline/judge-cost";
import {bedrockConverseRequest, reserveJudgeRequest} from "../src/offline/judge-providers";
import {judgeRequest, type CallPlan} from "../src/offline/judge-runner";

const [pricesPath, promptPath] = process.argv.slice(2);
if (!pricesPath || !promptPath) throw Error("usage: b6-reserve.ts <prices.json> <prompt.txt> < wires");
const prices = JSON.parse(readFileSync(pricesPath, "utf8")) as PriceCard[];
validatePriceCards(prices);
const system = approvedInstructionsFor(JUDGE_METHODS.B6, readFileSync(promptPath, "utf8")).system;
const {wires} = JSON.parse(readFileSync(0, "utf8")) as {wires: string[]};
const rows = wires.map(wire => MODEL_DEFAULTS.map(model => {
  const call = {independent_call_id: "m6-real-size", model} as CallPlan;
  const request = judgeRequest(call, null as never, system, DEFAULT_SETTINGS, "m6-real-size:1", wire);
  const reservation = reserveJudgeRequest(request, prices);
  if (reservation.cost.estimated_usd === null) throw Error("reservation");
  return {model_key: model.key, model_id: model.model_id, body_json: JSON.stringify(bedrockConverseRequest(request).body),
    payload_bytes: reservation.payload_bytes, input_token_reserve: reservation.input_token_reserve,
    estimated_usd: reservation.cost.estimated_usd};
}));
process.stdout.write(JSON.stringify(rows));
