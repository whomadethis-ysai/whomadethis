/** Node-only bridge to the repository's existing boto3 dependency. */
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import type { BedrockTransport } from "../src/offline/judge-providers";

/** Classify a bounded stderr tail without retaining request text, paths, or credentials. */
export function judgeTransportDiagnostic(stderr: string): string {
  const reported = /^judge_converse_error:([A-Za-z][A-Za-z0-9]{0,79})$/m.exec(stderr)?.[1];
  if (reported) return reported;
  if (/^ValueError: unapproved Judge model or region$/m.test(stderr)) return "unapproved_model_or_region";
  if (/^(ModuleNotFoundError|ImportError):/m.test(stderr)) return "python_import_failed";
  if (/^error:/m.test(stderr)) return "uv_startup_failed";
  if (/^billable Judge transport is disabled$/m.test(stderr)) return "billable_transport_disabled";
  // Only retain conventional exception names, never arbitrary stderr tokens.
  const lastLine = stderr.trimEnd().split("\n").at(-1) ?? "";
  const exception = /^(RuntimeError|ValueError|TypeError|OSError|TimeoutError|PermissionError|FileNotFoundError|JSONDecodeError|KeyError|AttributeError|AssertionError)(?=:|$)/.exec(lastLine)?.[1];
  return exception ? `unclassified:${exception}` : "unclassified";
}

export const pythonBedrockTransport: BedrockTransport = (request, signal) => new Promise((resolve, reject) => {
  const backend = fileURLToPath(new URL("../../../../server/backend/", import.meta.url));
  const child = spawn("uv", ["run", "--offline", "--frozen", "python", "-m", "scripts.judge_converse"], {
    cwd: backend, signal, stdio: ["pipe", "pipe", "pipe"],
  });
  const output: Buffer[] = [];
  let stderr = Buffer.alloc(0);
  child.stderr.on("data", (part: Buffer) => { stderr = Buffer.concat([stderr, part]).subarray(-4096); });
  child.stdout.on("data", (part: Buffer) => output.push(part));
  child.on("error", reject);
  child.stdin.on("error", reject);
  child.on("close", code => {
    if (code !== 0) {
      const diagnostic = judgeTransportDiagnostic(stderr.toString("utf8"));
      return reject(Error(`Bedrock transport exited with status ${code}: ${diagnostic}`));
    }
    try { resolve(JSON.parse(Buffer.concat(output).toString("utf8"))); }
    catch { reject(Error("invalid Bedrock transport receipt")); }
  });
  child.stdin.end(JSON.stringify(request));
});
