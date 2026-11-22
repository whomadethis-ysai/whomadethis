"use client";

import { Badge, type BadgeVariant } from "@astryxdesign/core/Badge";
import { Banner } from "@astryxdesign/core/Banner";
import { Button } from "@astryxdesign/core/Button";
import { Card } from "@astryxdesign/core/Card";
import { Heading } from "@astryxdesign/core/Heading";
import { Spinner } from "@astryxdesign/core/Spinner";
import { Table, TableBody, TableCell, TableHeader, TableHeaderCell, TableRow } from "@astryxdesign/core/Table";
import { Text } from "@astryxdesign/core/Text";
import { VStack } from "@astryxdesign/core/VStack";
import {
  COPYRIGHT_CATEGORY_LABELS_KO,
  COPYRIGHT_DISCLAIMER_KO,
  COPYRIGHT_GUIDE,
  COPYRIGHT_GUIDE_PAGES_CHECKED,
  COPYRIGHT_GUIDE_SOURCE_KO,
  api,
  copyrightAnalysis,
  editorSchema,
  replay,
  type CopyrightAnalysis,
  type CopyrightCategory,
} from "@whomade/editor-sdk";
import { useCallback, useEffect, useState } from "react";

/*
 * Copyright-guide comparison on the results screen (after PRE). The numbers come from the SDK
 * (copyrightAnalysis over the final document, every event and the AI requests); this file only
 * shows them. Provisional research calculation; coders give the final K1–K7 codes.
 */

/** Fixed disclaimer (research design): one SDK constant, also in the coder sheet README. */
const DISCLAIMER = COPYRIGHT_DISCLAIMER_KO;
/** Guide pages are shown only after the lead checked them against the PDF (SDK flag). */
const SHOW_PAGES = COPYRIGHT_GUIDE_PAGES_CHECKED !== null;

const CATEGORY_BADGE: Record<CopyrightCategory, BadgeVariant> = {
  human: "green",
  ai_verbatim: "blue",
  ai_edited: "purple",
  human_polished: "orange",
};

/** What each guide code means for protection, in plain words. */
const PROTECTION_KO: Record<string, string> = {
  no: "보호 안 됨",
  separate: "따로 판단",
  "edited part": "고친 부분만",
  compilation: "선택·배열이 창작이면",
  yes: "보호",
  "human part": "사람이 쓴 부분만",
};

const pct = (r: number) => `${Math.round(r * 100)}%`;

function k4Text(a: CopyrightAnalysis): string {
  const k = a.k4;
  if (k.offered === 0) return "AI가 준 문장 카드가 없어서, 골라서 배열한 흔적은 볼 수 없어요.";
  const parts = [
    `AI가 준 문장 카드 ${k.offered}개 중 ${k.inserted}개를 본문에 넣었어요.`,
    k.inserted === 0
      ? ""
      : k.strict_subset
        ? "일부만 골랐고,"
        : "카드를 모두 넣었고,",
    k.inserted === 0 ? "" : k.order_changed ? "AI가 준 순서와 다르게 배열했어요." : "AI가 준 순서를 바꾸지 않았어요.",
  ];
  const verdict = k.k4_candidate
    ? "안내서의 '선택·배열'(K4) 조건(후보 2개 이상, 일부만 고름, 순서를 바꿈)이 모두 보여요. 그 선택과 배열이 창작인지는 연구자가 판단해요."
    : "안내서의 '선택·배열'(K4) 조건(후보 2개 이상, 일부만 고름, 순서를 바꿈)이 모두 보이지는 않아요.";
  return `${parts.filter(Boolean).join(" ")} ${verdict}`;
}

/** The SDK analysis of this session, from the server's records (also used by the done screen). */
export async function loadCopyrightAnalysis(sessionId: string): Promise<CopyrightAnalysis> {
  const [d, records] = await Promise.all([api.getDoc(sessionId, true), api.listAI(sessionId)]);
  const doc = replay(d.events, editorSchema(), d.doc, d.snapshot_seq).doc.toJSON();
  return copyrightAnalysis(doc, d.events, records);
}

export default function CopyrightReport({ sessionId }: { sessionId: string }) {
  const [a, setA] = useState<CopyrightAnalysis | null>(null);
  const [error, setError] = useState(false);

  const load = useCallback(() => {
    setError(false);
    loadCopyrightAnalysis(sessionId)
      .then(setA)
      .catch(() => setError(true));
  }, [sessionId]);

  useEffect(load, [load]);

  return (
    <Card padding={6} elevation="low">
      <VStack as="section" gap={5} aria-labelledby="copyright-heading">
        <VStack gap={2}>
          <Heading level={2} id="copyright-heading">
            저작권 등록 안내서 기준으로 본 내 글 (잠정)
          </Heading>
          <Banner status="info" title={DISCLAIMER} />
        </VStack>

        {error ? (
          <Banner
            status="error"
            title="안내서 기준 계산을 불러오지 못했어요."
            endContent={<Button label="다시 불러오기" size="sm" onClick={load} />}
          />
        ) : !a ? (
          <Spinner size="sm" label="안내서 기준으로 계산하는 중이에요." />
        ) : (
          <>
            {a.replay_error && (
              <Banner status="warning" title="기록 일부를 다시 확인하지 못했어요." description="그래서 아래 계산이 실제와 조금 다를 수 있어요." />
            )}

            <VStack gap={2}>
              <Text as="p" weight="semibold" className="mt-range">
                {a.range ? `잠정 인정 문장 비율 최소 ${pct(a.range.min_ratio)} – 최대 ${pct(a.range.max_ratio)}` : "셀 문장이 없어요."}
              </Text>
              <Text as="p" type="supporting" color="secondary">
                최소는 &apos;직접 씀&apos; 문장만 센 값이에요. 최대는 &apos;AI를 고침&apos;과 &apos;내 글을 AI가 다듬음&apos; 문장까지 센
                값이에요. 이 두 가지는 얼마나, 어떻게 고쳤는지에 따라 인정 여부가 달라서 연구자가 문장마다 판단해요.
                &apos;AI 그대로&apos; 문장은 어느 쪽에도 세지 않아요. 다만 골라서 배열한 방식은 아래 K4에서 따로 봐요.
              </Text>
            </VStack>

            <Table density="balanced" dividers="rows" aria-label="문장별 출처">
              <TableHeader>
                <TableRow>
                  <TableHeaderCell scope="col">번호</TableHeaderCell>
                  <TableHeaderCell scope="col">문장</TableHeaderCell>
                  <TableHeaderCell scope="col">출처</TableHeaderCell>
                </TableRow>
              </TableHeader>
              <TableBody>
                {a.sentences.map((s) => (
                  <TableRow key={s.index}>
                    <TableCell>{s.index + 1}</TableCell>
                    <TableCell>
                      <Text>{s.text}</Text>
                    </TableCell>
                    <TableCell>
                      <Badge variant={CATEGORY_BADGE[s.category]} label={COPYRIGHT_CATEGORY_LABELS_KO[s.category]} />
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>

            <VStack gap={2}>
              <Heading level={3}>골라서 배열하기 (K4)</Heading>
              <Text as="p">{k4Text(a)}</Text>
            </VStack>

            <VStack gap={2}>
              <Heading level={3}>AI에게 보낸 요청</Heading>
              <Text as="p">
                {`모두 ${a.prompts.total}번 (대화 요청 ${a.prompts.panel}번, 다듬기 요청 ${a.prompts.replace}번). 요청 글 자체는 따로 판단해요(K1-p).`}
              </Text>
            </VStack>

            <VStack gap={2}>
              <Heading level={3}>안내서 기준 요약</Heading>
              <Text as="p" type="supporting" color="secondary">
                {COPYRIGHT_GUIDE_SOURCE_KO}
              </Text>
              <Table density="compact" dividers="rows" aria-label="안내서 기준 요약">
                <TableHeader>
                  <TableRow>
                    <TableHeaderCell scope="col">기준</TableHeaderCell>
                    <TableHeaderCell scope="col">내용</TableHeaderCell>
                    <TableHeaderCell scope="col">보호</TableHeaderCell>
                    {SHOW_PAGES && <TableHeaderCell scope="col">쪽</TableHeaderCell>}
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {COPYRIGHT_GUIDE.map((g) => (
                    <TableRow key={g.code}>
                      <TableCell>{g.code}</TableCell>
                      <TableCell>
                        <Text type="supporting">{g.summary_ko}</Text>
                      </TableCell>
                      <TableCell>
                        <Text type="supporting">{PROTECTION_KO[g.protected] ?? g.protected}</Text>
                      </TableCell>
                      {SHOW_PAGES && (
                        <TableCell>
                          <Text type="supporting">{g.pages ?? "–"}</Text>
                        </TableCell>
                      )}
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </VStack>
          </>
        )}
      </VStack>
    </Card>
  );
}
