"""Preview builds (/p/<variant>/<version>/) and the main build share one API (app/channel.py)."""

import pytest
from fastapi.testclient import TestClient

from app import buttons, channel
from app.config import get_settings
from app.hashing import json_sha256
from app.main import app
from tests.helpers import Session, doc_of, prov, session_body
from tests.test_aws import BUTTONS_DIR, _body, stubbed  # noqa: F401 (fixture)

SITE = "https://pilot.example"
PREVIEW = f"{SITE}/p/_template/v2/"
DOC = doc_of([("가", prov())])


def client_at(page: str | None) -> TestClient:
    headers = {"Authorization": "Bearer dev-member1"}
    if page:
        headers["Referer"] = page
    return TestClient(app, headers=headers)


@pytest.mark.parametrize(
    "referer, expected",
    [
        (None, "main"),
        (f"{SITE}/v/_template/?sid=x", "main"),
        (PREVIEW, "preview:_template/v2"),
        (f"{SITE}/p/seung-wmt/try-tab/?sid=1", "preview:seung-wmt/try-tab"),
        (f"{SITE}/p/seung-wmt/try-tab", "preview:seung-wmt/try-tab"),
        (f"{SITE}/p/Bad/v2/", "main"),  # not a variant name
        (f"{SITE}/p/seung-wmt/-v2/", "main"),  # not a version name
        (f"{SITE}/x/p/seung-wmt/v2/", "main"),
        ("not a url", "main"),
    ],
)
def test_channel_from_referer(referer, expected):
    assert channel.from_referer(referer) == expected


def test_preview_session_keeps_its_channel_and_stays_in_it():
    preview = Session.create(client_at(PREVIEW))
    state = preview.client.get(preview.url).json()
    assert state["channel"] == "preview:_template/v2"
    preview.send()

    # The main build (or a script without a page) cannot open or write it.
    main = client_at(f"{SITE}/v/_template/")
    for resp in (
        main.get(preview.url),
        main.post(f"{preview.url}/lease", json={"client_id": preview.client_id}),
        main.post(
            f"{preview.url}/submit",
            json={
                "client_id": preview.client_id,
                "final_seq": 1,
                "doc": DOC,
                "doc_sha256": json_sha256(DOC),
                "text": "가",
            },
        ),
    ):
        assert resp.status_code == 409, resp.text
        assert resp.json()["error"]["code"] == "channel_mismatch"
        assert resp.json()["error"]["details"] == {
            "session_channel": "preview:_template/v2",
            "page_channel": "main",
        }
    # Another version of the same variant is another channel.
    other = client_at(f"{SITE}/p/_template/v3/").get(preview.url)
    assert other.json()["error"]["code"] == "channel_mismatch"
    # Its own pages go on as usual.
    assert preview.submit(doc_of([("가", prov())])).json() == {"status": "submitted"}


def test_main_session_is_closed_to_preview_pages(client):
    main = Session.create(client)  # no Referer: main, as before channels
    assert client.get(main.url).json()["channel"] == "main"
    resp = client_at(PREVIEW).get(main.url)
    assert resp.json()["error"]["code"] == "channel_mismatch"
    assert client_at(f"{SITE}/v/_template/").get(main.url).status_code == 200


def test_sessions_from_before_channels_are_main(client):
    from app.store import get_client, key, meta_sk, table

    main = Session.create(client)
    get_client().update_item(
        TableName=table(), Key=key("member1", meta_sk(main.sid)), UpdateExpression="REMOVE channel"
    )
    assert client.get(main.url).json()["channel"] == "main"
    assert client_at(PREVIEW).get(main.url).json()["error"]["code"] == "channel_mismatch"


def test_preview_page_starts_only_its_own_variant():
    resp = client_at(PREVIEW).post("/api/v1/sessions", json=session_body(variant="seung-wmt"))
    assert resp.status_code == 400
    assert resp.json()["error"]["code"] == "invalid_request"


def test_preview_buttons_come_from_the_preview_config(stubbed, monkeypatch):  # noqa: F811
    monkeypatch.setattr(get_settings(), "config_bucket", "cfg-b")
    raw = (BUTTONS_DIR / "_template" / "buttons.yaml").read_bytes()
    s3 = stubbed("s3")
    s3.add_response(
        "get_object",
        {"Body": _body(raw)},
        {"Bucket": "cfg-b", "Key": "config/preview/_template/v2/buttons.yaml"},
    )
    assert buttons.load_variant_yaml("_template", "v2") == raw
