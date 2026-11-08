/**
 * Checks what this computer needs to work on a variant, with what to do when something is missing.
 * Runs without pnpm:  node scripts/check-setup.mjs   (in editor/)   or   pnpm check-setup
 */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const editor = join(dirname(fileURLToPath(import.meta.url)), "..");
const mac = process.platform === "darwin";
let missingRequired = 0;

function out(cmd, args) {
  try {
    return execFileSync(cmd, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  } catch {
    return null;
  }
}

function report(ok, name, detail, fix, required) {
  const mark = ok ? "\x1b[32m✓\x1b[0m" : required ? "\x1b[31m✗\x1b[0m" : "\x1b[33m!\x1b[0m";
  console.log(`${mark} ${name}${detail ? `: ${detail}` : ""}`);
  if (!ok) {
    console.log(`    → ${fix}`);
    if (required) missingRequired++;
  }
}

console.log("\x1b[1m필수 (화면 작업, mock 모드)\x1b[0m");
if (process.platform === "win32") {
  report(false, "운영체제", "Windows", "Windows에서는 WSL2(Ubuntu) 안에서 작업하세요. 빌드·실행 스크립트가 macOS/Linux 기준이에요", true);
}

if (mac && !out("brew", ["--version"])) {
  console.log("  (아래 안내의 brew가 없으면 먼저 https://brew.sh 의 설치 명령을 터미널에 붙여 넣으세요)");
}

const nodeMajor = Number(process.versions.node.split(".")[0]);
report(nodeMajor >= 24, "Node.js", `v${process.versions.node}`, mac ? "brew install node@24 (또는 https://nodejs.org 의 24 LTS)" : "https://nodejs.org 에서 24 LTS 설치", true);

const wantPnpm = JSON.parse(readFileSync(join(editor, "package.json"), "utf8")).packageManager?.split("@")[1];
const pnpm = out("pnpm", ["--version"]);
report(
  !!pnpm && pnpm.split(".")[0] === wantPnpm?.split(".")[0],
  "pnpm",
  pnpm ? `${pnpm} (필요: ${wantPnpm})` : "없음",
  "corepack enable pnpm   (Node.js에 들어 있음. 그다음 editor/에서 pnpm --version)",
  true,
);

const git = out("git", ["--version"]);
report(!!git, "git", git ?? "없음", mac ? "xcode-select --install" : "sudo apt install git", true);
const gitName = out("git", ["config", "user.name"]);
const gitEmail = out("git", ["config", "user.email"]);
report(!!gitName && !!gitEmail, "git 사용자", gitName && gitEmail ? `${gitName} <${gitEmail}>` : "없음",
  'git config --global user.name "GitHub 아이디"   그리고   git config --global user.email "GitHub 이메일"', true);

report(existsSync(join(editor, "node_modules")), "패키지 설치", existsSync(join(editor, "node_modules")) ? "됨" : "안 됨", "editor/에서 pnpm install", true);

const chromePaths = mac
  ? ["/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"]
  : ["/usr/bin/google-chrome", "/usr/bin/google-chrome-stable", "/opt/google/chrome/chrome"];
const chrome = chromePaths.some((p) => existsSync(p));
report(chrome, "Chrome (브라우저 테스트)", chrome ? "있음" : "없음", "https://www.google.com/chrome 에서 설치", true);

console.log("\n\x1b[1m올리기 (PR)\x1b[0m");
const gh = out("gh", ["--version"]);
const ghUser = gh ? out("gh", ["api", "user", "--jq", ".login"]) : null;
report(!!ghUser, "GitHub CLI 로그인", ghUser ?? (gh ? "로그인 안 됨" : "없음"),
  gh ? "gh auth login" : mac ? "brew install gh   그다음   gh auth login" : "https://cli.github.com 설치 후 gh auth login", false);

console.log("\n\x1b[1m서버까지 켜서 볼 때 (pnpm dev:all <변형>, live 테스트)\x1b[0m");
const dockerInfo = out("docker", ["info", "--format", "{{.ServerVersion}}"]);
report(!!dockerInfo, "Docker", dockerInfo ? `실행 중 (${dockerInfo})` : out("docker", ["--version"]) ? "설치됨, 꺼져 있음" : "없음",
  out("docker", ["--version"]) ? "Docker Desktop 앱을 켜세요" : "https://www.docker.com/products/docker-desktop 설치 후 실행", false);
const uv = out("uv", ["--version"]);
report(!!uv, "uv (서버 실행)", uv ?? "없음", mac ? "brew install uv" : "curl -LsSf https://astral.sh/uv/install.sh | sh", false);

console.log(
  missingRequired
    ? `\n필수 항목 ${missingRequired}개가 빠졌어요. 위의 → 안내대로 설치한 뒤 다시 확인하세요.`
    : "\n필수 항목은 모두 준비됐어요. 시작: pnpm new-variant <내 이름>-<아이디어> --branch",
);
process.exit(missingRequired ? 1 : 0);
