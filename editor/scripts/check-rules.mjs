/**
 * Rules for variants: research conditions ([연구]), UI = Astryx ([디자인]), static export (SPEC 8.1), config, buttons.yaml.
 *
 *   pnpm check-rules            # every variant: source rules
 *   pnpm check-rules --built    # also check each variant's out/ folder (run after next build)
 *   node scripts/check-rules.mjs --apps   # only the lead's apps (apps/*): the [디자인] source rules
 *
 * Errors make the command fail; warnings are printed only. Messages are in Korean for teammates.
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { parse as parseYaml } from "yaml";
import { variantBasePath } from "../packages/editor-sdk/build/buttons-env.mjs";


/** Where the built variant is served: /v/<public name>, preview builds (COWRITE_PREVIEW_VERSION) under /p/. */
function siteBase(variant) {
  return variantBasePath(variant);
}

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const variantsDir = join(root, "variants");
const checkBuilt = process.argv.includes("--built");
// --apps: only apps/* (the CI dashboard job). A full source run (no --only, no --built) checks them too.
const appsOnly = process.argv.includes("--apps");
const appsDir = join(root, "apps");
// --only <variant>: check one variant (pnpm check <variant>).
const only = process.argv.includes("--only") ? process.argv[process.argv.indexOf("--only") + 1] : null;
const errors = [];
const warnings = [];

function walk(dir) {
  return readdirSync(dir).flatMap((name) => {
    if (name === "node_modules" || name === "out" || name === "e2e" || name.startsWith(".next")) return [];
    const path = join(dir, name);
    return statSync(path).isDirectory() ? [path, ...walk(path)] : [path];
  });
}

const FORBIDDEN = [
  [/['"]use server['"]/, "'use server'는 정적 사이트에서 쓸 수 없어요"],
  [/from\s+['"]next\/headers['"]/, "next/headers는 정적 사이트에서 쓸 수 없어요"],
  [/getServerSideProps/, "getServerSideProps는 정적 사이트에서 쓸 수 없어요"],
  [/export\s+const\s+revalidate/, "revalidate는 정적 사이트에서 쓸 수 없어요"],
  [/from\s+['"]next\/image['"]/, "next/image 최적화는 쓸 수 없어요. 일반 <img>를 쓰세요"],
];
/*
 * UI = Astryx (root AGENTS.md 7.6): [디자인] checks. Only the lead edits these lists.
 * The SDK draws its shared UI with Astryx too, so variants must use the same Astryx version.
 */
const SDK_PKG = JSON.parse(readFileSync(join(root, "packages/editor-sdk/package.json"), "utf8"));
const ASTRYX = ["@astryxdesign/core", "@astryxdesign/theme-neutral"];
/** Peers of @astryxdesign/core pinned in the SDK's peerDependencies; variants must match exactly. */
const ASTRYX_PEERS = ["@stylexjs/stylex"];
/**
 * Variants not yet moved to Astryx screens: their [디자인] problems are warnings, not errors.
 * Only junhyun-review is left: a teammate variant, moved by its owner (Astryx plan T1).
 */
const ASTRYX_PENDING = new Set([
  "junhyun-review",
]);
/**
 * Raw elements approved per file because Astryx has no counterpart. Key: <variant>/app/<file>.
 * Entries are tag names ("button") or hand-made roles ("role=listbox").
 */
const ASTRYX_RAW_ALLOWED = {
  // seung-hallmark (timeline tiles) and seung-coauthor (candidate listbox) had entries here; they are
  // in editor/archive/variants/ now and no longer checked.
  "junhyun-review/app/Writer.tsx": ["role=listbox"], // Tab candidates; same research structure as seung-coauthor (plan 2.4)
};
const ASTRYX_FOR = {
  button: "Button, IconButton, ToggleButton, ClickableCard",
  input: "TextInput, NumberInput, RadioList, CheckboxInput, Switch",
  select: "Selector",
  textarea: "TextArea",
  table: "Table",
  dialog: "Dialog, AlertDialog",
  progress: "ProgressBar",
  meter: "ProgressBar",
  details: "Collapsible",
};
const RAW_UI = /<(button|input|select|textarea|table|dialog|progress|meter|details)\b/g;
const OTHER_UI_LIB =
  /from\s+['"](?:@mui\/|@chakra-ui\/|antd\b|@mantine\/|@radix-ui\/|@headlessui\/|react-bootstrap|@nextui-org\/|@heroui\/|@ark-ui\/|primereact|semantic-ui-react|@shadcn\/)/;
const DESIGN_BAD = [
  [/\bcw-(?:btn|input|label)\b/, "SDK 옛 클래스(cw-btn, cw-input, cw-label) 대신 Astryx Button, TextInput, Field를 쓰세요"],
  [/createElement\s*\(\s*['"](?:button|input|select|textarea|table|dialog|progress|meter|details)['"]/, "raw 요소를 createElement로 만들지 마세요. Astryx 컴포넌트를 쓰세요"],
  [/dangerouslySetInnerHTML/, "HTML 문자열로 부품을 만들지 마세요. Astryx 컴포넌트를 쓰세요"],
];
const RAW_ROLE = /role=["'](meter|toolbar|tablist|radiogroup|switch|listbox|dialog)["']/g;
for (const n of ASTRYX) {
  if (!/^\d+\.\d+\.\d+$/.test(SDK_PKG.dependencies?.[n] ?? "")) {
    errors.push(`packages/editor-sdk/package.json: [디자인] ${n}은 정확한 버전으로 고정해야 해요(지금 "${SDK_PKG.dependencies?.[n]}")`);
  }
}

const WARN = [
  [/\bfetch\s*\(/, "fetch를 직접 부르지 말고 SDK를 쓰세요"],
  [/XMLHttpRequest/, "XMLHttpRequest를 직접 쓰지 말고 SDK를 쓰세요"],
  [/['"]cowrite:/, "cowrite: 저장소 키를 직접 건드리지 마세요(SDK가 관리해요)"],
  [/from\s+['"]@tiptap\//, "에디터는 SDK의 useCowriteEditor로만 만드세요(직접 만든 에디터는 기록이 빠질 수 있어요)"],
  [/type=["']range["']|\bSlider\b/, "[연구] 기여도는 SDK PercentField로만 받아요. 다른 슬라이더를 기여도 입력에 쓰지 마세요"],
];

/*
 * Research conditions (SPEC 6, 7). Checked on all app code of a variant together, comments removed.
 * Teammates may change how screens look, but not these.
 */
const RESEARCH_NEED = [
  [/\buseResearchFlow\s*\(/, "화면 순서는 SDK의 useResearchFlow()로만 정해요(자기평가 → 결과 → 재평가 순서가 바뀌면 안 돼요)"],
  [/\buseCowriteEditor\s*\(/, "글쓰기 에디터는 SDK의 useCowriteEditor()로 만들어야 기록이 남아요"],
  [/<EditorContent\b/, "본문은 SDK의 <EditorContent>로 보여 줘야 해요"],
  [/<SyncStatus\b/, "저장 상태는 SDK의 <SyncStatus>로 보여 줘야 해요"],
  [/<PercentField\b[\s\S]*<PercentField\b/, "기여도는 자기평가와 재평가 두 곳 모두 SDK의 <PercentField>로 받아야 해요(값 없이 시작)"],
  [/<ProvenanceText\b/, "결과 화면의 어절별 출처는 SDK의 <ProvenanceText>로 보여 줘야 해요"],
  [/<ProvenanceLegend\b/, "결과 화면에 SDK의 <ProvenanceLegend>(범례)가 있어야 해요"],
  [/<VerificationBadge\b/, "결과 화면에 SDK의 <VerificationBadge>(검증 상태)가 있어야 해요"],
  [/createSession\s*\(\s*\{\s*variant:\s*VARIANT\b/, "새 글은 createSession({ variant: VARIANT, ... })로 만들어야 해요(변형 이름이 기록돼요)"],
  [/cowrite:shown:/, "결과를 처음 본 시각 기록 markOnce(`cowrite:shown:${sessionId}`)이 결과 화면에 있어야 해요"],
  [/cowrite:post_opened:/, "재평가를 연 시각 기록 markOnce(`cowrite:post_opened:${sessionId}`)이 재평가 버튼에 있어야 해요"],
];
/**
 * Variants approved to show provenance while writing (root AGENTS.md decision record). Their
 * self-assessment is a different research condition ("provenance visible"), so their data is
 * analysed apart from the others. Only the lead adds names here. Empty now: the one approved
 * variant, seung-hallmark, is in editor/archive/variants/ (not checked or deployed; its pilot
 * sessions stay a separate condition in the analysis).
 */
const PROVENANCE_VISIBLE = new Set([]);
/**
 * Variants approved to read the participant's PRE answers back (SDK survey.getPre / api.getSurveyPre,
 * GET /sessions/{sid}/survey/pre) and show them on the results screen before POST (root AGENTS.md
 * 7.5 exception, option A: POST may anchor on PRE, so their data is analysed apart). Only the lead
 * adds names here; everywhere else POST must not see PRE values (SPEC 6). rubric-copyright shows
 * them from results v9 on (made from the seungwoo-rubric-copyright preview, which was on this list;
 * its sessions are told apart from v1–v8 by results_ui_version).
 */
const PRE_SHOWN_ON_RESULTS = new Set(["rubric-copyright"]);
const PRE_READ = /\b(?:getPre|getSurveyPre)\s*\(/;
/** Wording fixed by SPEC 6 (results screen). Must appear exactly. */
const RESEARCH_TEXT = [
  "텍스트 출처 비율 (임시 지표)",
  "글자의 출처만 센 값입니다. 아이디어나 판단 같은 기여는 반영되지 않으며, 검증된 기여도 측정이 아닙니다.",
  "검증은 기록의 정확성을 확인한 것이며 기여도의 타당성을 뜻하지 않습니다.",
];
const PROVENANCE_MSG =
  "쓰는 화면에서 글의 출처(사람/AI, 제안 ID, 단계, AI 영향 표시)를 보이게 하면 연구가 깨져요. " +
  "출처를 담은 속성(data-prov, data-origin, data-suggestion-id, data-stage, data-edited, data-after-ai, data-influence)은 " +
  "스타일·코드에서 쓰지 마세요. 출처는 결과 화면의 SDK 컴포넌트만 보여 줘요";
const RESEARCH_FORBID = [
  [/data-(?:prov|origin|suggestion-id|stage|edited|after-ai|influence)\b/, PROVENANCE_MSG, "provenance"],
  [/\bdataset\s*\.\s*(?:prov|origin|suggestionId|stage|edited|afterAi|influence|influenceId)\b/, PROVENANCE_MSG, "provenance"],
  [/@whomade\/editor-sdk\/src/, "SDK 내부 파일을 직접 가져오지 마세요. @whomade/editor-sdk에서 가져오세요"],
  [/['"](?:\.\.\/)+(?:[\w.-]+\/)*packages\//, "SDK 폴더(packages/)의 파일을 상대 경로로 가져오지 마세요. @whomade/editor-sdk에서 가져오세요"],
];

for (const variant of appsOnly ? [] : readdirSync(variantsDir)) {
  const dir = join(variantsDir, variant);
  if (!statSync(dir).isDirectory()) continue;
  // CI restores editor/variants/*/.next/cache from older keys, which can bring back an empty
  // folder of an archived variant (7.6). A folder with nothing but .next is not a variant.
  if (!existsSync(join(dir, "package.json")) && readdirSync(dir).every((name) => name === ".next")) continue;
  if (only && variant !== only) continue;
  const rel = (p) => relative(root, p);
  let appCode = "";

  for (const path of walk(dir)) {
    const name = path.split("/").pop();
    if (statSync(path).isDirectory()) {
      if (/^\[.+\]$/.test(name)) errors.push(`${rel(path)}: 동적 경로 폴더([param])는 쓸 수 없어요`);
      if (name === "api" && path.includes("/app/")) errors.push(`${rel(path)}: app/api는 쓸 수 없어요(서버 기능은 server/에)`);
      continue;
    }
    if (name === "route.ts" || name === "route.js") errors.push(`${rel(path)}: route 파일은 쓸 수 없어요`);
    if (/^middleware\.(ts|js)$/.test(name)) errors.push(`${rel(path)}: middleware는 쓸 수 없어요`);
    if (!/\.(tsx?|jsx?|css)$/.test(name)) continue;
    const src = readFileSync(path, "utf8");
    // Comments explain the rules (e.g. the data-origin rule); check code only.
    const code = src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
    if (path.includes("/app/") && /\.(tsx?|jsx?)$/.test(name)) appCode += `\n${code}`;
    if (path.includes("/app/") && /\.(tsx?|jsx?)$/.test(name)) {
      const out = ASTRYX_PENDING.has(variant) ? warnings : errors;
      // JSX tags only exist in .tsx/.jsx; the bypasses (createElement, HTML strings, other UI
      // libraries) work from plain .ts/.js too, so those are checked in every app script.
      if (/\.(tsx|jsx)$/.test(name)) {
        const allowed = new Set(ASTRYX_RAW_ALLOWED[relative(variantsDir, path)] ?? []);
        for (const tag of new Set([...code.matchAll(RAW_UI)].map((m) => m[1]))) {
          if (!allowed.has(tag)) {
            out.push(`${rel(path)}: [디자인] <${tag}> 대신 Astryx ${ASTRYX_FOR[tag]}을(를) 쓰세요. 맞는 부품이 없으면 팀장에게 예외를 요청하세요`);
          }
        }
        if ([...code.matchAll(RAW_ROLE)].some((m) => !allowed.has(`role=${m[1]}`))) warnings.push(`${rel(path)}: [디자인] 직접 만든 부품 같아요(role=…). Astryx에 같은 것이 있는지 확인하세요`);
      }
      if (OTHER_UI_LIB.test(code)) out.push(`${rel(path)}: [디자인] 다른 UI 라이브러리는 쓰지 않아요. Astryx만 써요`);
      for (const [re, msg] of DESIGN_BAD) if (re.test(code)) out.push(`${rel(path)}: [디자인] ${msg}`);
      if (/^ModelPicker\.(tsx?|jsx?)$/.test(name)) out.push(`${rel(path)}: [디자인] 모델 선택은 SDK의 <ModelPicker>를 쓰세요(복사본 금지)`);
    }
    for (const [re, msg] of FORBIDDEN) if (re.test(src)) errors.push(`${rel(path)}: ${msg}`);
    for (const [re, msg, kind] of RESEARCH_FORBID) {
      if (kind === "provenance" && PROVENANCE_VISIBLE.has(variant)) continue;
      if (re.test(code)) errors.push(`${rel(path)}: [연구] ${msg}`);
    }
    for (const [re, msg] of WARN) if (re.test(code)) warnings.push(`${rel(path)}: ${msg}`);
    if (/app\/.*page\.tsx$/.test(path) && !/^\s*['"]use client['"]/.test(src)) {
      errors.push(`${rel(path)}: 페이지 맨 위에 'use client'가 필요해요`);
    }
  }

  for (const [re, msg] of RESEARCH_NEED) if (!re.test(appCode)) errors.push(`${rel(dir)}/app: [연구] ${msg}`);
  if (!PRE_SHOWN_ON_RESULTS.has(variant) && PRE_READ.test(appCode)) {
    errors.push(
      `${rel(dir)}/app: [연구] 자기평가(PRE) 답을 다시 읽어 보여 주면(survey.getPre, api.getSurveyPre) 재평가가 그 값에 끌려요. 승인된 변형만 쓸 수 있어요(팀장에게 요청하세요)`,
    );
  }

  // Research rule 3 is also checked in the browser (SDK expectProvenanceHidden); keep that call.
  const mockSpec = join(dir, "e2e", "mock.spec.ts");
  if (!PROVENANCE_VISIBLE.has(variant)) {
    const spec = existsSync(mockSpec) ? readFileSync(mockSpec, "utf8").replace(/\/\/.*$/gm, "") : "";
    if (!/\bawait\s+expectProvenanceHidden\s*\(\s*page\s*\)/.test(spec)) {
      errors.push(`${rel(mockSpec)}: [연구] 브라우저 테스트의 'await expectProvenanceHidden(page);' 줄을 지우지 마세요(AI 글이 다르게 보이는지 확인해요)`);
    }
  }

  // New packages need the lead's approval, with an exact version (variants/AGENTS.md 5).
  const pkgPath = join(dir, "package.json");
  if (variant !== "_template" && existsSync(pkgPath)) {
    const base = JSON.parse(readFileSync(join(variantsDir, "_template", "package.json"), "utf8"));
    const pkg = JSON.parse(readFileSync(pkgPath, "utf8"));
    for (const field of ["dependencies", "devDependencies"]) {
      for (const [name, version] of Object.entries(pkg[field] ?? {})) {
        if (base[field]?.[name] !== undefined) continue;
        if (!/^\d+\.\d+\.\d+$/.test(version)) {
          errors.push(`${rel(pkgPath)}: 새 패키지 ${name}의 버전을 고정하세요(지금 "${version}"). pnpm --filter ${variant} add --save-exact ${name}@<버전>`);
        }
        warnings.push(`${rel(pkgPath)}: 기본 틀에 없는 패키지 ${name}@${version}. 팀장 승인을 받았는지 확인하세요(PR에 적기)`);
      }
    }
  }
  // Astryx: same version as the SDK (one install, one theme context) and the SDK providers.
  {
    const out = ASTRYX_PENDING.has(variant) ? warnings : errors;
    const deps = existsSync(pkgPath) ? JSON.parse(readFileSync(pkgPath, "utf8")).dependencies ?? {} : {};
    for (const n of ASTRYX) {
      const want = SDK_PKG.dependencies?.[n];
      if (deps[n] !== want) out.push(`${rel(dir)}/package.json: [디자인] ${n}@${want}(SDK와 같은 버전)이 dependencies에 있어야 해요`);
    }
    // Astryx's own peers: a different version makes pnpm install a second @astryxdesign/core
    // (another peer suffix), and the SDK parts would then read a different Theme context.
    for (const n of ASTRYX_PEERS) {
      const want = SDK_PKG.peerDependencies?.[n];
      if (deps[n] !== want) out.push(`${rel(dir)}/package.json: [디자인] ${n}@${want}(SDK peerDependencies와 같은 버전)이 dependencies에 있어야 해요`);
    }
    if (!/<CowriteProviders\b/.test(appCode)) {
      out.push(`${rel(dir)}/app: [디자인] app/providers.tsx에서 SDK <CowriteProviders>로 감싸야 해요(Astryx 테마)`);
    }
  }
  for (const text of RESEARCH_TEXT) {
    if (!appCode.includes(text)) errors.push(`${rel(dir)}/app: [연구] 결과 화면 문구는 SPEC 6 그대로여야 해요: "${text}"`);
  }

  const cfgPath = join(dir, "next.config.ts");
  if (!existsSync(cfgPath)) {
    errors.push(`${rel(dir)}: next.config.ts가 없어요`);
  } else {
    const cfg = readFileSync(cfgPath, "utf8");
    // The variant name must come from the folder name, so the recorded variant, basePath and the
    // buttons.yaml the server reads always match.
    const need = [
      "const VARIANT = basename(process.cwd());",
      "NEXT_PUBLIC_VARIANT: VARIANT",
      "output: \"export\"",
      "trailingSlash: true",
      "unoptimized: true",
    ];
    for (const n of need) {
      if (!cfg.includes(n)) errors.push(`${rel(cfgPath)}: ${n} 설정이 필요해요`);
    }
    // Preview builds need the SDK helper; the old fixed form still passes (main build only).
    if (!cfg.includes("basePath: variantBasePath(VARIANT)") && !cfg.includes("basePath: `/v/${VARIANT}`")) {
      errors.push(`${rel(cfgPath)}: basePath: variantBasePath(VARIANT) 설정이 필요해요`);
    }
    // With the helper, the build must also tell the SDK it is a preview (its own session key).
    if (cfg.includes("basePath: variantBasePath(VARIANT)") && !cfg.includes("NEXT_PUBLIC_PREVIEW: previewVersion()")) {
      errors.push(`${rel(cfgPath)}: env에 NEXT_PUBLIC_PREVIEW: previewVersion() 설정이 필요해요`);
    }
    if (cfg.includes("assetPrefix")) errors.push(`${rel(cfgPath)}: assetPrefix는 쓰지 않아요`);
  }
  const yamlPath = join(dir, "buttons.yaml");
  if (!existsSync(yamlPath)) errors.push(`${rel(dir)}: buttons.yaml이 없어요`);
  else for (const e of checkButtons(readFileSync(yamlPath))) errors.push(`${rel(yamlPath)}: ${e}`);

  if (checkBuilt) {
    const out = join(dir, "out");
    if (!existsSync(out)) {
      errors.push(`${rel(dir)}: out/이 없어요. 먼저 빌드하세요`);
      continue;
    }
    for (const need of ["index.html", "404.html", "_next/static"]) {
      if (!existsSync(join(out, need))) errors.push(`${rel(out)}: ${need}이(가) 없어요`);
    }
    for (const path of walk(out)) {
      if (!path.endsWith(".html")) continue;
      const html = readFileSync(path, "utf8");
      for (const m of html.matchAll(/(?:src|href)="(\/[^"]*_next\/[^"]*)"/g)) {
        if (!m[1].startsWith(`${siteBase(variant)}/_next/`)) {
          errors.push(`${rel(path)}: 에셋 경로가 ${siteBase(variant)}/_next/로 시작하지 않아요 (${m[1]})`);
          break;
        }
      }
    }
  }
}

/** buttons.yaml rules (SPEC 7.3), same as the server's check at session start. */
function checkButtons(raw) {
  const out = [];
  if (raw.length > 32 * 1024) return ["32 KB를 넘었어요"];
  let data;
  try {
    data = parseYaml(raw.toString("utf8"));
  } catch (e) {
    return [`YAML 형식이 아니에요: ${e.message}`];
  }
  if (!data || data.version !== 1) out.push("version: 1 이 필요해요");
  const buttons = data?.buttons;
  if (!Array.isArray(buttons) || buttons.length < 1 || buttons.length > 10) return [...out, "buttons는 1~10개여야 해요"];
  const seen = new Set();
  buttons.forEach((b, i) => {
    const at = `buttons[${i}]`;
    if (typeof b?.id !== "string" || !/^[a-z0-9_]{1,32}$/.test(b.id)) out.push(`${at}.id는 소문자·숫자·_ 1~32자예요`);
    else if (seen.has(b.id)) out.push(`버튼 id가 겹쳐요: ${b.id}`);
    else seen.add(b.id);
    if (typeof b?.label !== "string" || b.label.length < 1 || b.label.length > 20) out.push(`${at}.label은 1~20자예요`);
    if (!["idea", "structure", "sentence", "revision"].includes(b?.stage)) out.push(`${at}.stage는 idea, structure, sentence, revision 중 하나예요`);
    if (!["selection", "topic", "document"].includes(b?.input)) out.push(`${at}.input은 selection, topic, document 중 하나예요`);
    if (!["replace", "panel", "continue"].includes(b?.output)) out.push(`${at}.output은 replace, panel, continue 중 하나예요`);
    if (b?.output === "replace" && b?.input !== "selection") out.push(`${at}: output replace는 input selection에서만 돼요`);
    if (b?.output === "continue" && b?.input !== "document") out.push(`${at}: output continue는 input document에서만 돼요`);
    if (b?.candidates !== undefined) {
      if (b?.output !== "continue") out.push(`${at}.candidates는 output continue에서만 써요`);
      else if (!Number.isInteger(b.candidates) || b.candidates < 1 || b.candidates > 5) out.push(`${at}.candidates는 1~5 정수예요`);
    }
    const t = b?.temperature ?? 0.2;
    if (typeof t !== "number" || t < 0 || t > 1) out.push(`${at}.temperature는 0~1이에요`);
    const m = b?.max_tokens ?? 600;
    if (!Number.isInteger(m) || m < 1 || m > 2000) out.push(`${at}.max_tokens는 1~2000 정수예요`);
    // instruction: the participant writes the request (contract 2.15.0, server buttons.py).
    if (b?.instruction !== undefined && typeof b.instruction !== "boolean") out.push(`${at}.instruction은 true 또는 false예요`);
    if (b?.instruction === true && !((b?.output === "panel" && ["topic", "document"].includes(b?.input)) || (b?.output === "replace" && b?.input === "selection")))
      out.push(`${at}.instruction은 output panel(input topic·document)이나 output replace(input selection)에서만 써요`);
    // phase: review answers only after PRE, from the topic only (contract 2.15.0, server buttons.py).
    // {{text_chars}}, {{instructions}} (contract 2.17.0): the submitted text's length as a number and the
    // participant's own writing-phase requests (guarded by the server), review buttons only.
    // {{form}} (contract 2.19.0): the submitted text's form and point of view from the server's form
    // probe (validated enum values only, never the text), review buttons only.
    if (b?.phase !== undefined && !["writing", "review"].includes(b.phase)) out.push(`${at}.phase는 writing 또는 review예요`);
    const review = b?.phase === "review";
    if (review && !(b?.input === "topic" && b?.output === "panel" && b?.instruction !== true))
      out.push(`${at}.phase review는 input topic, output panel에서만 쓰고 instruction은 쓰지 않아요`);
    const vars = review ? ["topic", "text_chars", "instructions", "form"] : b?.instruction === true ? ["selection", "topic", "document", "instruction"] : ["selection", "topic", "document"];
    if (typeof b?.prompt !== "string" || !b.prompt.trim()) out.push(`${at}.prompt가 필요해요`);
    else for (const [, v] of b.prompt.matchAll(/\{\{\s*([^}]*?)\s*\}\}/g)) {
      if (!vars.includes(v)) out.push(`${at}.prompt에 쓸 수 없는 변수가 있어요: {{${v}}}`);
    }
  });
  return out;
}

/*
 * Lead apps (apps/*, e.g. the research dashboard's Astryx version): not variants, so no [연구]
 * rules, buttons.yaml or SDK providers, but the same Astryx-only UI rule (root AGENTS.md 7.6):
 * no raw controls, no other UI library, no HTML strings, Astryx and its peers at the SDK's exact versions.
 */
if (appsOnly || (!only && !checkBuilt)) {
  for (const app of existsSync(appsDir) ? readdirSync(appsDir) : []) {
    const dir = join(appsDir, app);
    if (!statSync(dir).isDirectory()) continue;
    const rel = (p) => relative(root, p);
    for (const path of walk(dir)) {
      const name = path.split("/").pop();
      if (relative(dir, path).split("/").some((part) => part.startsWith("out-")) || statSync(path).isDirectory()) continue;
      if (!/\.(tsx?|jsx?)$/.test(name) || name.endsWith(".d.ts")) continue;
      const code = readFileSync(path, "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
      if (/\.(tsx|jsx)$/.test(name)) {
        for (const tag of new Set([...code.matchAll(RAW_UI)].map((m) => m[1]))) {
          errors.push(`${rel(path)}: [디자인] <${tag}> 대신 Astryx ${ASTRYX_FOR[tag]}을(를) 쓰세요`);
        }
        if (RAW_ROLE.test(code)) warnings.push(`${rel(path)}: [디자인] 직접 만든 부품 같아요(role=…). Astryx에 같은 것이 있는지 확인하세요`);
        RAW_ROLE.lastIndex = 0;
      }
      if (OTHER_UI_LIB.test(code)) errors.push(`${rel(path)}: [디자인] 다른 UI 라이브러리는 쓰지 않아요. Astryx만 써요`);
      for (const [re, msg] of DESIGN_BAD) if (re.test(code)) errors.push(`${rel(path)}: [디자인] ${msg}`);
    }
    const pkgPath = join(dir, "package.json");
    const deps = existsSync(pkgPath) ? JSON.parse(readFileSync(pkgPath, "utf8")).dependencies ?? {} : {};
    for (const n of ASTRYX) {
      if (deps[n] !== SDK_PKG.dependencies?.[n]) errors.push(`${rel(pkgPath)}: [디자인] ${n}@${SDK_PKG.dependencies?.[n]}(SDK와 같은 버전)이 dependencies에 있어야 해요`);
    }
    for (const n of ASTRYX_PEERS) {
      if (deps[n] !== SDK_PKG.peerDependencies?.[n]) errors.push(`${rel(pkgPath)}: [디자인] ${n}@${SDK_PKG.peerDependencies?.[n]}(SDK peerDependencies와 같은 버전)이 dependencies에 있어야 해요`);
    }
  }
}

for (const w of warnings) console.log(`경고  ${w}`);
for (const e of errors) console.log(`오류  ${e}`);
console.log(errors.length ? `\n규칙 위반 ${errors.length}개` : "\n규칙 검사 통과");
process.exit(errors.length ? 1 : 0);
