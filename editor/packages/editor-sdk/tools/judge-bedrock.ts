/** Node-only bridge to the repository's existing boto3 dependency. */
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import type { BedrockTransport } from "../src/offline/judge-providers";

export const pythonBedrockTransport: BedrockTransport = (request, signal) => new Promise((resolve, reject) => {
  const backend = fileURLToPath(new URL("../../../../server/backend/", import.meta.url));
  const child = spawn("uv", ["run", "--offline", "--frozen", "python", "-m", "scripts.judge_converse"], {
    cwd: backend, signal, stdio: ["pipe", "pipe", "ignore"],
  });
  const output: Buffer[] = [];
  child.stdout.on("data", (part: Buffer) => output.push(part));
  child.on("error", reject);
  child.stdin.on("error", reject);
  child.on("close", code => {
    if (code !== 0) return reject(Error(`Bedrock transport exited with status ${code}`));
    try { resolve(JSON.parse(Buffer.concat(output).toString("utf8"))); }
    catch { reject(Error("invalid Bedrock transport receipt")); }
  });
  child.stdin.end(JSON.stringify(request));
});
