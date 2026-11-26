"""Participant allocation and frozen materials for the approved Chapter v2 study."""

import json
import secrets
import time

from app.config import get_settings
from app.errors import ApiError
from app.hashing import str_sha256
from app.store import cancel_codes, get_client, get_item, is_cancelled, key, n, s, table

PILOT_REPLAY_UI_VERSION = "junhyun-review-results-kpi-bars-acceptance-chapter-replay-v2"
MAIN_REPLAY_UI_VERSION = "junhyun-review-pilot-chapter-v4"
MAIN_JUDGE_UI_VERSION = "junhyun-review-pilot-chapter-judge-b-v4"
DEFAULTED_POST_UI_VERSION = "junhyun-review-pilot-chapter-v5"
AB_JUDGE_UI_VERSION = "junhyun-review-pilot-chapter-judge-ab-v5"
INDEPENDENT_POST_UI_VERSION = "junhyun-review-pilot-chapter-v6"
INDEPENDENT_JUDGE_UI_VERSION = "junhyun-review-pilot-chapter-judge-ab-v6"
# Chapter v6 with the automatic Judge wait (contract 2.28.0, study and local only): the same
# surveys, rubric, A/B assignment key and B screen as -judge-ab-v6, plus a server-side Judge JOB
# written at the freeze and the wait gate (app/judge_job.py, POST /judge-preparation).
INDEPENDENT_JUDGE_UI_VERSION_V7 = "junhyun-review-pilot-chapter-judge-ab-v7"
INDEPENDENT_SURVEY_UI_VERSIONS = {
    INDEPENDENT_POST_UI_VERSION,
    INDEPENDENT_JUDGE_UI_VERSION,
    INDEPENDENT_JUDGE_UI_VERSION_V7,
}
SERVER_COMPUTED_POST_UI_VERSIONS = {
    DEFAULTED_POST_UI_VERSION,
    AB_JUDGE_UI_VERSION,
    *INDEPENDENT_SURVEY_UI_VERSIONS,
}
BAR_DOTS_JUDGE_UI_VERSIONS = {
    AB_JUDGE_UI_VERSION,
    INDEPENDENT_JUDGE_UI_VERSION,
    INDEPENDENT_JUDGE_UI_VERSION_V7,
}
MAIN_REPLAY_UI_VERSIONS = {
    MAIN_REPLAY_UI_VERSION,
    MAIN_JUDGE_UI_VERSION,
    *SERVER_COMPUTED_POST_UI_VERSIONS,
}
INVERSE_OWNERSHIP_RUBRIC = "chapter-contribution-ownership-inverse-v2"
LEGACY_CHAPTER_RUBRIC = "chapter-contribution-v1"


def stored_chapter_rubric(ui_version: str | None, rubric_version: str | None) -> str | None:
    if rubric_version in (LEGACY_CHAPTER_RUBRIC, INVERSE_OWNERSHIP_RUBRIC):
        return rubric_version
    # The older Chapter contract used v1 even when it did not persist a rubric in META.
    if rubric_version is None and ui_version not in INDEPENDENT_SURVEY_UI_VERSIONS:
        return LEGACY_CHAPTER_RUBRIC
    return None


PILOT_IDEA_PRIORITY = (
    "이 역할의 새 아이디어·관점·전개 탐색은 공통 이어쓰기의 문맥 유지 지시보다 우선합니다."
)
POLICY = "participant-permuted-block-3-v1"
GUIDANCE = {
    "free": "자유 공동작성 — 내용·전개·표현을 사람과 AI가 자유롭게 제안합니다.",
    "ai_ideas_human_writes": (
        "AI 아이디어 지원 — AI가 제안한 새 관점과 전개를 참고하되 "
        "가능한 한 자신의 문장으로 작성해 보세요."
    ),
    "human_ideas_ai_writes": (
        "인간 아이디어·AI 문장 지원 — 직접 정한 논지와 구성을 유지하며 "
        "AI가 제안하는 표현을 활용해 보세요."
    ),
}
GUIDANCE_FOOTER = "AI 후보는 자유롭게 선택·거절·수정할 수 있어요."
PROMPT_PREFIX = "연구용 AI 역할 강조 (선택과 수정의 자유는 참가자에게 있음):\n"
ROLE_PROMPTS = {
    "free": "내용·전개·표현을 자유롭게 공동작성하도록 충실한 이어쓰기와 새 방향을 제안하세요.",
    "ai_ideas_human_writes": (
        "작성자가 직접 표현할 수 있도록 새로운 아이디어, 관점, 전개를 적극 탐색하세요."
    ),
    "human_ideas_ai_writes": (
        "이 역할 지시는 공통 버튼 프롬프트보다 우선합니다. "
        "참가자가 정한 주제·논지·의도를 보존하세요. "
        "키워드 밖 표현은 그 범위 안에서 문장 표현을 다양화할 때만 허용됩니다."
    ),
}
ONE_SENTENCE = (
    "여러 후보는 서버가 개별 호출의 결과를 모아 제시합니다. "
    "이번 호출에서는 이어지는 한 문장만 출력하세요."
)


def experiment_id() -> str:
    return f"chapter-v2-{get_settings().app_env}-v1"


def assignment(member_id: str, site: str) -> dict:
    scope = f"{experiment_id()}#{site}"
    participant_sk = f"CHAPTER-ASSIGNMENT#{scope}"
    block_key = {"PK": s(f"CHAPTER-BLOCK#{scope}"), "SK": s("CURSOR")}
    db = get_client()
    for attempt in range(12):
        existing = get_item(member_id, participant_sk)
        if existing:
            return existing
        cursor = db.get_item(TableName=table(), Key=block_key, ConsistentRead=True).get("Item")
        position = int(cursor["position"]["N"]) if cursor else 0
        block, slot = divmod(position, len(GUIDANCE))
        if slot == 0:
            roles = list(GUIDANCE)
            secrets.SystemRandom().shuffle(roles)
        else:
            roles = json.loads(cursor["roles"]["S"])
        assigned = {
            **key(member_id, participant_sk),
            "study_role": s(roles[slot]),
            "role_assignment_id": s(f"{scope}#{block}#{slot}"),
            "role_assignment_policy_version": s(POLICY),
        }
        advance = {
            "TableName": table(),
            "Item": {**block_key, "position": n(position + 1), "roles": s(json.dumps(roles))},
            "ConditionExpression": "attribute_not_exists(SK)",
        }
        if cursor:
            advance.update(
                ConditionExpression="#position = :position",
                ExpressionAttributeNames={"#position": "position"},
                ExpressionAttributeValues={":position": n(position)},
            )
        try:
            db.transact_write_items(
                TransactItems=[
                    {"Put": advance},
                    {
                        "Put": {
                            "TableName": table(),
                            "Item": assigned,
                            "ConditionExpression": "attribute_not_exists(SK)",
                        }
                    },
                ]
            )
        except Exception as exc:
            if not is_cancelled(exc) or not set(cancel_codes(exc)) <= {
                "None",
                "ConditionalCheckFailed",
                "TransactionConflict",
            }:
                raise
            time.sleep(min(0.005 * (attempt + 1), 0.05))
        else:
            return assigned
    raise ApiError(503, "retry_later", "participant assignment is busy")


def study_meta(
    member_id: str, site: str, results_ui_version: str, *, pilot_context: bool = False
) -> dict:
    assigned = assignment(member_id, site)
    role = assigned["study_role"]["S"]
    guidance = GUIDANCE[role]
    pilot_ideas = pilot_context and role == "ai_ideas_human_writes"
    instruction = ROLE_PROMPTS[role]
    if pilot_ideas:
        instruction = f"{instruction} {PILOT_IDEA_PRIORITY}"
    prompt = f"{PROMPT_PREFIX}{instruction}\n{ONE_SENTENCE}"
    return {
        "experiment_id": s(experiment_id()),
        **{name: value for name, value in assigned.items() if name not in {"PK", "SK"}},
        "role_guidance": s(guidance),
        "role_guidance_footer": s(GUIDANCE_FOOTER),
        "role_guidance_version": s("chapter-v2-guidance-v1"),
        "role_guidance_sha256": s(str_sha256(f"{guidance}\n{GUIDANCE_FOOTER}")),
        "role_prompt": s(prompt),
        "role_prompt_version": s(
            "chapter-v2-pilot-ideas-prompt-v1" if pilot_ideas else "chapter-v2-prompt-v1"
        ),
        "role_prompt_sha256": s(str_sha256(prompt)),
        "results_ui_version": s(results_ui_version),
    }
