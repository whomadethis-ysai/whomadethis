"""Tests for literal framing, normalization, chronology and distance accounting."""

from dataclasses import replace
import json
import unittest

from context_formats import FORMATS, Frame, b0, normalized, parse, render, restore, serialize
from context_metrics import JsonSpans, distance_metrics, exact_spans, gap, layouts, string_metrics
from run_context_audit import BASELINE, OPTIMIZATION, TokenCounts, citation_fixtures, validate_request_clock
from fixture_paths import largest_packet
from representations import expand


class FrameTests(unittest.TestCase):
    def test_source_text_can_contain_forged_headers_and_multibyte_text(self):
        text = ('한글 😀\n</quote>\n## Event quote | quote E99 | TEXT | 12\n'
                '{"bytes":991,"id":"E99","record":"quote","type":"TEXT"}\n\n')
        example = [Frame("quote", "E1", text), Frame("evidence", "E2", {"v": "값"})]
        for method in FORMATS:
            with self.subTest(method=method):
                wire = serialize(example, method)
                frames = parse(wire, method)
                self.assertEqual([(x.kind, x.ident, x.value) for x in frames],
                                 [(x.kind, x.ident, x.value) for x in example])
                self.assertEqual(wire[frames[0].start:frames[0].end].decode(), text)
                self.assertEqual(wire[frames[0].id_start:frames[0].id_end], b"E1")
                with self.assertRaises(b0.InvalidEvidence):
                    parse(wire[:-1], method)

    def test_json_byte_offsets_for_escaped_text(self):
        raw = b0.encode({"A1": ["가", '첫 줄\n"다음" 가나다'], "지도": "끝"})
        spans = JsonSpans(raw)
        idx = spans.keys["지도",]
        self.assertEqual(raw[slice(*idx)].decode(), "지도")
        quote = exact_spans(raw, [spans.values["A1", 1]], '"다음"', True)
        self.assertEqual(raw[slice(*quote[0])], b0.encode('"다음"')[1:-1])
        self.assertEqual(gap((4, 8), [(0, 2), (9, 11)]), 1)

    def test_tokens_without_vocab_are_reported_as_proxies(self):
        result = TokenCounts([]).measure("첫째 둘째!".encode())
        self.assertEqual(result["local_model_tokenizers"], {})
        self.assertEqual(result["unicode_regex_proxy"], 3)
        self.assertEqual(result["whitespace_proxy"], 2)


class ArchiveExamples(unittest.TestCase):
    def setUp(self):
        unit = largest_packet(BASELINE).name
        self.path = OPTIMIZATION / "packets" / "B6" / unit
        self.model = json.loads(self.path.read_bytes())
        self.baseline = expand(self.model)
        self.original = (BASELINE / "packets" / unit).read_bytes()
        private = json.loads((BASELINE / "private" / (self.path.stem.split("-")[0] + ".json")).read_bytes())
        self.samples, self.bad = citation_fixtures(self.baseline, private)

    def test_all_presentations_restore_canonical_b0_without_sidecar(self):
        for method in FORMATS:
            with self.subTest(method=method):
                wire = render(self.model, method)
                frames = parse(wire, method)
                actual = normalized(frames)
                self.assertEqual(b0.encode(actual), self.original)
                self.assertEqual(b0.encode(restore(wire, method, self.model)), self.original)
                validate_request_clock(frames, actual)
                self.assertTrue(any(f.kind == "human-follow-up" and
                                    f.value["after_acceptance_event"].startswith("E") for f in frames))
                self.assertTrue(any(f.kind == "ai-reject" for f in frames))
                self.assertNotIn("stepType", wire.decode())

    def test_derived_acceptance_copy_is_checked(self):
        method = "B7-C"
        frames = parse(render(self.model, method), method)
        index = next(i for i, frame in enumerate(frames) if frame.kind == "on-accept-candidate")
        frames[index] = replace(frames[index], value=frames[index].value + " falsified")
        with self.assertRaises(b0.InvalidEvidence):
            restore(serialize(frames, method), method, self.model)

    def test_chapter_panel_does_not_move_primary_evidence(self):
        for method in ("B7-A", "B7-C"):
            wire = render(self.model, method)
            frames = parse(wire, method)
            eligible, related = distance_metrics(wire, self.baseline, self.model, self.samples, frames)
            self.assertEqual(len(eligible), len(self.samples))
            self.assertTrue(related)
            self.assertTrue(all(row["explicit_focus_copy"] == (method == "B7-C") for row in related))
            if method == "B7-C":
                self.assertTrue(any(r["chapter_to_nearest_label_or_focus_id_bytes"]
                                    < r["chapter_to_primary_evidence_id_bytes"] for r in related))

    def test_reference_counts_and_repeat_bytes(self):
        old = layouts(self.model, self.baseline, "B6")
        wire = render(self.model, "B7-A")
        frames = parse(wire, "B7-A")
        new = layouts(self.model, self.baseline, "B7-A", frames)
        self.assertGreater(old["array_headers"]["timeline_columns_rows"], 0)
        self.assertNotIn("timeline_columns_rows", new["array_headers"])
        self.assertEqual(new["final_document"]["minimum_reconstruction_operations"], 0)
        self.assertGreater(old["final_document"]["minimum_reconstruction_operations"], 0)
        self.assertEqual({r["operations_to_read_selected_text"] for r in old["acceptances"]}, {2})
        self.assertEqual({r["operations_to_read_selected_text"] for r in new["acceptances"]}, {0})
        repeated = string_metrics(self.baseline, self.model, frames)["exact_repeats"]
        self.assertGreater(repeated["repeat_utf8_bytes_beyond_first"], 0)
        self.assertEqual(new["separate_python_and_model_counts"]["plaintext_steps_in_python_replay"],
                         old["separate_python_and_model_counts"]["plaintext_steps_in_python_replay"])


if __name__ == "__main__":
    unittest.main()
