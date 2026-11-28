// Judge model comparison (#106), step 1: Evidence Packets from single-session exports.
// editor/에서: node --import tsx scripts/experiments/judge-model-compare/extract-packets.mts <out.json> <export-dir>...
// export-dir = server `scripts.export --out <dir> --session <member>/<sid>` (frozen Chapter v7 session).
import {readFileSync, writeFileSync} from "node:fs";
import {createHash} from "node:crypto";
import {packetsFromExport} from "../../../packages/editor-sdk/tools/chapter-packet-source";
import {approvedInstructions} from "../../../packages/editor-sdk/src/offline/judge-contract";
import {judgeRequest} from "../../../packages/editor-sdk/src/offline/judge-runner";

const [out, ...roots] = process.argv.slice(2);
if (!out || !roots.length) throw Error("usage: extract-packets.mts <out.json> <export-dir>...");
const ins = approvedInstructions(readFileSync(new URL("../issue15/JUDGE_PROMPT_V1.md", import.meta.url), "utf8"));
// The exact bytes the worker sends (judgeRequest encodes the packet canonically).
const encode = (p: any) => judgeRequest({independent_call_id: "x", model: {key: "nova", model_id: "x", provider: "aws-bedrock", region: "x"}} as any,
  p, "", {temperature: 0, max_tokens: 1, timeout_ms: 1}, "x").packet_json;
const packets: any[] = [];
for (const root of roots) {
  const sha = createHash("sha256").update(readFileSync(`${root}/manifest.json`)).digest("hex");
  for (const batch of packetsFromExport(root, sha)) for (const p of batch.packets)
    packets.push({sid: batch.audit.source_directory.split("/")[1].slice(0, 8), unit_id: p.unit_id, packet_json: encode(p), packet: p});
}
writeFileSync(out, JSON.stringify({system: ins.system, prompt_version: ins.prompt_version, prompt_sha256: ins.prompt_sha256, packets}));
console.log(`packets ${packets.length}, prompt ${ins.prompt_sha256.slice(0, 12)}`);
