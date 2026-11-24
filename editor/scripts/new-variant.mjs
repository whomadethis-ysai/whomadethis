/**
 * Create a new editor variant from _template (SPEC 8.2).
 *
 *   pnpm new-variant <owner>-<idea> [--owner <github user>] [--branch]   e.g. myname-quiz
 *
 * Copies variants/_template to variants/<name>, sets the package name (the folder name sets basePath),
 * writes OWNER and the variant notes (AGENTS.md). With --branch it first creates the git
 * branch variant/<name> and switches to it, so the new folder is committed there.
 */
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const name = args.find((a) => !a.startsWith("--"));
// Same rule as the server (server/backend/app/routes/sessions.py VARIANT_RE).
const NAME_RE = /^[a-z][a-z0-9]*(-[a-z0-9]+)+$/;

if (!name || !NAME_RE.test(name)) {
  console.error("변형 이름은 <만든 사람>-<아이디어> 형식이에요. 소문자·숫자·하이픈만 쓰고, 하이픈이 하나 이상 있어야 해요.");
  console.error("예: pnpm new-variant myname-quiz");
  process.exit(2);
}

const src = join(root, "variants", "_template");
const dest = join(root, "variants", name);
if (existsSync(dest)) {
  console.error(`이미 있는 변형이에요: variants/${name}`);
  process.exit(1);
}
// Archived variants (editor/archive/variants/) are no longer built, but their sessions keep the
// name: a new variant with the same name would mix with them in the data.
if (existsSync(join(root, "archive", "variants", name))) {
  console.error(`보관된 변형과 이름이 같아요: archive/variants/${name}. 세션 기록이 섞이지 않게 다른 이름을 써 주세요.`);
  process.exit(1);
}
// Names with pilot sessions but no folder in variants/ or archive/ (preview-only variants). The
// server and SDK still treat them specially (seungwoo-rubric-copyright is in COPYRIGHT_VARIANTS:
// 120–700 characters and the copyright sheet), so a new variant must not take one.
const RETIRED_NAMES = new Set(["seungwoo-rubric-copyright"]);
if (RETIRED_NAMES.has(name)) {
  console.error(`예전 미리보기 변형의 이름이라 쓸 수 없어요: ${name}. 세션 기록이 섞이지 않게 다른 이름을 써 주세요.`);
  process.exit(1);
}

if (args.includes("--branch")) {
  try {
    execFileSync("git", ["switch", "-c", `variant/${name}`], { cwd: root, stdio: ["ignore", "pipe", "pipe"] });
    console.log(`git 브랜치 variant/${name}을(를) 만들고 그 브랜치로 바꿨어요.`);
  } catch (e) {
    console.error(`git 브랜치 variant/${name}을(를) 만들지 못했어요. 아무것도 만들지 않았어요.`);
    console.error(e.stderr?.toString().trim() || e.message);
    process.exit(1);
  }
}

const SKIP = new Set(["node_modules", ".next", "out", "next-env.d.ts", "tsconfig.tsbuildinfo", "OWNER", "test-results"]);
cpSync(src, dest, { recursive: true, filter: (p) => !SKIP.has(basename(p)) && !basename(p).startsWith(".next") });

const pkgPath = join(dest, "package.json");
const pkg = JSON.parse(readFileSync(pkgPath, "utf8"));
pkg.name = name;
writeFileSync(pkgPath, JSON.stringify(pkg, null, 2) + "\n");

// The variant name (basePath, recorded session variant, buttons.yaml) comes from the folder name.

let owner = args[args.indexOf("--owner") + 1];
if (!args.includes("--owner")) {
  try {
    owner = execFileSync("gh", ["api", "user", "--jq", ".login"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
  } catch {
    owner = "";
  }
}
writeFileSync(join(dest, "OWNER"), `${owner}\n`);
if (!owner) {
  console.warn(
    "주의: GitHub 아이디를 알 수 없어서 OWNER 파일이 비어 있어요. " +
      `variants/${name}/OWNER에 내 GitHub 아이디를 적거나, gh auth login 후 다시 만드세요(--owner <아이디>도 가능).`,
  );
}

writeFileSync(
  join(dest, "AGENTS.md"),
  `# ${name}

> 작업 규칙과 안내: \`editor/variants/AGENTS.md\` (바꿔도 되는 것, 꼭 지킬 연구 조건, 막혔을 때). 이 파일은 내 변형의 노트입니다.

## 아이디어 (한두 줄)

## 가설: 이 변형을 쓰면 사용자는 자기 기여를 어떻게 느낄 것인가

## 디자인

Astryx 0.7.10(neutral) 컴포넌트로 만듭니다(\`editor/variants/AGENTS.md\` 4장). 색·분위기는 \`app/globals.css\`의 \`[data-astryx-theme]\`에서 바꿉니다. 예외 요청: (없음)

## 바꾼 것 (화면 / 버튼 / 프롬프트 / 지표)

## 써본 소감

## 백엔드 요청
`,
);
writeFileSync(join(dest, "CLAUDE.md"), "@AGENTS.md\n");

console.log(`variants/${name}을(를) 만들었어요.

다음 순서:
  pnpm install
  pnpm dev:all ${name} --mock    # 서버 없이 화면만 → http://localhost:3001/v/${name}/ (영문·숫자 아무 토큰)
  pnpm dev:all ${name}           # DB + API + 이 변형 → http://localhost:3000/v/${name}/ (토큰 dev-member1)
  pnpm check ${name}             # 올리기 전 검사
  pnpm e2e ${name} --mock        # 브라우저 테스트 (서버 없이)

안내서: editor/variants/AGENTS.md (바꿔도 되는 것, 꼭 지킬 것, 막혔을 때)
화면 부품은 Astryx로만 만들어요. pnpm check가 [디자인]으로 확인해요.
`);
