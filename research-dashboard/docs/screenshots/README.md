# 연구자 화면 캡처

모든 PNG는 Playwright로 로컬 Chrome에서 실제로 렌더링한 1440×900 화면입니다. Fixture A는 합성 글과 응답·Judge 상태로 구성했습니다. Fixture B는 신뢰된 빈 Export입니다. 실제 참여자 자료와 Bedrock 응답은 포함하지 않습니다.

| 번호 | 화면 | Fixture |
| --- | --- | --- |
| 01 | [Research Coverage](01-research-coverage.png) | A |
| 02 | [Overview](02-overview.png) | A |
| 03 | [Authorship & Ownership](03-authorship-ownership.png) | A |
| 04 | [Disclosure Experiment](04-disclosure-rq1.png) | A |
| 05 | [Human vs LLM](05-human-llm-rq2.png) | A |
| 06 | [Writing Roles](06-writing-roles.png) | A |
| 07 | [Research Extensions](07-research-extensions.png) | A |
| 08 | [Participant Explorer](08-participant-explorer.png) | A |
| 09 | [세션·Replay 상세](09-participant-detail.png) | A |
| 10 | [Data Quality & Audit](10-data-quality.png) | A |
| 11 | [빈 Research Coverage](11-empty-research-coverage.png) | B |
| 12 | [보상 분배 빈 화면](12-empty-research-area.png) | B |
| 13 | [저자 주장 일부 분석 가능](13-partial-data-research-area.png) | A |
| 14 | [사용자 기준선 설계 요구사항](14-design-requirements-detail.png) | B |
| 15 | [팀원 공유 화면(집계 스냅샷, `/dash/`)](15-hosted-shared-snapshot.png) | A |
| 16 | [Astryx 버전 세션 상세(`/astryx/`, 1280×800)](16-astryx-local-detail.png) | A |
| 17 | [Astryx 버전 팀원 공유 화면(`/dash/astryx/`, 1280×800)](17-astryx-hosted-shared-snapshot.png) | A |

![Research Coverage의 연구 상태와 확보된 증거](01-research-coverage.png)

![완료 세션이 없어도 유지되는 Research Coverage](11-empty-research-coverage.png)

![보상 분배의 빈 그래프, 이유와 필요한 설계](12-empty-research-area.png)

```bash
cd editor
node --import tsx ../research-dashboard/test/browser.mts ../research-dashboard/docs/screenshots
```

위 명령은 데스크톱 1440×900의 캡처와 1280×800의 필터·내보내기를 검증합니다.
