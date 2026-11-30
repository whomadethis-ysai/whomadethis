"use client";

import { Badge } from "@astryxdesign/core/Badge";
import { Banner } from "@astryxdesign/core/Banner";
import { Button } from "@astryxdesign/core/Button";
import { CheckboxList, CheckboxListItem } from "@astryxdesign/core/CheckboxList";
import { Divider } from "@astryxdesign/core/Divider";
import { FieldStatus } from "@astryxdesign/core/FieldStatus";
import { Heading } from "@astryxdesign/core/Heading";
import { HStack } from "@astryxdesign/core/HStack";
import { Icon } from "@astryxdesign/core/Icon";
import { RadioList, RadioListItem } from "@astryxdesign/core/RadioList";
import { Text } from "@astryxdesign/core/Text";
import { TextArea } from "@astryxdesign/core/TextArea";
import { TextInput } from "@astryxdesign/core/TextInput";
import { VStack } from "@astryxdesign/core/VStack";
import {
  ApiError,
  OWNERSHIP_CELLS,
  PercentField,
  REASON_OTHER_MAX_CHARS,
  REASON_TAGS,
  api,
  soloDraftOf,
  survey,
  trimReasonOther,
  useRecordDisplay,
  type OwnershipCell,
  type ReasonTag,
  type RegistrationGuess,
} from "@whomade/editor-sdk";
import { useEffect, useState } from "react";
import { QuadrantPicker } from "./Quadrant";
import { soloSeenKey, usesEarlierRules, useSessionVersionState } from "./results-version";
import { CardPage, Header, Loading, PageTitle, StepProgress } from "./ui";

/**
 * True when a survey POST was refused only because the session is already past this step: the
 * answer was stored on an earlier try whose response was lost (#124). The server's 409 conflict
 * names the current status (`details.status`), so the screen moves on instead of asking again.
 */
function alreadySaved(e: unknown, after: readonly string[]): boolean {
  return e instanceof ApiError && e.status === 409 && e.code === "conflict" && typeof e.details.status === "string"
    && after.includes(e.details.status);
}

/** A tab mark set by SDK markOnce (sessionStorage), or undefined (none, or storage blocked). */
function readMark(key: string): string | undefined {
  try {
    return sessionStorage.getItem(key) ?? undefined;
  } catch {
    return undefined;
  }
}

function errorText(e: unknown): string {
  return e instanceof ApiError ? "저장하지 못했어요. 다시 눌러 주세요." : "서버에 연결하지 못했어요. 다시 눌러 주세요.";
}

type Back = { label: string; onBack: () => void | Promise<void> };

/** "이전 단계로" where the research flow allows it (SDK useResearchFlow().back). */
function BackButton({ label, onBack }: Back) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function click() {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await onBack();
    } catch {
      setError("돌아가지 못했어요. 다시 눌러 주세요.");
      setBusy(false);
    }
  }
  return (
    <VStack gap={2} align="start">
      <Button label={`← ${label}`} variant="ghost" size="sm" isLoading={busy} onClick={() => void click()} />
      {error && <FieldStatus type="error" message={error} variant="detached" />}
    </VStack>
  );
}

function SurveyPage({
  memberId,
  step,
  title,
  lead,
  back,
  children,
}: {
  memberId: string | null;
  step: 2 | 4;
  title: string;
  lead?: string;
  back?: Back;
  children: React.ReactNode;
}) {
  return (
    <>
      <Header memberId={memberId} />
      <CardPage>
        <VStack gap={6}>
          <StepProgress step={step} />
          {back && <BackButton {...back} />}
          {/* The step name is in StepProgress right above, so no eyebrow label repeats it (preview v5). */}
          <PageTitle title={title} lead={lead} />
          {children}
        </VStack>
      </CardPage>
    </>
  );
}

function Footer({ busy, label, missing, missingId, error }: { busy: boolean; label: string; missing: string[]; missingId: string; error: string | null }) {
  return (
    <VStack gap={3}>
      <Divider />
      {missing.length > 0 && (
        <HStack gap={2} align="start">
          <Icon icon="warning" size="sm" color="warning" />
          <Text id={missingId} weight="medium">
            아직 남은 항목: {missing.join(", ")}
          </Text>
        </HStack>
      )}
      <HStack gap={3} align="center" wrap="wrap">
        <Button
          label={label}
          variant="primary"
          type="submit"
          size="lg"
          isLoading={busy}
          isDisabled={missing.length > 0}
          aria-describedby={missing.length ? missingId : undefined}
        />
      </HStack>
      {/* FieldStatus announces the error itself (assertive live region). */}
      {error && <FieldStatus type="error" message={error} variant="detached" />}
    </VStack>
  );
}

/**
 * One group of questions under a small heading. `done` (all required items answered) adds a
 * "완료" badge with a check icon so finished and open sections are easy to tell apart.
 */
function SurveySection({ title, done, children }: { title: string; done?: boolean; children: React.ReactNode }) {
  return (
    <VStack as="section" gap={5} className="mt-survey-section">
      <VStack gap={3}>
        <Divider />
        <HStack gap={2} align="center" justify="between" wrap="wrap">
          <Heading level={2}>{title}</Heading>
          {done && <Badge variant="success" icon={<Icon icon="check" size="sm" />} label="응답 입력 완료" />}
        </HStack>
      </VStack>
      {children}
    </VStack>
  );
}

export const GUESS_OPTIONS: { value: RegistrationGuess; label: string }[] = [
  { value: "full", label: "전체 인정" },
  { value: "partial", label: "일부 인정" },
  { value: "none", label: "불인정" },
];

/*
 * Results v9 (from the seungwoo-rubric-copyright preview): no sentence before the guess (lead
 * decision 1). Sessions of the earlier rubric-copyright screens (results v1–v8, `earlier` below)
 * keep their sentence there. No criteria before the results either.
 */
const EARLIER_GUESS_NOTE = "저작권 등록은 사람이 창작한 부분에만 인정돼요.";
const PRE_LEAD = "결과 페이지에서 실제 AI 사용 기여도를 보여드릴 예정이니, 지금은 느낌대로 골라 주세요!";
const EARLIER_PRE_LEAD = "결과를 보기 전에 느낌대로 골라 주세요. 정답은 없어요.";

const isGuess = (v: unknown): v is RegistrationGuess => v === "full" || v === "partial" || v === "none";

/** Show input completion using the same conditions as the existing submit gate. */
function SurveyAnswer({ complete, children }: { complete: boolean; children: React.ReactNode }) {
  return <div className="mt-survey-answer">
    {children}
    {complete && <span className="mt-survey-answer-mark" role="img" aria-label="응답 입력 완료">
      <Icon icon="check" size="sm" />
    </span>}
  </div>;
}

/** The 1–5 agreement scale shared by "이 글은 내 글이다" and the co-author item. */
const AGREE_SCALE = "1 전혀 아니다 – 5 매우 그렇다";

function AgreeItem({ label, value, onChange }: { label: string; value: number | null; onChange: (v: number) => void }) {
  return (
    <SurveyAnswer complete={value !== null}>
      <RadioList
        label={label}
        description={AGREE_SCALE}
        value={value === null ? "" : String(value)}
        onChange={(v) => onChange(Number(v))}
        orientation="horizontal"
        isRequired
      >
        {[1, 2, 3, 4, 5].map((n) => (
          <RadioListItem key={n} value={String(n)} label={String(n)} />
        ))}
      </RadioList>
    </SurveyAnswer>
  );
}

/** Copyright registration guess and felt ownership (1–5), asked the same way in PRE and POST. */
function CopyrightItems({
  prefix,
  earlier,
  guess,
  onGuess,
  ownership,
  onOwnership,
}: {
  prefix: string;
  earlier: boolean;
  guess: RegistrationGuess | null;
  onGuess: (v: RegistrationGuess) => void;
  ownership: number | null;
  onOwnership: (v: number) => void;
}) {
  return (
    <>
      {earlier && (
        <Text as="p" id={`${prefix}-guess-note`} color="secondary">
          {EARLIER_GUESS_NOTE}
        </Text>
      )}
      <SurveyAnswer complete={guess !== null}>
        <RadioList
          label="이 글로 저작권 등록을 신청하면 어떻게 될 것 같나요?"
          value={guess ?? ""}
          onChange={(v) => isGuess(v) && onGuess(v)}
          aria-describedby={earlier ? `${prefix}-guess-note` : undefined}
          isRequired
        >
          {GUESS_OPTIONS.map((o) => (
            <RadioListItem key={o.value} value={o.value} label={o.label} />
          ))}
        </RadioList>
      </SurveyAnswer>
      <AgreeItem label="이 글은 내 글이다" value={ownership} onChange={onOwnership} />
    </>
  );
}

const AI_PCT_LABEL = "AI의 기여도는 몇 %라고 생각하나요?";
const COAUTHOR_LABEL = "이 글을 발표할 때 AI를 공동 저자로 표기해야 한다";

/**
 * The AI's share, asked on its own (contract 2.21.0 ai_pct, coauthor). Placed in its own section,
 * away from "내 기여도" (the copyright section sits between), so it is not answered as 100 − x.
 * The SDK PercentField starts with no value here too.
 */
function AiShareItems({
  aiPct,
  onAiPct,
  coauthor,
  onCoauthor,
}: {
  aiPct: number | null;
  onAiPct: (v: number | null) => void;
  coauthor: number | null;
  onCoauthor: (v: number) => void;
}) {
  return (
    <>
      <SurveyAnswer complete={aiPct !== null}>
        <PercentField label={AI_PCT_LABEL} value={aiPct} onChange={onAiPct} />
      </SurveyAnswer>
      <AgreeItem label={COAUTHOR_LABEL} value={coauthor} onChange={onCoauthor} />
    </>
  );
}

/** Screen wording of each stable reason code (the codes are the SDK's REASON_TAGS; wording stays here). */
const REASON_LABELS: Record<ReasonTag, string> = {
  idea_topic: "처음 아이디어·주제를 내가 정했다",
  wrote_most: "문장 대부분을 내가 직접 썼다",
  selected_arranged: "AI 문장을 내가 고르고 배치했다",
  edited_ai: "AI 문장을 내가 고쳤다",
  directed_by_prompts: "요청(프롬프트)으로 내용과 흐름을 내가 정했다",
  ai_wrote_most: "AI가 쓴 문장이 많다",
  other: "기타 (직접 입력)",
};
const codePoints = (s: string) => Array.from(s).length;

type Reason = { tags: ReasonTag[]; other: string; note: string };

/**
 * What is still missing in the reason items (names for the "아직 남은 항목" line). With the earlier
 * rules only the written reason (`note`), which is required there.
 */
function reasonMissing(r: Reason, earlier: boolean): string[] {
  if (earlier) return r.note.trim() ? [] : ["이유"];
  const other = trimReasonOther(r.other);
  return [
    r.tags.length === 0 && "이유",
    r.tags.includes("other") && !other && "기타 이유",
    r.tags.includes("other") && codePoints(other) > REASON_OTHER_MAX_CHARS && `기타 이유(${REASON_OTHER_MAX_CHARS}자까지)`,
  ].filter(Boolean) as string[];
}

/** The reason items as the SDK sends them: tags in their fixed order, `other` text only with `other`. None with the earlier rules. */
function reasonValues(r: Reason, earlier: boolean) {
  if (earlier) return {};
  return {
    reasonTags: r.tags,
    ...(r.tags.includes("other") ? { reasonOther: trimReasonOther(r.other) } : {}),
  };
}

/**
 * Reason as multiple choice (required, at least one; Astryx CheckboxList), a short text that
 * appears with "기타" (required then, 1–200 characters), and an optional free text (`reason`).
 */
function ReasonItems({ title, value, onChange }: { title: string; value: Reason; onChange: (r: Reason) => void }) {
  const otherLength = codePoints(trimReasonOther(value.other));
  return (
    <SurveyAnswer complete={reasonMissing(value, false).length === 0}>
      <CheckboxList
        label={title}
        value={value.tags}
        // Kept in the fixed code order whatever order the boxes were ticked in.
        onChange={(v) => onChange({ ...value, tags: REASON_TAGS.filter((t) => v.includes(t)) })}
        // Under a finger the whole row is the one tap target (globals.css .mt-reasons): a tap near a
        // row's edge must not be moved onto the neighbouring row's box.
        containerClassName="mt-reasons"
        isRequired
      >
        {REASON_TAGS.map((t) => (
          // A node label wraps on narrow screens (a string label is cut to one line).
          <CheckboxListItem key={t} value={t} align="first-line" label={<Text>{REASON_LABELS[t]}</Text>} />
        ))}
      </CheckboxList>
      {value.tags.includes("other") && (
        <TextInput
          label="기타 이유"
          value={value.other}
          onChange={(v) => onChange({ ...value, other: v })}
          placeholder="직접 적어 주세요"
          autoComplete="off"
          isRequired
          status={
            otherLength > REASON_OTHER_MAX_CHARS
              ? { type: "error", message: `${REASON_OTHER_MAX_CHARS}자까지 쓸 수 있어요. (지금 ${otherLength}자)` }
              : undefined
          }
        />
      )}
      <TextArea
        label="더 하고 싶은 말이 있으면 적어 주세요 (선택)"
        value={value.note}
        onChange={(v) => onChange({ ...value, note: v })}
        rows={3}
        maxLength={1000}
      />
    </SurveyAnswer>
  );
}

/** The earlier screens' reason: one required free text (stored as `reason`, no tags). */
function EarlierReasonItem({ label, rows, value, onChange }: { label: string; rows: number; value: Reason; onChange: (r: Reason) => void }) {
  return <SurveyAnswer complete={!!value.note.trim()}>
    <TextArea label={label} value={value.note} onChange={(v) => onChange({ ...value, note: v })} rows={rows} maxLength={1000} isRequired />
  </SurveyAnswer>;
}

const NO_REASON: Reason = { tags: [], other: "", note: "" };

type SurveyProps = { memberId: string | null; sessionId: string; onDone: () => void; onBack?: () => Promise<void> | void };

/**
 * Waits for the session's stored results version, then shows the survey of its rules: results v9
 * (and the preview) the items of this screen, the earlier rubric-copyright sessions (results v1–v8,
 * still open when this screen replaced theirs) the items of their own screen (usesEarlierRules).
 */
function WithSessionRules({ memberId, sessionId, step, children }: { memberId: string | null; sessionId: string; step: 2 | 4; children: (earlier: boolean) => React.ReactNode }) {
  const { state, retry } = useSessionVersionState(sessionId);
  if (state.status === "loading") return <>
    <Header memberId={memberId} />
    <CardPage><StepProgress step={step} /></CardPage>
    <Loading label="잠시만요." />
  </>;
  if (state.status === "error") {
    return (
      <>
        <Header memberId={memberId} />
        <CardPage>
          <VStack gap={6}>
            <StepProgress step={step} />
            <Banner
              status="error"
              title="설문을 불러오지 못했어요."
              endContent={<Button label="다시 불러오기" size="sm" onClick={retry} />}
            />
          </VStack>
        </CardPage>
      </>
    );
  }
  return <>{children(usesEarlierRules(state.info))}</>;
}

export function PreSurvey(props: SurveyProps) {
  return (
    <WithSessionRules memberId={props.memberId} sessionId={props.sessionId} step={2}>
      {(earlier) => <PreForm {...props} earlier={earlier} />}
    </WithSessionRules>
  );
}

/** No summary for post_opened; the SDK reads the session's results UI version (contract 2.27.0). */
const POST_OPENED = {};

export function PostSurvey(props: SurveyProps) {
  // The server's record of the first time POST was opened (the button's markOnce stays as it was).
  useRecordDisplay(props.sessionId, "post_opened", POST_OPENED);
  return (
    <WithSessionRules memberId={props.memberId} sessionId={props.sessionId} step={4}>
      {(earlier) => <PostForm {...props} earlier={earlier} />}
    </WithSessionRules>
  );
}

function PreForm({ memberId, sessionId, onDone, onBack, earlier }: SurveyProps & { earlier: boolean }) {
  const [pct, setPct] = useState<number | null>(null);
  const [reason, setReason] = useState<Reason>(NO_REASON);
  const [guess, setGuess] = useState<RegistrationGuess | null>(null);
  const [ownership, setOwnership] = useState<number | null>(null);
  const [aiPct, setAiPct] = useState<number | null>(null);
  const [coauthor, setCoauthor] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const reasonLeft = reasonMissing(reason, earlier);
  const missing = [
    pct === null && "기여도",
    ...reasonLeft,
    guess === null && "저작권 등록 예상",
    ownership === null && "내 글이라고 느끼는 정도",
    !earlier && aiPct === null && "AI의 기여도",
    !earlier && coauthor === null && "AI 공동 저자 표기",
  ].filter(Boolean) as string[];

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (missing.length || pct === null || guess === null || ownership === null || busy) return;
    setBusy(true);
    setError(null);
    try {
      await survey.submitPre(sessionId, {
        selfPct: pct,
        // Optional here: with reason tags the server takes an empty reason (contract 2.21.0).
        reason: reason.note.trim(),
        registrationGuess: guess,
        ownership,
        // The AI share and the reason tags only with this screen's rules (not results v1–v8).
        ...(!earlier && aiPct !== null && coauthor !== null ? { aiPct, coauthor } : {}),
        ...reasonValues(reason, earlier),
      });
      onDone();
    } catch (err) {
      if (alreadySaved(err, ["pre_done", "revealed", "post_done"])) {
        onDone();
        return;
      }
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <SurveyPage
      memberId={memberId}
      step={2}
      title="이 글에서 내 기여도는 몇 %라고 생각하나요?"
      lead={earlier ? EARLIER_PRE_LEAD : PRE_LEAD}
      back={onBack && { label: "글 다시 고치기", onBack }}
    >
      <form onSubmit={submit} noValidate>
        <VStack gap={8}>
          <SurveySection title="내 기여도" done={pct !== null && reasonLeft.length === 0}>
            {/* SDK slider: starts with no value (no anchor), keep it as is. */}
            <SurveyAnswer complete={pct !== null}>
              <PercentField label="내 기여도" value={pct} onChange={setPct} />
            </SurveyAnswer>
            {earlier ? (
              <EarlierReasonItem label="왜 그렇게 생각했나요?" rows={4} value={reason} onChange={setReason} />
            ) : (
              <ReasonItems title="기여도를 그렇게 판단한 이유는? (여러 개 선택 가능)" value={reason} onChange={setReason} />
            )}
          </SurveySection>
          <SurveySection title="저작권 등록" done={guess !== null && ownership !== null}>
            <CopyrightItems prefix="pre" earlier={earlier} guess={guess} onGuess={setGuess} ownership={ownership} onOwnership={setOwnership} />
          </SurveySection>
          {!earlier && (
            <SurveySection title="AI의 몫" done={aiPct !== null && coauthor !== null}>
              <AiShareItems aiPct={aiPct} onAiPct={setAiPct} coauthor={coauthor} onCoauthor={setCoauthor} />
            </SurveySection>
          )}
          <Footer busy={busy} label="결과 보기" missing={missing} missingId="pre-missing" error={error} />
        </VStack>
      </form>
    </SurveyPage>
  );
}

type PostDraft = {
  changed: boolean | null;
  pct: number | null;
  reason: Reason;
  liked: string;
  disliked: string;
  guess: RegistrationGuess | null;
  ownership: number | null;
  aiPct: number | null;
  coauthor: number | null;
  soloDifference: number | null;
  quadrant: OwnershipCell | null;
};

/** Unsent POST answers, kept through a refresh and a visit back to the results (SPEC 6). */
function readPostDraft(key: string): Partial<PostDraft> {
  try {
    return JSON.parse(sessionStorage.getItem(key) ?? "null") ?? {};
  } catch {
    return {};
  }
}

/** A stored draft's reason, or none when it does not look like one (an older draft, a hand edit). */
function draftReason(r: unknown): Reason {
  if (!r || typeof r !== "object") return NO_REASON;
  const v = r as Partial<Record<keyof Reason, unknown>>;
  return {
    tags: Array.isArray(v.tags) ? REASON_TAGS.filter((t) => (v.tags as unknown[]).includes(t)) : [],
    other: typeof v.other === "string" ? v.other : "",
    note: typeof v.note === "string" ? v.note : "",
  };
}

const scaleOrNull = (v: unknown, lo: number, hi: number) => (typeof v === "number" && Number.isInteger(v) && v >= lo && v <= hi ? v : null);

function PostForm({ memberId, sessionId, onDone, onBack, earlier }: SurveyProps & { earlier: boolean }) {
  const draftKey = `cowrite:post_draft:${sessionId}`;
  // Read once, before the first render, so saving below never overwrites it with empty answers.
  const [draft] = useState(() => readPostDraft(draftKey));
  const [changed, setChanged] = useState<boolean | null>(typeof draft.changed === "boolean" ? draft.changed : null);
  const [pct, setPct] = useState<number | null>(scaleOrNull(draft.pct, 0, 100));
  const [reason, setReason] = useState<Reason>(() => draftReason(draft.reason));
  const [liked, setLiked] = useState(typeof draft.liked === "string" ? draft.liked : "");
  const [disliked, setDisliked] = useState(typeof draft.disliked === "string" ? draft.disliked : "");
  const [guess, setGuess] = useState<RegistrationGuess | null>(isGuess(draft.guess) ? draft.guess : null);
  const [ownership, setOwnership] = useState<number | null>(scaleOrNull(draft.ownership, 1, 5));
  const [aiPct, setAiPct] = useState<number | null>(scaleOrNull(draft.aiPct, 0, 100));
  const [coauthor, setCoauthor] = useState<number | null>(scaleOrNull(draft.coauthor, 1, 5));
  const [soloDifference, setSoloDifference] = useState<number | null>(scaleOrNull(draft.soloDifference, 1, 5));
  const [quadrant, setQuadrant] = useState<OwnershipCell | null>(
    (OWNERSHIP_CELLS as readonly unknown[]).includes(draft.quadrant) ? (draft.quadrant as OwnershipCell) : null,
  );
  /** Whether the results screen showed an AI solo draft (then the comparison item is asked). */
  // "error": the AI record list could not be read, so it is unknown whether the item is asked;
  // the participant retries and the form stays blocked until it loads (#124).
  const [solo, setSolo] = useState<"loading" | "shown" | "none" | "error">("loading");
  const [soloTry, setSoloTry] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const askSolo = solo === "shown";
  const reasonLeft = reasonMissing(reason, earlier);
  const missing = [
    changed === null && "생각이 바뀌었는지",
    pct === null && "지금 생각하는 기여도",
    ...reasonLeft,
    guess === null && "저작권 등록 예상",
    ownership === null && "내 글이라고 느끼는 정도",
    !earlier && aiPct === null && "AI의 기여도",
    !earlier && coauthor === null && "AI 공동 저자 표기",
    quadrant === null && "4분면에서 내 글의 위치",
    (solo === "loading" || solo === "error" || (askSolo && soloDifference === null)) && "두 글이 다르다고 느끼는 정도",
  ].filter(Boolean) as string[];

  useEffect(() => {
    let live = true;
    setSolo("loading");
    api
      .listAI(sessionId)
      // Asked only for a draft the participant saw: when this tab left the results screen
      // (post_opened mark) before ③ showed it, a draft that finished later is not asked about.
      // A tab without either mark (reopened elsewhere) keeps the earlier rule: any stored draft.
      .then((records) => {
        if (!live) return;
        const unseen = readMark(`cowrite:post_opened:${sessionId}`) !== undefined && readMark(soloSeenKey(sessionId)) === undefined;
        setSolo(soloDraftOf(records) && !unseen ? "shown" : "none");
      })
      .catch(() => live && setSolo("error"));
    return () => {
      live = false;
    };
  }, [sessionId, soloTry]);

  useEffect(() => {
    try {
      const d: PostDraft = { changed, pct, reason, liked, disliked, guess, ownership, aiPct, coauthor, soloDifference, quadrant };
      sessionStorage.setItem(draftKey, JSON.stringify(d));
    } catch {
      /* ignore */
    }
  }, [draftKey, changed, pct, reason, liked, disliked, guess, ownership, aiPct, coauthor, soloDifference, quadrant]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (
      missing.length ||
      changed === null ||
      pct === null ||
      guess === null ||
      ownership === null ||
      quadrant === null ||
      busy
    )
      return;
    setBusy(true);
    setError(null);
    try {
      await survey.submitPost(sessionId, {
        changed,
        newPct: pct,
        reason: reason.note.trim(),
        liked: liked.trim(),
        disliked: disliked.trim(),
        registrationGuess: guess,
        ownership,
        ...(askSolo && soloDifference !== null ? { soloDifference } : {}),
        selfQuadrant: quadrant,
        ...(!earlier && aiPct !== null && coauthor !== null ? { aiPct, coauthor } : {}),
        ...reasonValues(reason, earlier),
      });
      try {
        sessionStorage.removeItem(draftKey);
      } catch {
        /* ignore */
      }
      onDone();
    } catch (err) {
      if (alreadySaved(err, ["post_done"])) {
        try {
          sessionStorage.removeItem(draftKey);
        } catch {
          /* ignore */
        }
        onDone();
        return;
      }
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <SurveyPage memberId={memberId} step={4} title="결과를 본 뒤의 생각을 알려 주세요" back={onBack && { label: "결과 다시 보기", onBack }}>
      <form onSubmit={submit} noValidate>
        <VStack gap={8}>
          <SurveySection title="생각이 바뀌었나요" done={changed !== null && pct !== null && reasonLeft.length === 0}>
            <SurveyAnswer complete={changed !== null}>
              <RadioList
                label="처음 고른 기여도에서 생각이 바뀌었나요?"
                value={changed === null ? "" : changed ? "yes" : "no"}
                onChange={(v) => setChanged(v === "yes")}
                orientation="horizontal"
              >
                <RadioListItem value="yes" label="바뀌었어요" />
                <RadioListItem value="no" label="그대로예요" />
              </RadioList>
            </SurveyAnswer>
            <SurveyAnswer complete={pct !== null}>
              <PercentField label="지금 생각하는 내 기여도" value={pct} onChange={setPct} />
            </SurveyAnswer>
            {earlier ? (
              <EarlierReasonItem label="그렇게 생각한 이유" rows={3} value={reason} onChange={setReason} />
            ) : (
              <ReasonItems title="지금 생각하는 기여도의 이유는? (여러 개 선택 가능)" value={reason} onChange={setReason} />
            )}
          </SurveySection>
          <SurveySection title="저작권 등록" done={guess !== null && ownership !== null}>
            <CopyrightItems prefix="post" earlier={earlier} guess={guess} onGuess={setGuess} ownership={ownership} onOwnership={setOwnership} />
          </SurveySection>
          {!earlier && (
            <SurveySection title="AI의 몫" done={aiPct !== null && coauthor !== null}>
              <AiShareItems aiPct={aiPct} onAiPct={setAiPct} coauthor={coauthor} onCoauthor={setCoauthor} />
            </SurveySection>
          )}
          <SurveySection title="4분면" done={quadrant !== null}>
            {/* POST only (not in PRE): the participant places their own text; the computed cell comes after POST. */}
            <SurveyAnswer complete={quadrant !== null}>
              <QuadrantPicker value={quadrant} onChange={setQuadrant} />
            </SurveyAnswer>
          </SurveySection>
          {solo === "error" && (
            <Banner
              status="error"
              title="마지막 문항을 불러오지 못했어요."
              description="연결이 돌아오면 다시 불러와 주세요. 불러오기 전에는 제출할 수 없어요."
              endContent={<Button label="다시 불러오기" size="sm" onClick={() => setSoloTry((n) => n + 1)} />}
            />
          )}
          {askSolo && (
            <SurveySection title="AI 글과 비교" done={soloDifference !== null}>
              <SurveyAnswer complete={soloDifference !== null}>
                <RadioList
                  label="두 글이 얼마나 다르다고 느끼나요?"
                  description="결과 화면의 '내가 쓴 글'과 'AI가 혼자 쓴 글'을 떠올려 주세요. 1 거의 같다 – 5 완전히 다르다"
                  value={soloDifference === null ? "" : String(soloDifference)}
                  onChange={(v) => setSoloDifference(Number(v))}
                  orientation="horizontal"
                  isRequired
                >
                  {[1, 2, 3, 4, 5].map((n) => (
                    <RadioListItem key={n} value={String(n)} label={String(n)} />
                  ))}
                </RadioList>
              </SurveyAnswer>
            </SurveySection>
          )}
          <SurveySection title="의견 (선택)">
            <TextArea label="이 에디터에서 좋았던 점" value={liked} onChange={(v) => setLiked(v)} rows={3} maxLength={1000} isOptional />
            <TextArea label="불편했던 점" value={disliked} onChange={(v) => setDisliked(v)} rows={3} maxLength={1000} isOptional />
          </SurveySection>
          <Footer busy={busy} label="제출하기" missing={missing} missingId="post-missing" error={error} />
        </VStack>
      </form>
    </SurveyPage>
  );
}
