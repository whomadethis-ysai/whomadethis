#!/usr/bin/env python3
"""Standard-library regression/negative tests for the offline judge contract."""
import unittest
from copy import deepcopy
from judge_protocol import (agreement, difference_in_change, digest, make_rating,
                            validate_packet, validate_rating, weighted_kappa)
from mock_judge_pilot import CASES, fixture_packet, mock_response, mocked_ratings


class JudgeProtocolTests(unittest.TestCase):
    def setUp(self):
        self.case = CASES[0]
        self.packet = fixture_packet(self.case)
        self.rating = mock_response(self.packet, self.case, "strict", 1)

    def test_full_fixture_and_two_mock_policies(self):
        packets = [fixture_packet(c) for c in CASES]
        responses = [mock_response(p, c, mode, i)
                     for c, p in zip(CASES, packets) for mode in ("strict", "lenient") for i in (1, 2, 3)]
        result = agreement(packets, responses)
        self.assertEqual(result["units"], 8)
        self.assertEqual(result["total_rating_records"], 48)
        self.assertEqual(result["by_dimension"]["content"]["repeat_exact"], 1.0)
        self.assertLess(result["by_dimension"]["content"]["peer_exact_all_labels"], 1.0)
        self.assertEqual(result["scientific_validity"], "NOT_TESTED")

    def test_packet_reorder_only_changes_digest(self):
        rotated = fixture_packet(self.case, shuffled=True)
        self.assertNotEqual(rotated["packet_sha256"], self.packet["packet_sha256"])
        self.assertEqual(mocked_ratings(self.case, "strict"), mock_response(rotated, self.case, "strict", 1)["ratings"])

    def test_packet_tamper_detected(self):
        packet = deepcopy(self.packet)
        packet["chapter_text"] = "changed"
        with self.assertRaisesRegex(ValueError, "packet SHA"):
            validate_packet(packet)

    def test_participant_leak_blocked_even_with_rehash(self):
        packet = deepcopy(self.packet)
        packet["participant_pre"] = {"self_pct": 70}
        packet["packet_sha256"] = digest({k:v for k,v in packet.items() if k != "packet_sha256"})
        with self.assertRaisesRegex(ValueError, "fields invalid"):
            validate_packet(packet)

    def test_excerpt_tamper_detected_even_with_packet_rehash(self):
        packet = deepcopy(self.packet)
        packet["evidence"][0]["text"] = "forged"
        packet["packet_sha256"] = digest({k:v for k,v in packet.items() if k != "packet_sha256"})
        with self.assertRaisesRegex(ValueError, "excerpt hash"):
            validate_packet(packet)

    def test_fabricated_quote_detected_even_with_response_rehash(self):
        rating = deepcopy(self.rating)
        rating["rationale"]["word"]["quote"] = "text never found in evidence"
        rating["response_sha256"] = digest({k:v for k,v in rating.items() if k != "response_sha256"})
        with self.assertRaisesRegex(ValueError, "fabricated quote"):
            validate_rating(self.packet, rating)

    def test_operational_evidence_not_valid_justification(self):
        packet = deepcopy(self.packet)
        packet["evidence"][0]["level"] = "operational"
        packet["packet_sha256"] = digest({k:v for k,v in packet.items() if k != "packet_sha256"})
        rating = deepcopy(self.rating)
        rating["packet_sha256"] = packet["packet_sha256"]
        rating["response_sha256"] = digest({k:v for k,v in rating.items() if k != "response_sha256"})
        with self.assertRaisesRegex(ValueError, "ineligible evidence"):
            validate_rating(packet, rating)

    def test_source_packet_binding_detected(self):
        rating = deepcopy(self.rating)
        rating["packet_sha256"] = "0" * 64
        rating["response_sha256"] = digest({k:v for k,v in rating.items() if k != "response_sha256"})
        with self.assertRaisesRegex(ValueError, "different packet"):
            validate_rating(self.packet, rating)

    def test_no_spurious_author_pct(self):
        rating = deepcopy(self.rating)
        rating["human_pct"] = 55
        rating["response_sha256"] = digest({k:v for k,v in rating.items() if k != "response_sha256"})
        with self.assertRaisesRegex(ValueError, "rating fields invalid"):
            validate_rating(self.packet, rating)

    def test_repeat_disagreement_can_be_detected(self):
        repeat = deepcopy(self.rating)
        repeat["repeat_index"] = 2
        repeat["ratings"]["word"] = "4"
        repeat["response_sha256"] = digest({k:v for k,v in repeat.items() if k != "response_sha256"})
        audit = agreement([self.packet], [self.rating, repeat])
        self.assertEqual(audit["by_dimension"]["word"]["repeat_exact"], 0.0)

    def test_duplicate_repeats_rejected(self):
        with self.assertRaisesRegex(ValueError, "duplicate judge repeat"):
            agreement([self.packet], [self.rating, self.rating])

    def test_not_applicable_different_from_uncertain(self):
        c = CASES[7]
        p = fixture_packet(c)
        r = mock_response(p, c, "strict", 1)
        self.assertEqual(r["ratings"]["structure"], "not_applicable")
        self.assertEqual(r["rationale"]["structure"]["quote"], None)

    def test_kappa_undefined_without_pairs(self):
        self.assertIsNone(weighted_kappa([]))
        self.assertEqual(weighted_kappa([(5, 5)]), 1.0)

    def test_descriptive_two_arm_contrast_and_duplicate(self):
        rows = [dict(session_id="A", arm="log_only", pre_pct=60, post_pct=62),
                dict(session_id="B", arm="log_plus_judge", pre_pct=60, post_pct=55)]
        result = difference_in_change(rows)
        self.assertEqual(result["difference_log_plus_judge_minus_log_only"], -7)
        with self.assertRaisesRegex(ValueError, "duplicate session"):
            difference_in_change(rows + [rows[0]])


if __name__ == "__main__":
    unittest.main()
