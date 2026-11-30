"use client";

import { Icon } from "@astryxdesign/core/Icon";
import { Button } from "@astryxdesign/core/Button";
import { VStack } from "@astryxdesign/core/VStack";
import { studyOnboardingPath, useResearchFlow, usesIndependentSurveys, usesServerComputedChange } from "@whomade/editor-sdk";
import Login from "./Login";
import Results from "./Results";
import { PostSurvey, PreSurvey, SurveyComparison } from "./Surveys";
import Topic from "./Topic";
import { CardPage, Header, PageTitle, Loading, useScrollToTop } from "./ui";
import Writer from "./Writer";

export default function Page() {
  const f = useResearchFlow(usesServerComputedChange);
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
      return <PreSurvey memberId={f.memberId} key={s.sid} sessionId={s.sid} onDone={f.preDone} onBack={f.back ?? undefined} />;
    case "results":
      return <Results memberId={f.memberId} sessionId={s.sid} onReassess={f.reassess} />;
    case "post":
      return <PostSurvey memberId={f.memberId} key={s.sid} sessionId={s.sid} onDone={() => void f.postDone()} onBack={f.back ?? undefined} />;
    case "done":
      return (
        <>
          <Header step="done" memberId={f.memberId} />
          <CardPage className="jr-done">
              <VStack gap={5} align="start">
                <PageTitle eyebrow="작성과 평가 완료" title="모두 저장했어요. 고마워요"
                  lead="쓴 글과 답변이 연구 기록에 저장됐어요. 이 창을 닫아도 돼요." />
                <p role="status" className="jr-confirmed"><Icon icon="check" /> 사후 평가 저장됨</p>
                {usesIndependentSurveys(f.resultsUiVersion) && <SurveyComparison key={s.sid} sessionId={s.sid} />}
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
