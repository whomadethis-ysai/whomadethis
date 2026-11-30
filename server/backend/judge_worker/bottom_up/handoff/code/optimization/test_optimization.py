"""Focused tests for the independent B0 optimization representations."""

from copy import deepcopy
import json
from pathlib import Path
import random
import unittest

from optimize import BASELINE, b0, citation_fixtures, make_judgment, verify_judgment
from fixture_paths import largest_packet
from audit_payload import byte_inventory, repeats
from representations import (
    METHODS, compact_timeline_rows, expand, mark_quotes, optimize, pack_edits, share_acceptances,
    share_context, share_final, share_ineligible, timeline_objects, unpack_edits, unmark_quotes,
    unshare_acceptances, unshare_context, unshare_layout,
)


class EditStreamTests(unittest.TestCase):
    def test_reserved_symbols_multiline_and_inverse_across_noop(self):
        logical = [
            [[0, "", "한"], None, [0, "한", ""], [0, "", "\n"], [1, "", ".!~@-:= >+"],
             [6, ":", "😀"], [0, "\n.", ""], [1, "", "-"]],
            [],
            [[0, "", "가"], [0, "가", ""], [0, "", "가"], None, None],
        ]
        encoded = [b0.encode_steps(event) for event in logical]
        self.assertEqual(unpack_edits(pack_edits(encoded)), encoded)
        self.assertIn("한", pack_edits(encoded))
        self.assertIn("\n\n", pack_edits(encoded))

    def test_position_changes_and_random_exact_packets(self):
        rng = random.Random(922)
        text = ""
        events = []
        symbols = ["a", "가", "😀", "\n", "+", "~", " ", ">"]
        for _ in range(80):
            steps = []
            for _ in range(rng.randrange(1, 9)):
                start = rng.randrange(len(text) + 1)
                stop = rng.randrange(start, len(text) + 1)
                added = "".join(rng.choices(symbols, k=rng.randrange(6)))
                prior = text
                text = text[:start] + added + text[stop:]
                steps.append(b0.splice(prior, text))
            events.append(b0.encode_steps(steps))
        self.assertEqual(unpack_edits(pack_edits(events)), events)

    def test_rejects_broken_stream(self):
        for value in ("~", "가\n~", "@-9:한", "*90:가", "!0:", "@1:", "=1:1:가가"):
            with self.subTest(value=value), self.assertRaises(b0.InvalidEvidence):
                unpack_edits(value)


class RepresentationTests(unittest.TestCase):
    def test_quote_is_moved_to_an_exact_label_and_domain_restored(self):
        full = "위쪽 원문 그리고 내용이 긴 근거 구절 전체가 여기 표시됩니다. 아래쪽 원문"
        quote = "그리고 내용이 긴 근거 구절 전체가 여기 표시됩니다."
        packet = {"timeline": [{"first_event": 1, "type": "human_input",
                                "edits": [[]], "net_edit": [0, "", full]}],
                  "evidence": {"E1": [2, ["C01"], True, quote]}}
        old = deepcopy(packet)
        mark_quotes(packet)
        self.assertEqual(packet["evidence"]["E1"][-1], 1)
        self.assertIn({"E1": quote}, packet["timeline"][0]["net_edit"][2])
        unmark_quotes(packet)
        self.assertEqual(packet, old)

    def test_context_shares_only_exact_text_and_limits_lookup(self):
        repeated = "공통 원문입니다. 복원에 필요한 동일 문장입니다. "
        packet = {"ai_requests": {f"A{i}": {"context": {"before_cursor": repeated + ending, "after_cursor": ""}}
                                  for i, ending in enumerate(("", "끝", "끝 다음", "다른 끝"), 1)}}
        old = deepcopy(packet)
        share_context(packet)
        self.assertTrue(packet["context_blocks"])
        for request in packet["ai_requests"].values():
            for value in request["context"].values():
                if isinstance(value, list):
                    self.assertLessEqual(len(value), 3)
                    self.assertTrue(all(isinstance(part, str) or part["block"] in packet["context_blocks"]
                                        for part in value))
        unshare_context(packet)
        self.assertEqual(packet, old)

    def test_final_layout_and_factored_event_ranges_keep_every_label(self):
        chapter_a = "첫째 글뭉치에 적힌 그대로의 문장이 반복 없이 이어집니다."
        chapter_b = "둘째 글뭉치에 적힌 또 하나의 원문 문장입니다."
        packet = {"final_text": chapter_a + "\n \n" + chapter_b,
                  "chapters": {"C01": chapter_a, "C02": chapter_b},
                  "evidence_levels": list(b0.LEVELS),
                  "timeline": [],
                  "evidence": {**{f"E{i}": [0, [], False] for i in range(1, 14)},
                               "E14": [2, ["C02"], True, "원문 문장입니다."]}}
        old = deepcopy(packet)
        share_final(packet)
        share_ineligible(packet)
        self.assertEqual(packet["final_layout"], [{"chapter": "C01"}, "\n \n", {"chapter": "C02"}])
        self.assertEqual(packet["other_evidence"], [[[0, [], False], ["E1-E13"]]])
        self.assertIn("E14", packet["evidence"])
        self.assertNotIn("E1", packet["evidence"])
        unshare_layout(packet)
        self.assertEqual(packet, old)

    def test_acceptance_preserves_spaces_and_validates_candidate_id(self):
        candidate = " 먼저 채택한 후보는 정확한 원문으로 되살릴 수 있습니다."
        group = {"type": "ai_accept", "ai_action": {"request": "A1", "candidate_index": 0},
                 "edits": [[[2, "앞" + candidate + "\n"]]]}
        packet = {"ai_requests": {"A1": {"response": {"candidates": [candidate]}}},
                  "timeline": [group]}
        old = deepcopy(packet)
        share_acceptances(packet)
        self.assertEqual(group["edits"][0][0][1], {"candidate": 1, "before": "앞", "after": "\n"})
        unshare_acceptances(packet)
        self.assertEqual(packet, old)

    def test_timeline_columns_preserve_order_and_actions(self):
        groups = [{"first_event": i, "type": "human_input", "edit_stream": "abc",
                   "net_edit": [0, "", "abc"]} for i in range(1, 11)]
        groups.append({"first_event": 11, "type": "ai_reject", "edits": [[]],
                       "ai_action": {"request": "A1", "reason": "esc"}})
        packet = {"timeline": deepcopy(groups)}
        compact_timeline_rows(packet)
        self.assertIn("timeline_columns", packet)
        self.assertEqual(timeline_objects(packet), groups)


class IntegrationTests(unittest.TestCase):
    def test_all_methods_restore_same_packet_and_reject_forged_quote(self):
        path = largest_packet(BASELINE)
        old = path.read_bytes()
        baseline = json.loads(old)
        private = json.loads((BASELINE / "private" / (path.stem.split("-")[0] + ".json")).read_bytes())
        samples, invalid = citation_fixtures(baseline, private)
        for method in METHODS:
            with self.subTest(method=method):
                packet = optimize(baseline, method)
                self.assertEqual(b0.encode(expand(packet)), old)
                self.assertFalse(verify_judgment(packet, private, make_judgment("D", samples["D"])))
                for evidence_id, quote in invalid:
                    self.assertTrue(verify_judgment(packet, private, make_judgment(evidence_id, quote)))
        changed = optimize(baseline, "B6")
        changed["representation"]["edits"] += "altered"
        with self.assertRaises(b0.InvalidEvidence):
            verify_judgment(changed, private, make_judgment("D", samples["D"]))
        self.assertEqual(path.read_bytes(), old)

    def test_wire_accounting_adds_exactly_and_counts_exact_repeats(self):
        wire = (largest_packet(BASELINE)).read_bytes()
        measured, strings = byte_inventory(json.loads(wire), wire)
        self.assertEqual(sum(measured.values()), len(wire))
        self.assertGreater(measured["ai_request_context"], 0)
        self.assertGreater(measured["json_structural_overhead"], 0)
        data = repeats([("one", "가"), ("two", "가"), ("two", "가"), ("one", "가나")])
        self.assertEqual(data["repeat_occurrences_beyond_first"], 2)
        self.assertEqual(data["repeat_utf8_bytes_beyond_first"], 6)


if __name__ == "__main__":
    unittest.main()
