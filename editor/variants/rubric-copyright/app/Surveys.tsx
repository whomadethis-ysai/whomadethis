"use client";

import { Badge } from "@astryxdesign/core/Badge";
import { Button } from "@astryxdesign/core/Button";
import { Divider } from "@astryxdesign/core/Divider";
import { FieldStatus } from "@astryxdesign/core/FieldStatus";
import { Heading } from "@astryxdesign/core/Heading";
import { HStack } from "@astryxdesign/core/HStack";
import { Icon } from "@astryxdesign/core/Icon";
import { RadioList, RadioListItem } from "@astryxdesign/core/RadioList";
import { Text } from "@astryxdesign/core/Text";
import { TextArea } from "@astryxdesign/core/TextArea";
import { VStack } from "@astryxdesign/core/VStack";
import { ApiError, OWNERSHIP_CELLS, PercentField, api, soloDraftOf, survey, type OwnershipCell, type RegistrationGuess } from "@whomade/editor-sdk";
import { useEffect, useState } from "react";
import { QuadrantPicker } from "./Quadrant";
import { CardPage, Header, PageTitle } from "./ui";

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

function SurveyPage({ eyebrow, title, lead, back, children }: { eyebrow: string; title: string; lead?: string; back?: Back; children: React.ReactNode }) {
  return (
    <>
      <Header />
      <CardPage>
        <VStack gap={6}>
          {back && <BackButton {...back} />}
          <PageTitle eyebrow={eyebrow} title={title} lead={lead} />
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
          {done && <Badge variant="success" icon={<Icon icon="check" size="sm" />} label="완료" />}
        </HStack>
      </VStack>
      {children}
    </VStack>
  );
}

const GUESS_OPTIONS: { value: RegistrationGuess; label: string }[] = [
  { value: "full", label: "전체 인정" },
  { value: "partial", label: "일부 인정" },
  { value: "none", label: "불인정" },
];

/** The one neutral sentence shown before the guess. No criteria (they come on the results screen). */
const GUESS_NOTE = "저작권 등록은 사람이 창작한 부분에만 인정돼요.";

const isGuess = (v: unknown): v is RegistrationGuess => v === "full" || v === "partial" || v === "none";

/** Copyright registration guess and felt ownership (1–5), asked the same way in PRE and POST. */
function CopyrightItems({
  prefix,
  guess,
  onGuess,
  ownership,
  onOwnership,
}: {
  prefix: string;
  guess: RegistrationGuess | null;
  onGuess: (v: RegistrationGuess) => void;
  ownership: number | null;
  onOwnership: (v: number) => void;
}) {
  return (
    <>
      <VStack gap={3}>
        <Text as="p" id={`${prefix}-guess-note`} color="secondary">
          {GUESS_NOTE}
        </Text>
        <RadioList
          label="이 글로 저작권 등록을 신청하면 어떻게 될 것 같나요?"
          value={guess ?? ""}
          onChange={(v) => isGuess(v) && onGuess(v)}
          aria-describedby={`${prefix}-guess-note`}
          isRequired
        >
          {GUESS_OPTIONS.map((o) => (
            <RadioListItem key={o.value} value={o.value} label={o.label} />
          ))}
        </RadioList>
      </VStack>
      <RadioList
        label="이 글은 내 글이다"
        description="1 전혀 아니다 – 5 매우 그렇다"
        value={ownership === null ? "" : String(ownership)}
        onChange={(v) => onOwnership(Number(v))}
        orientation="horizontal"
        isRequired
      >
        {[1, 2, 3, 4, 5].map((n) => (
          <RadioListItem key={n} value={String(n)} label={String(n)} />
        ))}
      </RadioList>
    </>
  );
}

export function PreSurvey({ sessionId, onDone, onBack }: { sessionId: string; onDone: () => void; onBack?: () => Promise<void> | void }) {
  const [pct, setPct] = useState<number | null>(null);
  const [reason, setReason] = useState("");
  const [guess, setGuess] = useState<RegistrationGuess | null>(null);
  const [ownership, setOwnership] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const missing = [
    pct === null && "기여도",
    !reason.trim() && "이유",
    guess === null && "저작권 등록 예상",
    ownership === null && "내 글이라고 느끼는 정도",
  ].filter(Boolean) as string[];

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (missing.length || pct === null || guess === null || ownership === null || busy) return;
    setBusy(true);
    setError(null);
    try {
      await survey.submitPre(sessionId, { selfPct: pct, reason: reason.trim(), registrationGuess: guess, ownership });
      onDone();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <SurveyPage
      eyebrow="자기평가"
      title="이 글에서 내 기여도는 몇 %라고 생각하나요?"
      lead="결과를 보기 전에 느낌대로 골라 주세요. 정답은 없어요."
      back={onBack && { label: "글 다시 고치기", onBack }}
    >
      <form onSubmit={submit} noValidate>
        <VStack gap={8}>
          <SurveySection title="내 기여도" done={pct !== null && !!reason.trim()}>
            {/* SDK slider: starts with no value (no anchor), keep it as is. */}
            <PercentField label="내 기여도" value={pct} onChange={setPct} />
            <TextArea label="왜 그렇게 생각했나요?" value={reason} onChange={(v) => setReason(v)} rows={4} maxLength={1000} isRequired />
          </SurveySection>
          <SurveySection title="저작권 등록" done={guess !== null && ownership !== null}>
            <CopyrightItems prefix="pre" guess={guess} onGuess={setGuess} ownership={ownership} onOwnership={setOwnership} />
          </SurveySection>
          <Footer busy={busy} label="결과 보기" missing={missing} missingId="pre-missing" error={error} />
        </VStack>
      </form>
    </SurveyPage>
  );
}

type PostDraft = {
  changed: boolean | null;
  pct: number | null;
  reason: string;
  liked: string;
  disliked: string;
  guess: RegistrationGuess | null;
  ownership: number | null;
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

export function PostSurvey({ sessionId, onDone, onBack }: { sessionId: string; onDone: () => void; onBack?: () => Promise<void> | void }) {
  const draftKey = `cowrite:post_draft:${sessionId}`;
  // Read once, before the first render, so saving below never overwrites it with empty answers.
  const [draft] = useState(() => readPostDraft(draftKey));
  const [changed, setChanged] = useState<boolean | null>(draft.changed ?? null);
  const [pct, setPct] = useState<number | null>(draft.pct ?? null);
  const [reason, setReason] = useState(draft.reason ?? "");
  const [liked, setLiked] = useState(draft.liked ?? "");
  const [disliked, setDisliked] = useState(draft.disliked ?? "");
  const [guess, setGuess] = useState<RegistrationGuess | null>(isGuess(draft.guess) ? draft.guess : null);
  const [ownership, setOwnership] = useState<number | null>(draft.ownership ?? null);
  const [soloDifference, setSoloDifference] = useState<number | null>(draft.soloDifference ?? null);
  const [quadrant, setQuadrant] = useState<OwnershipCell | null>(
    (OWNERSHIP_CELLS as readonly unknown[]).includes(draft.quadrant) ? (draft.quadrant as OwnershipCell) : null,
  );
  /** Whether the results screen showed an AI solo draft (then the comparison item is asked). */
  const [solo, setSolo] = useState<"loading" | "shown" | "none">("loading");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const askSolo = solo === "shown";
  const missing = [
    changed === null && "생각이 바뀌었는지",
    pct === null && "지금 생각하는 기여도",
    !reason.trim() && "이유",
    guess === null && "저작권 등록 예상",
    ownership === null && "내 글이라고 느끼는 정도",
    quadrant === null && "4분면에서 내 글의 위치",
    (solo === "loading" || (askSolo && soloDifference === null)) && "두 글이 다르다고 느끼는 정도",
  ].filter(Boolean) as string[];

  useEffect(() => {
    let live = true;
    api
      .listAI(sessionId)
      .then((records) => live && setSolo(soloDraftOf(records) ? "shown" : "none"))
      .catch(() => live && setSolo("none"));
    return () => {
      live = false;
    };
  }, [sessionId]);

  useEffect(() => {
    try {
      sessionStorage.setItem(draftKey, JSON.stringify({ changed, pct, reason, liked, disliked, guess, ownership, soloDifference, quadrant }));
    } catch {
      /* ignore */
    }
  }, [draftKey, changed, pct, reason, liked, disliked, guess, ownership, soloDifference, quadrant]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (missing.length || changed === null || pct === null || guess === null || ownership === null || quadrant === null || busy) return;
    setBusy(true);
    setError(null);
    try {
      await survey.submitPost(sessionId, {
        changed,
        newPct: pct,
        reason: reason.trim(),
        liked: liked.trim(),
        disliked: disliked.trim(),
        registrationGuess: guess,
        ownership,
        ...(askSolo && soloDifference !== null ? { soloDifference } : {}),
        selfQuadrant: quadrant,
      });
      try {
        sessionStorage.removeItem(draftKey);
      } catch {
        /* ignore */
      }
      onDone();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <SurveyPage eyebrow="다시 평가" title="결과를 본 뒤의 생각을 알려 주세요" back={onBack && { label: "결과 다시 보기", onBack }}>
      <form onSubmit={submit} noValidate>
        <VStack gap={8}>
          <SurveySection title="생각이 바뀌었나요" done={changed !== null && pct !== null && !!reason.trim()}>
            <RadioList
              label="처음 고른 기여도에서 생각이 바뀌었나요?"
              value={changed === null ? "" : changed ? "yes" : "no"}
              onChange={(v) => setChanged(v === "yes")}
              orientation="horizontal"
            >
              <RadioListItem value="yes" label="바뀌었어요" />
              <RadioListItem value="no" label="그대로예요" />
            </RadioList>
            <PercentField label="지금 생각하는 내 기여도" value={pct} onChange={setPct} />
            <TextArea label="그렇게 생각한 이유" value={reason} onChange={(v) => setReason(v)} rows={3} maxLength={1000} isRequired />
          </SurveySection>
          <SurveySection title="저작권 등록" done={guess !== null && ownership !== null}>
            <CopyrightItems prefix="post" guess={guess} onGuess={setGuess} ownership={ownership} onOwnership={setOwnership} />
          </SurveySection>
          <SurveySection title="4분면" done={quadrant !== null}>
            {/* POST only (not in PRE): the participant places their own text; the computed cell comes after POST. */}
            <QuadrantPicker value={quadrant} onChange={setQuadrant} />
          </SurveySection>
          {askSolo && (
            <SurveySection title="AI 글과 비교" done={soloDifference !== null}>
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
