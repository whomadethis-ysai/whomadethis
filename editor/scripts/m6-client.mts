// M6 Judge worker measurement: the public-API half (study or a local rehearsal). Started by
// server/backend/scripts/m6/judge-m6-run.sh (see the README.md next to it), not by hand:
//
//   node --import tsx scripts/m6-client.mts preflight <out-dir>
//   node --import tsx scripts/m6-client.mts create    <out-dir> <count>
//   node --import tsx scripts/m6-client.mts poll      <out-dir> <timeout-sec>
//
// Run with cwd = <repo>/editor (tsx and the SDK's dependencies resolve from there).
// Env: M6_API_BASE (…/api/v1), M6_STUDY_TOKEN (never printed or written), M6_REPO,
//      M6_TEST_MEMBERS (optional, the study's STUDY_TEST_MEMBERS as "lead,member1,…").
// Every text sent is fixed synthetic Korean below; no participant text is read or printed.
// Output: counts, states, ids and times only. State goes to <out-dir>/state.json (mode 600).

import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { randomUUID } from "node:crypto";

const V7 = "junhyun-review-pilot-chapter-judge-ab-v7";
const RUBRIC = "chapter-contribution-ownership-inverse-v2";
// 2.29.0 or a later minor of 2 (the same rule as judge-m6-run.sh's repository check).
const CONTRACT_MIN = [2, 29] as const;
// Only the study's test accounts (STUDY_TEST_MEMBERS, default lead and member1–member4) get META
// is_test=true. M6_TEST_MEMBERS (comma-separated) must mirror the deployed list when it differs.
const TEST_MEMBERS = new Set(
  (process.env.M6_TEST_MEMBERS ?? "lead,member1,member2,member3,member4").split(",").map(m => m.trim()).filter(Boolean),
);

const [command, outDir, arg] = process.argv.slice(2);
const API = (process.env.M6_API_BASE ?? "").replace(/\/+$/, "");
const TOKEN = process.env.M6_STUDY_TOKEN ?? "";
const REPO = process.env.M6_REPO ?? "";
if (!command || !outDir || !API || !REPO) die("usage: preflight|create|poll <out-dir> [arg] with M6_API_BASE, M6_REPO");
if (!TOKEN) die("M6_STUDY_TOKEN이 비어 있습니다.");

const SDK = join(REPO, "editor/packages/editor-sdk/src");
const sdk = async (name: string) => import(pathToFileURL(join(SDK, name)).href);

function die(message: string): never {
  console.error(`멈춤: ${message}`);
  process.exit(2);
}

/** Local time with offset and milliseconds, like the editor's events (SPEC 7.2). */
function localIso(date = new Date()): string {
  const offset = -date.getTimezoneOffset();
  const shifted = new Date(date.getTime() + offset * 60_000).toISOString().slice(0, 23);
  const sign = offset >= 0 ? "+" : "-";
  const abs = Math.abs(offset);
  return `${shifted}${sign}${String(Math.floor(abs / 60)).padStart(2, "0")}:${String(abs % 60).padStart(2, "0")}`;
}

class ApiFailure extends Error {
  constructor(readonly status: number, readonly code: string, readonly path: string) {
    super(`${path} → HTTP ${status} ${code}`);
  }
}

/** One API call. Never logs the token, request bodies or answers; errors name only status + code. */
async function api(method: string, path: string, body?: unknown, auth = true): Promise<any> {
  const headers: Record<string, string> = {};
  if (auth) headers.Authorization = `Bearer ${TOKEN}`;
  if (body !== undefined) headers["Content-Type"] = "application/json";
  let response: Response;
  try {
    response = await fetch(API + path, {
      method, headers, body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(30_000),
    });
  } catch (error) {
    throw new ApiFailure(0, error instanceof Error ? error.name : "network", path.replace(/[0-9a-f-]{36}/g, "<sid>"));
  }
  const text = await response.text();
  let json: any = null;
  try { json = text ? JSON.parse(text) : null; } catch { /* not JSON */ }
  if (!response.ok) {
    throw new ApiFailure(response.status, json?.error?.code ?? "?", path.replace(/[0-9a-f-]{36}/g, "<sid>"));
  }
  return json;
}

// --- fixed synthetic Korean text (no participant data) -----------------------------------------

const SEED = {
  protocol: "keyword-chapter-v2",
  question: "동네에서 오래 머문 장소 하나를 떠올려 그곳이 나에게 남긴 것을 적어 보세요.",
  keywords: ["도서관", "기다림"],
  intent: "합성 측정용 글입니다. 실제 참가자의 글이 아닙니다.",
};

// Five paragraphs → five Chapters (the worker's limit is 1–5; the SDK aims at round(chars/130),
// so 585–700 characters give 5). Paragraph breaks are not counted (SPEC 7.1).
const TEXTS: string[][] = [
  [
    "우리 동네 도서관은 언덕 위에 있어서 여름이면 올라가는 길에 땀이 먼저 났다. 그래도 문을 열고 들어서면 오래된 종이 냄새와 선풍기 소리가 나를 반겨 주었다. 계단 옆 화단에는 누가 심었는지 모를 봉숭아가 해마다 피어 있었다.",
    "중학생 때 나는 방학마다 그곳 창가 자리를 차지했다. 숙제를 핑계로 갔지만 실은 책장 사이를 걷다가 우연히 손에 잡히는 책을 읽는 시간이 더 좋았다. 그렇게 고른 책들이 나중에는 내 책장의 절반을 차지하게 되었다.",
    "사서 선생님은 내가 빌린 책 제목을 보고 비슷한 책을 한 권씩 더 꺼내 주셨다. 말수가 적은 분이었는데 그 추천은 늘 정확해서 나는 조금 놀라곤 했다. 덕분에 나는 혼자서는 찾지 못했을 작가들을 여럿 알게 되었다.",
    "가장 기억에 남는 것은 비 오는 오후의 기다림이다. 우산이 없어 비가 그칠 때까지 앉아 있다가 그날 처음으로 시집을 끝까지 읽었고, 그 뒤로 시를 좋아하게 되었다. 빗소리가 잦아들 무렵에는 마지막 장을 덮고 한참을 앉아 있었다.",
    "지금은 도서관이 새 건물로 옮겨 갔지만 나는 여전히 무언가를 기다릴 때 그 창가를 떠올린다. 서두르지 않아도 괜찮다는 것을 나는 그 자리에서 배웠다. 기다리는 시간도 무언가를 채우는 시간이 될 수 있다는 뜻이었다.",
  ],
  [
    "집 앞 버스 정류장 옆에는 작은 분식집이 있었다. 간판의 글자 몇 개가 떨어져 나가서 가게 이름을 제대로 아는 사람은 거의 없었지만 모두가 그곳을 알았다. 저녁 무렵이면 가게 앞에 교복 입은 학생들이 줄을 서곤 했다.",
    "고등학생 시절 나는 학원 버스를 기다리며 그 가게에서 떡볶이 한 접시를 먹었다. 주인 할머니는 늘 국물을 한 국자 더 부어 주며 천천히 먹으라고 하셨다. 그 한마디가 하루 내내 쫓기던 마음을 조금 느슨하게 해 주었다.",
    "버스가 늦게 오는 날이면 할머니와 짧은 이야기를 나누었다. 시험 걱정을 털어놓으면 할머니는 대답 대신 어묵 꼬치 하나를 내 접시에 슬쩍 올려 두셨다. 그 작은 꼬치 하나가 어떤 위로의 말보다 따뜻하게 느껴졌다.",
    "그 기다림의 시간은 하루 중 유일하게 아무것도 하지 않아도 되는 때였다. 창밖으로 지나가는 사람들을 보며 나는 내일 할 일을 잠시 잊을 수 있었다. 그때의 멍한 시간이 오히려 다음 날을 버티는 힘이 되었던 것 같다.",
    "가게는 몇 해 전에 문을 닫았다. 그래도 정류장에 서면 나는 아직도 따뜻한 국물 냄새를 기억하고, 누군가를 말없이 챙기는 방법을 그때 배웠다고 생각한다. 그래서 나도 요즘은 말보다 작은 행동으로 마음을 전하려고 애쓴다.",
  ],
];

// --- the session flow (same requests as the editor; see judge-v7-live.spec.ts) ---------------

interface Made {
  sid: string;
  member: string;
  chapters: number;
  created_at: string;
  frozen_at: string;
  reviewed_at: string;
  first_wait: {status: string; deadline_at?: string; progress_percent?: number; at: string};
}

async function makeSession(index: number, member: string, onSid: (sid: string) => void): Promise<Made> {
  const { sha256Json, eventContentHash } = await sdk("hash.ts");
  const { replay } = await sdk("replay.ts");
  const { editorSchema } = await sdk("schema.ts");
  const { chapterEvidence } = await sdk("chapter-analysis.ts");

  const paragraphs = TEXTS[index % TEXTS.length];
  const chars = paragraphs.reduce((sum, p) => sum + [...p].length, 0);
  if (chars < 585 || chars > 700) die(`합성 글 ${index + 1}의 길이 ${chars}자가 585–700 밖입니다(글뭉치 5개).`);
  const human = {origin: "human", suggestion_id: null, stage: null, edited: false, after_ai: false};
  const doc = {
    type: "doc",
    content: paragraphs.map(text => ({type: "paragraph", content: [{type: "text", text, marks: [{type: "prov", attrs: human}]}]})),
  };

  const created_at = new Date().toISOString();
  const created = await api("POST", "/sessions", {
    variant: "junhyun-review",
    topic: `M6 합성 측정 ${index + 1}`,
    sdk_version: "m6-synthetic",
    sdk_tree_sha256: "0".repeat(64),
    schema_version: "1",
    review_enabled: true,
    keyword_seed: SEED,
    submit_min_chars: 400,
    submit_max_chars: 700,
    results_ui_version: V7,
    rubric_version: RUBRIC,
    judge_disclosure_consent: true,
  });
  const sid: string = created.session_id;
  onSid(sid);
  const url = `/sessions/${sid}`;
  const clientId = randomUUID();
  await api("POST", `${url}/lease`, {client_id: clientId});

  const event: Record<string, unknown> = {
    event_id: randomUUID(), session_id: sid, seq: 1, ts: localIso(), type: "human_input",
    payload: {
      steps: [{stepType: "replace", from: 0, to: 2, slice: {content: doc.content}}],
      chars: {inserted: chars, deleted: 0},
    },
  };
  event.content_sha256 = eventContentHash(event);
  const sent = await api("POST", `${url}/events`, {client_id: clientId, base_seq: 0, events: [event]});
  if (sent.last_seq !== 1) die(`이벤트 저장 뒤 last_seq가 ${sent.last_seq}입니다.`);
  await api("POST", `${url}/submit`, {
    client_id: clientId, final_seq: 1, doc, doc_sha256: sha256Json(doc), text: paragraphs.join("\n"),
  });
  await api("POST", `${url}/survey/pre`, {self_pct: 60, reason: "합성 측정용 응답입니다.", author_claim: "yes"});

  // Evidence exactly as the editor's ChapterReview computes it (full trace from seq 0).
  const [session, raw, ai] = await Promise.all([
    api("GET", `${url}?include_results_ui_version=true`),
    api("GET", `${url}/doc?from_start=true`),
    api("GET", `${url}/ai`),
  ]);
  if (session.results_ui_version !== V7) die(`세션 ${sid}의 결과 UI가 v7이 아닙니다.`);
  if (raw.snapshot_seq !== 0) die("전체 기록을 seq 0부터 받지 못했습니다.");
  const restored = replay(raw.events, editorSchema(), raw.doc, raw.snapshot_seq);
  if (restored.error || sha256Json(restored.doc.toJSON()) !== session.final_doc_sha256) die("최종 문서 재생 해시가 다릅니다.");
  const evidence = chapterEvidence(raw.events, ai.requests, restored.doc.toJSON(), session.final_seq, "chapter-evidence-v2");
  if (evidence.coverage.missing_ids.length) die("증거 대사에 빠진 항목이 있습니다.");
  const digest = sha256Json(evidence);
  const frozen = await api("POST", `${url}/chapters`, {
    manifest: evidence.manifest, evidence_sha256: digest, evidence_schema: evidence.schema, coverage: evidence.coverage,
  });
  const frozen_at = new Date().toISOString();
  if (frozen.manifest_sha256 !== evidence.manifest_sha256 || frozen.evidence_sha256 !== digest) die("동결 영수증의 해시가 계산과 다릅니다.");

  for (const chapter of evidence.manifest.chapters) {
    await api("POST", `${url}/chapter-reviews`, {
      chapter_id: chapter.chapter_id,
      manifest_sha256: frozen.manifest_sha256,
      rubric_version: RUBRIC,
      ratings: {content: "3", structure: "uncertain", expression: "2", word: "not_applicable"},
      ownership: 2,
      reason: "합성 측정용 평가입니다.",
    });
  }
  const reviewed_at = new Date().toISOString();
  const wait = await api("POST", `${url}/judge-preparation`, {});
  return {
    sid, member, chapters: evidence.manifest.chapters.length, created_at, frozen_at, reviewed_at,
    first_wait: {...wait, at: new Date().toISOString()},
  };
}

// --- commands -------------------------------------------------------------------------------

const statePath = join(outDir, "state.json");
function saveState(state: unknown) {
  writeFileSync(statePath, JSON.stringify(state, null, 2) + "\n", {mode: 0o600});
  chmodSync(statePath, 0o600);
}

async function preflight() {
  const health = await api("GET", "/health", undefined, false);
  console.log(`health    contract_version=${health.contract_version}  git_sha=${health.git_sha}`);
  const [major, minor] = String(health.contract_version ?? "").split(".").map(Number);
  if (major !== CONTRACT_MIN[0] || !(minor >= CONTRACT_MIN[1])) {
    die(`계약 버전 ${health.contract_version}이 ${CONTRACT_MIN.join(".")}.0 이상(같은 2.x)이 아닙니다(PR #99 배포 확인).`);
  }
  const me = await api("GET", "/me");
  if (!TEST_MEMBERS.has(me.member_id)) {
    die(`토큰이 테스트 계정(${[...TEST_MEMBERS].join("·")})이 아닙니다. 세션이 is_test로 표시되지 않아 연구 자료에 섞이므로 멈춥니다(배포의 STUDY_TEST_MEMBERS가 다르면 M6_TEST_MEMBERS를 맞추세요).`);
  }
  console.log(`me        member_id=${me.member_id} (테스트 계정: 세션 META is_test=true, resume 전에 다시 확인)`);
  const consent = await api("GET", "/sessions/judge-consent");
  console.log(`judge     enabled=${consent.enabled}  chapter_v6=${consent.chapter_v6}`);
  if (!consent.enabled || !consent.chapter_v6) die("Judge 동의(JUDGE_DISCLOSURE_ENABLED)가 꺼져 있습니다.");
  writeFileSync(join(outDir, "member.txt"), me.member_id + "\n", {mode: 0o600});
}

async function create(count: number) {
  const me = await api("GET", "/me");
  const made: Made[] = [];
  // Every created sid (also a half-made one) is kept for the withdraw_member cleanup.
  const created: string[] = [];
  const state = {api: API, member: me.member_id, started_at: new Date().toISOString(), sessions: made, created_sids: created};
  for (let i = 0; i < count; i++) {
    try {
      const one = await makeSession(i, me.member_id, sid => { created.push(sid); saveState(state); });
      made.push(one);
      saveState(state);
      const w = one.first_wait;
      if (one.chapters !== 5) console.log(`주의: 글뭉치가 ${one.chapters}개입니다(예상 5개).`);
      console.log(`세션 ${i + 1}/${count}  sid=${one.sid}  chapters=${one.chapters}  첫 대기=${w.status}` +
        (w.status === "waiting" ? ` progress=${w.progress_percent}% deadline=${w.deadline_at}` : ""));
    } catch (error) {
      saveState(state);
      if (error instanceof ApiFailure) die(`세션 ${i + 1} 만들기 실패: ${error.message}`);
      throw error;
    }
  }
  if (made.some(s => s.first_wait.status !== "waiting")) {
    console.log("주의: 첫 대기 응답이 waiting이 아닌 세션이 있습니다(이미 deadline·게시?).");
  }
}

async function poll(timeoutSec: number) {
  if (!existsSync(statePath)) die(`${statePath}가 없습니다(create 먼저).`);
  const state = JSON.parse(readFileSync(statePath, "utf8"));
  const started = Date.now();
  const status = new Map<string, {done_at?: string; last?: number; timeline: {at: string; progress: number | null; status: string}[]; errors: number}>();
  for (const s of state.sessions) status.set(s.sid, {timeline: [], errors: 0});
  while (true) {
    for (const s of state.sessions) {
      const st = status.get(s.sid)!;
      if (st.done_at) continue;
      try {
        const reply = await api("POST", `/sessions/${s.sid}/judge-preparation`, {});
        const at = new Date().toISOString();
        const progress = reply.status === "done" ? 100 : reply.progress_percent;
        if (st.last !== progress) {
          st.timeline.push({at, progress, status: reply.status});
          console.log(`${at}  ${s.sid.slice(0, 8)}  ${reply.status}  ${progress}%`);
          st.last = progress;
        }
        if (reply.status === "done") st.done_at = at;
      } catch (error) {
        if (!(error instanceof ApiFailure)) throw error;
        st.errors++;
        console.log(`${new Date().toISOString()}  ${s.sid.slice(0, 8)}  오류 ${error.status} ${error.code}`);
      }
    }
    if ([...status.values()].every(s => s.done_at)) break;
    if (Date.now() - started > timeoutSec * 1000) {
      console.log(`시간 초과(${timeoutSec}초): done이 아닌 세션이 있습니다.`);
      break;
    }
    await new Promise(resolve => setTimeout(resolve, 2000));
  }
  state.poll = Object.fromEntries(status);
  state.poll_ended_at = new Date().toISOString();
  saveState(state);
  return [...status.values()].every(s => s.done_at) ? 0 : 1;
}

try {
  if (command === "preflight") await preflight();
  else if (command === "create") await create(Number(arg ?? 2));
  else if (command === "poll") process.exitCode = await poll(Number(arg ?? 360));
  else die(`모르는 명령: ${command}`);
} catch (error) {
  if (error instanceof ApiFailure) die(error.message);
  // Never print a request body; an unexpected error shows its name and message only.
  die(error instanceof Error ? `${error.name}: ${error.message}` : "알 수 없는 오류");
}
