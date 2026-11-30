"""Synthetic v7 Chapter sessions with real typing bursts and AI requests, for the B6 path.

`b6_session` drives the FastAPI TestClient against DynamoDB Local the same way
test_judge_worker_ipc.frozen does: a v7 consenting junhyun-review session, then
human_input events with spaced client ts (bursts of BURST events 1 s apart, 10 s between
bursts), continue requests through the local mock AI (one accepted, one dismissed), a
selection request accepted as a replace, submit, PRE, and the Chapter freeze computed by
the SDK from the export (test/fixtures/judge-worker/compute-evidence-ai.mts).

Every edit is a real ProseMirror step that replays to the submitted document (prov marks
included), so the export passes both the V1 packet builder and the vendored bottom_up replay.
`Size` scales the number of typing events (S8 reuses it for real-size packets). All text is
invented. No network, no AWS.
"""

import json
import subprocess
import uuid
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from pathlib import Path

from app.hashing import event_content_sha256, json_sha256, str_sha256
from scripts.export import export_session
from tests.helpers import Session, prov

ROOT = Path(__file__).resolve().parents[3]
EDITOR = ROOT / "editor"
COMPUTE_AI = EDITOR / "packages/editor-sdk/test/fixtures/judge-worker/compute-evidence-ai.mts"
VARIANT_YAML = ROOT / "editor/variants/junhyun-review/buttons.yaml"
KST = timezone(timedelta(hours=9))

# The study button (continue) plus one selection button, so both request kinds are covered.
SELECTION_BUTTON = """  - id: expand
    label: 문장으로 풀어쓰기
    stage: sentence
    input: selection
    output: replace
    prompt: |
      다음 메모나 짧은 표현을 자연스러운 문장으로 풀어 쓰세요.
      {{selection}}
"""

# Invented sentences (no participant text). Each paragraph is typed in fragments.
SENTENCES = [
    "아침 시장에는 채소 상자가 줄지어 놓여 있었다.",
    "상인들은 서로 인사를 나누며 가격표를 고쳐 붙였다.",
    "나는 장바구니를 들고 천천히 골목을 따라 걸었다.",
    "생선 가게 앞에서는 얼음이 녹는 소리가 들렸다.",
    "할머니 한 분이 오이 두 개를 골라 저울에 올렸다.",
    "빵집 창문에는 김이 서려 안쪽이 잘 보이지 않았다.",
    "골목 끝의 꽃집은 아직 문을 열지 않은 상태였다.",
    "돌아오는 길에 작은 공원 벤치에 앉아 숨을 골랐다.",
    "바람이 불 때마다 나뭇잎 그림자가 바닥에서 흔들렸다.",
    "집에 도착해 사 온 재료를 하나씩 식탁에 늘어놓았다.",
]


def install_buttons(buttons_dir: Path) -> None:
    """junhyun-review = the real study buttons.yaml plus the selection button."""
    folder = buttons_dir / "junhyun-review"
    folder.mkdir(exist_ok=True)
    (folder / "buttons.yaml").write_text(VARIANT_YAML.read_text() + SELECTION_BUTTON)


@dataclass(frozen=True)
class Size:
    paragraphs: int = 3  # target Chapters (the SDK manifest decides the final count)
    sentences: int = 5  # sentences per paragraph
    fragment: int = 6  # characters per typing event
    burst: int = 4  # typing events per burst


class Writer:
    """Keeps the document as paragraphs of (text, prov attrs) runs and records each edit."""

    def __init__(self, session: Session):
        self.session = session
        self.paragraphs: list[list[list]] = [[]]
        self.clock = datetime(2026, 11, 29, 10, 0, 0, tzinfo=KST)

    # --- document model -------------------------------------------------------------
    def text(self) -> str:
        return "\n".join("".join(run[0] for run in para) for para in self.paragraphs)

    def end_pos(self) -> int:
        """ProseMirror position at the end of the last paragraph (Hangul is one UTF-16 unit)."""
        before = sum(len("".join(r[0] for r in p)) + 2 for p in self.paragraphs[:-1])
        return 1 + before + len("".join(r[0] for r in self.paragraphs[-1]))

    def _append(self, text: str, attrs: dict) -> None:
        para = self.paragraphs[-1]
        if para and para[-1][1] == attrs:
            para[-1][0] += text
        else:
            para.append([text, attrs])

    def doc(self) -> dict:
        content = []
        for para in self.paragraphs:
            nodes = [
                {"type": "text", "text": text, "marks": [{"type": "prov", "attrs": attrs}]}
                for text, attrs in para
            ]
            content.append(
                {"type": "paragraph", "content": nodes} if nodes else {"type": "paragraph"}
            )
        return {"type": "doc", "content": content}

    # --- recording ------------------------------------------------------------------
    def event(self, type_: str, payload: dict, gap: float) -> int:
        self.clock += timedelta(seconds=gap)
        ts = self.clock.isoformat(timespec="milliseconds")
        seq = self.session.last_seq + 1
        event = {
            "event_id": str(uuid.uuid4()),
            "session_id": self.session.sid,
            "seq": seq,
            "ts": ts,
            "type": type_,
            "payload": payload,
        }
        event["content_sha256"] = event_content_sha256(event)
        response = self.session.post_events(self.session.last_seq, [event])
        assert response.status_code == 200, response.text
        self.session.last_seq = response.json()["last_seq"]
        return seq

    @staticmethod
    def insert(at: int, text: str, attrs: dict) -> dict:
        return {
            "stepType": "replace",
            "from": at,
            "to": at,
            "slice": {"content": [{"type": "text", "text": text, "marks": [mark(attrs)]}]},
        }

    def type(self, text: str, gap: float, new_paragraph: bool = False) -> None:
        steps = []
        if new_paragraph:
            at = self.end_pos()
            steps.append(
                {
                    "stepType": "replace",
                    "from": at,
                    "to": at,
                    "slice": {
                        "content": [{"type": "paragraph"}, {"type": "paragraph"}],
                        "openStart": 1,
                        "openEnd": 1,
                    },
                }
            )
            self.paragraphs.append([])
        steps.append(self.insert(self.end_pos(), text, prov()))
        self._append(text, prov())
        self.event(
            "human_input", {"steps": steps, "chars": {"inserted": len(text), "deleted": 0}}, gap
        )

    def type_sentence(self, sentence: str, size: Size, new_paragraph: bool) -> None:
        pieces = [sentence[i : i + size.fragment] for i in range(0, len(sentence), size.fragment)]
        for index, piece in enumerate(pieces):
            gap = 1 if index % size.burst else 10
            self.type(piece, gap, new_paragraph=new_paragraph and index == 0)

    # --- AI ---------------------------------------------------------------------------
    def ask_continue(self) -> dict:
        body = {
            "request_id": str(uuid.uuid4()),
            "client_id": self.session.client_id,
            "button_id": "continue",
            "base_seq": self.session.last_seq,
            "document": self.text(),
        }
        response = self.session.client.post(f"{self.session.url}/ai", json=body)
        assert response.status_code == 200, response.text
        return response.json()

    @staticmethod
    def ids(sug: dict) -> dict:
        return {
            "suggestion_id": sug["suggestion_id"],
            "base_seq": sug["base_seq"],
            "proposed_sha256": sug["proposed_sha256"],
        }

    def accept_continue(self, sug: dict, index: int = 0) -> None:
        text = sug["candidates"][index]["text"]
        attrs = ai_attrs(sug)
        step = self.insert(self.end_pos(), text, attrs)
        self._append(text, attrs)
        payload = {
            **self.ids(sug),
            "candidate_index": index,
            "candidate_sha256": sug["candidates"][index]["sha256"],
            "applied_sha256": str_sha256(text),
            "steps": [step],
            "chars": {"inserted": len(text), "deleted": 0},
        }
        self.event("ai_accept", payload, 3)

    def reject_continue(self, sug: dict) -> None:
        self.event("ai_reject", {**self.ids(sug), "reason": "esc"}, 2)

    def ask_and_accept_selection(self) -> None:
        """Select the last human run of the last paragraph and accept the mock expansion."""
        para = self.paragraphs[-1]
        selected = para[-1][0]
        assert para[-1][1] == prov() and selected
        end = self.end_pos()
        start = end - len(selected)
        body = {
            "request_id": str(uuid.uuid4()),
            "client_id": self.session.client_id,
            "button_id": "expand",
            "base_seq": self.session.last_seq,
            "selection": {"from": start, "to": end, "text": selected},
            "selection_sha256": str_sha256(selected),
        }
        response = self.session.client.post(f"{self.session.url}/ai", json=body)
        assert response.status_code == 200, response.text
        sug = response.json()
        proposed = sug["proposed"]
        assert proposed.startswith(selected), "mock expansion keeps the selection"
        middle = proposed[len(selected) :]
        attrs = ai_attrs(sug)
        step = self.insert(end, middle, attrs)
        self._append(middle, attrs)
        payload = {
            **self.ids(sug),
            "applied_sha256": str_sha256(proposed),
            "steps": [step],
            "chars": {"inserted": len(middle), "deleted": 0},
        }
        self.event("ai_accept", payload, 4)


def mark(attrs: dict) -> dict:
    return {"type": "prov", "attrs": attrs}


def ai_attrs(sug: dict) -> dict:
    return prov(origin="ai", suggestion_id=sug["suggestion_id"], stage=sug["stage"])


def b6_session(client, member: str, tmp_path: Path, size: Size | None = None) -> tuple[str, str]:
    """Create, write, submit and freeze one v7 session; return (member, sid)."""
    size = size or Size()
    from tests.test_judge_job import create_body

    created = client.post("/api/v1/sessions", json=create_body())
    assert created.status_code == 200, created.text
    session = Session(client, created.json()["session_id"], str(uuid.uuid4()))
    assert session.lease().status_code == 200
    writer = Writer(session)

    sentences = iter(SENTENCES * (1 + size.paragraphs * size.sentences // len(SENTENCES)))
    for p in range(size.paragraphs):
        for s in range(size.sentences):
            prefix = "" if s == 0 else " "
            writer.type_sentence(prefix + next(sentences), size, new_paragraph=p > 0 and s == 0)
        if p == 0:
            # A dismissed continue set, then the writer keeps typing.
            writer.reject_continue(writer.ask_continue())
        elif p == 1:
            writer.ask_and_accept_selection()
    # The last paragraph ends with an accepted continuation.
    writer.accept_continue(writer.ask_continue(), index=1)
    return member, finish(client, session, writer, member, tmp_path)


def finish(client, session: Session, writer: Writer, member: str, tmp_path: Path) -> str:
    """Submit the writer's document, answer PRE and freeze the SDK's Chapters; return the sid."""
    doc = writer.doc()
    submitted = session.submit(doc, text=writer.text())
    assert submitted.status_code == 200, submitted.text
    pre = client.post(
        f"{session.url}/survey/pre",
        json={"self_pct": 65, "reason": "PRIVATE_HUMAN_ASSESSMENT", "author_claim": "yes"},
    )
    assert pre.status_code == 200, pre.text
    unfrozen = tmp_path / f"unfrozen-{uuid.uuid4().hex[:8]}"
    export_session(unfrozen, member, session.sid)
    computed = subprocess.run(
        ["node", "--import", "tsx", str(COMPUTE_AI), str(unfrozen / member / session.sid)],
        cwd=EDITOR,
        capture_output=True,
        check=True,
        timeout=30,
    )
    evidence = json.loads(computed.stdout)
    frozen = client.post(f"{session.url}/chapters", json=evidence)
    assert frozen.status_code == 200, frozen.text
    assert json_sha256(doc) == evidence["manifest"]["final_doc_sha256"]
    return session.sid


# --- real-size plans (S8: scripts/m6/real-size-plan.json from editor/scripts/m6-real-size.mts) ----

PLAN = ROOT / "server/backend/scripts/m6/real-size-plan.json"


def load_plan() -> dict:
    return json.loads(PLAN.read_text())


class PlanWriter(Writer):
    """Replays one plan session: the same rules as m6-client.mts `create --profile real-size`.

    Positions come from this document model, never from the plan, so the AI's own text (mock here,
    the study model there) decides where later edits land. prov follows root AGENTS.md 7.3: text
    typed next to AI text is human + after_ai (and inherits it while typing on), AI text deleted
    after an accept leaves the rest of that run `edited`.
    """

    counts: dict

    def __init__(self, session: Session):
        super().__init__(session)
        self.counts = {"human_input": 0, "ai": 0}

    def para_start(self) -> int:
        return 1 + sum(len("".join(r[0] for r in p)) + 2 for p in self.paragraphs[:-1])

    def typed_attrs(self) -> dict:
        para = self.paragraphs[-1]
        if para and (para[-1][1]["origin"] == "ai" or para[-1][1]["after_ai"]):
            return prov(after_ai=True)
        return prov()

    def type_plan(self, text: str, gap: float, new_paragraph: bool) -> None:
        steps = []
        if new_paragraph:
            at = self.end_pos()
            steps.append(
                {
                    "stepType": "replace",
                    "from": at,
                    "to": at,
                    "slice": {
                        "content": [{"type": "paragraph"}, {"type": "paragraph"}],
                        "openStart": 1,
                        "openEnd": 1,
                    },
                }
            )
            self.paragraphs.append([])
        attrs = self.typed_attrs()
        steps.append(self.insert(self.end_pos(), text, attrs))
        self._append(text, attrs)
        payload = {"steps": steps, "chars": {"inserted": len(text), "deleted": 0}}
        self.event("human_input", payload, gap)
        self.counts["human_input"] += 1

    def trim_end(self, n: int) -> tuple[int, dict]:
        """Drop the last n characters of the last paragraph (one run); return (n, its attrs)."""
        run = self.paragraphs[-1][-1]
        assert 0 < n <= len(run[0]), "a plan deletion stays inside the last run"
        run[0] = run[0][:-n]
        if not run[0]:
            self.paragraphs[-1].pop()
        return n, run[1]

    def delete_end(self, n: int, gap: float) -> None:
        end = self.end_pos()
        n, attrs = self.trim_end(n)
        steps: list[dict] = [{"stepType": "replace", "from": end - n, "to": end}]
        para = self.paragraphs[-1]
        if attrs["origin"] == "ai" and para and para[-1][1] == attrs:
            # Deleting AI text marks the rest of that suggestion's run (same paragraph) edited.
            edited = {**attrs, "edited": True}
            to = self.end_pos()
            start = to - len(para[-1][0])
            steps.append({"stepType": "addMark", "mark": mark(edited), "from": start, "to": to})
            para[-1][1] = edited
        payload = {"steps": steps, "chars": {"inserted": 0, "deleted": n}}
        self.event("human_input", payload, gap)
        self.counts["human_input"] += 1

    def resolve(self, kind: str, sug: dict, gap: float, **extra) -> None:
        self.event(kind, {**self.ids(sug), **extra}, gap)

    def plan_continue(self, action: dict) -> None:
        sug = self.ask_continue()
        self.counts["ai"] += 1
        then = action["then"]
        if then == "pending":
            return
        if then == "reject":
            self.resolve("ai_reject", sug, action["gap"], reason="esc")
            return
        if then == "stale":
            self.resolve("ai_stale", sug, action["gap"], reason="resumed")
            return
        index = min(action["candidate"], len(sug["candidates"]) - 1)
        text = sug["candidates"][index]["text"]
        attrs = ai_attrs(sug)
        step = self.insert(self.end_pos(), text, attrs)
        self._append(text, attrs)
        payload = {
            **self.ids(sug),
            "candidate_index": index,
            "candidate_sha256": sug["candidates"][index]["sha256"],
            "applied_sha256": str_sha256(text),
            "steps": [step],
            "chars": {"inserted": len(text), "deleted": 0},
        }
        self.event("ai_accept", payload, action["gap"])
        if action.get("edit"):
            self.delete_end(min(action["edit"], len(text) - 1), 2.5)

    def plan_selection(self, action: dict) -> None:
        text = "".join(r[0] for r in self.paragraphs[-1])
        k = min(action["chars"], len(text))
        end = self.end_pos()
        start = end - k
        selected = text[len(text) - k :]
        assert selected.strip()
        body = {
            "request_id": str(uuid.uuid4()),
            "client_id": self.session.client_id,
            "button_id": "expand",
            "base_seq": self.session.last_seq,
            "selection": {"from": start, "to": end, "text": selected},
            "selection_sha256": str_sha256(selected),
        }
        response = self.session.client.post(f"{self.session.url}/ai", json=body)
        assert response.status_code == 200, response.text
        sug = response.json()
        self.counts["ai"] += 1
        if action["then"] == "reject":
            self.resolve("ai_reject", sug, action["gap"])
            return
        # Accept: the whole selection becomes the AI text (a replace of the selected range).
        proposed = sug["proposed"]
        left = k
        while left:
            run = self.paragraphs[-1][-1]
            cut = min(left, len(run[0]))
            self.trim_end(cut)
            left -= cut
        attrs = ai_attrs(sug)
        self._append(proposed, attrs)
        step = {
            "stepType": "replace",
            "from": start,
            "to": end,
            "slice": {"content": [{"type": "text", "text": proposed, "marks": [mark(attrs)]}]},
        }
        payload = {
            **self.ids(sug),
            "applied_sha256": str_sha256(proposed),
            "steps": [step],
            "chars": {"inserted": len(proposed), "deleted": k},
        }
        self.event("ai_accept", payload, action["gap"])


def make_from_plan(client, plan_entry: dict, member: str, tmp_path: Path) -> tuple[str, str, dict]:
    """Replay one plan session through the TestClient (local mock AI); submit and freeze it.

    Returns (member, sid, counts): human_input events and AI requests made, and the submitted
    document's characters (paragraph breaks not counted, the submit rule's 400–700).
    """
    from tests.test_judge_job import create_body

    body = {**create_body(), "topic": plan_entry["topic"]}
    created = client.post("/api/v1/sessions", json=body)
    assert created.status_code == 200, created.text
    session = Session(client, created.json()["session_id"], str(uuid.uuid4()))
    assert session.lease().status_code == 200
    writer = PlanWriter(session)
    for action in plan_entry["actions"]:
        op = action["op"]
        if op == "type":
            writer.type_plan(action["text"], action["gap"], bool(action.get("para")))
        elif op == "delete":
            writer.delete_end(action["n"], action["gap"])
        elif action["kind"] == "continue":
            writer.plan_continue(action)
        else:
            writer.plan_selection(action)
    writer.counts["chars"] = len(writer.text().replace("\n", ""))
    return member, finish(client, session, writer, member, tmp_path), writer.counts
