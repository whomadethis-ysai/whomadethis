"use client";

import { Icon } from "@astryxdesign/core/Icon";
import { Button } from "@astryxdesign/core/Button";
import { Card } from "@astryxdesign/core/Card";
import { Heading } from "@astryxdesign/core/Heading";
import { Text } from "@astryxdesign/core/Text";
import { VStack } from "@astryxdesign/core/VStack";
import { useResearchFlow } from "@whomade/editor-sdk";
import Login from "./Login";
import Results from "./Results";
import { PostSurvey, PreSurvey } from "./Surveys";
import Topic from "./Topic";
import { Header } from "./ui";
import Writer from "./Writer";

export default function Page() {
  const f = useResearchFlow();
  const s = f.screen;

  switch (s.name) {
    case "booting":
      return <p className="mt-loading">잠시만요.</p>;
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
      return <PreSurvey key={s.sid} sessionId={s.sid} onDone={f.preDone} onBack={f.back ?? undefined} />;
    case "results":
      return <Results sessionId={s.sid} onReassess={f.reassess} />;
    case "post":
      return <PostSurvey key={s.sid} sessionId={s.sid} onDone={() => void f.postDone()} onBack={f.back ?? undefined} />;
    case "done":
      return (
        <>
          <Header />
          <main className="mt-page jr-done">
            <Card padding={8} elevation="low">
              <VStack gap={5} align="start">
                <Heading level={1}>모두 저장했어요. 고마워요</Heading>
                <p role="status" className="jr-confirmed"><Icon icon="check" /> 사후 평가 저장됨</p>
                <Text as="p" color="secondary">
                  쓴 글과 답변이 연구 기록에 저장됐어요. 이 창을 닫아도 돼요.
                </Text>
                <Button label="새 글 쓰기" variant="primary" onClick={f.newWriting} />
              </VStack>
            </Card>
          </main>
        </>
      );
  }
}
