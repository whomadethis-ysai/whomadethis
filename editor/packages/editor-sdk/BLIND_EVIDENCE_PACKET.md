# 32-A: 오프라인 Blind Evidence Packet Builder

`src/offline/chapter-packet.ts`와 `tools/chapter-packet-export.ts`는 SDK 소유 영역의 독립 도구다. 참가자 앱에서 import하지 않으며 API·기록 계약·연구 프로토콜·분할 정책을 변경하지 않는다. 외부 모델 호출, Judge Runner, 점수 계산, 참가자 공개 UI는 없다.

## 입력과 검증 경계

원본 Export의 `manifest.json` **파일 바이트 SHA-256**을 신뢰할 수 있는 생산자에게서 별도로 받는다. 도구는 먼저 그 해시와 모든 포함 파일 체크섬을 검사한다. 그 후 확정 Chapter 세션마다 전체 이벤트의 연속 seq·중복·content_sha256·ProseMirror 재생·최종 문서와 frozen Chapter Manifest/Evidence 해시를 대조한다. AI 후보별 텍스트 해시, 응답 집합 해시, 수락 candidate_index/sha256 및 요청/응답 식별자를 검사한다. 처리 중 AI, 누락된 요청, 알 수 없는 증거 버전은 거절한다. 미확정 세션은 평가 단위로 만들지 않는다.

기술적 `chapter-evidence-v1/v2`를 각각 검증하며 기존 v1 기록은 수정하지 않는다. `keyword-chapter-v1/v2` 연구 조건과 기술 버전을 혼동하지 않는다. 자기평가를 읽어 연구군을 정하거나 평가 입력을 만들지 않는다. `packetSourceDigest`의 입력 해시를 공격자가 수정한 자료에서 다시 계산해 주면 진정성을 보증할 수 없다. 외부 신뢰 기준은 필수다. 해시 검증은 기록 무결성을 확인하며 실제 인지적 영향·저자성을 인증하지 않는다.

## 블라인드 변환

원본을 검증한 **뒤 별도 복사본**을 만든다. 원본 seq·이벤트·해시·prov·influence는 변경하지 않는다. 복사본에서 influence 마크와 그 전용 이벤트/undo/redo를 제거하고, 재생 결과를 원본 문서에서 influence만 제거한 결과와 매 단계 대조한다. 임의 확장 이벤트의 payload는 감사 기록에 제외 사실만 남긴다. 이벤트 payload는 ProseMirror step과 객관적 AI 결정 식별자만 허용한다. PRE/POST, self_pct, 소유감, author_claim, study_role, human_pct, 기존 Judge 및 그 파생 연결·설명을 입력으로 사용하지 않는다. 원본 Ledger의 chapter_ids/reason을 복사하지 않고 블라인드 복사본에서 구조적 연결을 다시 계산한다.

제안·미수락 후보 전체·수락/거절·후속 수정/삭제, 전후 문서 텍스트, 원본 출처 prov, 요청별 기록된 model_id(없으면 null), 최종 전체 문단과 Chapter span을 보존한다. rendered_prompt는 연구 역할 안내가 포함될 수 있어 제외한다. 참가자가 **본문이나 AI 후보 자체에 직접 쓴 자기주장 문장**은 원본 텍스트다. 이를 의미적으로 식별해 지우거나 완전한 심리적 블라인드를 보증하지 않는다. 평가 대상 텍스트는 신뢰할 수 없는 인용 자료로 취급해야 한다.

## 출력과 인용

Packet은 기존 `chapter-judge-packet-v1`의 다섯 필드(`schema`, `unit_id`, `chapter_text`, `evidence`, `packet_sha256`)만 갖는다. excerpt도 기존 여섯 필드(`id`, `level`, `kind`, `text`, `excerpt_sha256`, `source_sha256`)만 갖는다. 정규 JSON은 기존 RFC8785 유틸리티로 해시한다. 각 Chapter Packet에 전체 블라인드 이력을 담아 최종 문장만 살아남은 것처럼 오인하지 않게 한다. 이 V1 Packet은 계약 2.30.0에서도 바뀌지 않는다. 자동 실행의 B6 방법(`judge-b6-pnoexample-2x2`)이 모델에 보내는 B6 wire는 이 V1 Packet과 export에서 팀원이 동결한 Python(`server/backend/judge_worker/bottom_up/handoff/`)이 따로 만드는 파생본이다. 근거 별칭을 V1 ID로 되돌리는 영수증은 메모리에만 두고 파일로 쓰지 않으며, 모델 입력으로 보내지 않는다. 봉인·게시는 여전히 이 V1 Packet과 V1 ID로 한다. B0의 블라인드 범위(지시문, 버튼 prompt, 시각 기준 묶음)는 V1 모델 입력보다 넓지만 승인된 Bedrock 범위 안이다. 삭제·미귀속·운영 사건도 포함하되 direct/candidate/global/unattributed/operational을 구분한다. 구조적 연결은 의미적 영향의 판정이 아니다.

Packet의 source_sha256은 **블라인드 허용 필드 투영본**의 해시다. 자기표시를 포함하는 원본 이벤트/문서 해시는 평가용 Packet에 넣으면 자기표시 변경 시 달라지므로 별도 비공개 감사 기록에 둔다. 감사 기록은 인용 ID→원본 ID/해시→블라인드 source_sha256과 제외 이벤트 ID, 원본/Export/Packet 해시를 연결한다. Packet만으로 원본 검증이 끝났다고 주장하지 않는다. `verifyBlindChapterPacket`은 신뢰 기준에 맞는 원본에서 재생성하여 비교하므로 excerpt와 Packet을 함께 재해시한 위조도 거절한다. 감사 기록을 모델 입력으로 보내지 않는다.

## 실행 (editor/에서)

```bash
pnpm verify-sessions --input /tmp/export --output /tmp/replay-audit
node --import tsx packages/editor-sdk/test/verify-chapter-export.ts /tmp/export
node --import tsx packages/editor-sdk/tools/chapter-packet-export.ts \
  /tmp/export <신뢰한_manifest.json_파일_SHA256> /tmp/new-packets /tmp/new-private-audit
pnpm --filter @whomade/editor-sdk exec vitest run test/chapter-packet.test.ts
```

출력 폴더는 서로 분리된 새 폴더여야 하며 원본 Export 안에 쓸 수 없다. 성공하면 세션/Packet 개수만 출력한다. 연구 텍스트·원본 데이터·Packet을 저장소에 커밋하지 않는다. `reconcile --apply-verification`을 실행하지 않는다.
