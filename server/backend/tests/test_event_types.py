"""Server event-type sets equal the SDK's (both read editor/.../test/fixtures/event-types.json)."""

import json
from pathlib import Path

from app.routes import events, review

FIXTURES = Path(__file__).resolve().parents[3] / "editor/packages/editor-sdk/test/fixtures"
FIXTURE = FIXTURES / "event-types.json"


def test_event_type_sets_match_the_shared_fixture():
    fixture = json.loads(FIXTURE.read_text(encoding="utf-8"))
    assert events.EVENT_TYPES == set(fixture["types"])
    assert events.DOC_CHANGING == set(fixture["doc_changing"])
    assert review.TEXT_REVISION == set(fixture["text_revision"])
    assert events.CUSTOM_TYPE.pattern == fixture["custom_pattern"]
    # label_mark changes marks only: it changes the document but is not a text revision.
    assert events.DOC_CHANGING - review.TEXT_REVISION == {"label_mark"}
