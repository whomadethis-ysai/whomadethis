"""Test the B8 presentation and its independent integrity checks."""

from copy import deepcopy
import json
import unittest

from b8_formats import (
    POLICIES, STAGES, REFERENCE, TIMELINE_PREVIEW, citation_records, core, present,
    quotation_sources, restore, restore_verified, wire,
)
from run_b8 import BASELINE, OPT, citation_fixtures, evidence_metrics, make_judgment, references, validate_judgment
from fixture_paths import largest_packet
from context_formats import target_links


class B8Tests(unittest.TestCase):
    def setUp(self):
        unit = largest_packet(BASELINE).stem
        self.frozen = json.loads((OPT / "packets" / "B6" / f"{unit}.json").read_bytes())
        self.base_wire = (BASELINE / "packets" / f"{unit}.json").read_bytes()
        self.base = json.loads(self.base_wire)
        self.sidecar = json.loads((BASELINE / "private" / (unit.split("-")[0] + ".json")).read_bytes())
        self.samples, self.bad = citation_fixtures(self.base, self.sidecar)

    def test_all_eight_restore_without_audit_or_baseline(self):
        for stage in STAGES:
            for policy in POLICIES:
                with self.subTest(stage=stage, policy=policy):
                    packet, ledger = present(self.frozen, stage, policy)
                    standalone = json.loads(wire(packet))
                    self.assertEqual(core.encode(restore(standalone)), self.base_wire)
                    self.assertEqual(core.encode(restore_verified(standalone, self.frozen)), self.base_wire)
                    self.assertEqual(packet["placement"], policy)
                    self.assertTrue(ledger)
                    self.assertEqual(standalone, packet)

    def test_move_removes_original_citation_and_copy_keeps_it(self):
        moved, ledger = present(self.frozen, "B8-B", "move")
        copied, repeat = present(self.frozen, "B8-B", "copy")
        related = set(target_links(self.base))
        self.assertEqual(set(moved["target_evidence"]), related)
        self.assertEqual(moved["target_evidence"], copied["target_evidence"])
        self.assertTrue(related.isdisjoint(moved[REFERENCE]["evidence"]))
        self.assertTrue(related <= copied[REFERENCE]["evidence"].keys())
        self.assertNotIn("chapters", moved[REFERENCE])
        self.assertIn("chapters", copied[REFERENCE])
        self.assertEqual(ledger["event_citation_text"]["move"], repeat["event_citation_text"]["copy"])
        original_a = next(evidence for evidence in citation_records(moved) if evidence.startswith("A"))
        self.assertNotIn("response", moved[REFERENCE]["ai_requests"][original_a])

    def test_b_sets_target_linked_text_before_the_compact_record(self):
        prior, _ = present(self.frozen, "B8-A", "move")
        new, _ = present(self.frozen, "B8-B", "move")
        _, distant = evidence_metrics(wire(prior), prior, self.base, self.samples)
        _, close = evidence_metrics(wire(new), new, self.base, self.samples)
        self.assertLess(max(item["target_to_display_id_bytes"] for item in close),
                        min(item["target_to_display_id_bytes"] for item in distant))

    def test_direct_views_keep_candidate_identity_and_compressed_human_edits(self):
        packet, ledger = present(self.frozen, "B8-D", "move")
        audit = references(packet, self.base, self.frozen)
        self.assertEqual(packet["final_document"], self.base["final_text"])
        self.assertNotIn("final_layout", packet[REFERENCE])
        self.assertNotIn("context_blocks", packet[REFERENCE])
        self.assertEqual(packet[REFERENCE]["timeline_columns"][-1], TIMELINE_PREVIEW)
        self.assertTrue(all(a["has_literal"] and a["operations"] == 0 for a in audit["accepts"]))
        self.assertTrue(all(c["lookups"] == 0 for c in audit["contexts"]))
        self.assertGreater(audit["counts"]["human_timeline_rows_unchanged"], 0)
        self.assertGreater(ledger["accepted_candidate"]["move"]["strings"], 0)

    def test_citable_ai_source_remains_exact_and_invalid_quotes_fail(self):
        packet, _ = present(self.frozen, "B8-D", "move")
        for alias in self.samples:
            self.assertEqual(sorted(quotation_sources(packet, alias)),
                             sorted(core.quotation_sources(self.base, alias)))
        self.assertEqual(validate_judgment(packet, make_judgment("D", self.samples["D"]),
                                          self.sidecar, self.frozen), [])
        for alias, quote in self.bad:
            self.assertEqual(validate_judgment(packet, make_judgment(alias, quote),
                                               self.sidecar, self.frozen),
                             ["content:missing_ineligible_or_fabricated_quote"])

    def test_display_tamper_rejected_even_if_normalized_copy_is_unchanged(self):
        packet, _ = present(self.frozen, "B8-C", "copy")
        tampered = deepcopy(packet)
        row = next(item for item in tampered[REFERENCE]["timeline"] if len(item) == 5)
        row[-1] += " altered"
        self.assertEqual(core.encode(restore(tampered)), self.base_wire)
        with self.assertRaises(core.InvalidEvidence):
            restore_verified(tampered, self.frozen)

    def test_b6_object_timeline_also_survives(self):
        for file in sorted((OPT / "packets" / "B6").glob("*.json")):
            original = json.loads(file.read_bytes())
            if "timeline_columns" not in original:
                break
        else:
            self.fail("no object timeline fixture")
        packet, _ = present(original, "B8-D", "move")
        self.assertEqual(packet[REFERENCE]["timeline"], original["timeline"])
        restore_verified(packet, original)


if __name__ == "__main__":
    unittest.main()
