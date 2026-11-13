import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { createServer } from "node:net";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";

const dir = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const url = "http://localhost:3001/v/junha-question/";

// Fail before opening a browser if another server already occupies this port.
const probe = createServer();
try {
  await new Promise((resolve, reject) => {
    probe.once("error", reject);
    probe.listen(3001, () => probe.close(resolve));
  });
} catch (error) {
  console.error("Port 3001 is unavailable. Close the existing editor window and try again.");
  console.error(error.message);
  process.exit(1);
}

const server = spawn(process.execPath, [require.resolve("next/dist/bin/next"), "dev", "--port", "3001"], {
  cwd: dir, stdio: "inherit",
  env: { ...process.env, NEXT_PUBLIC_AI_MODE: "mock", NEXT_DIST_DIR: ".next-mock" },
});
let stopped = false;
server.on("error", (error) => {
  console.error(error.message);
  stopped = true;
  process.exitCode = 1;
});
server.on("exit", (code) => {
  stopped = true;
  process.exitCode = code ?? 1;
});
for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => {
    stopped = true;
    server.kill(signal);
  });
}

console.log("Starting junha-question. The browser will open when ready. Stop with Ctrl+C.");
const deadline = Date.now() + 120_000;
let ready = false;
while (!stopped && Date.now() < deadline) {
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(3000) });
    await response.body?.cancel();
    if (response.ok && !stopped) { ready = true; break; }
  } catch { /* The server is still compiling. */ }
  await delay(500);
}
if (ready) {
  console.log(`Ready: ${url}`);
  const browser = spawn("powershell.exe", ["-NoProfile", "-Command", `Start-Process '${url}'`], {
    windowsHide: true, stdio: "inherit",
  });
  browser.on("error", () => console.error(`Open this address in your browser: ${url}`));
  browser.on("exit", (code) => {
    if (code) console.error(`Open this address in your browser: ${url}`);
  });
} else if (!stopped) {
  console.error("The editor did not become ready within 2 minutes. Check the error messages above.");
  server.kill();
  process.exitCode = 1;
}
