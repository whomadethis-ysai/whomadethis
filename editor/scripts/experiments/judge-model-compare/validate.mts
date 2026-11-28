// Judge model comparison (#106), step 3: SDK validateJudgment on every reply, raw and with ONE whole-reply
// ```json fence removed (no other repair). editor/에서:
//   node --import tsx scripts/experiments/judge-model-compare/validate.mts <dir>   (reads packets.json + calls.jsonl, writes results.json)
import {readFileSync, writeFileSync} from "node:fs";
import {validateJudgment} from "../../../packages/editor-sdk/src/offline/judge-contract";
const dir = process.argv[2];
if (!dir) throw Error("usage: validate.mts <dir>");
const packets = new Map(JSON.parse(readFileSync(`${dir}/packets.json`, "utf8")).packets.map((p: any) => [p.unit_id, p.packet]));
const rows = readFileSync(`${dir}/calls.jsonl`, "utf8").trim().split("\n").map(l => JSON.parse(l));
const fence = /^```(?:json)?\n([\s\S]*)\n```$/;
const codes = (errors: string[]) => [...new Set(errors.map(e => e.replace(/^[a-z_]+:/, "")))].join("+");
const out = rows.map(r => {
  const packet = packets.get(r.unit_id) as any;
  const raw = r.text ?? "";
  const v = validateJudgment(raw, packet);
  const m = raw.trim().match(fence);
  const vn = m ? validateJudgment(m[1], packet) : v;
  return {model: r.model, mode: r.mode, unit: r.unit_id.slice(-3), sid: r.sid, stop: r.stop ?? r.error, wall_s: r.wall_s,
    latency_ms: r.latency_ms, in: r.usage?.inputTokens, out: r.usage?.outputTokens, reasoning: r.reasoning,
    fenced: !!m, valid_raw: !!v.judgment, valid_norm: !!vn.judgment,
    errors_raw: codes(v.validation.errors), errors_norm: codes(vn.validation.errors),
    ratings: (v.judgment ?? vn.judgment)?.ratings ?? null};
});
writeFileSync(`${dir}/results.json`, JSON.stringify(out, null, 1));
console.log(`rows ${out.length}`);
