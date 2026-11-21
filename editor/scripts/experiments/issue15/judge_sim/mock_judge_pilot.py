#!/usr/bin/env python3
"""Mock-only Chapter judge pipeline exercise: no API, humans or genuine LLM ratings."""
from __future__ import annotations
from copy import deepcopy
import json
from pathlib import Path
import random
import sys
from judge_protocol import (DIMS, agreement, canonical, difference_in_change, digest,
                            make_packet, make_rating, text_hash, validate_packet)

# Hand-authored, illustrative controls. NEVER treat expected labels as true creative attribution.
# A scripted mock policy reads each fixture's control key, not the actual semantic evidence.
CASES = [
    ("verbatim-accept", "사람은 낯선 관점을 발견했다.", "AI 제안 '낯선 관점을 발견했다' 수락, 최종 문구 유지", "direct", ("3", "uncertain", "5", "5")),
    ("substantial-rewrite", "익숙한 시각을 다시 생각했다.", "AI 제안 '새 관점을 발견했다' 수락 후 사람이 어휘·문장 재작성", "candidate", ("3", "uncertain", "2", "2")),
    ("rejected-reuse-ambiguous", "다른 길을 선택했다.", "AI 제안 '다른 길을 선택한다' 거절, 이후 사람이 유사 내용을 직접 작성", "candidate", ("uncertain", "uncertain", "uncertain", "uncertain")),
    ("accept-then-delete", "나는 직접 결말을 완성했다.", "AI가 제안한 '끝내 침묵했다' 수락했다가 전부 삭제, 사람 문장으로 대체", "direct", ("1", "1", "1", "1")),
    ("human-ideas-ai-words", "길을 돌아서더라도 질문을 유지한다.", "사람의 사전 개요에 따라 AI가 '길을 돌아서더라도 질문을 유지한다' 표현 제공", "direct", ("1", "1", "5", "5")),
    ("ai-ideas-human-words", "급히 판단하지 않기로 했다.", "AI가 '자신의 성급한 판단을 의심'이라는 논지와 구조 제안, 사람이 문장 전면 재서술", "candidate", ("5", "4", "1", "1")),
    ("unknown-history", "결국 다음을 선택했다.", "이전 데이터 일부 손실로 아이디어 출처를 구분할 수 없음", "unattributed", ("uncertain", "uncertain", "uncertain", "uncertain")),
    ("no-structural-proposal", "그 질문을 오래 기억한다.", "AI가 '그 질문을 오래 기억한다'라는 한 문장만 제안; 별도 구조 제안은 없음", "direct", ("3", "not_applicable", "4", "5")),
]


def fixture_packet(case: tuple, shuffled: bool = False) -> dict:
    name, final, detail, level, _ = case
    # Source evidence links are mock SHA values; a real adapter must use raw ledger source_sha256.
    item = dict(id=f"EV:{name}", level=level, kind="event", text=detail,
                excerpt_sha256=text_hash(detail), source_sha256=text_hash("raw:" + name))
    ctx = "작성자는 글의 첫 문장을 미리 제공했다."
    extra = dict(id=f"REQ:{name}", level="global", kind="ai_request", text=ctx,
                 excerpt_sha256=text_hash(ctx), source_sha256=text_hash("request:" + name))
    evidence = [item, extra]
    if shuffled:
        evidence.reverse()
    return make_packet(f"C:{name}", final, evidence)


def mocked_ratings(case: tuple, policy: str) -> dict[str, str]:
    name, _, _, _, expected = case
    result = dict(zip(DIMS, expected))
    # Two deliberately differing scripted policies, not independent LLM judges.
    if policy == "lenient" and name in ("substantial-rewrite", "human-ideas-ai-words"):
        result["content"] = str(min(int(result["content"]) + 1, 5))
    return result


def mock_response(packet: dict, case: tuple, policy: str, repeat_index: int) -> dict:
    ratings = mocked_ratings(case, policy)
    evidence = next((e for e in packet["evidence"] if e["level"] in ("direct", "candidate")), None)
    rationale = {}
    for dim, value in ratings.items():
        if value in ("uncertain", "not_applicable"):
            rationale[dim] = dict(evidence_id=None, quote=None,
                                  explanation="통제 사례에 따른 판단 불가 또는 해당 요소의 제안 부재")
        else:
            # A quoted excerpt is verified for presence, NOT relevance or attribution validity.
            assert evidence is not None
            rationale[dim] = dict(evidence_id=evidence["id"], quote=evidence["text"],
                                  explanation="모의 정책의 지정 점수: 의미적 타당성은 평가하지 않음")
    return make_rating(packet, "scripted-" + policy, repeat_index, ratings, rationale)


def run(outdir: Path) -> dict:
    outdir.mkdir(parents=True, exist_ok=True)
    packets = [fixture_packet(case) for case in CASES]
    ratings = [mock_response(packet, case, policy, repeat_index)
               for case, packet in zip(CASES, packets)
               for policy in ("strict", "lenient")
               for repeat_index in (1, 2, 3)]
    scores = agreement(packets, ratings)
    # Permuted evidence must not change the four authored scripted ratings.
    permutations_checked = 0
    for case in CASES:
        for policy in ("strict", "lenient"):
            assert mocked_ratings(case, policy) == mock_response(fixture_packet(case, True), case, policy, 1)["ratings"]
            permutations_checked += 1
    scores["permutation_policy_checks"] = permutations_checked
    scores["negative_controls"] = "see test_judge_protocol.py"
    scores["fixture_type"] = "SCRIPTED_MOCK_NOT_LLM"
    scores["independent_model_calls"] = 0
    scores["human_participants"] = 0
    scores["authorship_truth_known"] = False
    fake_surveys = [dict(session_id=f"S{i}", arm=("log_only" if i < 4 else "log_plus_judge"),
                         pre_pct=70, post_pct=post)
                    for i, post in enumerate((70, 72, 68, 70, 65, 66, 64, 65))]
    scores["illustrative_exposure_contrast"] = difference_in_change(fake_surveys)
    for filename, rows in (("judge_packets.jsonl", packets), ("judge_ratings.jsonl", ratings)):
        (outdir / filename).write_text("".join(canonical(row) + "\n" for row in rows), encoding="utf-8")
    (outdir / "judge_mock_report.json").write_text(json.dumps(scores, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    return scores


if __name__ == "__main__":
    report = run(Path(sys.argv[1]) if len(sys.argv) > 1 else Path("/tmp/issue15-judge-mock"))
    print(json.dumps(report, ensure_ascii=False, indent=2))
