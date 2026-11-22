/** Node-only local CLI. Mock is the default; original packets/private lineage/judge output stay separate. */
import {readFileSync, writeFileSync, appendFileSync, mkdirSync, realpathSync, existsSync} from "node:fs";
import {join, resolve, relative, sep} from "node:path";
import {pathToFileURL} from "node:url";
import {privateOutputPath} from "./private-output";
import {randomUUID, createHash} from "node:crypto";
import canonicalize from "canonicalize";
import {packetsFromExport} from "./chapter-packet-export";
import {packetSourceDigest, type PacketSource} from "../src/offline/chapter-packet";
import {approvedInstructions, type JudgeModel, type InferenceSettings} from "../src/offline/judge-contract";
import {estimateCost, sumUsd, PROVISIONAL_PRICES, type PriceCard} from "../src/offline/judge-cost";
import {bedrockConverseRequest, BedrockJudgeProvider, MockJudgeProvider, MOCK_USAGE} from "../src/offline/judge-providers";
import {pythonBedrockTransport} from "./judge-bedrock";
import {judgePublication} from "./judge-publication";
import {estimateJudgePlan, estimateManifestJudgeCost, planJudges, runJudges, summarizeJudgeCosts, type AuditRecord, type JudgeUnit, type RunPlan, type ProviderRequest} from "../src/offline/judge-runner";

/** 32-A verifies the export; reread source bytes against the SAME trusted manifest before handing off. */
export function verifiedJudgeExport(root: string, manifestHash: string, selectedIds: readonly string[]) {
  const batches = packetsFromExport(root, manifestHash);
  if (!selectedIds.length || new Set(selectedIds).size !== selectedIds.length) throw Error("explicit unique Chapter selection required");
  const base = realpathSync(root);
  const manifestBytes = readFileSync(join(base, "manifest.json"));
  if (createHash("sha256").update(manifestBytes).digest("hex") !== manifestHash) throw Error("export changed during handoff");
  const manifest = JSON.parse(manifestBytes.toString("utf8"));
  const read = (path: string, jsonl = false) => {
    const full = realpathSync(resolve(base, path)), rel = relative(base, full);
    if (rel === ".." || rel.startsWith(`..${sep}`) || resolve(base, path) !== full) throw Error("unsafe source path");
    const bytes = readFileSync(full);
    if (createHash("sha256").update(bytes).digest("hex") !== manifest.files[path]) throw Error("source changed during handoff");
    return jsonl ? bytes.toString("utf8").split(/\r?\n/).filter(Boolean).map(s => JSON.parse(s)) : JSON.parse(bytes.toString("utf8"));
  };
  const found = new Map<string, JudgeUnit>();
  for (const batch of batches) {
    const packets = batch.packets.filter(p => selectedIds.includes(p.unit_id));
    if (!packets.length) continue;
    const dir = batch.audit.source_directory;
    const frozen = read(dir + "chapter_manifest.json");
    const source: PacketSource = {events: read(dir + "events.jsonl", true),
      requests: read(dir + "ai.jsonl", true).filter((r: {SK: string}) => r.SK.endsWith("#REQ")).map((r: Record<string, string>) => ({
        suggestion_id: r.SK.split("#")[3], button_id: r.button_id, stage: r.stage, output: r.output ?? "replace", status: r.status,
        base_seq: Number(r.base_seq), started_at: r.started_at, resolved_seq: r.resolved_seq == null ? null : Number(r.resolved_seq),
        context: r.selection ? JSON.parse(r.selection)?.text ?? "" : "", model_id: r.model_id ?? null, suggestion: r.response ? JSON.parse(r.response) : null,
      })), final_document: read(`${dir}snapshots/${frozen.manifest.final_seq}.json`), manifest: frozen.manifest, frozen};
    for (const packet of packets) {
      if (found.has(packet.unit_id)) throw Error("ambiguous unit ID across source sessions");
      found.set(packet.unit_id, {packet, source, trust_digest: packetSourceDigest(source)});
    }
  }
  if (selectedIds.some(id => !found.has(id))) throw Error("selected unit missing from verified export");
  const scope = batches.flatMap(b => b.packets.filter(p => found.has(p.unit_id)).map(p => {
    const [member, session] = b.audit.source_directory.split("/");
    return {unit_id: p.unit_id, member, session};
  }));
  return {scope, units: selectedIds.map(id => found.get(id)!), source_audits: batches.filter(b => b.packets.some(p => selectedIds.includes(p.unit_id))).map(b => b.audit)};
}

/** Reserve from the exact messages sent, with conservative UTF-8 and envelope allowances. */
export function budgetJudgeCalls(plan: RunPlan, units: readonly JudgeUnit[], source: string,
  prices: readonly PriceCard[] = PROVISIONAL_PRICES) {
  const instructions = approvedInstructions(source);
  const packets = new Map(units.map(unit => [unit.packet.unit_id, unit.packet]));
  const calls = plan.calls.map(call => {
    const packet = packets.get(call.unit_id);
    if (!packet) throw Error("missing planned Judge packet");
    const packet_json = canonicalize(packet);
    if (packet_json === undefined) throw Error("invalid planned Judge packet");
    const request: ProviderRequest = {independent_call_id: call.independent_call_id,
      attempt_id: `${call.independent_call_id}:1`, model: call.model, system: instructions.system,
      packet_json, settings: plan.settings};
    const payloadBytes = Buffer.byteLength(JSON.stringify(bedrockConverseRequest(request).body), "utf8");
    const inputTokens = payloadBytes + 256;
    const cost = estimateCost(call.model, {...MOCK_USAGE, input_tokens:inputTokens,
      output_tokens:plan.settings.max_tokens}, prices);
    return {call_id:call.independent_call_id, payload_bytes:payloadBytes, input_token_reserve:inputTokens, cost};
  });
  const priced = calls.every(row => !row.cost.provisional && row.cost.estimated_usd !== null);
  return {calls, reserved_usd:priced ? sumUsd(calls.map(row=>row.cost.estimated_usd!)) : null};
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [root, anchor, selection, destination, configFile] = process.argv.slice(2);
  if (!root || !anchor || !selection || !destination) throw Error("usage: node --import tsx chapter-judge-runner.ts EXPORT MANIFEST_SHA UNIT_IDS_JSON NEW_OUTPUT [CONFIG_JSON]");
  const out = privateOutputPath(destination);
  const config: {run_id?: string; models?: JudgeModel[]; settings?: InferenceSettings; prices?: PriceCard[]; max_retries?: number;
    bedrock?: {authorization: string; max_estimated_usd: string; input_token_upper_bound?: number};
    mock_tokens?: {input: number; output: number}} = configFile ? JSON.parse(readFileSync(configFile, "utf8")) : {};
  if (Object.keys(config).some(k => !["run_id", "models", "settings", "prices", "max_retries", "mock_tokens", "bedrock"].includes(k))) throw Error("unknown runner configuration");
  const prompt = readFileSync(new URL("../../../scripts/experiments/issue15/JUDGE_PROMPT_V1.md", import.meta.url), "utf8");
  const loaded = verifiedJudgeExport(root, anchor, JSON.parse(readFileSync(selection, "utf8")));
  const options = {...config, run_id: config.run_id ?? randomUUID(), prompt_source: prompt};
  const plan = planJudges(loaded.units, options);
  if (config.mock_tokens && (!Number.isSafeInteger(config.mock_tokens.input) || config.mock_tokens.input < 0
    || !Number.isSafeInteger(config.mock_tokens.output) || config.mock_tokens.output < 0)) throw Error("invalid assumed mock token counts");
  const mode = config.bedrock ? "bedrock" : "mock";
  let reservation: ReturnType<typeof budgetJudgeCalls> | undefined;
  let budgetError: string | undefined;
  if (config.bedrock) {
    const {authorization, max_estimated_usd, input_token_upper_bound} = config.bedrock;
    if (process.env.COWRITE_JUDGE_BILLABLE_TRANSPORT !== "explicitly-approved" || !authorization?.trim()
      || !/^\d+(?:\.\d{1,12})?$/.test(max_estimated_usd) || Number(max_estimated_usd) <= 0
      || (input_token_upper_bound !== undefined && (!Number.isSafeInteger(input_token_upper_bound) || input_token_upper_bound < 1))
      || config.mock_tokens || (config.max_retries ?? 0) !== 0) throw Error("explicit authorization, budget and zero retries required");
    reservation = budgetJudgeCalls(plan, loaded.units, prompt, config.prices);
    if (reservation.reserved_usd === null || Number(reservation.reserved_usd) > Number(max_estimated_usd)) {
      budgetError = "verified pricing and sufficient estimated budget required";
    } else if (input_token_upper_bound !== undefined &&
      reservation.calls.some(call => call.input_token_reserve > input_token_upper_bound)) {
      budgetError = "planned input exceeds the configured per-call cap";
    }
  }
  const input = realpathSync(root);
  if (existsSync(out) || out === input || out.startsWith(input + sep)) throw Error("output must be new and outside source export");
  mkdirSync(out, {mode: 0o700});
  for (const dir of ["packets", "private-source-audit", "judge"]) mkdirSync(join(out, dir), {mode: 0o700});
  const save = (path: string, value: unknown) => writeFileSync(join(out, path), JSON.stringify(value, null, 2), {mode: 0o600});
  if (reservation) {
    save("judge/budget.json", {run_id:plan.run_id, ...reservation, cap_usd:config.bedrock!.max_estimated_usd,
      status:budgetError ? "blocked" : "reserved", error:budgetError ?? null});
    if (budgetError) throw Error(budgetError);
  }
  for (const unit of loaded.units) save(`packets/${unit.packet.unit_id.replaceAll(":", "-")}.json`, unit.packet);
  loaded.source_audits.forEach((audit, i) => save(`private-source-audit/${i}.json`, audit));
  save("judge/plan.json", plan); save("judge/instructions.json", approvedInstructions(prompt));
  save("judge/prices.json", config.prices ?? PROVISIONAL_PRICES);
  const usage = {...structuredClone(MOCK_USAGE), ...(config.mock_tokens ? {input_tokens: config.mock_tokens.input, output_tokens: config.mock_tokens.output} : {})};
  save("judge/preflight.json", {selected_pilot: estimateJudgePlan(plan, usage, config.prices),
    documents: Object.fromEntries(loaded.units.filter((u, i, a) => a.findIndex(x => x.packet.unit_id.split(":").slice(0, -1).join(":") === u.packet.unit_id.split(":").slice(0, -1).join(":")) === i)
      .map(u => [u.packet.unit_id.split(":").slice(0, -1).join(":"), estimateManifestJudgeCost(u.source.manifest, usage, config.models, config.prices)]))});
  const journal: AuditRecord[] = []; let finishedPlan: RunPlan | null = null;
  const provider = mode === "bedrock" ? new BedrockJudgeProvider(pythonBedrockTransport) : new MockJudgeProvider(undefined, usage);
  if (config.bedrock) save("judge/authorization.json", config.bedrock);
  const result = await runJudges(loaded.units, {...options, provider, on_record: record => {
    appendFileSync(join(out, "judge/attempts.jsonl"), JSON.stringify(record) + "\n", {mode: 0o600}); journal.push(record);
    if (finishedPlan) save("judge/costs.json", summarizeJudgeCosts(journal, finishedPlan));
  }});
  finishedPlan = result.plan;
  const importFile = "judge/participant-import.json";
  save(importFile, judgePublication(result, loaded.units, loaded.scope, mode));
  const importSha = createHash("sha256").update(readFileSync(join(out, importFile))).digest("hex");
  save("judge/participant-import-sha256.json", {file:importFile, sha256:importSha, run_id:result.plan.run_id});
  save("judge/final.json", result.final); save("judge/costs.json", summarizeJudgeCosts(journal, result.plan));
  console.log(JSON.stringify({run_id: result.plan.run_id, execution_mode: mode, planned: plan.calls.length,
    attempts: result.records.filter(r => r.event === "attempt_finished").length, succeeded: result.final.filter(r => r.status === "succeeded").length,
    participant_import_sha256: importSha, costs: result.costs.total, scientific_validity: "NOT_TESTED"}));
}
