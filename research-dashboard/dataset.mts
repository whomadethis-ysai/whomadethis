import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { aiRecordFromExportRow } from "../editor/packages/editor-sdk/src/ai-record.ts";
import { buildChapterReplay, type ChapterReplay } from "../editor/packages/editor-sdk/src/chapter-replay.ts";
import type { ChapterManifest, ChapterUnit } from "../editor/packages/editor-sdk/src/chapter-analysis.ts";
import type { ChapterResponse } from "../editor/packages/editor-sdk/src/chapter-review.ts";
import { auditSession, exportedProtocol } from "../editor/packages/editor-sdk/src/audit/index.ts";
import { packetsFromVerifiedFiles, readVerifiedExport } from "../editor/packages/editor-sdk/tools/chapter-packet-export.ts";
import { analyzeJudgeStudy } from "../editor/packages/editor-sdk/tools/judge-study-analysis.ts";
import { verifyExportSession } from "../editor/scripts/verify-export-session.mts";
import { APPROVED_RUBRIC_SHA256, approvedInstructions, isJudgeMethod, JUDGE_METHODS, MODEL_DEFAULTS, PROMPTS, sealJudgment, validateJudgment,
  type JudgeMethod } from "../editor/packages/editor-sdk/src/offline/judge-contract.ts";
import { sha256Json, sha256Text } from "../editor/packages/editor-sdk/src/hash.ts";
import { displayRecordsFromExport } from "../editor/packages/editor-sdk/src/exposure.ts";
import { readCoderSheet } from "./coder-input.mts";
import { copyrightSession, coderSheets } from "./copyright.mts";
import { isCopyrightVariant } from "../editor/packages/editor-sdk/src/protocols.ts";
import { DOC_CHANGING, REASON_TAGS, REASON_OTHER_MAX_CHARS, trimReasonOther } from "../editor/packages/editor-sdk/src/types.ts";
import { INITIAL_DOC, editorSchema } from "../editor/packages/editor-sdk/src/schema.ts";
import { applySteps } from "../editor/packages/editor-sdk/src/replay.ts";

type JudgeAnalysis = ReturnType<typeof analyzeJudgeStudy>;
type JudgeExposure = JudgeAnalysis["participant_sessions"][number]["exposure"];
type DisclosureRecords = {RESULT?:unknown; EXPOSURE?:unknown};
const pct = (value: unknown) => typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 100;
// The persisted reason fields follow PreSurvey/PostSurvey and the shared Mock contract.
export function validSurveyReason(row: {reason?: unknown; reason_tags?: unknown; reason_other?: unknown}, pre: boolean): boolean {
  if (typeof row.reason !== "string" || Array.from(row.reason).length > 1000) return false;
  const tags = row.reason_tags;
  if (tags != null && (!Array.isArray(tags) || !tags.length || tags.length > REASON_TAGS.length ||
    new Set(tags).size !== tags.length || tags.some(tag => !(REASON_TAGS as readonly unknown[]).includes(tag)))) return false;
  const other = row.reason_other;
  if ((Array.isArray(tags) && tags.includes("other")) !== (other != null)) return false;
  if (other != null && (typeof other !== "string" || !trimReasonOther(other) ||
    Array.from(trimReasonOther(other)).length > REASON_OTHER_MAX_CHARS)) return false;
  return !pre || Boolean(row.reason || tags);
}
const approved = approvedInstructions(readFileSync(new URL("../editor/scripts/experiments/issue15/JUDGE_PROMPT_V1.md", import.meta.url), "utf8"));
/**
 * The exact prompt/rubric pair each Judge method may publish. V1 is sliced from JUDGE_PROMPT_V1.md as
 * before; B6 sends the whole frozen P-noexample file, so its prompt hash is the SDK's pinned source hash.
 */
const APPROVED_PAIRS: Record<JudgeMethod, {prompt_sha256: string; rubric_sha256: string}> = {
  [JUDGE_METHODS.V1]: {prompt_sha256: approved.prompt_sha256, rubric_sha256: approved.rubric_sha256},
  [JUDGE_METHODS.B6]: {prompt_sha256: PROMPTS[JUDGE_METHODS.B6].source_sha256, rubric_sha256: APPROVED_RUBRIC_SHA256},
};
/** Cohort-key part of a non-V1 Judge method; V1 cohorts keep their key unchanged, so methods are never pooled. */
export const JUDGE_METHOD_COHORTS: Record<string, string> = {[JUDGE_METHODS.B6]: "Judge B6 · P-noexample"};
/** A projection without `method` is V1 (judgePublication writes the key only for other methods). */
const projectionMethod = (artifact: {method?: unknown}) => Object.hasOwn(artifact, "method") ? artifact.method : JUDGE_METHODS.V1;
/** The method named by the session's published projection, read only to pick the cohort; validation is below. */
function publishedMethod(text: string | null): unknown {
  try {
    const projection = JSON.parse(JSON.parse(text ?? "null")?.RESULT?.projection ?? "null");
    return projection && typeof projection === "object" ? projectionMethod(projection) : JUDGE_METHODS.V1;
  } catch {
    return JUDGE_METHODS.V1;
  }
}
const protocols = new Set(["none", "keyword-adoption-v1", "keyword-adoption-v2", "keyword-chapter-v1", "keyword-chapter-v2"]);
const parseRows = (input?: string | null) => (input ?? "").split(/\r?\n/).filter(Boolean).map(line => JSON.parse(line));

/** Last element of a test account's cohort key (study sessions with META is_test). */
export const TEST_COHORT = "테스트 계정";

function inspect(files: Map<string, string>, path: string) {
  const [member, sid] = path.split("/");
  const folder = `${member}/${sid}/`;
  const subset = new Map([...files].filter(([key]) => key.startsWith(folder)));
  const read = (name: string) => subset.get(folder + name) ?? null;
  const json = (name: string) => JSON.parse(read(name) ?? "null");
  const record = {
    member, sid, folder, files: subset, variant: "미기록", protocol: "unknown", experiment: "미기록", ui: "미기록", channel: "미기록", taskText: "", taskHash: "",
    analysisVersion: "미기록", rubricVersion: "미기록", taskVersion: "미기록",
    role: "미기록", arm: "", date: "", scope: "", stratum: "", prompt: "", status: "", isTest: false,
    integrity: "UNKNOWN", reason: "", ready: false, audit: null as ReturnType<typeof auditSession>,
    judgeError: "", judge: null as JudgeAnalysis | null, mode: "no_run",
    judgeEnrollmentError: "", judgeReceiptError: "",
    judgeRQ1: null as DisclosureRecords | null, judgeExposure: null as JudgeExposure,
    surveys: null as ReturnType<typeof json>, events: [] as ReturnType<typeof parseRows>,
    requests: [] as ReturnType<typeof parseRows>, metrics: null as ReturnType<typeof json>,
    chapters: [] as Array<{ id: string; text: string; answer: ChapterResponse | null; sha: string | null }>,
    final: "",
    hasWritingLogs: false, soloDraft: false,
    copyright: null as ReturnType<typeof copyrightSession> | null, copyrightError: "",
    progress: "UNKNOWN", disclosure: "not_applicable", publication: "",
    coder: [] as {sentence:number;coder1:string|null;coder2:string|null}[],
    coderCoverage: null as {expected:number;supplied:number;unfilled:number;sentenceIndices:number[]} | null,
    fields: [] as string[],
  };
  try {
    const meta = json("meta.json");
    if (meta.member_id !== member || meta.session_id !== sid) throw Error("META 식별자와 Export 경로 불일치");
    const seed = typeof meta.keyword_seed === "string" ? JSON.parse(meta.keyword_seed) : null;
    record.variant = typeof meta.variant === "string" && meta.variant ? meta.variant : "미기록";
    record.analysisVersion = typeof meta.analysis_version === "string" ? meta.analysis_version : "미기록";
    record.rubricVersion = typeof meta.rubric_version === "string" ? meta.rubric_version : "미기록";
    record.taskVersion = typeof meta.task_version === "string" ? meta.task_version : "미기록";
    record.protocol = exportedProtocol(read) ?? seed?.protocol ?? "none";
    if (seed?.protocol && seed.protocol !== record.protocol) throw Error("프로토콜 기록 불일치");
    record.experiment = meta.experiment_id ?? "미기록";
    record.ui = meta.results_ui_version ?? "미기록";
    record.role = meta.study_role ?? seed?.study_role ?? "미기록";
    record.prompt = meta.role_prompt_version ?? meta.role_prompt_sha256 ?? "";
    record.arm = ["A", "B"].includes(meta.judge_arm) ? meta.judge_arm : "";
    record.date = meta.created_at ?? "";
    record.scope = meta.judge_disclosure_scope ?? "";
    record.channel = typeof meta.channel === "string" ? meta.channel : "미기록";
    record.taskText = typeof meta.task_text === "string" ? meta.task_text : "";
    record.taskHash = typeof meta.task_text_sha256 === "string" ? meta.task_text_sha256 : "";
    if (record.taskHash && sha256Text(record.taskText) !== record.taskHash) throw Error("과제 문구 해시 불일치");
    // A study test account's session (contract 2.26.0, STUDY_TEST_MEMBERS) is not a participant's.
    record.isTest = meta.is_test === true;
    // Copyright variant has no keyword protocol. Never pool unrelated writing tasks, and keep test
    // sessions in their own cohort (the marker is added only for them, so other strata are unchanged).
    // A non-V1 Judge method (B6) is its own cohort the same way; an unknown method too (it fails validation below).
    const method = publishedMethod(read("judge_disclosure.json"));
    record.stratum = JSON.stringify([record.experiment, record.variant, record.protocol, record.ui,
      record.scope || record.channel, record.analysisVersion, record.rubricVersion, record.taskVersion,
      ...(method !== JUDGE_METHODS.V1 ? [JUDGE_METHOD_COHORTS[String(method)] ?? `Judge ${String(method)}`] : []),
      ...(record.isTest ? [TEST_COHORT] : [])]);
    record.status = meta.status ?? "";
    record.events = parseRows(read("events.jsonl"));
    record.requests = parseRows(read("ai.jsonl")).filter(row => row.SK?.endsWith("#REQ"));
    const requestKeys = record.requests.map(row => row.SK as string);
    if (new Set(requestKeys).size !== requestKeys.length) throw Error("AI 요청 ID 중복");
    if (requestKeys.some(key => !key.startsWith(`S#${sid}#AI#`))) throw Error("AI 요청 세션 식별 불일치");
    record.hasWritingLogs = read("events.jsonl") !== null && read("ai.jsonl") !== null;
    record.metrics = json("metrics.json");
    record.surveys = json("surveys.json");
    // Server display records (contract 2.27.0, display.json; absent in older exports).
    const display = displayRecordsFromExport(json("display.json"));
    if (new Set(record.events.map(event => event.event_id)).size !== record.events.length) throw Error("이벤트 ID 중복");
    if (record.events.some(event => event.session_id !== sid)) throw Error("이벤트 세션 식별 불일치");
    const snaps = new Map<number, unknown>();
    for (const [name, bytes] of subset) {
      const seq = /^snapshots\/(\d+)\.json$/.exec(name.slice(folder.length));
      if (seq) {
        const number = Number(seq[1]);
        if (snaps.has(number)) throw Error("스냅샷 Seq 중복");
        snaps.set(number, JSON.parse(bytes));
      }
    }
    const verified = verifyExportSession(meta, record.events, snaps, member, sid);
    if (verified?.status === "failed") throw Error(`Replay · ${verified.reason}`);
    if (!verified) {
      record.progress = record.status === "writing" ? "INCOMPLETE" : "MISSING";
      if (record.progress === "MISSING" && ["submitted", "pre_done", "revealed", "post_done"].includes(record.status))
        throw Error("제출 상태에 필요한 최종 문서 해시 누락");
      record.reason = record.progress === "INCOMPLETE" ? "최종 제출 전" : "제출 기록 부재";
    } else {
      if (!protocols.has(record.protocol)) throw Error("지원하지 않는 프로토콜");
      record.audit = auditSession(read, meta);
      if (record.audit?.status === "failed") throw Error(`Chapter 독립 감사 · ${record.audit.reason ?? "실패"}`);
      const doc = snaps.get(meta.final_seq);
      if (!doc) throw Error("최종 문서 스냅샷 누락");
      const node = editorSchema().nodeFromJSON(doc);
      record.final = node.textBetween(0, node.content.size, "\n");
      const frozen = json("chapter_manifest.json");
      const rows: (ChapterResponse | {response:string; response_sha256:string})[] = json("chapter_reviews.json") ?? [];
      const responses = rows.map(row => "response" in row
        ? {answer:JSON.parse(row.response) as ChapterResponse,sha:row.response_sha256} : {answer:row,sha:null});
      const chapters: ChapterUnit[] = frozen?.manifest?.chapters ?? [];
      record.chapters = chapters.map(chapter => {
        const answer = responses.find(entry => entry.answer.chapter_id === chapter.chapter_id);
        return { id: chapter.chapter_id, text: chapter.text, answer: answer?.answer ?? null, sha: answer?.sha ?? null };
      });
      const chapterComplete = !record.protocol.startsWith("keyword-chapter-") ||
        (record.audit?.status === "verified" && record.chapters.length > 0 && record.chapters.every(chapter => chapter.answer));
      const pre = record.surveys?.pre, post = record.surveys?.post;
      const surveysComplete = pct(pre?.self_pct) && pct(post?.new_pct) &&
        validSurveyReason(pre, true) && validSurveyReason(post, false);
      if (isCopyrightVariant(record.variant) && record.protocol === "none") {
        if (record.hasWritingLogs) {
          try {
            record.copyright = copyrightSession(member, sid, meta, doc, record.final, record.events, record.requests, record.surveys, display);
            record.soloDraft = Boolean(record.copyright.analysis.solo?.text.trim());
          } catch (error) {
            record.copyrightError = error instanceof Error ? error.message : "공식 분석 불가";
          }
        } else record.copyrightError = "작성 또는 AI 요청 기록 부재";
      }
      record.ready = meta.status === "post_done" && chapterComplete && surveysComplete;
      record.integrity = "AVAILABLE";
      record.progress = record.ready ? "COMPLETE" : record.status !== "post_done" ? "INCOMPLETE"
        : !pre || !post ? "MISSING" : "ANALYSIS_UNAVAILABLE";
      if (!record.ready) record.reason = !chapterComplete ? "글뭉치 평가 미완결"
        : record.progress === "INCOMPLETE" ? "POST 미완료" : !pre || !post ? "PRE 또는 POST 기록 부재" : "PRE/POST 응답 계약 불일치";
    }
    if (meta.judge_disclosure_version) {
      const disclosureFile = folder + "judge_disclosure.json";
      const analyze = (records: DisclosureRecords) => {
        const view = new Map(subset);
        view.set(disclosureFile,JSON.stringify(records));
        return analyzeJudgeStudy(view);
      };
      let disclosure: DisclosureRecords | null = null;
      try {
        disclosure = json("judge_disclosure.json");
        if (!disclosure || typeof disclosure !== "object" || Array.isArray(disclosure)) throw Error("Judge 공개 기록 부재");
      } catch {
        disclosure = null;
        record.judgeEnrollmentError = "Judge 공개 기록이 누락되었거나 손상되었습니다.";
        record.judgeError = "Judge 결과 기록을 읽을 수 없습니다.";
      }
      try {
        if (!disclosure) throw Error(record.judgeError);
        const result = analyze({RESULT:disclosure.RESULT});
        const projection = disclosure.RESULT as {projection:string} | undefined;
        if (projection) {
          const [built] = packetsFromVerifiedFiles(subset, "");
          const artifact = JSON.parse(projection.projection);
          // Only the exact pair of the projection's own method; the sealed judgment is still V1 re-validated below.
          const method = projectionMethod(artifact);
          const pair = isJudgeMethod(method) ? APPROVED_PAIRS[method] : null;
          if (artifact.schema !== "chapter-judge-projection-v1" || !["mock", "bedrock"].includes(artifact.mode) || !pair
            || artifact.prompt_sha256 !== pair.prompt_sha256 || artifact.rubric_sha256 !== pair.rubric_sha256) {
            throw Error("Judge 버전이나 승인된 프롬프트·루브릭 불일치");
          }
          const ids = new Set(record.chapters.map(chapter => chapter.id));
          for (const chapter of artifact.chapters) {
            if (!ids.delete(chapter.chapter_id)) throw Error("Judge 글뭉치 중복 또는 불일치");
            const packet = built?.packets.find(unit => unit.unit_id.endsWith(":" + chapter.chapter_id));
            const slots = new Set(["nova/1", "nova/2", "deepseek/1", "deepseek/2"]);
            for (const call of chapter.calls) {
              const model = MODEL_DEFAULTS.find(entry => entry.key === call.model_key);
              if (call.status !== "missing" && (!model || call.model_id !== model.model_id || call.region !== model.region
                || call.packet_sha256 !== packet?.packet_sha256 || !call.attempt_id || !call.independent_call_id)) throw Error("Judge 실행 식별 불일치");
              if (!slots.delete(`${call.model_key}/${call.repeat_index}`)) throw Error("Judge 슬롯 불일치");
              if (!["succeeded", "timeout", "failed", "invalid_response", "missing"].includes(call.status)) throw Error("Judge 상태 불일치");
              if (call.status === "succeeded") {
                if (!packet || !call.judgment) throw Error("Judge 근거 누락");
                const { ratings, rationale } = call.judgment;
                const { judgment } = validateJudgment(JSON.stringify({ratings, rationale}), packet);
                if (!judgment || sha256Json(call.judgment) !== sha256Json(sealJudgment(judgment, packet, `${artifact.mode}:${model!.model_id}:${model!.region}`, call.repeat_index))) {
                  throw Error("Judge 근거 또는 응답 해시 검증 실패");
                }
              } else if (call.judgment !== null) throw Error("실패한 슬롯에 점수 포함");
            }
            if (slots.size) throw Error("Judge 슬롯 누락");
          }
          if (ids.size) throw Error("Judge 글뭉치 누락");
        }
        record.judge = result;
        if (result.rq2.rubric_exclusions.length)
          record.judgeError = result.rq2.rubric_exclusions.map(row => `${row.chapter_id}: ${row.reason}`).join(" · ");
        const publication = result.participant_sessions[0]?.publication;
        // Publication was verified above. Rubric exclusions affect comparisons, not whether Judge ran.
        record.mode = publication?.mode ?? "no_run";
        record.publication = publication?.mode ?? "unpublished";
      } catch (error) {
        record.judgeError = error instanceof Error ? error.message : "Judge RESULT 검증 실패";
        record.publication = "validation_failed";
        record.mode = "unverified";
      }

      if (disclosure) {
        try {
          if (!record.arm || !record.scope || typeof meta.judge_disclosure_scope !== "string" ||
              typeof meta.created_at !== "string" || !meta.created_at || !record.date) throw Error("Judge 배정 정보 불일치");
          const view: DisclosureRecords = record.judge ? {RESULT:disclosure.RESULT} : {};
          // A facts-only or B unavailable receipts bind facts independently of RESULT.
          // Available must be verified against the validated published display.
          if (disclosure.EXPOSURE != null) {
            try {
              const exposure = analyze({...view,EXPOSURE:disclosure.EXPOSURE}).participant_sessions[0].exposure;
              if (!exposure) throw Error("Judge 공개 영수증을 검증할 수 없습니다.");
              record.judgeExposure = exposure;
              view.EXPOSURE = disclosure.EXPOSURE;
            } catch (error) {
              record.judgeReceiptError = error instanceof Error ? error.message : "Judge 공개 영수증 검증 실패";
            }
          }
          record.judgeRQ1 = view;
          record.disclosure = record.judgeReceiptError ? "validation_failed" : record.judgeExposure?.status ?? "unconfirmed";
        } catch (error) {
          record.judgeEnrollmentError = error instanceof Error ? error.message : "Judge 배정 검증 실패";
          record.disclosure = "validation_failed";
        }
      } else {
        record.disclosure = "validation_failed";
      }
    }
    record.fields = Object.entries({
      events: read("events.jsonl") !== null && record.events.length, requests: record.requests.length,
      metrics: record.metrics, surveys: record.ready, claims: record.surveys?.pre?.author_claim && record.surveys?.post?.author_claim,
      chapters: record.chapters.some(ch => ch.answer), role: record.role !== "미기록", arm: record.arm,
      judge: record.judge?.rq2.chapters.some(ch => ch.calls.some(call => call.status !== "missing")),
      judgeExposure: record.judgeExposure,
      exposure: record.judgeExposure || display.results_shown || record.surveys?.post?.results_shown_at,
      uiVersion: record.ui !== "미기록", participant: member,
      studyVersions: record.analysisVersion !== "미기록" && record.rubricVersion !== "미기록",
      registration: ["full","partial","none"].includes(record.surveys?.pre?.registration_guess) &&
        ["full","partial","none"].includes(record.surveys?.post?.registration_guess),
      ownershipSurvey: [record.surveys?.pre?.ownership,record.surveys?.post?.ownership]
        .every(x => Number.isInteger(x) && x >= 1 && x <= 5),
      soloDifference: record.soloDraft && Number.isInteger(record.surveys?.post?.solo_difference) &&
        record.surveys.post.solo_difference >= 1 && record.surveys.post.solo_difference <= 5,
      outlineCopy: record.events.some(event => event.type === "outline_copy"),
      reasonTags: record.surveys?.pre?.reason_tags || record.surveys?.post?.reason_tags,
      guideRange: record.copyright?.analysis.range,
      soloOverlap: record.copyright?.analysis.solo,
      soloAudit: record.copyright?.analysis.solo && record.copyright.sheet.soloInstructions[record.copyright.analysis.solo.suggestion_id],
    }).filter(([, value]) => Boolean(value)).map(([key]) => key);
  } catch (error) {
    record.integrity = "VALIDATION_FAILED";
    record.progress = "VALIDATION_FAILED";
    record.ready = false;
    record.reason = error instanceof Error ? error.message : "세션 검증 실패";
  }
  return record;
}

export type Session = ReturnType<typeof inspect>;
export type Dataset = { sessions: Session[]; integrity: "AVAILABLE" | "VALIDATION_FAILED" | "UNKNOWN";
  anchor: string | null; message: string; synthetic: boolean; coder?: {anchor:string; error:string; excluded?:ReturnType<typeof readCoderSheet>["excluded"]} };

export function outsideWorktree(input:string) {
  const path = realpathSync(input);
  for (let dir = path; ; dir = dirname(dir)) {
    const marker = join(dir, ".git");
    if (existsSync(marker) && (statSync(marker).isFile() || existsSync(join(marker,"HEAD")))) {
      throw Error("연구 자료는 Git 작업 트리 밖에 두어야 합니다.");
    }
    if (dirname(dir) === dir) break;
  }
  return path;
}

export function loadDataset(root?: string, anchor?: string, synthetic = false, coderInput?: {path:string;anchor:string}): Dataset {
  if (!root && !anchor) return { sessions: [], integrity: "UNKNOWN", anchor: null,
    message: "검증된 Export를 연결하면 이 화면에 관측값이 표시됩니다.", synthetic };
  try {
    if (!root || !anchor || !/^[0-9a-f]{64}$/.test(anchor)) throw Error("Export 경로와 신뢰할 수 있는 Manifest SHA-256이 필요합니다.");
    const path = outsideWorktree(root);
    const files = readVerifiedExport(path, anchor);
    const paths = [...files.keys()].filter(name => name.endsWith("/meta.json"));
    if (paths.some(name => name.split("/").length !== 3)) throw Error("지원하지 않는 Export 세션 경로입니다.");
    const sessions = paths.map(path => inspect(files, path));
    const owners = new Map<string, number>();
    for (const session of sessions) owners.set(session.sid,(owners.get(session.sid) ?? 0)+1);
    for (const session of sessions) {
      if ((owners.get(session.sid) ?? 0) <= 1) continue;
      session.ready = false;
      session.integrity = "VALIDATION_FAILED";
      session.progress = "VALIDATION_FAILED";
      session.reason = "세션 ID 중복";
    }
    const assignments = new Map<string, Set<string>>();
    for (const session of sessions.filter(s => s.arm && s.scope)) {
      const key = JSON.stringify([session.member,session.scope]);
      const arms = assignments.get(key) ?? new Set<string>();
      arms.add(session.arm);
      assignments.set(key,arms);
    }
    for (const session of sessions) {
      if ((assignments.get(JSON.stringify([session.member,session.scope]))?.size ?? 0) > 1) {
        session.judgeEnrollmentError = "공개 범위 안에서 참가자의 배정이 바뀌었습니다.";
        const exclusion = "공개 범위의 참가자 배정 불일치로 RQ2 분석에서 제외했습니다.";
        session.judgeError = session.judgeError ? `${exclusion} ${session.judgeError}` : exclusion;
        session.disclosure = "validation_failed";
        session.judgeRQ1 = null;
        session.judgeExposure = null;
        session.judge = null;
      }
    }
    let coder: Dataset["coder"];
    if (coderInput) {
      try {
        const result = readCoderSheet(outsideWorktree(coderInput.path),coderInput.anchor,sessions);
        for (const session of sessions) {
          const key = JSON.stringify([session.member,session.sid]);
          session.coder = result.matches.get(key) ?? [];
          session.coderCoverage = result.coverage.get(key) ?? null;
        }
        coder = {anchor:coderInput.anchor,error:"",excluded:result.excluded};
      } catch (error) {
        coder = {anchor:"",error:error instanceof Error && !("code" in error) ? error.message : "코더 시트 접근 실패"};
      }
    }
    return { sessions, integrity: "AVAILABLE", anchor, message: "신뢰된 Manifest 및 파일 해시 확인", synthetic, coder };
  } catch (error) {
    const reason = error instanceof Error && !("code" in error) ? error.message : "Export 파일에 접근할 수 없습니다.";
    return { sessions: [], integrity: "VALIDATION_FAILED", anchor: null, message: reason, synthetic };
  }
}

export function sessionDetail(session: Session) {
  const {files, folder, judge, judgeRQ1, judgeExposure, copyright, ...summary} = session;
  const header = { ...summary, events: [], requests: [], final: "", surveys: null, chapters: [], metrics:null, replay:[], judge:[], coder:[], coderCoverage:null, copyright:null, chapterReplay:null, exposure:null, publicationEvidence:null };
  if (session.integrity !== "AVAILABLE") return header;
  // Replay each saved step once via the SDK, using one iterator over the events.
  const schema = editorSchema();
  let document = schema.nodeFromJSON(INITIAL_DOC);
  const frames = session.events.map(event => {
    if (DOC_CHANGING.has(event.type)) document = applySteps(document, schema, (event.payload.steps as unknown[]) ?? []).doc;
    return { seq: event.seq, type: event.type, text: document.textBetween(0, document.content.size, "\n") };
  });
  const frozen = JSON.parse(files.get(folder+"chapter_manifest.json") ?? "null") as {
    manifest: ChapterManifest; manifest_sha256: string; evidence_sha256: string;
  } | null;
  let chapterReplay: ChapterReplay | null = null;
  let projectionError = "";
  if (frozen) {
    try {
      chapterReplay = buildChapterReplay(session.events, INITIAL_DOC, session.requests.map(aiRecordFromExportRow), frozen.manifest);
    } catch {
      projectionError = "동결 글뭉치의 편집 경계를 재현하지 못했습니다. 전체 이벤트 기록을 확인하세요.";
    }
  }
  return { ...summary, replay: frames, chapterReplay, projectionError,
    copyright: copyright ? {analysis:copyright.analysis, cells:copyright.cells, comparison:copyright.comparison,
      soloInstructions:copyright.sheet.soloInstructions, formProbes:copyright.sheet.formProbes, coderSheets:coderSheets(copyright)} : null,
    publicationEvidence: judge?.participant_sessions[0]?.publication ?? null,
    judge: judge?.rq2.chapters ?? [],
    hashes: {manifest:frozen?.manifest_sha256,evidence:frozen?.evidence_sha256,final:JSON.parse(files.get(folder+"meta.json") ?? "null")?.final_doc_sha256},
    exposure: judgeExposure,
    sources: [...files.keys()].map(path => path.slice(folder.length)) };
}
