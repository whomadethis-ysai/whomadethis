/** Node subprocess. All privileged operations belong to the shell. */
import { readFileSync } from "node:fs";
import { setTimeout as setTimer, clearTimeout as clearTimer } from "node:timers";
import { runWorker, type WorkerPrompts } from "./judge-worker-run";
import { MAX_MESSAGE_BYTES, object, parseStart, REPLY_REASONS, STOP_REASONS,
  type Invoke, type Reply, type WorkerOutput } from "./judge-worker-protocol";

declare const __JUDGE_WORKER_PROMPTS__: WorkerPrompts;
// The bundle embeds both prompts (build-judge-worker.mjs); tsx runs read the same two files.
const prompts: WorkerPrompts = typeof __JUDGE_WORKER_PROMPTS__ === "object" ? __JUDGE_WORKER_PROMPTS__ : {
  v1:readFileSync(new URL("../../../scripts/experiments/issue15/JUDGE_PROMPT_V1.md", import.meta.url), "utf8"),
  b6:readFileSync(new URL("../../../../server/backend/judge_worker/bottom_up/handoff/prompts/P-noexample.system.txt", import.meta.url), "utf8"),
};

const decoder = new TextDecoder("utf-8", {fatal:true, ignoreBOM:true});
const controller = new AbortController();
let buffered: Buffer<ArrayBufferLike> = Buffer.alloc(0);
let phase: "empty" | "running" | "done" | "error" = "empty";
let nextId = 1;
const pending = new Map<number, {resolve:(reply:Reply | null) => void; timer:ReturnType<typeof setTimer>}>();
const abandoned = new Set<number>();

function settle(id: number, reply: Reply | null) {
  const call = pending.get(id)!;
  pending.delete(id);
  clearTimer(call.timer);
  if (!reply) abandoned.add(id);
  call.resolve(reply);
}

function stop() {
  controller.abort();
  for (const id of pending.keys()) settle(id, null);
}

function fail(code: string) {
  if (phase === "error" || phase === "done") return;
  phase = "error";
  process.stderr.write(`judge worker: ${code}\n`);
  process.exitCode = 1;
  stop();
  process.stdin.destroy();
}

function send(message: WorkerOutput) {
  if (phase !== "running") return;
  const json = JSON.stringify(message);
  if (Buffer.byteLength(json, "utf8") > MAX_MESSAGE_BYTES) throw Error("message_size");
  process.stdout.write(json + "\n");
}

function invoke(message: Omit<Invoke, "op" | "id">): Promise<Reply | null> {
  controller.signal.throwIfAborted();
  const id = nextId++;
  return new Promise(resolve => {
    send({...message, op:"invoke", id});
    pending.set(id, {resolve, timer:setTimer(() => settle(id, null), 75_000)});
  });
}

function receive(bytes: Buffer) {
  const message: unknown = JSON.parse(decoder.decode(bytes));
  if (!object(message)) throw Error("invalid_message");
  if (phase === "empty") {
    const start = parseStart(message);
    phase = "running";
    void Promise.resolve().then(() => runWorker(start, prompts, {signal:controller.signal, stop, invoke, record:send}))
      .then(result => {
        if (phase !== "running") return;
        send(result);
        phase = "done";
        process.stdin.destroy();
      })
      .catch(error => {
        // Only our fixed diagnostic codes may be emitted, never exception data or paths.
        const code = error instanceof Error && ["packet_drift", "used_tries", "prior_call", "message_size",
          "price_cards", "job_binding", "prior_judgment", "export_scope", "settings", "call_history",
          "missing_prior_success", "b0_build", "b6_integrity", "wire_drift", "unknown_method",
          "adapter_timeout", "adapter_unavailable"].includes(error.message) ? error.message : "invalid_work";
        fail(code);
      });
    return;
  }
  if (phase !== "running") return;
  if (message.op === "stop" && (STOP_REASONS as readonly unknown[]).includes(message.reason)) {
    stop();
    return;
  }
  if (message.op !== "reply" || typeof message.id !== "number" || !Number.isSafeInteger(message.id) ||
      (message.ok === true ? !object(message.receipt) :
        message.ok !== false || !(REPLY_REASONS as readonly unknown[]).includes(message.reason) ||
        (message.detail !== undefined && typeof message.detail !== "string"))) throw Error("invalid_message");
  const id = message.id;
  if (abandoned.delete(id)) return;  // a late reply cannot change the sealed result
  if (!pending.has(id)) throw Error("unknown_reply");
  settle(id, message as Reply);
}

process.stdin.on("data", (chunk: Buffer) => {
  try {
    let offset = 0;
    while (offset < chunk.length && phase !== "error" && phase !== "done") {
      const lf = chunk.indexOf(10, offset);
      const end = lf < 0 ? chunk.length : lf;
      if (buffered.length + end - offset > MAX_MESSAGE_BYTES) throw Error("message_size");
      const part = chunk.subarray(offset, end);
      const line = buffered.length ? Buffer.concat([buffered, part]) : part;
      if (lf < 0) { buffered = line; break; }
      buffered = Buffer.alloc(0);
      receive(line);
      offset = lf + 1;
    }
  } catch { fail("invalid_ipc"); }
});
process.stdin.once("end", () => fail("stdin_eof"));
process.stdin.once("error", () => fail("stdin_error"));
process.stdout.once("error", () => fail("stdout_error"));
