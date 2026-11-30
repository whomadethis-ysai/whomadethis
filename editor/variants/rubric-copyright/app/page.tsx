"use client";

import { Button } from "@astryxdesign/core/Button";
import { VStack } from "@astryxdesign/core/VStack";
import { studyOnboardingPath, useResearchFlow } from "@whomade/editor-sdk";
import Login from "./Login";
import { QuadrantResult } from "./Quadrant";
import Results from "./Results";
import { PostSurvey, PreSurvey } from "./Surveys";
import Topic from "./Topic";
import { CardPage, Header, Loading, PageTitle, StepProgress, useScrollToTop } from "./ui";
import Writer from "./Writer";

export default function Page() {
  const f = useResearchFlow();
  const s = f.screen;
  useScrollToTop(s.name);

  switch (s.name) {
    case "booting":
      return <Loading label="잠시만요." />;
    case "login":
      return <Login onLogin={f.signedIn} />;
    case "topic":
      return <Topic memberId={f.memberId!} onStart={f.started} onLogout={f.signOut} />;
    case "write":
      return (
        <Writer
          key={s.sid}
          sessionId={s.sid}
          memberId={f.memberId!}
          onSubmitted={f.submitted}
          onClosed={f.closedTo}
          onLogout={f.signOut}
        />
      );
    case "pre":
      return <PreSurvey key={s.sid} memberId={f.memberId} sessionId={s.sid} onDone={f.preDone} onBack={f.back ?? undefined} />;
    case "results":
      return <Results memberId={f.memberId} sessionId={s.sid} onReassess={f.reassess} />;
    case "post":
      return <PostSurvey key={s.sid} memberId={f.memberId} sessionId={s.sid} onDone={() => void f.postDone()} onBack={f.back ?? undefined} />;
    case "done":
      return (
        <>
          <Header memberId={f.memberId} />
          <CardPage>
            <VStack gap={5} align="start">
              <StepProgress step="done" />
              <PageTitle title="모두 저장했어요. 고마워요" lead="쓴 글과 답변은 연구 기록으로 남아요." />
              {/* After POST only: the cell picked in POST next to the computed one (loaded from the server). */}
              <QuadrantResult sessionId={s.sid} />
              <Button label="새 글 쓰기" variant="primary" onClick={f.newWriting} />
              {/* The study lets a participant write with either method, one at a time (contract 2.31.0). */}
              {studyOnboardingPath() && <Button label="다른 방식으로 쓰기" variant="secondary"
                onClick={() => window.location.assign(studyOnboardingPath()!)} />}
            </VStack>
          </CardPage>
        </>
      );
  }
}
