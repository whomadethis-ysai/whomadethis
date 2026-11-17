# PR #16 — document-grounded, full-record Chapter evidence (Phase 1 archive)

> Superseded as implementation status by `CHAPTER_MVP.md` (Phase 2). Retained for research provenance.

This is an additive implementation prototype. It does not redefine existing `adoption-v1`, alter source `prov` marks, add authorial percentage scores, or claim semantic causation.

## Inputs

Read the **initial document and all committed events** using `GET /sessions/{sid}/doc?from_start=true`. Independently collect **all AI request records**, including failed, rejected and never-accepted candidate sets, via `GET /sessions/{sid}/ai`. Take the server-frozen `final_seq`, final document and document hash. **Never** use the latest snapshot alone; that loses earlier history. Invoke `chapterEvidence(events, aiRequests, finalDocument, finalSeq)` after submission.

## Output and invariants

- `chapter-manifest-v1`: deterministic paragraphs-first/sentences-second 1-5 units (3-5 is a *target* on sufficiently substantial drafts, not a minimum). Split solely from the final document; no contributions, log features, ratings or model judgments may alter boundaries. Coverage includes all final text code points once, with text SHA and document SHA.
- `chapter-evidence-v1`: a separate immutable derivative. The ledger lists **every committed event and every AI request ID exactly once**. Each entry may link to multiple final chapters. Unlinked content revisions remain `unattributed`, not missing. Operations irrelevant to the final words remain `operational`; no AI proposal is inferred influential merely because it was shown.
- `direct` means reproducible structural event-to-final position linkage or a final `prov` AI source mark. `candidate` means there was later interference, a request is associated with an accepted suggestion, or the author explicitly self-labeled possible AI influence. Self-labels are **never** treated as independently verified causal influence. Neither means creative ownership or proof of idea influence.
- Deleted/replaced original text may be impossible to attach to any final chapter; never force semantic attribution.
- Unicode offsets: persisted paragraph-relative **code-point** coordinates are separate from computed ProseMirror **UTF-16** positions.
- Any event hash, sequence, replay or document-hash mismatch is fatal. Source records are not repaired or synthesized.

## Scope of this checkpoint

Added the SDK analysis engine and tests. It is **not yet** the final participant workflow: no backend Chapter response persistence, evaluator scoring, UI, release gating or browser E2E have been added. The old PR #16 chronological-block fixtures remain historical; they are **not** evidence of valid Chapter segmentation. `400-700` Korean characters remains an unvalidated pilot design, and the PR's existing `180-200` length policy is not silently reinterpreted.

Next implementation boundary: versioned `chapter-contribution-v1` rubric, immutable manifest/evidence freezing on the server, the PRE -> Chapter review -> reveal gate, export and independent verification. A new backend endpoint must not trust client-submitted evidence without verifying against the exported raw replay; preserve legacy sessions and old adoption responses unchanged.

## Suggested verification after applying patch to a fully installed checkout

```bash
cd editor
pnpm --filter @whomade/editor-sdk typecheck
pnpm --filter @whomade/editor-sdk test -- chapter-analysis
pnpm check junhyun-review
```

These commands are **required checks, not claimed passed results** for this offline patch.

For the original 60-session offline fixtures, run:

```bash
cd editor
pnpm exec tsx scripts/experiments/issue15/validate_chapters.mts scripts/experiments/issue15/data/sessions.jsonl
```

This audit is a new requirement for real SDK CI. The first local smoke exercise used a deliberately minimal in-process mock of ProseMirror transformations; it is **not** evidence of upstream ProseMirror integration.

To produce an **offline** manifest and complete ledger (no new survey or metric scores):

```bash
cd editor
pnpm exec tsx scripts/experiments/issue15/build_chapter_report.mts \
  /path/to/events.jsonl /path/to/ai_requests.jsonl /path/to/final_document.json \
  42 /path/to/report_output
```

`ai_requests.jsonl` uses the same `AiRecord` shape returned by `api.listAI`. A server raw export may require explicit adaptation; this script does not pretend that DynamoDB's raw REQ rows are already `AiRecord`s. Keep participant/private text files out of Git.
