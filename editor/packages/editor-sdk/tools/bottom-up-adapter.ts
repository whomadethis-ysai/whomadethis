/**
 * Node-only client of the vendored B0/B6 adapter (server/backend/judge_worker/bottom_up/adapter.py).
 *
 * Each call is one short-lived `python -I -B adapter.py <op>` child: JSON on stdin, one JSON line
 * on stdout. The shell sets JUDGE_B6_PYTHON (its own interpreter) and JUDGE_B6_ADAPTER. Only the
 * fixed codes leave here:
 *   - the adapter's own {"error": code} line -> Error("b0_build" | "b6_integrity") (deterministic:
 *     the shell closes the JOB job_failed);
 *   - a missing environment or interpreter (ENOENT) -> Error("unknown_method") (deterministic);
 *   - a timeout kill -> Error("adapter_timeout"), and any other child failure with no {error} line
 *     (a signal or OOM kill, a non-zero exit with empty stdout, a spawn error such as EAGAIN, an
 *     oversized stdout) -> Error("adapter_unavailable"). Both are transient: the shell's runner_crash
 *     path releases the lease for one retry.
 * After a paid reply the Runner does not let a validate failure escape: judge-worker-run records
 * that attempt `failed` (b6_validate_error, the code as its message) so its billing stays known.
 * The adapter's stderr is discarded.
 *
 * The offline research report (chapter-report-input.ts) is synchronous, so it uses the *Sync
 * variants with explicit paths (--python / JUDGE_B6_PYTHON, default server/backend/.venv);
 * the same adapter, the same checks.
 */
import { execFile, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { B6_VENDOR_PACKAGE_FILES_SHA256, parseAdapterVerdict, type AdapterVerdict, type B6Unit } from "../src/offline/judge-b6";

/**
 * Per-child wall-clock limits, from the worker image under `docker run --platform linux/amd64
 * --cpus 0.5 --memory 1g` (the task's 512/1024, 2026-11-29): the real-size R5 build (5 Chapters,
 * 38.7 KB wire) took 10.1 s and R4 3.9 s; a validate of the R5 wire about 1 s. The build limit keeps
 * about 6x and the validate limit 15x headroom. A timeout is transient (adapter_timeout), never
 * job_failed at once. Mutable only so tests can shorten them; nothing in the worker changes them.
 */
export const ADAPTER_TIMEOUT_MS = {build:60_000, validate:15_000};
// Offline only: no lease is waiting, so a loaded machine gets more time.
const OFFLINE_TIMEOUT_MS = 120_000;
const MAX_BUFFER = 16 * 1024 * 1024;
const CODES = ["b0_build", "b6_integrity"] as const;
/** Codes for a child that did not answer; not deterministic (session.py DETERMINISTIC leaves them out). */
export const ADAPTER_TRANSIENT = ["adapter_timeout", "adapter_unavailable"] as const;
type Op = "build" | "validate";

/** The interpreter and adapter one call runs; the worker takes both from the shell's environment. */
export interface AdapterPaths { python: string; adapter: string }
const fromEnv = (): AdapterPaths | null => {
  const python = process.env.JUDGE_B6_PYTHON, adapter = process.env.JUDGE_B6_ADAPTER;
  return python && adapter ? {python, adapter} : null;
};
/** Offline default: the checkout's server venv and adapter. `python` (e.g. --python) wins over JUDGE_B6_PYTHON. */
export function localAdapterPaths(python?: string): AdapterPaths {
  return {
    python:python || process.env.JUDGE_B6_PYTHON ||
      fileURLToPath(new URL("../../../../server/backend/.venv/bin/python", import.meta.url)),
    adapter:fileURLToPath(new URL("../../../../server/backend/judge_worker/bottom_up/adapter.py", import.meta.url)),
  };
}
const argv = (paths: AdapterPaths, op: Op) => ["-I", "-B", paths.adapter, op];
const childEnv = () => ({PATH:process.env.PATH ?? ""});

/** How a child ended when it did not exit 0: execFile's error, or spawnSync's error/status/signal. */
export interface ChildFailure {code?: unknown; killed?: boolean; signal?: string | null}

/**
 * One child's outcome as a fixed code or the parsed stdout line. Only a printed {"error": code}
 * is deterministic; a child that was killed or exited without that line is transient.
 */
export function settle(stdout: string, error: ChildFailure | null | undefined, failure: typeof CODES[number]): unknown {
  let parsed: unknown = null;
  try { parsed = JSON.parse(stdout); } catch { /* stays null */ }
  const code = parsed && typeof parsed === "object" ? (parsed as {error?: unknown}).error : undefined;
  if (typeof code === "string" && !error?.killed && !error?.signal) {
    throw Error((CODES as readonly string[]).includes(code) ? code : failure);
  }
  if (error) {
    if (error.code === "ENOENT") throw Error("unknown_method");
    if (error.killed === true || error.code === "ETIMEDOUT") throw Error("adapter_timeout");
    throw Error("adapter_unavailable");
  }
  // Exit 0 with no JSON line, or with something other than an object, is the adapter's own fault.
  if (parsed === null || typeof parsed !== "object") throw Error(failure);
  return parsed;
}

function run(op: Op, input: unknown, timeout: number, failure: typeof CODES[number]): Promise<unknown> {
  const paths = fromEnv();
  if (!paths) return Promise.reject(Error("unknown_method"));
  return new Promise((resolve, reject) => {
    const child = execFile(paths.python, argv(paths, op), {timeout, maxBuffer:MAX_BUFFER, encoding:"utf8",
      env:childEnv()}, (error, stdout) => {
      try { resolve(settle(stdout, error as NodeJS.ErrnoException | null, failure)); } catch (e) { reject(e); }
    });
    child.stdin?.on("error", () => { /* the exit callback reports it */ });
    child.stdin?.end(JSON.stringify(input));
  });
}

function runSync(paths: AdapterPaths, op: Op, input: unknown, timeout: number, failure: typeof CODES[number]): unknown {
  const child = spawnSync(paths.python, argv(paths, op), {input:JSON.stringify(input), timeout, maxBuffer:MAX_BUFFER,
    encoding:"utf8", env:childEnv(), stdio:["pipe", "pipe", "ignore"]});
  const error = child.error as NodeJS.ErrnoException | undefined;
  return settle(child.stdout ?? "", error ? {code:error.code, signal:child.signal} :
    child.status !== 0 || child.signal ? {code:child.status, signal:child.signal} : null, failure);
}

export interface BuildInput {
  export_dir: string; manifest_sha256: string; member: string; sid: string;
  v1: {unit_id: string; packet_json: string; packet_sha256: string}[];
}

/** B0 + B6 wire + reduced receipt per Chapter; one call per lease. */
export async function buildB6(input: BuildInput): Promise<B6Unit[]> {
  return builtUnits(input, await run("build", input, ADAPTER_TIMEOUT_MS.build, "b0_build"));
}
export function buildB6Sync(input: BuildInput, paths: AdapterPaths): B6Unit[] {
  return builtUnits(input, runSync(paths, "build", input, OFFLINE_TIMEOUT_MS, "b0_build"));
}
function builtUnits(input: BuildInput, output: unknown): B6Unit[] {
  const out = output as {schema?: unknown; units?: unknown; vendor?: {package_files_sha256?: unknown}};
  const units = out.units as B6Unit[];
  if (out.schema !== "judge-b6-build-v1" || out.vendor?.package_files_sha256 !== B6_VENDOR_PACKAGE_FILES_SHA256 ||
      !Array.isArray(units) || units.length !== input.v1.length ||
      units.some((unit, i) => !unit || unit.unit_id !== input.v1[i].unit_id || typeof unit.wire !== "string" ||
        typeof unit.b0 !== "string" || typeof unit.wire_sha256 !== "string" || typeof unit.b0_sha256 !== "string" ||
        !Number.isSafeInteger(unit.wire_bytes) || Buffer.byteLength(unit.wire, "utf8") !== unit.wire_bytes ||
        typeof unit.unit !== "string" || !unit.receipt || typeof unit.receipt !== "object")) throw Error("b6_integrity");
  return units.map(unit => ({unit_id:unit.unit_id, unit:unit.unit, wire:unit.wire, wire_sha256:unit.wire_sha256,
    wire_bytes:unit.wire_bytes, b0:unit.b0, b0_sha256:unit.b0_sha256, receipt:unit.receipt}));
}

/** phase1_validation.dual() on one reply; the verdict is SINGLE_FENCE_NORMALIZED.strict_valid. */
export async function validateB6(unit: B6Unit, rawText: string | null): Promise<AdapterVerdict> {
  return parseAdapterVerdict(await run("validate", {b0:unit.b0, receipt:unit.receipt, raw_text:rawText},
    ADAPTER_TIMEOUT_MS.validate, "b6_integrity"));
}
export function validateB6Sync(unit: B6Unit, rawText: string | null, paths: AdapterPaths): AdapterVerdict {
  return parseAdapterVerdict(runSync(paths, "validate", {b0:unit.b0, receipt:unit.receipt, raw_text:rawText},
    OFFLINE_TIMEOUT_MS, "b6_integrity"));
}
