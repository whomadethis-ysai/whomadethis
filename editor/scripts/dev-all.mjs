/**
 * Start everything a variant needs, with one command.
 *
 *   pnpm dev:all <variant>          # DynamoDB Local + API (:8010) + the variant (:3000)
 *   pnpm dev:all <variant> --mock   # screens only, no server (:3001)
 *
 * Parts that are already running are reused. Ctrl+C stops what this command started
 * (DynamoDB Local keeps running in Docker; stop it with `docker compose down` in server/).
 */
import { execFileSync, spawn } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { connect } from "node:net";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { variantMainPath } from "../packages/editor-sdk/build/buttons-env.mjs";

const editor = join(dirname(fileURLToPath(import.meta.url)), "..");
const repo = join(editor, "..");
const args = process.argv.slice(2);
const variant = args.find((a) => !a.startsWith("--"));
const mock = args.includes("--mock");
const variants = readdirSync(join(editor, "variants")).filter((v) => existsSync(join(editor, "variants", v, "package.json")));

if (!variant || !variants.includes(variant)) {
  console.error(`변형 이름을 적어 주세요. 있는 변형: ${variants.join(", ")}`);
  console.error("예: pnpm dev:all _template");
  process.exit(2);
}

const say = (msg) => console.log(`\x1b[1m[dev:all]\x1b[0m ${msg}`);
const children = [];

function listening(port) {
  return new Promise((resolve) => {
    const s = connect({ port, host: "127.0.0.1" }, () => {
      s.end();
      resolve(true);
    });
    s.on("error", () => resolve(false));
  });
}

function start(name, cmd, cmdArgs, cwd, extraEnv = {}) {
  // Own process group, so stopping it also stops what it started (pnpm → next, uv → uvicorn).
  const child = spawn(cmd, cmdArgs, {
    cwd,
    detached: true,
    stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, ...extraEnv },
  });
  const tag = `\x1b[2m[${name}]\x1b[0m `;
  for (const stream of [child.stdout, child.stderr]) {
    stream.on("data", (d) => process.stdout.write(d.toString().replace(/^(?=.)/gm, tag)));
  }
  child.on("exit", (code) => {
    if (code && !stopping) say(`${name}이(가) 멈췄어요 (code ${code}). 위의 메시지를 확인해 주세요.`);
  });
  children.push(child);
  return child;
}

function run(cmd, cmdArgs, cwd, failMsg) {
  try {
    execFileSync(cmd, cmdArgs, { cwd, stdio: "pipe" });
  } catch (e) {
    say(failMsg);
    console.error(e.stderr?.toString() || e.message);
    process.exit(1);
  }
}

let stopping = false;
function stop() {
  stopping = true;
  for (const c of children) {
    try {
      process.kill(-c.pid, "SIGTERM");
    } catch {
      /* already gone */
    }
  }
  process.exit(0);
}
process.on("SIGINT", stop);
process.on("SIGTERM", stop);

const port = mock ? 3001 : 3000;
if (await listening(port)) {
  say(`${port}번 포트를 이미 다른 개발 서버가 쓰고 있어요. 그 창에서 Ctrl+C로 끄고 다시 실행해 주세요.`);
  say(`(지금 떠 있는 변형을 그대로 보려면 http://localhost:${port}/v/<변형>/ 을 여세요)`);
  process.exit(1);
}

if (!mock) {
  // 1. DynamoDB Local (Docker)
  say("DynamoDB Local을 켜는 중이에요 (Docker)…");
  run("docker", ["compose", "up", "-d"], join(repo, "server"), "Docker를 켜지 못했어요. Docker Desktop이 실행 중인지 확인해 주세요.");
  const backend = join(repo, "server", "backend");
  run("uv", ["run", "python", "-m", "scripts.create_table"], backend, "DB 테이블을 만들지 못했어요. DynamoDB Local이 켜졌는지 확인해 주세요.");

  // 2. API
  if (await listening(8010)) {
    say("API(:8010)가 이미 켜져 있어서 그대로 써요.");
  } else {
    say("API(:8010)를 켜는 중이에요…");
    start("api", "uv", ["run", "uvicorn", "app.main:app", "--port", "8010"], backend);
  }
}

// 3. The variant
say(`${variant}을(를) 켜는 중이에요…`);
// By folder, not package name: _template's package is named "template".
start(variant, "pnpm", ["--filter", `./variants/${variant}`, mock ? "dev:mock" : "dev"], editor);
for (let i = 0; i < 120 && !(await listening(port)); i++) await new Promise((r) => setTimeout(r, 500));
say(`준비됐어요: http://localhost:${port}${variantMainPath(variant)}/  ${mock ? "(mock: 영문·숫자 아무 토큰)" : "(토큰: dev-member1)"}`);
say("끄려면 Ctrl+C");
