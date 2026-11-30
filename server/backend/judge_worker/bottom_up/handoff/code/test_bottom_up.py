"""Offline unit tests and archive integration checks."""

from copy import deepcopy
import json
from pathlib import Path
import tempfile
import unittest

from bottom_up import (
    Archive, DIMENSIONS, InvalidEvidence, baselines, decode_steps, digest, encode, encode_steps,
    iter_plaintext, load_original, pack_raw_response, quotation_sources, request_context, run, unique_object,
    unpack_raw_response, validate_judgment,
)
from packet_replay import (
    INITIAL, apply_splice, apply_step, document_text, replay, snapshot_tokens, splice, text_between,
)

HERE = Path(__file__).parent
ARCHIVE = HERE.parent / "judge-compare-raw-20261128.tgz"


def text_node(text):
    return {"type": "text", "text": text}


def paragraph(text=""):
    return {"type": "paragraph", **({"content": [text_node(text)]} if text else {})}


def replace(start, end, nodes=(), **slice_options):
    row = {"stepType": "replace", "from": start, "to": end}
    if nodes or slice_options:
        row["slice"] = {"content": list(nodes), **slice_options}
    return row


def judgment(evidence_id=None, quote=None, dimension="content"):
    result = {
        "ratings": {key: "uncertain" for key in DIMENSIONS},
        "rationale": {key: {"evidence_id": None, "quote": None, "explanation": "Uncertain."}
                      for key in DIMENSIONS},
    }
    if evidence_id is not None:
        result["ratings"][dimension] = "1"
        result["rationale"][dimension] = {
            "evidence_id": evidence_id, "quote": quote, "explanation": "Matches evidence.",
        }
    return result


class ReplayTests(unittest.TestCase):
    def test_utf16_positions_and_reversible_codepoint_splice(self):
        tokens = apply_step(INITIAL, replace(1, 1, [text_node("가😀나")]))
        self.assertEqual(text_between(tokens, 2, 4), "😀")
        altered = apply_step(tokens, replace(2, 4, [text_node("한")]))
        self.assertEqual(document_text(altered), "가한나")
        delta = splice("가😀나", "가한나")
        self.assertEqual(delta, [1, "😀", "한"])
        self.assertEqual(apply_splice("가😀나", delta), "가한나")
        self.assertEqual(apply_splice("가한나", delta, reverse=True), "가😀나")
        with self.assertRaises(InvalidEvidence):
            apply_splice("가나다", delta)

    def test_open_slice_split_join_and_empty_blocks(self):
        original = snapshot_tokens({"type": "doc", "content": [paragraph("앞뒤")]})
        split = replace(2, 2, [paragraph(), paragraph()], openStart=1, openEnd=1)
        divided = apply_step(original, {**split, "structure": True})
        self.assertEqual(document_text(divided), "앞\n뒤")
        self.assertEqual(text_between(divided, 0, 4), "앞\n")
        self.assertEqual(apply_step(divided, {**replace(2, 4), "structure": True}), original)
        with self.assertRaises(InvalidEvidence):
            apply_step(original, {**replace(1, 2), "structure": True})
        with self.assertRaises(InvalidEvidence):
            apply_step(original, replace(2, 2, [paragraph()], openStart=2))

    def test_step_encoding_keeps_ime_intermediates_and_marks(self):
        mark = {"stepType": "addMark", "from": 1, "to": 2, "mark": {"type": "prov"}}
        changes = [replace(1, 1, [text_node("ㅎ")]), mark, mark, replace(1, 2),
                   replace(1, 1, [text_node("하")]), replace(1, 2, [text_node("한")])]
        events = [{"seq": 1, "type": "human_input", "payload": {"steps": changes}},
                  {"seq": 2, "type": "ai_reject", "payload": {}}]
        history = replay(events)
        self.assertEqual(history.step_texts, (("ㅎ", "ㅎ", "ㅎ", "", "하", "한"), ()))
        encoded = encode_steps(history.deltas[0])
        self.assertEqual(encoded, [[0, "ㅎ"], 2, 0, [0, "하"], [0, "하", "한"]])
        self.assertEqual(list(decode_steps(encoded)), history.deltas[0])
        packet = {"final_text": "한", "timeline": [
            {"first_event": 1, "edits": [encoded]}, {"first_event": 2, "edits": [[]]},
        ]}
        forward = [(1, 0, ""), *((1, i, text) for i, text in enumerate(history.step_texts[0], 1)),
                   (2, 0, "한")]
        self.assertEqual(list(iter_plaintext(packet)), forward)
        self.assertEqual(list(iter_plaintext(packet, reverse=True)), forward[::-1])
        self.assertEqual(list(decode_steps(encode_steps([[0, "한", ""]]))), [[0, "한", ""]])
        with self.assertRaises(InvalidEvidence):
            list(decode_steps([0]))
        with self.assertRaises(InvalidEvidence):
            replay([events[1]])

    def test_fail_closed_on_unknown_replay_step(self):
        with self.assertRaises(InvalidEvidence):
            apply_step(INITIAL, {"stepType": "replaceAround", "from": 0, "to": 0})

    def test_half_surrogate_intermediate_is_losslessly_encoded(self):
        tokens = apply_step(INITIAL, replace(1, 1, [text_node("\ud83d")]))
        self.assertEqual(encode(document_text(tokens)), b'"\\ud83d"')
        tokens = apply_step(tokens, replace(2, 2, [text_node("\ude00")]))
        self.assertEqual(document_text(tokens), "😀")


class RequestTests(unittest.TestCase):
    def test_continue_context_comes_from_replay_and_archived_prompt(self):
        meta = {"buttons_yaml": """
buttons:
  - id: continue
    prompt: "topic={{topic}}|{{document}}|end"
    pilot_prompt: "pilot={{topic}}|{{document}}|end"
""", "pilot_button_prompts": True}
        request = {"selection": "null", "output": "continue", "button_id": "continue",
                   "topic": "test", "rendered_prompt": "role text\npilot=test|첫째\n중|end"}
        state = snapshot_tokens({"type": "doc", "content": [paragraph("첫째"), paragraph("중간")]})
        self.assertEqual(request_context(request, meta, state),
                         {"before_cursor": "첫째\n중", "after_cursor": "간"})
        with self.assertRaises(InvalidEvidence):
            request_context({**request, "rendered_prompt": "pilot=test|다른 텍스트|end"}, meta, state)
        with self.assertRaises(InvalidEvidence):
            request_context({**request, "rendered_prompt": "pilot=test|첫째\n중|wrong"}, meta, state)
        self.assertEqual(request_context({**request, "rendered_prompt": "pilot=test||end"}, meta, state),
                         {"before_cursor": "", "after_cursor": "첫째\n중간"})

    def test_selection_text_checked_with_utf16_positions(self):
        state = snapshot_tokens({"type": "doc", "content": [paragraph("가😀나")]})
        selected = {"from": 2, "to": 4, "text": "😀"}
        req = {"selection": json.dumps(selected), "output": "replace",
               "selection_sha256": digest("😀".encode())}
        self.assertEqual(request_context(req, {}, state), {"document": "가😀나", "selection": "😀"})
        with self.assertRaises(InvalidEvidence):
            request_context({**req, "selection": json.dumps({**selected, "to": 3})}, {}, state)

    def test_all_raw_response_texts_round_trip_in_order(self):
        candidates = [" 첫 후보", "둘째 후보"]
        texts = ["첫 후보. 추가 문장", "둘째 후보", "탈락한 원응답", " 첫 후보"]
        packed = pack_raw_response(2, json.dumps(texts), candidates)
        self.assertEqual(packed, [2, "texts", [[1, "", ". 추가 문장"], 2, "탈락한 원응답", 1]])
        self.assertEqual(unpack_raw_response(packed, candidates), texts)
        with self.assertRaises(InvalidEvidence):
            unpack_raw_response([1, "texts", [3]], candidates)
        self.assertEqual(unpack_raw_response(pack_raw_response(1, "그대로", []), []), "그대로")


class CitationTests(unittest.TestCase):
    def setUp(self):
        self.packet = {
            "unit": "SYNTHETIC-C01", "evidence_levels": ["unattributed", "operational", "direct", "candidate", "global"],
            "evidence": {"E1": [2, ["C01"], True, "공개 구절"], "E2": [0, [], False, "다른 인용"],
                         "E3": [2, ["C01"], True, "위조 재료"], "D": [4, [], None, "chapters"]},
            "chapters": {"C01": "문단의 본문"},
        }
        self.private = {
            "packets": {"SYNTHETIC-C01": {
                "bottom_up_sha256": digest(encode(self.packet)),
                "evidence_ids": {"E1": "V1-E1", "E2": "V1-E2", "E3": "V1-E3", "D": "V1-D"},
                "original_evidence_levels": {"E1": "direct", "E2": "unattributed", "E3": "direct", "D": "global"},
            }},
            "original_evidence_text": {
                "V1-E1": "공개 구절 및 아직 공개되지 않은 구절",
                "V1-E2": "다른 인용", "V1-E3": "원문 인용", "V1-D": "문단의 본문",
            },
        }

    def check(self, result):
        return validate_judgment(json.dumps(result), self.packet, self.private)

    def test_literal_match_in_original_and_in_linked_visible_source(self):
        self.assertEqual(self.check(judgment("E1", "공개 구절")), [])
        self.assertEqual(self.check(judgment("D", "문단의 본문")), [])
        for evidence_id, quote in (("E1", "않은 구절"), ("E2", "다른 인용"), ("E3", "위조 재료"),
                                   ("E1", "문단의 본문"), ("E99", "공개 구절"), ("D", "문단 본문")):
            with self.subTest(evidence_id=evidence_id, quote=quote):
                self.assertEqual(self.check(judgment(evidence_id, quote)),
                                 ["content:missing_ineligible_or_fabricated_quote"])

    def test_v1_shape_fences_abstention_percentages_and_binding(self):
        raw = json.dumps(judgment())
        self.assertEqual(validate_judgment("```json\n" + raw + "\n```", self.packet, self.private), ["invalid_json"])
        self.assertEqual(validate_judgment('{"bad":NaN}', self.packet, self.private), ["invalid_json"])
        with self.assertRaises(InvalidEvidence):
            unique_object([("x", 0), ("x", 1)])
        data = judgment("D", "문단의 본문")
        data["ratings"]["content"] = "not_applicable"
        data["rationale"]["content"]["explanation"] = "10%"
        self.assertEqual(self.check(data),
                         ["content:percentage_output", "content:abstention_must_not_assert_quote"])
        data["rationale"]["content"]["explanation"] = "\ufeff"
        self.assertEqual(self.check(data), ["invalid_schema_or_rating"])
        tampered = deepcopy(self.packet)
        tampered["evidence"]["E2"][0] = 2
        with self.assertRaises(InvalidEvidence):
            validate_judgment(raw, tampered, self.private)


class ArchiveTests(unittest.TestCase):
    def test_all_archived_packets_generation_citations_verification_and_tamper(self):
        archive = Archive(ARCHIVE)
        with tempfile.TemporaryDirectory() as scratch:
            dest = Path(scratch) / "results"
            report = run(archive, dest)
            self.assertEqual(report["units"], 39)
            self.assertEqual(report["sessions"], 10)
            self.assertEqual(sum(s["checks"]["event_boundaries"] for s in report["sources"]), 1104)
            self.assertEqual(sum(s["checks"]["plaintext_steps_reverse"] for s in report["sources"]), 9553)
            self.assertEqual(sum(s["ai_requests"] for s in report["sources"]), 49)
            self.assertEqual(sum(s["candidates"] for s in report["sources"]), 233)
            self.assertEqual(sum(s["archived_anchor_missing"] for s in report["sources"]), 20)
            self.assertEqual(sum(s["archived_anchor_matches"] for s in report["sources"]), 19)
            total = report["summary"]["all"]["variants"]
            for key in ("ai_requests", "ai_accept", "ai_reject", "candidates"):
                appearances = key + "_packet_appearances"
                self.assertEqual(total["bottom_up"][appearances], total["original"][appearances])
            self.assertEqual(total["scope"]["ai_reject_packet_appearances"], 0)
            self.assertEqual(total["scope"]["total_bytes"], 3654619)
            self.assertEqual(total["bottom_up"]["ids_with_exposed_verbatim_quote_packet_appearances"],
                             total["bottom_up"]["original_citable_ids_packet_appearances"])
            self.assertEqual(report["source_provenance_audit"]["study"]
                             ["archived_replay_receipt_manifest_missing_from_archive"], 8)
            self.assertEqual(len(list((dest / "private").glob("*.json"))), 10)
            for path in sorted((dest / "packets").glob("*.json")):
                model = json.loads(path.read_bytes())
                private = json.loads((dest / "private" / (model["unit"].split("-")[0] + ".json")).read_bytes())
                original_text = private["original_evidence_text"]
                binding = private["packets"][model["unit"]]
                for evidence_id in model["evidence"]:
                    for piece in quotation_sources(model, evidence_id):
                        if piece.strip() and piece in original_text[binding["evidence_ids"][evidence_id]]:
                            self.assertEqual(validate_judgment(encode(judgment(evidence_id, piece)),
                                                               model, private), [])
                chapter = model["chapters"][model["target_chapter"]]
                self.assertEqual(validate_judgment(
                    encode(judgment("D", next(part for part in chapter.split() if part.isalnum()))), model, private
                ), [])
                for key in ("packet_sha256", "stepType", "session_id", "excerpt_sha256"):
                    self.assertNotIn(f'"{key}":'.encode(), path.read_bytes())
            self.assertEqual(run(archive, dest, verify=True), report)
            path.write_bytes(path.read_bytes() + b" ")
            with self.assertRaises(InvalidEvidence):
                run(archive, dest, verify=True)

    def test_baselines_copy_source_and_do_not_invent_ai_requests(self):
        original = load_original(Archive(ARCHIVE).rows[0])
        saved = deepcopy(original)
        versions = dict(baselines(original))
        self.assertEqual(original, saved)
        self.assertEqual(versions["original"], saved)
        for name in ("scope", "scope_compact"):
            self.assertFalse(any(e["kind"] == "event" and e["level"] == "unattributed"
                                 for e in versions[name]["evidence"]))
        original_requests = [row for row in original["evidence"] if row["kind"] == "ai_request"]
        for version in versions.values():
            self.assertEqual([row for row in version["evidence"] if row["kind"] == "ai_request"],
                             original_requests)


if __name__ == "__main__":
    unittest.main()
