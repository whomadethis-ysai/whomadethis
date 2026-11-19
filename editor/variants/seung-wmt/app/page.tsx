"use client";

import { Button } from "@astryxdesign/core/Button";
import { HStack } from "@astryxdesign/core/HStack";
import { useResearchFlow } from "@whomade/editor-sdk";
import Login from "./Login";
import Results from "./Results";
import Start from "./Start";
import { PostSurvey, PreSurvey } from "./Surveys";
import { ColumnPage, Header, Loading, PageTitle } from "./ui";
import Writer from "./Writer";

/**
 * Screen switcher. The order (login → topic → write → PRE → results → POST → done) comes from the
 * SDK's useResearchFlow; this file only decides what each screen looks like.
 */
export default function Page() {
  const f = useResearchFlow();
  const s = f.screen;

  switch (s.name) {
    case "booting":
      return <Loading label="잠시만요." />;
    case "login":
      return <Login onLogin={f.signedIn} />;
    case "topic":
      return <Start memberId={f.memberId!} onStart={f.started} onLogout={f.signOut} />;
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
      return <PreSurvey sessionId={s.sid} onDone={f.preDone} onBack={f.back ?? undefined} />;
    case "results":
      return <Results sessionId={s.sid} onReassess={f.reassess} />;
    case "post":
      return <PostSurvey sessionId={s.sid} onDone={() => void f.postDone()} onBack={f.back ?? undefined} />;
    case "done":
      return (
        <>
          <Header />
          <ColumnPage>
            <PageTitle title="모두 저장했어요. 고마워요" lead="쓴 글과 답변은 연구 기록으로 남아요." />
            <HStack>
              <Button label="새 글 쓰기" variant="primary" size="lg" onClick={f.newWriting} />
            </HStack>
          </ColumnPage>
        </>
      );
  }
}
