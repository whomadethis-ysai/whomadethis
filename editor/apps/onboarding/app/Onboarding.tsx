"use client";

import { Banner } from "@astryxdesign/core/Banner";
import { Button } from "@astryxdesign/core/Button";
import { CheckboxInput } from "@astryxdesign/core/CheckboxInput";
import { Collapsible } from "@astryxdesign/core/Collapsible";
import { RadioList, RadioListItem } from "@astryxdesign/core/RadioList";
import { Card } from "@astryxdesign/core/Card";
import { Heading } from "@astryxdesign/core/Heading";
import { VisuallyHidden } from "@astryxdesign/core/VisuallyHidden";
import { TextInput } from "@astryxdesign/core/TextInput";
import {
  ApiError, ONBOARDING_VARIANTS, api, isApprovedConsentHash, login, logout, parseStudyConsent, restoreLogin, sha256Text, studyOnboardingPath,
  type OnboardingRequest, type OnboardingVariant, type ParticipantConsentState,
} from "@whomade/editor-sdk";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { Header, Loading, PageTitle } from "./ui";
import { methods, mockConsent, writingOrder } from "./content";
import styles from "./onboarding.module.css";

const VERSION = process.env.NEXT_PUBLIC_STUDY_CONSENT_VERSION ?? "";
// Only the browser test intercepts this same-origin path. It has no server route.
const USE_MOCK_TEXT = process.env.NODE_ENV === "development"
  && process.env.NEXT_PUBLIC_API_BASE === "/__onboarding_test__/api/v1"
  && process.env.NEXT_PUBLIC_ONBOARDING_MOCK_CONSENT === "1";
type Stage = "login" | "checking" | "consent" | "choice" | "tutorial" | "declined" | "unapproved" | "error";
type Display = { display_order: OnboardingVariant[]; shown_at: string };

function validOrder(order: unknown): order is OnboardingVariant[] {
  return Array.isArray(order) && order.length === 2 && ONBOARDING_VARIANTS.every((variant) => order.includes(variant));
}

function displayKey(member: string) {
  return `cowrite:onboarding-display:${VERSION}:${member}`;
}

function readDisplay(member: string): Display {
  try {
    const saved = JSON.parse(sessionStorage.getItem(displayKey(member)) ?? "null") as Partial<Display> | null;
    if (saved && validOrder(saved.display_order) && saved.shown_at && !Number.isNaN(Date.parse(saved.shown_at))) {
      return { display_order: saved.display_order, shown_at: saved.shown_at };
    }
  } catch { /* Storage may be disabled; the current page still works. */ }

  const display = { display_order: writingOrder(ONBOARDING_VARIANTS), shown_at: new Date().toISOString() };
  try { sessionStorage.setItem(displayKey(member), JSON.stringify(display)); } catch { /* Optional restoration only. */ }
  return display;
}

function Example({ example }: { example: { label: string; lines: string[] } }) {
  return <div role="img" aria-label={example.label} className={styles.example}>
    <div aria-hidden="true">{example.lines.map((line) => <span key={line}>{line}</span>)}</div>
  </div>;
}

function ConsentCopy({ text }: { text: string }) {
  return text.split("\n\n").map((block, index) => {
    const [first, ...rest] = block.split("\n");
    return first?.startsWith("## ")
      ? <section key={index}><Heading level={2}>{first.slice(3)}</Heading><p>{rest.join("\n")}</p></section>
      : <p key={index}>{block}</p>;
  });
}

export default function Onboarding({ officialText }: { officialText: string }) {
  const text = USE_MOCK_TEXT ? mockConsent : officialText;
  const sections = parseStudyConsent(text);
  const [stage, setStage] = useState<Stage>("checking");
  const [member, setMember] = useState<string | null>(null);
  const [token, setToken] = useState("");
  const [hash, setHash] = useState("");
  const [checked, setChecked] = useState(false);
  const [missing, setMissing] = useState(false);
  const [error, setError] = useState("");
  // The first choice already stored for this consent version (contract 2.31.0: later writings may
  // use either method, so a returning participant picks again without a new record).
  const [recorded, setRecorded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [display, setDisplay] = useState<Display | null>(null);
  const [variant, setVariant] = useState<OnboardingVariant | null>(null);
  const [index, setIndex] = useState(0);
  const identity = useRef(0);
  const pending = useRef<OnboardingRequest | null>(null);
  const locked = useRef(false);
  const started = useRef(false);
  const tokenField = useRef<HTMLInputElement>(null);
  const checkbox = useRef<HTMLInputElement>(null);
  const main = useRef<HTMLElement>(null);
  const card = useRef<HTMLHeadingElement>(null);
  const previousCard = useRef(0);

  function restore(state: ParticipantConsentState, digest: string, attempted?: OnboardingVariant) {
    if (!state.consent) { setStage("consent"); return; }
    if (state.consent.consent_version !== VERSION || state.consent.consent_text_sha256 !== digest) {
      setStage("unapproved");
      return;
    }
    if (!state.onboarding) { setStage("choice"); return; }
    restoreChoice(state.onboarding, attempted);
  }

  /**
   * A stored first choice: with a method just picked (`attempted`) go on to its tutorial, else
   * offer both methods again in the stored order. Either method may start the next writing.
   */
  function restoreChoice(record: NonNullable<ParticipantConsentState["onboarding"]>, attempted?: OnboardingVariant) {
    const chosen = ONBOARDING_VARIANTS.find((item) => item === record.chosen_variant);
    if (record.consent_version !== VERSION || !chosen || !validOrder(record.display_order)) {
      setError("저장된 글쓰기 방식을 확인하지 못했어요. 연구 담당자에게 문의해 주세요.");
      setStage("error");
      return;
    }
    setRecorded(true);
    setDisplay({ display_order: record.display_order, shown_at: record.shown_at ?? new Date().toISOString() });
    if (attempted) { showTutorial(attempted); return; }
    setVariant(null);
    setStage("choice");
  }

  function showTutorial(method: OnboardingVariant) {
    if ((window.history.state as { cowriteTutorial?: string } | null)?.cowriteTutorial !== method) {
      window.history.pushState({ ...window.history.state, cowriteTutorial: method }, "", window.location.href);
    }
    setVariant(method);
    setIndex(0);
    previousCard.current = 0;
    setStage("tutorial");
  }

  async function check() {
    const account = identity.current;
    setStage("checking");
    setError("");
    try {
      const digest = sha256Text(text);
      if (!sections || (!USE_MOCK_TEXT && !isApprovedConsentHash(VERSION, digest))) {
        setStage("unapproved");
        return;
      }
      setHash(digest);
      const stored = await api.getParticipantConsent(VERSION);
      if (identity.current === account) restore(stored, digest);
    } catch (err) {
      if (identity.current !== account) return;
      if (err instanceof ApiError && err.status === 401) { reset(); return; }
      setError("참여 기록을 불러오지 못했어요. 잠시 후 다시 시도해 주세요.");
      setStage("error");
    }
  }

  useEffect(() => {
    let active = true;
    void restoreLogin().then((id) => {
      if (!active) return;
      if (!id) { setStage("login"); return; }
      setMember(id);
      void check();
    });
    return () => { active = false; };
    // Initial authentication and current immutable consent text only.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function reset() {
    identity.current++;
    if (member) {
      try { sessionStorage.removeItem(displayKey(member)); } catch { /* Optional storage. */ }
    }
    logout();
    setMember(null);
    setToken("");
    setHash("");
    setError("");
    setRecorded(false);
    setChecked(false);
    setMissing(false);
    setDisplay(null);
    setVariant(null);
    setIndex(0);
    setBusy(false);
    started.current = false;
    locked.current = false;
    pending.current = null;
    previousCard.current = 0;
    setStage("login");
  }

  // The tutorial is its own browser history entry, so Back returns to the method choice instead of
  // leaving the onboarding (rehearsal 2026-11-30: Back from "이렇게 사용해요" opened the last editor).
  // Next's own history state is kept (spread), so its router sees the same page.
  const stageRef = useRef<Stage>("checking");
  stageRef.current = stage;
  useEffect(() => {
    function popped() {
      const state = window.history.state as { cowriteTutorial?: string } | null;
      if (stageRef.current === "tutorial" && !state?.cowriteTutorial) setStage("choice");
    }
    window.addEventListener("popstate", popped);
    return () => window.removeEventListener("popstate", popped);
  }, []);

  useEffect(() => {
    function pageShown(event: PageTransitionEvent) {
      if (event.persisted) started.current = false;
    }
    window.addEventListener("pageshow", pageShown);
    return () => window.removeEventListener("pageshow", pageShown);
  }, []);

  useEffect(() => {
    if (stage === "choice" && member && !display) {
      // Only run after consent is stored, when the choice screen is ready to show the cards.
      setDisplay(readDisplay(member));
    }
    if (stage !== "checking" && (stage !== "choice" || display)) {
      // Each step starts at the top; focus moves for screen readers without scrolling or a ring.
      window.scrollTo(0, 0);
      main.current?.focus({ preventScroll: true });
    }
  }, [stage, member, display]);

  useEffect(() => {
    if (stage === "tutorial" && previousCard.current !== index) {
      previousCard.current = index;
      card.current?.focus({ preventScroll: true });
    }
  }, [stage, index]);

  async function save(operation: (current: () => boolean) => Promise<void>, failure: string) {
    if (locked.current) return;
    const account = identity.current;
    const current = () => identity.current === account;
    locked.current = true;
    setBusy(true);
    setError("");
    try {
      await operation(current);
    } catch (err) {
      if (!current()) return;
      if (err instanceof ApiError && err.status === 401) { reset(); return; }
      if (err instanceof ApiError && err.status === 400 &&
        (err.details.rule === "consent_not_approved" || err.details.rule === "consent_text_mismatch")) {
        setStage("unapproved");
      } else {
        setError(failure);
      }
    } finally {
      if (current()) {
        locked.current = false;
        setBusy(false);
      }
    }
  }

  async function signIn(event: FormEvent) {
    event.preventDefault();
    const code = tokenField.current?.value.trim();
    if (!code) {
      setError("참여 코드를 입력해 주세요.");
      tokenField.current?.focus();
      return;
    }
    await save(async () => {
      const id = await login(code).catch((err: unknown) => {
        if (err instanceof ApiError && err.status === 401) {
          setError("참여 코드를 확인해 주세요.");
          return null;
        }
        throw err;
      });
      setToken("");
      if (id) { setMember(id.memberId); await check(); }
    }, "서버에 연결하지 못했어요. 잠시 후 다시 시도해 주세요.");
  }

  async function agree(event: FormEvent) {
    event.preventDefault();
    if (!checked) {
      setMissing(true);
      checkbox.current?.focus();
      return;
    }
    if (!hash || !member) return;
    await save(async (current) => {
      try {
        const record = await api.putParticipantConsent({ consent_version: VERSION, consent_text_sha256: hash, agreed: true });
        if (current()) restore({ consent: record, onboarding: null }, hash);
      } catch (err) {
        if (!current()) return;
        if (!(err instanceof ApiError) || err.status !== 409) throw err;
        const server = await api.getParticipantConsent(VERSION);
        if (!current()) return;
        if (!server.consent) throw err;
        restore(server, hash);
      }
    }, "동의를 저장하지 못했어요. 잠시 후 다시 시도해 주세요.");
  }

  async function choose(event: FormEvent) {
    event.preventDefault();
    if (!variant || !display || !member || locked.current) return;
    // The first choice is stored once; a later writing only picks its method.
    if (recorded) { showTutorial(variant); return; }
    const picked = variant;
    const request = pending.current ?? { consent_version: VERSION, ...display, chosen_variant: variant, chosen_at: new Date().toISOString() };
    pending.current = request;
    await save(async (current) => {
      try {
        const stored = await api.putParticipantOnboarding(request);
        if (current()) restoreChoice(stored, picked);
      } catch (err) {
        if (!current()) return;
        if (!(err instanceof ApiError) || err.status !== 409) throw err;
        const server = await api.getParticipantConsent(VERSION);
        if (!current()) return;
        if (!server.onboarding) throw err;
        restore(server, hash, picked);
      }
    }, "방식을 저장하지 못했어요. 잠시 후 다시 시도해 주세요.");
  }

  const activeMethod = variant && methods[variant];
  const count = activeMethod ? activeMethod.cards.length : 0;
  const destination = variant ? studyOnboardingPath(variant) : null;
  const header = <Header navClassName={styles.header} accountClassName={styles.account} memberId={member} onLogout={member ? reset : undefined} />;
  const issue = error && <div role="alert"><Banner status="error" title={error} /></div>;

  if (stage === "checking") return <>{header}<Loading label="참여 기록을 확인하고 있어요." /></>;

  return <>
    {header}
    <main ref={main} tabIndex={-1} className={styles.main}>
      {stage === "login" && <Card className={styles.narrow} padding={6}>
        <form className={styles.stack} onSubmit={signIn}>
          <PageTitle title="AI와 함께 글을 써 볼까요?" lead="짧은 이야기를 쓰고 글쓰기 경험에 관한 질문에 답하는 연구입니다." />
          <TextInput ref={tokenField} label="참여 코드" description="연구 담당자에게 받은 코드를 입력해 주세요." type="password"
            autoComplete="off" value={token} onChange={setToken} />
          {issue}
          <Button type="submit" variant="primary" label="들어가기" isLoading={busy} isDisabled={busy} />
        </form>
      </Card>}
      {stage === "unapproved" && <Card className={styles.narrow} padding={6}>
        <PageTitle title="아직 연구에 참여할 수 없어요" lead="승인된 연구 동의문을 확인할 수 없어요. 연구 담당자에게 문의해 주세요." />
      </Card>}
      {stage === "error" && <Card className={styles.narrow} padding={6}>
        <div className={styles.stack}>{issue}<Button variant="primary" label="다시 시도" onClick={() => void check()} /></div>
      </Card>}
      {stage === "declined" && <Card className={styles.narrow} padding={6}>
        <PageTitle title="참여하지 않으셔도 괜찮아요." lead="이 창을 닫으면 됩니다." />
      </Card>}
      {stage === "consent" && sections && <Card padding={6}>
        <form onSubmit={agree} className={styles.stack}>
          <PageTitle title="연구 참여 안내" />
          <div className={styles.consentCopy}><ConsentCopy text={sections.summary} /></div>
          <Collapsible className={styles.details} trigger={sections.detailsTitle} defaultIsOpen={false}>
            <div className={styles.consentCopy}><ConsentCopy text={sections.details} /></div>
          </Collapsible>
          <CheckboxInput ref={checkbox} label={sections.label} value={checked} isDisabled={busy}
            status={missing ? { type: "error" } : undefined} aria-describedby={missing ? "consent-missing" : undefined}
            onChange={(selected) => { setChecked(selected); setMissing(false); }} />
          {missing && <p id="consent-missing" className={styles.error} role="alert">
            다음으로 가려면 동의 항목을 체크하거나 ‘참여하지 않기’를 선택해 주세요.
          </p>}
          {issue}
          <div className={styles.actions}>
            <Button label="참여하지 않기" variant="ghost" isDisabled={busy} onClick={() => setStage("declined")} />
            <Button label="동의하고 계속" type="submit" variant="primary" isLoading={busy} isDisabled={busy} />
          </div>
        </form>
      </Card>}
      {stage === "choice" && display && <form className={styles.stack} onSubmit={choose}>
        <PageTitle title="글쓰기 방식을 선택해 주세요"
          lead={recorded ? "같은 참여 코드로 두 방식 모두, 여러 편 쓸 수 있어요. 쓰던 글이 있으면 사후 평가까지 마친 뒤 새 글을 시작할 수 있어요." : undefined} />
        <RadioList label="글쓰기 방식" isLabelHidden controlClassName={styles.choices} width="100%"
          value={variant ?? ""} isDisabled={busy} onChange={(selected) => {
            const method = ONBOARDING_VARIANTS.find((item) => item === selected);
            if (method) { setVariant(method); pending.current = null; }
          }}>
          {display.display_order.map((item) => {
            const method = methods[item];
            return <RadioListItem key={item} data-testid="writing-choice" className={styles.choice} align="first-line"
              value={item} label={<strong>{method.name}</strong>}
              description={<div className={styles.choiceDescription}>
                <span>{method.description}</span><span>분량 {method.range}</span>
                {method.note && <span>{method.note}</span>}
                <Example example={method.example} />
              </div>} />;
          })}
        </RadioList>
        {issue}
        <div className={styles.actions}><Button label="다음" type="submit" variant="primary" isLoading={busy} isDisabled={busy || !variant} /></div>
      </form>}
      {stage === "tutorial" && activeMethod && <div className={styles.stack}>
        <PageTitle title="이렇게 사용해요" lead={activeMethod.name} />
        <div className={styles.guideDeck}>
          {activeMethod.cards.map((instruction, position) => (
            <Card key={instruction.title} padding={6} className={styles.guide} aria-hidden={position !== index || undefined}>
              <h2 tabIndex={-1} ref={position === index ? card : undefined}>{instruction.title}</h2>
              <Example example={instruction.example} />
              <p>{instruction.description}</p>
            </Card>
          ))}
        </div>
        <VisuallyHidden><span role="status">안내 {index + 1} / {count}</span></VisuallyHidden>
        {index === count - 1 && !destination && <p role="status">이 글쓰기 방식은 현재 미리보기에서 열 수 없어요.</p>}
        <div className={styles.guideNav}>
          <Button label="이전" size="sm" variant="secondary" isDisabled={index === 0} onClick={() => setIndex(index - 1)} />
          <div className={styles.dots} aria-hidden="true">{activeMethod.cards.map((item, dot) =>
            <span key={item.title} className={dot === index ? styles.current : undefined} />)}</div>
          <Button label={index === count - 1 ? "시작" : "다음"} size="sm" variant="primary" isDisabled={index === count - 1 && !destination} onClick={() => {
            if (index < count - 1) { setIndex(index + 1); return; }
            if (!destination || started.current) return;
            started.current = true;
            window.location.assign(destination);
          }} />
        </div>
      </div>}
    </main>
  </>;
}
