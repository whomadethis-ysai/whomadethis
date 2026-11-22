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
import { approvedInstructions, MODEL_DEFAULTS, sealJudgment, validateJudgment } from "../editor/packages/editor-sdk/src/offline/judge-contract.ts";
import { sha256Json } from "../editor/packages/editor-sdk/src/hash.ts";
import { DOC_CHANGING } from "../editor/packages/editor-sdk/src/types.ts";
import { INITIAL_DOC, editorSchema } from "../editor/packages/editor-sdk/src/schema.ts";
import { applySteps } from "../editor/packages/editor-sdk/src/replay.ts";

type JudgeAnalysis = ReturnType<typeof analyzeJudgeStudy>;
const pct = (value: unknown) => typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 100;
const approved = approvedInstructions(readFileSync(new URL("../editor/scripts/experiments/issue15/JUDGE_PROMPT_V1.md", import.meta.url), "utf8"));
const protocols = new Set(["none", "keyword-adoption-v1", "keyword-adoption-v2", "keyword-chapter-v1", "keyword-chapter-v2"]);
const parseRows = (input?: string | null) => (input ?? "").split(/\r?\n/).filter(Boolean).map(line => JSON.parse(line));

function inspect(files: Map<string, string>, path: string) {
  const [member, sid] = path.split("/");
  const folder = `${member}/${sid}/`;
  const subset = new Map([...files].filter(([key]) => key.startsWith(folder)));
  const read = (name: string) => subset.get(folder + name) ?? null;
  const json = (name: string) => JSON.parse(read(name) ?? "null");
  const record = {
    member, sid, folder, files: subset, variant: "미기록", protocol: "unknown", experiment: "미기록", ui: "미기록",
    analysisVersion: "미기록", rubricVersion: "미기록", taskVersion: "미기록",
    role: "미기록", arm: "", date: "", scope: "", stratum: "", prompt: "", status: "",
    integrity: "UNKNOWN", reason: "", ready: false, audit: null as ReturnType<typeof auditSession>,
    judgeError: false, judge: null as JudgeAnalysis | null, mode: "no_run",
    surveys: null as ReturnType<typeof json>, events: [] as ReturnType<typeof parseRows>,
    requests: [] as ReturnType<typeof parseRows>, metrics: null as ReturnType<typeof json>,
    chapters: [] as Array<{ id: string; text: string; answer: ChapterResponse | null; sha: string | null }>,
    final: "",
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
    // Copyright variant has no keyword protocol. Never pool unrelated writing tasks.
    record.stratum = JSON.stringify([record.experiment, record.variant, record.protocol, record.ui,
      record.scope, record.analysisVersion, record.rubricVersion, record.taskVersion]);
    record.status = meta.status ?? "";
    record.events = parseRows(read("events.jsonl"));
    record.requests = parseRows(read("ai.jsonl")).filter(row => row.SK?.endsWith("#REQ"));
    record.metrics = json("metrics.json");
    record.surveys = json("surveys.json");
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
      record.reason = "최종 제출 전";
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
      const surveysComplete = pct(record.surveys?.pre?.self_pct) && pct(record.surveys?.post?.new_pct) &&
        typeof record.surveys.pre.reason === "string" && record.surveys.pre.reason.length > 0 &&
        typeof record.surveys.post.reason === "string";
      record.ready = meta.status === "post_done" && chapterComplete && surveysComplete;
      record.integrity = "AVAILABLE";
      if (!record.ready) record.reason = !chapterComplete ? "글뭉치 평가 미완결" :
        !surveysComplete ? "유효한 PRE/POST 쌍 없음" : "POST 미완료";
    }
    if (meta.judge_disclosure_version) {
      try {
        record.judge = analyzeJudgeStudy(subset);
        record.mode = record.judge.rq2.chapters.find(ch => ch.execution_mode)?.execution_mode ?? "no_run";
        const projection = json("judge_disclosure.json")?.RESULT;
        if (projection) {
          const [built] = packetsFromVerifiedFiles(subset, "");
          const artifact = JSON.parse(projection.projection);
          if (artifact.schema !== "chapter-judge-projection-v1" || !["mock", "bedrock"].includes(artifact.mode)
            || artifact.prompt_sha256 !== approved.prompt_sha256 || artifact.rubric_sha256 !== approved.rubric_sha256) {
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
      } catch {
        record.judgeError = true;
        record.judge = null;
      }
    }
    record.fields = Object.entries({
      events: read("events.jsonl") !== null && record.events.length, requests: record.requests.length,
      metrics: record.metrics, surveys: record.ready, claims: record.surveys?.pre?.author_claim && record.surveys?.post?.author_claim,
      chapters: record.chapters.some(ch => ch.answer), role: record.role !== "미기록", arm: record.arm,
      judge: record.judge?.rq2.chapters.some(ch => ch.calls.some(call => call.status !== "missing")),
      exposure: record.judge?.participant_sessions.some(row => row.exposure) || record.surveys?.post?.results_shown_at,
      uiVersion: record.ui !== "미기록", participant: member,
      studyVersions: record.analysisVersion !== "미기록" && record.rubricVersion !== "미기록",
      registration: ["full","partial","none"].includes(record.surveys?.pre?.registration_guess) &&
        ["full","partial","none"].includes(record.surveys?.post?.registration_guess),
      ownershipSurvey: [record.surveys?.pre?.ownership,record.surveys?.post?.ownership]
        .every(x => Number.isInteger(x) && x >= 1 && x <= 5),
      soloDifference: Number.isInteger(record.surveys?.post?.solo_difference) &&
        record.surveys.post.solo_difference >= 1 && record.surveys.post.solo_difference <= 5,
      outlineCopy: record.events.some(event => event.type === "outline_copy"),
    }).filter(([, value]) => Boolean(value)).map(([key]) => key);
  } catch (error) {
    record.integrity = "VALIDATION_FAILED";
    record.ready = false;
    record.reason = error instanceof Error ? error.message : "세션 검증 실패";
  }
  return record;
}

export type Session = ReturnType<typeof inspect>;
export type Dataset = { sessions: Session[]; integrity: "AVAILABLE" | "VALIDATION_FAILED" | "UNKNOWN";
  anchor: string | null; message: string; synthetic: boolean };

export function loadDataset(root?: string, anchor?: string, synthetic = false): Dataset {
  if (!root && !anchor) return { sessions: [], integrity: "UNKNOWN", anchor: null,
    message: "검증된 Export를 연결하면 이 화면에 관측값이 표시됩니다.", synthetic };
  try {
    if (!root || !anchor || !/^[0-9a-f]{64}$/.test(anchor)) throw Error("Export 경로와 신뢰할 수 있는 Manifest SHA-256이 필요합니다.");
    const path = realpathSync(root);
    for (let dir = path; ; dir = dirname(dir)) {
      const marker = join(dir, ".git");
      if (existsSync(marker) && (statSync(marker).isFile() || existsSync(join(marker,"HEAD")))) {
        throw Error("Export는 Git 작업 트리 밖에 두어야 합니다.");
      }
      if (dirname(dir) === dir) break;
    }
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
        session.judgeError = true;
        session.judge = null;
      }
    }
    return { sessions, integrity: "AVAILABLE", anchor, message: "신뢰된 Manifest 및 파일 해시 확인", synthetic };
  } catch (error) {
    const reason = error instanceof Error && !("code" in error) ? error.message : "Export 파일에 접근할 수 없습니다.";
    return { sessions: [], integrity: "VALIDATION_FAILED", anchor: null, message: reason, synthetic };
  }
}

export function sessionDetail(session: Session) {
  const {files, folder, judge, ...summary} = session;
  const header = { ...summary, events: [], requests: [], final: "", surveys: null, chapters: [], metrics:null, replay:[], judge:[] };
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
  return { ...summary, replay: frames, chapterReplay, projectionError, judge: judge?.rq2.chapters ?? [],
    hashes: {manifest:frozen?.manifest_sha256,evidence:frozen?.evidence_sha256,final:frozen?.manifest.final_doc_sha256},
    exposure: judge?.participant_sessions[0]?.exposure ?? null,
    sources: [...files.keys()].map(path => path.slice(folder.length)) };
}
