import uuid
from dataclasses import dataclass, field

from fastapi.testclient import TestClient

from app.hashing import event_content_sha256, json_sha256, str_sha256

TS = "2026-11-08T10:00:00.000+09:00"


def make_event(sid: str, seq: int, type_: str = "human_input", payload: dict | None = None):
    event = {
        "event_id": str(uuid.uuid4()),
        "session_id": sid,
        "seq": seq,
        "ts": TS,
        "type": type_,
        "payload": payload if payload is not None else {"steps": [{"stepType": "replace"}]},
    }
    event["content_sha256"] = event_content_sha256(event)
    return event


def doc_of(*paragraphs: list[tuple[str, dict | None]]) -> dict:
    """Paragraphs of (text, prov attrs or None)."""
    content = []
    for para in paragraphs:
        nodes = []
        for text, attrs in para:
            node = {"type": "text", "text": text}
            if attrs is not None:
                node["marks"] = [{"type": "prov", "attrs": attrs}]
            nodes.append(node)
        content.append({"type": "paragraph", "content": nodes} if nodes else {"type": "paragraph"})
    return {"type": "doc", "content": content}


def prov(origin="human", suggestion_id=None, stage=None, edited=False, after_ai=False) -> dict:
    return {
        "origin": origin,
        "suggestion_id": suggestion_id,
        "stage": stage,
        "edited": edited,
        "after_ai": after_ai,
    }


@dataclass
class Session:
    client: TestClient
    sid: str
    client_id: str
    last_seq: int = 0
    extra: dict = field(default_factory=dict)

    @classmethod
    def create(cls, client: TestClient, topic: str = "주말 이야기") -> Session:
        resp = client.post("/api/v1/sessions", json=session_body(topic=topic))
        assert resp.status_code == 200, resp.text
        sess = cls(client, resp.json()["session_id"], str(uuid.uuid4()))
        assert sess.lease().status_code == 200
        return sess

    @property
    def url(self) -> str:
        return f"/api/v1/sessions/{self.sid}"

    def lease(self, client_id: str | None = None):
        body = {"client_id": client_id or self.client_id}
        return self.client.post(f"{self.url}/lease", json=body)

    def post_events(self, base_seq: int, events: list[dict], client_id: str | None = None):
        return self.client.post(
            f"{self.url}/events",
            json={"client_id": client_id or self.client_id, "base_seq": base_seq, "events": events},
        )

    def send(self, type_: str = "human_input", payload: dict | None = None):
        """Append one event after the current last_seq."""
        event = make_event(self.sid, self.last_seq + 1, type_, payload)
        resp = self.post_events(self.last_seq, [event])
        assert resp.status_code == 200, resp.text
        self.last_seq = resp.json()["last_seq"]
        return resp

    def ai(self, button_id: str = "vocab", text: str = "오늘은 날씨가 좋다", **overrides):
        body = {
            "request_id": str(uuid.uuid4()),
            "client_id": self.client_id,
            "button_id": button_id,
            "base_seq": self.last_seq,
            "selection": {"from": 1, "to": 1 + len(text), "text": text},
            "selection_sha256": str_sha256(text),
        }
        body.update(overrides)
        return self.client.post(f"{self.url}/ai", json=body)

    def submit(self, doc: dict, text: str = "글", final_seq: int | None = None):
        return self.client.post(
            f"{self.url}/submit",
            json={
                "client_id": self.client_id,
                "final_seq": self.last_seq if final_seq is None else final_seq,
                "doc": doc,
                "doc_sha256": json_sha256(doc),
                "text": text,
            },
        )


def session_body(**overrides) -> dict:
    body = {
        "variant": "_template",
        "topic": "주말 이야기",
        "sdk_version": "0.1.0",
        "sdk_tree_sha256": "0" * 64,
        "schema_version": "1",
    }
    body.update(overrides)
    return body


def resolution(kind: str, ai_resp: dict, **extra) -> dict:
    payload = {
        "suggestion_id": ai_resp["suggestion_id"],
        "base_seq": ai_resp["base_seq"],
        "proposed_sha256": ai_resp["proposed_sha256"],
    }
    if kind == "ai_accept":
        payload["applied_sha256"] = ai_resp["proposed_sha256"]
        payload["steps"] = []
    if kind == "ai_stale":
        payload["reason"] = "doc_changed"
    payload.update(extra)
    return payload
