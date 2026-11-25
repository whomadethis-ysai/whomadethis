import type { OnboardingVariant } from "@whomade/editor-sdk";

interface Example {
  label: string;
  lines: string[];
}

interface Instruction {
  title: string;
  description: string;
  example: Example;
}

export const methods: Record<OnboardingVariant, { name: string; description: string; range: string; note?: string; example: Example; cards: Instruction[] }> = {
  "rubric-copyright": {
    name: "대화형 글쓰기",
    description: "AI에게 원하는 내용을 요청하고, 제안받은 문장을 활용해 글을 씁니다.",
    range: "120–700자",
    example: { label: "AI에게 요청을 보내고 답에 포함된 문장을 본문에 넣는 대화 화면", lines: ["주인공이 정류장에 도착하는 장면을 제안해 줘.", "정류장에는 접힌 우산 하나가 놓여 있었다.", "본문에 넣기"] },
    cards: [
      { title: "AI에게 요청하기", description: "‘AI에게 할 말’에 원하는 내용을 입력하고 ‘보내기’를 누르세요.", example: { label: "AI 대화 입력란과 보내기 버튼", lines: ["AI에게 할 말", "정류장에 도착하는 장면을 제안해 줘.", "보내기"] } },
      { title: "문장 가져오기", description: "원하는 문장의 ‘본문에 넣기’를 누르면 현재 커서 위치에 문장이 들어갑니다.", example: { label: "AI가 제안한 문장과 본문에 넣기 버튼", lines: ["정류장에는 접힌 우산 하나가 놓여 있었다.", "본문에 넣기"] } },
      { title: "글 다듬기", description: "본문에서 고칠 부분을 선택하고 ‘어떻게 다듬을까요?’에 요청을 적어 ‘이 부분 다듬기’를 누르세요. 제안을 비교해 ‘바꾸기’ 또는 ‘그대로 두기’를 선택하세요. 진행 중인 제안을 먼저 마무리해야 제출할 수 있어요.", example: { label: "선택한 본문, 다듬기 요청 입력란과 제안을 검토하는 두 버튼", lines: ["어떻게 다듬을까요?", "이 부분 다듬기", "그대로 두기　　바꾸기"] } },
      { title: "글 완성하기", description: "120–700자 범위를 확인하고 제출한 뒤 이어지는 질문과 평가에 답해 주세요.", example: { label: "글자 수 범위와 제출 버튼", lines: ["글자 수　120–700자", "제출"] } },
    ],
  },
  "junhyun-review": {
    name: "이어쓰기형 글쓰기",
    description: "글을 쓰다가 AI에게 이어질 문장을 요청하고, 원하는 후보를 골라 글을 씁니다.",
    range: "400–700자",
    note: "세 가지 작성 조건 중 하나가 배정되며, 조건에 따라 사람과 AI가 글을 쓰는 방식이 달라집니다.",
    example: { label: "커서 뒤에 이어 쓸 후보를 골라 본문에 넣는 화면", lines: ["우산을 들어 올리자…", "AI 제안", "① 작은 쪽지가 떨어졌다.　② 손잡이에서 반짝이는 빛이 났다."] },
    cards: [
      { title: "글의 재료 준비하기", description: "주제, 키워드 1–8개, 전하고 싶은 내용을 적고 ‘이번 작성 조건’을 확인하세요. 기계평가 공개 연구 안내가 있으면 별도로 참여 여부를 선택할 수 있어요.", example: { label: "주제, 키워드, 전하고 싶은 내용 입력과 작성 조건 안내", lines: ["주제　정류장의 우산", "키워드　정류장, 쪽지", "전하고 싶은 내용", "이번 작성 조건"] } },
      { title: "AI 이어쓰기 요청하기", description: "문장을 이어 쓸 곳에 커서를 두고 ‘AI 이어쓰기’ 버튼을 누르세요. 물리 키보드에서는 Tab으로도 요청할 수 있어요. 기다리는 동안 계속 입력하면 요청이 취소됩니다.", example: { label: "본문의 커서와 AI 이어쓰기 버튼", lines: ["우산을 들어 올리자… │", "AI 이어쓰기"] } },
      { title: "제안 고르고 수정하기", description: "‘AI 제안’에서 후보를 골라 본문에 넣으세요. 사용하고 싶지 않으면 닫을 수 있고, 선택한 제안도 배정된 작성 조건에 따라 직접 고칠 수 있어요.", example: { label: "AI 제안의 두 후보와 닫기 버튼", lines: ["AI 제안　닫기", "① 작은 쪽지가 떨어졌다.", "② 손잡이에서 반짝이는 빛이 났다."] } },
      { title: "문단 나누기", description: "Enter로 문단을 나누세요. 문단은 글뭉치별 평가의 단위가 됩니다. Shift+Enter로 넣은 수동 줄바꿈은 제출을 막을 수 있어요.", example: { label: "Enter로 나누어 놓은 두 문단", lines: ["작은 쪽지가 바닥에 떨어졌다.", "쪽지를 펼치자 기차 시간이 적혀 있었다."] } },
      { title: "글 완성하기", description: "글자 수가 400–700자이고 제출 조건을 충족하는지 확인한 뒤 ‘제출하기’를 누르세요.", example: { label: "글자 수 범위와 제출하기 버튼", lines: ["글자 수　400–700자", "제출하기"] } },
      { title: "글쓰기 경험 돌아보기", description: "먼저 글쓰기 경험을 답한 뒤, 작성 과정 재생을 참고해 글뭉치별로 평가하세요. 결과를 보고 후속 평가를 제출하면 이전과 이후 답변을 비교할 수 있어요.", example: { label: "자기평가, 글뭉치별 평가와 작성 과정, 결과, 후속 평가와 비교 순서", lines: ["자기평가", "글뭉치별 평가 · 작성 과정", "결과 보기", "후속 평가 · 비교"] } },
    ],
  },
};

// Approved text is split only at the headings in its own bytes. No participant copy is supplied here.
export function consentSections(text: string) {
  const match = /^([\s\S]+?)\n\n## (자세한 연구 안내)\n([\s\S]+?)\n\n## 동의 확인\n([^\n]+)\n?$/.exec(text);
  return match ? { summary: match[1]!, detailsTitle: match[2]!, details: match[3]!, label: match[4]! } : null;
}

// Only passed to the screen in development with the intercepted browser-test API.
export const mockConsent = `합성 테스트 동의문입니다. 실제 연구 안내로 사용할 수 없습니다.

## 활동과 기록
AI와 함께 짧은 글을 쓰고 글쓰기 경험을 답합니다. 작성하고 지운 글, 편집 기록, AI 요청과 응답, 방식 선택과 설문을 기록합니다.

## 참여 코드
연구 담당자가 발급한 참여 코드로 기록됩니다. 담당자는 참여자와 참여 코드를 연결할 수 있습니다. 이름이나 연락처를 글에 넣지 말아 주세요.

## 기록의 처리와 참여 중단
글쓰기 중 AI 요청과, 기계평가에 동의한 경우 제출한 글은 AWS의 국외 클라우드에서 처리됩니다. 기록은 국내(서울)에 저장됩니다.
언제든 멈출 수 있습니다. 이미 저장된 기록은 남을 수 있습니다. 기계평가 공개에 관한 동의는 별도입니다.

## 자세한 연구 안내
이 문구와 계정은 브라우저 검증에 쓰는 합성 자료입니다. 실제 동의 기록을 저장하거나 연구 세션을 만들지 않습니다.

## 동의 확인
연구 참여 안내를 읽었으며, 연구 참여와 안내된 기록의 수집·이용에 동의합니다.
`;

export function writingOrder(variants: readonly OnboardingVariant[], random = Math.random()): OnboardingVariant[] {
  const order = [...variants];
  return random < .5 ? order.reverse() : order;
}
