"""scripts.withdraw_member: report by default, delete everything of one participant on --apply
(table items by key, blobs including every S3 version), a tombstone without text, safe re-runs."""

import io
import json
import uuid

import pytest
from fastapi.testclient import TestClient

import scripts.withdraw_member as wm
from app import blobs
from app.auth import token_hash
from app.main import app
from app.store import ai_req_sk, get_client, get_item, key, pk, query_prefix, s, table
from tests.helpers import Session, doc_of

GO = ("--apply", "--yes", "--token-revoked")


def _member() -> str:
    return f"user{uuid.uuid4().int % 10**9}"


@pytest.fixture
def participant(monkeypatch):
    """A participant id (userN) with its own token; member1 keeps dev-member1."""
    member = _member()
    tokens = {token_hash("dev-member1"): "member1", token_hash("dev-participant"): member}
    monkeypatch.setattr("app.auth._static_map", lambda: tokens)
    http = TestClient(app, headers={"Authorization": "Bearer dev-participant"})
    return member, http


def _put(member_pk: str, sk: str, **attrs) -> None:
    get_client().put_item(
        TableName=table(),
        Item={"PK": s(member_pk), "SK": s(sk), **{k: s(v) for k, v in attrs.items()}},
    )


def _records(member: str, http: TestClient) -> dict:
    """Two sessions with the item kinds and blob kinds a participant can leave."""
    submitted = Session.create(http)
    submitted.send()
    rid = str(uuid.uuid4())
    assert submitted.ai(request_id=rid).status_code == 200
    # A large AI prompt as the server offloads it (blobs/ai/...), referenced from the REQ.
    attrs = blobs.text_attr(member, submitted.sid, rid, "req", "rendered_prompt", "가" * 30_000)
    get_client().update_item(
        TableName=table(),
        Key=key(member, ai_req_sk(submitted.sid, rid)),
        UpdateExpression="SET rendered_prompt_s3_key = :k, rendered_prompt_sha256 = :h",
        ExpressionAttributeValues={
            ":k": attrs["rendered_prompt_s3_key"],
            ":h": attrs["rendered_prompt_sha256"],
        },
    )
    submitted.send("ai_reject", {"suggestion_id": rid})
    assert submitted.submit(doc_of([("글", None)])).status_code == 200
    other = Session.create(http)
    other.send()
    sid = submitted.sid
    blobs.put_json(f"blobs/events/{member}/{sid}/2-aaaaaaaaaaaa.json", {"steps": []})
    blobs.put_json(f"events/{member}/{sid}/3-bbbbbbbbbbbb.json", {"steps": []})
    blobs.put_json(f"verification/{member}/{sid}.json", {"status": "verified"})
    _put(pk(member), f"S#{sid}#JUDGE#RESULT", projection="{}")
    _put(pk(member), f"S#{sid}#JUDGE#EXPOSURE", status="facts_only")
    _put(pk(member), f"S#{sid}#CHAPTER#MANIFEST", manifest="{}")
    # Member-level items: assignments, and consent/onboarding of contract 2.26.0 (PR #81).
    _put(pk(member), "CHAPTER-ASSIGNMENT#chapter-v2-local-v1#main", study_role="free")
    _put(pk(member), "JUDGE-ASSIGNMENT#v#local#main", arm="A")
    _put(pk(member), "CONSENT#study-v1", consent_text_sha256="0" * 64)
    _put(pk(member), "ONBOARDING#study-v1", chosen_variant="junhyun-review")
    return {"submitted": submitted.sid, "other": other.sid, "ai": rid}


def _blob_keys(member: str) -> list[str]:
    prefixes = tuple(f"{r}{member}/" for r in (*wm.BLOB_ROOTS, "verification/"))
    return sorted(blobs.list_keys(prefixes))


def _tombstones(member: str) -> list[dict]:
    return wm.query_pk(f"{wm.TOMBSTONE_PREFIX}{member}")


def test_report_only_lists_every_kind_and_writes_nothing(participant, sess, capsys):
    member, http = participant
    ids = _records(member, http)
    before = wm.query_pk(pk(member))
    blob_before = _blob_keys(member)

    assert wm.main(["--member", member]) == 0
    out = capsys.readouterr().out
    for kind in (
        "META: 2",
        "EV:",
        "AI#REQ: 1",
        "AI#RES: 1",
        "SNAP:",
        "JUDGE#RESULT: 1",
        "JUDGE#EXPOSURE: 1",
        "CHAPTER#MANIFEST: 1",
        "CHAPTER-ASSIGNMENT: 1",
        "JUDGE-ASSIGNMENT: 1",
        "CONSENT: 1",
        "ONBOARDING: 1",
        "RATE:",
        "snapshots/:",
        "blobs/ai/: 1",
        "blobs/events/: 1",
        "events/: 1",
        "verification/: 1",
    ):
        assert f"  {kind}" in out, kind
    assert ids["submitted"] in out and ids["other"] in out
    assert "보고만 했습니다" in out
    assert "가가가" not in out and "주말 이야기" not in out  # no text in the report
    assert wm.query_pk(pk(member)) == before
    assert _blob_keys(member) == blob_before
    assert _tombstones(member) == []


def test_apply_deletes_everything_of_the_member_and_leaves_a_tombstone(participant, sess, capsys):
    member, http = participant
    ids = _records(member, http)
    sess.send()  # member1's records must stay
    member1_items = query_prefix("member1", f"S#{sess.sid}#")

    assert wm.main(["--member", member, *GO]) == 0
    out = capsys.readouterr().out
    assert "남은 것 없음" in out and "research/dashboard/snapshot.json" in out
    assert wm.query_pk(pk(member)) == []
    assert wm.query_pk(f"RATE#{member}") == []
    assert _blob_keys(member) == []
    assert not (blobs.root() / "snapshots" / member).exists()
    assert query_prefix("member1", f"S#{sess.sid}#") == member1_items

    [tomb] = _tombstones(member)
    assert tomb["status"]["S"] == "complete"
    assert tomb["scope"]["S"] == "member"
    assert tomb["tool_version"]["S"] == wm.TOOL_VERSION
    assert tomb["table"]["S"] == table() and tomb["blob_store"]["S"] == blobs.location()
    assert "app_env" not in tomb
    assert sorted(v["S"] for v in tomb["session_ids"]["L"]) == sorted(
        [ids["submitted"], ids["other"]]
    )
    deleted = json.loads(tomb["deleted"]["S"])
    assert deleted["items"] > 10 and deleted["blob_versions"] >= 5
    assert json.loads(tomb["remaining"]["S"])["item_count"] == 0
    # Counts and ids only: no text, prompt, topic or document.
    dumped = json.dumps(tomb, ensure_ascii=False)
    assert "가가" not in dumped and "주말" not in dumped and "글" not in dumped

    # A second run finds nothing and writes no second tombstone.
    assert wm.main(["--member", member, *GO]) == 0
    assert "지울 것이 없습니다" in capsys.readouterr().out
    assert len(_tombstones(member)) == 1


def test_session_option_keeps_other_sessions_and_member_level_items(participant, capsys):
    member, http = participant
    ids = _records(member, http)

    assert wm.main(["--member", member, "--session", ids["submitted"], *GO]) == 0
    assert query_prefix(member, f"S#{ids['submitted']}#") == []
    assert [k for k in _blob_keys(member) if ids["submitted"] in k] == []
    assert get_item(member, f"S#{ids['other']}#META") is not None
    assert [k for k in _blob_keys(member) if ids["other"] in k]
    assert get_item(member, "CONSENT#study-v1") is not None
    assert get_item(member, "JUDGE-ASSIGNMENT#v#local#main") is not None
    assert wm.query_pk(f"RATE#{member}")
    [tomb] = _tombstones(member)
    assert tomb["scope"]["S"] == "sessions"
    assert [v["S"] for v in tomb["session_ids"]["L"]] == [ids["submitted"]]
    wm.main(["--member", member, *GO])  # leave the shared table clean


@pytest.mark.parametrize("member", ["member1", "member4", "lead"])
def test_team_ids_are_refused_without_allow_team(member, capsys):
    assert wm.main(["--member", member, *GO]) == 2
    assert "--allow-team" in capsys.readouterr().out


@pytest.mark.parametrize("member", ["../user1", "user1/x", "user#1", ""])
def test_ids_that_could_reach_other_keys_are_refused(member, capsys):
    assert wm.main(["--member", member]) == 2
    assert wm.main(["--member", "user1", "--session", f"{member}x/.."]) == 2


def test_allow_team_reports_a_team_member(capsys):
    assert wm.main(["--member", "member3", "--allow-team"]) == 0
    assert "삭제 대상: member3" in capsys.readouterr().out


def test_typed_confirmation_must_match_the_member_id(participant, capsys):
    member, http = participant
    Session.create(http).send()

    confirmed = ["--member", member, "--apply", "--token-revoked"]
    assert wm.main(confirmed, input_fn=lambda _: "user0") == 1
    assert "아무것도 지우지 않았습니다" in capsys.readouterr().out
    assert wm.query_pk(pk(member)) and _tombstones(member) == []

    assert wm.main(confirmed, input_fn=lambda _: f" {member}\n") == 0
    assert wm.query_pk(pk(member)) == []


def test_interrupted_run_hides_the_session_and_a_rerun_continues(participant, monkeypatch, capsys):
    member, http = participant
    ids = _records(member, http)
    real = wm.delete_blobs
    calls = {"n": 0}

    def flaky(versions):
        calls["n"] += 1
        if calls["n"] == 2:  # the prefix blobs, after the META items went
            raise RuntimeError("network down")
        return real(versions)

    monkeypatch.setattr(wm, "delete_blobs", flaky)
    assert wm.main(["--member", member, *GO]) == 1
    out = capsys.readouterr().out
    assert "중단: RuntimeError: network down" in out and "남은 것" in out
    # META went first: export and usage_report no longer see a half-deleted session.
    assert get_item(member, f"S#{ids['submitted']}#META") is None
    assert query_prefix(member, f"S#{ids['submitted']}#EV#")
    assert _blob_keys(member)
    [tomb] = _tombstones(member)
    assert tomb["status"]["S"] == "incomplete"
    assert json.loads(tomb["remaining"]["S"])["item_count"] > 0

    monkeypatch.setattr(wm, "delete_blobs", real)
    assert wm.main(["--member", member, *GO]) == 0
    assert wm.query_pk(pk(member)) == [] and _blob_keys(member) == []
    assert sorted(t["status"]["S"] for t in _tombstones(member)) == ["complete", "incomplete"]


def test_referenced_blob_outside_the_member_prefixes_needs_its_own_flag(participant, capsys):
    member, http = participant
    sess = Session.create(http)
    stray = f"legacy/{member}-x.json"
    blobs.put_json(stray, {"x": 1})
    _put(pk(member), f"S#{sess.sid}#SNAP#00000099", s3_key=stray)

    assert wm.main(["--member", member]) == 0
    assert "회원 접두사 밖의 참조 blob: 1개" in capsys.readouterr().out
    assert wm.main(["--member", member, *GO]) == 2
    assert "--delete-outside-refs" in capsys.readouterr().out
    assert blobs.exists(stray) and wm.query_pk(pk(member)) and _tombstones(member) == []
    assert wm.main(["--member", member, *GO, "--delete-outside-refs"]) == 0
    assert not blobs.exists(stray)


@pytest.mark.parametrize("ref", ["snapshots/{m}0/s/0-x.json", "blobs/ai/user0/s/r-req.json"])
def test_a_reference_into_another_members_prefix_stops_apply(participant, ref, capsys):
    member, http = participant
    sess = Session.create(http)
    foreign = ref.format(m=member)
    blobs.put_json(foreign, {"x": 1})
    _put(pk(member), f"S#{sess.sid}#SNAP#00000099", s3_key=foreign)

    assert wm.main(["--member", member]) == 0
    assert "지우지 않는 참조 blob: 1개" in capsys.readouterr().out
    for extra in ([], ["--delete-outside-refs", "--allow-missing-blobs"]):
        assert wm.main(["--member", member, *GO, *extra]) == 2
        assert "다른 참가자" in capsys.readouterr().out
    assert blobs.exists(foreign) and wm.query_pk(pk(member))
    (blobs.root() / foreign).unlink()
    get_client().delete_item(TableName=table(), Key=key(member, f"S#{sess.sid}#SNAP#00000099"))
    wm.main(["--member", member, *GO])


def test_another_sessions_blob_is_not_deleted_with_session(participant, capsys):
    member, http = participant
    a, b = Session.create(http), Session.create(http)
    b_snap = next(k for k in _blob_keys(member) if f"/{b.sid}/" in k)
    _put(pk(member), f"S#{a.sid}#SNAP#00000099", s3_key=b_snap)

    assert wm.main(["--member", member, "--session", a.sid, *GO]) == 2
    assert blobs.exists(b_snap)
    wm.main(["--member", member, *GO])
    assert _blob_keys(member) == []


@pytest.mark.parametrize("ref", ["../OUTSIDE-{m}.json", "/abs/{m}.json", "a//b", "a/./b"])
def test_a_key_that_could_leave_the_blob_root_is_never_touched(participant, ref, capsys):
    member, http = participant
    sess = Session.create(http)
    bad = ref.format(m=member)
    outside = blobs.root().resolve().parent / f"OUTSIDE-{member}.json"
    outside.write_text("{}")
    try:
        _put(pk(member), f"S#{sess.sid}#SNAP#00000099", s3_key=bad)
        assert wm.main(["--member", member]) == 0  # report lists it without opening it
        assert "지우지 않는 참조 blob: 1개" in capsys.readouterr().out
        assert wm.main(["--member", member, *GO, "--delete-outside-refs"]) == 2
        assert outside.exists()
    finally:
        outside.unlink()
    get_client().delete_item(TableName=table(), Key=key(member, f"S#{sess.sid}#SNAP#00000099"))
    wm.main(["--member", member, *GO])


def test_local_paths_outside_the_blob_root_are_refused():
    for bad in ("../x.json", "snapshots/../../x.json", "", "/etc/passwd"):
        with pytest.raises(ValueError):
            wm._local_path(bad)
    assert wm._local_path("snapshots/user1/s/0-x.json").is_relative_to(blobs.root().resolve())


def test_missing_referenced_blobs_stop_apply_unless_allowed(participant, capsys):
    """A wrong blob store (e.g. DATA_BUCKET left out) finds no blob for the references."""
    member, http = participant
    ids = _records(member, http)
    snaps = [k for k in _blob_keys(member) if k.startswith("snapshots/")]
    for k in snaps:  # as if the blob store were another (empty) one for the snapshots
        (blobs.root() / k).unlink()

    assert wm.main(["--member", member]) == 0
    assert f"참조는 있는데 찾지 못한 blob: {len(snaps)}개" in capsys.readouterr().out
    assert wm.main(["--member", member, *GO]) == 2
    out = capsys.readouterr().out
    assert "DATA_BUCKET" in out and "--allow-missing-blobs" in out
    assert get_item(member, f"S#{ids['submitted']}#META") is not None
    assert _tombstones(member) == []

    assert wm.main(["--member", member, *GO, "--allow-missing-blobs"]) == 0
    [tomb] = _tombstones(member)
    assert tomb["status"]["S"] == "complete"
    assert json.loads(tomb["planned"]["S"])["missing_refs"] == len(snaps)


def test_real_table_without_data_bucket_is_refused(monkeypatch, capsys):
    from app.config import get_settings

    monkeypatch.setattr(get_settings(), "ddb_endpoint_url", "")
    monkeypatch.setattr(get_settings(), "data_bucket", None)
    assert wm.main(["--member", "user1"]) == 2
    assert "DATA_BUCKET" in capsys.readouterr().out


def test_writing_sessions_stop_apply_until_the_token_is_revoked(participant, capsys):
    member, http = participant
    Session.create(http).send()  # still writing

    assert wm.main(["--member", member, "--apply", "--yes"]) == 2
    assert "--token-revoked" in capsys.readouterr().out
    assert wm.query_pk(pk(member)) and _tombstones(member) == []
    assert wm.main(["--member", member, *GO]) == 0
    assert wm.query_pk(pk(member)) == []


def test_yes_does_not_accept_the_scan_cost(participant, monkeypatch, capsys):
    import scripts.usage_report as ur

    member, http = participant
    Session.create(http).send()
    desc = {"TableSizeBytes": 1024**4, "BillingModeSummary": {"BillingMode": "PAY_PER_REQUEST"}}
    monkeypatch.setattr(ur, "describe", lambda: desc)
    assert wm.main(["--member", member, "--scan-check", *GO]) == 1
    assert "멈춤: 예상 비용" in capsys.readouterr().out
    assert wm.query_pk(pk(member))  # nothing deleted
    monkeypatch.setattr(ur, "describe", lambda: {**desc, "TableSizeBytes": 4096})
    wm.main(["--member", member, *GO])


def test_failed_recount_marks_the_run_incomplete_and_keeps_the_first_error(
    participant, monkeypatch, capsys
):
    member, http = participant
    Session.create(http).send()
    real_discover = wm.discover
    real_delete = wm.delete_items

    def broken_delete(items):
        raise RuntimeError("network down")

    def broken_discover(*a):
        raise ConnectionError("still down")

    monkeypatch.setattr(wm, "delete_items", broken_delete)
    plan = real_discover(member, None)
    monkeypatch.setattr(wm, "discover", broken_discover)
    with pytest.raises(RuntimeError, match="network down"):
        wm.apply(plan)
    [tomb] = _tombstones(member)
    assert tomb["status"]["S"] == "incomplete"
    assert json.loads(tomb["remaining"]["S"]) == {"error": "ConnectionError"}

    # main reports the failure without a traceback when the re-count fails too.
    calls = {"n": 0}

    def discover_once(*a):
        calls["n"] += 1
        if calls["n"] == 1:
            return real_discover(*a)
        raise ConnectionError("still down")

    monkeypatch.setattr(wm, "discover", discover_once)
    assert wm.main(["--member", member, *GO]) == 1
    out = capsys.readouterr().out
    assert "중단: RuntimeError: network down" in out
    assert "남은 것을 확인하지 못했습니다: ConnectionError" in out

    monkeypatch.setattr(wm, "discover", real_discover)
    monkeypatch.setattr(wm, "delete_items", real_delete)
    assert wm.main(["--member", member, *GO]) == 0
    assert sorted(t["status"]["S"] for t in _tombstones(member)) == [
        "complete",
        "incomplete",
        "incomplete",
    ]


def test_unknown_kinds_under_the_member_are_deleted_and_named(participant, capsys):
    member, http = participant
    sess = Session.create(http)
    _put(pk(member), f"S#{sess.sid}#NEWTHING#1", x="1")
    _put(pk(member), "FUTURE-KIND#v1", x="1")

    assert wm.main(["--member", member]) == 0
    out = capsys.readouterr().out
    assert "  NEWTHING: 1" in out and "  FUTURE-KIND: 1" in out
    assert wm.main(["--member", member, *GO]) == 0
    assert wm.query_pk(pk(member)) == []


def test_baseline_doc_key_counts_as_a_reference():
    item = {"baseline_doc_key": s("snapshots/u/s/1.json"), "model_key": s("nova")}
    assert wm.blob_refs(item) == {"snapshots/u/s/1.json"}


def test_scan_check_shows_cost_and_stops_above_the_limit(participant, monkeypatch, capsys):
    import scripts.usage_report as ur

    member, _ = participant
    _put(f"OTHER#{member}", "X")
    _put("OTHER#x", f"REF#{member}0")  # user10 is not user1
    desc = {"TableSizeBytes": 1024**4, "BillingModeSummary": {"BillingMode": "PAY_PER_REQUEST"}}
    monkeypatch.setattr(ur, "describe", lambda: desc)
    assert wm.main(["--member", member, "--scan-check"]) == 1
    assert "멈춤: 예상 비용" in capsys.readouterr().out

    monkeypatch.setattr(ur, "describe", lambda: {**desc, "TableSizeBytes": 4096})
    assert wm.main(["--member", member, "--scan-check"]) == 0
    out = capsys.readouterr().out
    assert f"  OTHER#{member} X\n" in out and "REF#" not in out
    assert "그 밖에 키에 이 참가자가 나오는 항목: 1개" in out
    for k in (
        {"PK": s(f"OTHER#{member}"), "SK": s("X")},
        {"PK": s("OTHER#x"), "SK": s(f"REF#{member}0")},
    ):
        get_client().delete_item(TableName=table(), Key=k)


# ---------------------------------------------------------------- versioned S3 bucket


class _VersionedS3:
    """In-memory versioned bucket: put adds a version, delete without VersionId adds a delete
    marker (as S3 does), delete with VersionId removes that version or marker for good."""

    class exceptions:  # noqa: N801 - mirrors boto3's client.exceptions
        from botocore.exceptions import ClientError

    def __init__(self):
        self.versions: dict[str, list[dict]] = {}
        self.n = 0

    def _add(self, key_, body, marker=False):
        self.n += 1
        self.versions.setdefault(key_, []).append(
            {"VersionId": f"v{self.n}", "Body": body, "Marker": marker}
        )

    def put_object(self, Bucket, Key, Body, ContentType):  # noqa: N803
        self._add(Key, Body)

    def _latest(self, key_):
        vs = self.versions.get(key_) or []
        if not vs or vs[-1]["Marker"]:
            raise self.exceptions.ClientError({"Error": {"Code": "NoSuchKey"}}, "GetObject")
        return vs[-1]

    def get_object(self, Bucket, Key):  # noqa: N803
        return {"Body": io.BytesIO(self._latest(Key)["Body"])}

    def head_object(self, Bucket, Key):  # noqa: N803
        try:
            self._latest(Key)
        except self.exceptions.ClientError as e:
            raise self.exceptions.ClientError({"Error": {"Code": "404"}}, "HeadObject") from e
        return {}

    def get_paginator(self, name):
        fake = self

        class Pages:
            def paginate(self, Bucket, Prefix):  # noqa: N803
                rows = [
                    (k, v)
                    for k in sorted(fake.versions)
                    if k.startswith(Prefix)
                    for v in fake.versions[k]
                ]
                for i in range(0, len(rows), 2):  # two entries a page
                    page = rows[i : i + 2]
                    if name == "list_object_versions":
                        yield {
                            "Versions": [
                                {"Key": k, "VersionId": v["VersionId"], "Size": len(v["Body"])}
                                for k, v in page
                                if not v["Marker"]
                            ],
                            "DeleteMarkers": [
                                {"Key": k, "VersionId": v["VersionId"]}
                                for k, v in page
                                if v["Marker"]
                            ],
                        }
                    else:
                        yield {"Contents": [{"Key": k} for k, v in page if not v["Marker"]]}

        return Pages()

    def delete_objects(self, Bucket, Delete):  # noqa: N803
        assert len(Delete["Objects"]) <= 1000
        for obj in Delete["Objects"]:
            if "VersionId" not in obj:
                self._add(obj["Key"], b"", marker=True)
                continue
            vs = self.versions.get(obj["Key"], [])
            vs[:] = [v for v in vs if v["VersionId"] != obj["VersionId"]]
            if not vs:
                self.versions.pop(obj["Key"], None)
        return {"Errors": []}


def test_versioned_bucket_loses_every_version_and_marker_of_the_member_only(
    participant, monkeypatch, capsys
):
    member, http = participant
    fake = _VersionedS3()
    monkeypatch.setattr(blobs, "_bucket", lambda: "data-bucket")
    monkeypatch.setattr(blobs, "_s3", lambda: fake)
    sess = Session.create(http)  # snapshot 0 goes to the fake bucket
    sess.send()
    snap = next(iter(fake.versions))
    fake.put_object("data-bucket", snap, b"{}", "application/json")  # an older version
    gone = f"blobs/ai/{member}/{sess.sid}/x-req.json"
    fake.put_object("data-bucket", gone, b"{}", "application/json")
    fake.delete_objects("data-bucket", {"Objects": [{"Key": gone}]})  # version + marker
    neighbour = f"snapshots/{member}0/s/0-x.json"  # user10 next to user1
    fake.put_object("data-bucket", neighbour, b"{}", "application/json")

    assert wm.main(["--member", member]) == 0
    out = capsys.readouterr().out
    assert "blob: 키 2개, 버전 3개, 삭제 마커 1개" in out
    assert "blob 저장소: s3://data-bucket" in out

    assert wm.main(["--member", member, *GO]) == 0
    assert set(fake.versions) == {neighbour}
    assert wm.query_pk(pk(member)) == []


def _versioned(monkeypatch) -> _VersionedS3:
    fake = _VersionedS3()
    monkeypatch.setattr(blobs, "_bucket", lambda: "data-bucket")
    monkeypatch.setattr(blobs, "_s3", lambda: fake)
    return fake


def test_versioned_bucket_session_scope_removes_the_verification_file_versions(
    participant, monkeypatch
):
    member, http = participant
    fake = _versioned(monkeypatch)
    a, b = Session.create(http), Session.create(http)
    for sid in (a.sid, b.sid):
        blobs.put_json(f"verification/{member}/{sid}.json", {"v": 1})
    va = f"verification/{member}/{a.sid}.json"
    fake.put_object("data-bucket", va, b"{}", "application/json")
    fake.delete_objects("data-bucket", {"Objects": [{"Key": va}]})  # 2 versions + marker
    fake.put_object("data-bucket", f"verification/{member}/{a.sid}.json.bak", b"{}", "x")

    assert wm.main(["--member", member, "--session", a.sid, *GO]) == 0
    left = set(fake.versions)
    assert va not in left and not any(f"/{a.sid}/" in k for k in left)
    assert f"verification/{member}/{b.sid}.json" in left
    assert f"verification/{member}/{a.sid}.json.bak" in left  # exact key only
    assert any(f"/{b.sid}/" in k for k in left)


def test_s3_partial_delete_errors_stop_and_a_rerun_continues(participant, monkeypatch, capsys):
    member, http = participant
    fake = _versioned(monkeypatch)
    Session.create(http).send()
    real = fake.delete_objects

    def refuse_first(Bucket, Delete):  # noqa: N803
        first, *rest = Delete["Objects"]
        real(Bucket, {"Objects": rest})
        return {"Errors": [{"Key": first["Key"], "Code": "AccessDenied"}]}

    fake.delete_objects = refuse_first
    assert wm.main(["--member", member, *GO]) == 1
    out = capsys.readouterr().out
    assert "S3 refused 1 deletes (AccessDenied)" in out
    assert len(fake.versions) == 1 and wm.query_pk(pk(member))
    [tomb] = _tombstones(member)
    assert tomb["status"]["S"] == "incomplete"

    fake.delete_objects = real
    assert wm.main(["--member", member, *GO]) == 0
    assert fake.versions == {} and wm.query_pk(pk(member)) == []
