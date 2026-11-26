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
    wm.main(["--member", member, *GO])  # leave the shared table clean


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
    # Leave the shared table clean: b's items refer to blobs that only the fake bucket holds.
    assert wm.main(["--member", member, *GO]) == 0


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


# ---------------------------------------------------------------- automatic Judge (2.28.0)


def _v7_meta() -> dict:
    """The META fields judge_job.is_wait_session reads (a -judge-ab-v7 session with consent)."""
    from app.chapter_study import INDEPENDENT_JUDGE_UI_VERSION_V7 as V7
    from app.judge_disclosure import DISCLOSURE_BY_UI

    return {
        "results_ui_version": s(V7),
        "judge_disclosure_version": s(DISCLOSURE_BY_UI[V7]),
        "judge_consent_at": s("2026-01-01T00:00:00.000Z"),
        "judge_arm": s("A"),
        "final_doc_sha256": s("f" * 64),
    }


def _judge_job(member: str, sid: str, frozen_at, monkeypatch, *, enqueue: bool = True) -> None:
    """The JOB (and with enqueue its queue pointer) as POST /chapters writes them."""
    from app.config import get_settings
    from app.judge_job import freeze_items

    monkeypatch.setattr(get_settings(), "judge_enqueue_enabled", enqueue)
    monkeypatch.setattr(get_settings(), "judge_deadline_sec", 300)
    tx = freeze_items(
        member,
        sid,
        _v7_meta(),
        manifest_sha256="a" * 64,
        evidence_sha256="b" * 64,
        chapters=2,
        frozen_at=frozen_at,
    )
    assert len(tx) == (2 if enqueue else 1)
    get_client().transact_write_items(TransactItems=tx)


def _judge_worked(member: str, sid: str, monkeypatch, raw_ref: str | None = None) -> str:
    """A JOB a worker claimed, called twice (one validated CALL with a raw-answer blob, one
    failed) and whose lease has expired since: no worker holds it now. Returns the blob key."""
    from datetime import timedelta

    from app.judge_job import (
        attempt_item_key,
        call_blob_prefix,
        call_finish_items,
        call_start_items,
        claim_request,
    )
    from app.store import iso, now_dt

    frozen = now_dt() - timedelta(seconds=1000)
    _judge_job(member, sid, frozen, monkeypatch)
    at = frozen + timedelta(seconds=10)
    db = get_client()
    db.update_item(
        **claim_request(member, sid, "first", me="task/p", now=at, authorization_id="auth")
    )
    db.put_item(
        TableName=table(),
        Item={**attempt_item_key(member, sid, 1), "lease_owner": s("task/p"), "at": s(iso(at))},
    )
    blob_key = f"{call_blob_prefix(member, sid)}u1-nova-1-1.json"
    blobs.put_json(blob_key, {"raw": "model answer"})
    for model, status in (("nova", "succeeded"), ("deepseek", "failed")):
        db.transact_write_items(
            TransactItems=call_start_items(
                member,
                sid,
                "u1",
                model,
                1,
                1,
                "initial",
                me="task/p",
                epoch=1,
                now=at,
                attempt_id="att-1",
                independent_call_id=f"call-{model}",
                packet_sha256="c" * 64,
                reserved_usd="0.01",
            )
        )
        fields = {"raw_response_sha256": s("d" * 64)}
        if status == "succeeded":
            fields |= {"judgment": s("{}"), "raw_response_s3_key": s(blob_key)}
        db.transact_write_items(
            TransactItems=call_finish_items(
                member,
                sid,
                "u1",
                model,
                1,
                1,
                me="task/p",
                epoch=1,
                now=at,
                status=status,
                fields=fields,
            )
        )
    if raw_ref is not None:
        # judge_job refuses such a reference; an item written some other way may still carry one.
        from app.judge_job import call_item_key

        db.update_item(
            TableName=table(),
            Key=call_item_key(member, sid, "u1", "nova", 1, 1),
            UpdateExpression="SET raw_response_s3_key = :r",
            ExpressionAttributeValues={":r": s(raw_ref)},
        )
    return blob_key


def _jw(member: str, sid: str) -> list[dict]:
    from app.judge_job import job_pk

    return wm.query_pk(job_pk(member, sid))


def _queue(sid: str) -> list[dict]:
    from app.judge_job import QUEUE_PK

    return [q for q in wm.query_pk(QUEUE_PK) if q["SK"]["S"].endswith(f"#{sid}")]


def test_judge_items_queue_pointer_and_raw_blob_are_reported_and_deleted(
    participant, monkeypatch, capsys
):
    member, http = participant
    a, b = Session.create(http), Session.create(http)
    blob_a = _judge_worked(member, a.sid, monkeypatch)
    blob_b = _judge_worked(member, b.sid, monkeypatch)
    # A pointer naming a's sid but another member is not this member's.
    [mine] = _queue(a.sid)
    stranger = {"PK": mine["PK"], "SK": s(mine["SK"]["S"].replace("Z#", "1Z#")), "member": s("x")}
    get_client().put_item(TableName=table(), Item=stranger)

    assert wm.main(["--member", member]) == 0
    out = capsys.readouterr().out
    for kind in ("JW#JOB: 2", "JW#ATTEMPT: 2", "JW#CALL: 4", "JUDGEQ: 2", "blobs/judge/: 2"):
        assert f"  {kind}" in out, kind
    assert "Judge 자동 실행: JOB 2개, ATTEMPT 2개, CALL 4개, 큐 포인터 2개, " in out
    assert "원본 응답 blob 버전 2개" in out
    assert "model answer" not in out
    assert "Judge 워커" not in out  # the leases expired: no worker holds them

    # --session: only a's JW# items, pointer and blob go.
    assert wm.main(["--member", member, "--session", a.sid, *GO]) == 0
    assert _jw(member, a.sid) == [] and not blobs.exists(blob_a)
    assert [q["member"]["S"] for q in _queue(a.sid)] == ["x"]
    assert len(_jw(member, b.sid)) == 4 and len(_queue(b.sid)) == 1 and blobs.exists(blob_b)
    [tomb] = _tombstones(member)
    assert json.loads(tomb["planned"]["S"])["judge"] == {
        "attempts": 1,
        "blob_versions": 1,
        "calls": 2,
        "jobs": 1,
        "queue_pointers": 1,
    }

    assert wm.main(["--member", member, *GO]) == 0
    assert _jw(member, b.sid) == [] and _queue(b.sid) == [] and not blobs.exists(blob_b)
    assert not (blobs.root() / "blobs" / "judge" / member).exists()
    tomb = max(_tombstones(member), key=lambda t: t["SK"]["S"])
    assert tomb["status"]["S"] == "complete"
    planned = json.loads(tomb["planned"]["S"])
    assert planned["items"]["JW#CALL"] == 2 and planned["judge"]["queue_pointers"] == 1
    assert json.loads(tomb["remaining"]["S"])["judge"] == {
        "attempts": 0,
        "blob_versions": 0,
        "calls": 0,
        "jobs": 0,
        "queue_pointers": 0,
    }
    get_client().delete_item(TableName=table(), Key=_key_of(stranger))


def _key_of(item: dict) -> dict:
    return {"PK": item["PK"], "SK": item["SK"]}


def test_a_job_a_worker_may_hold_stops_apply_until_judge_stopped(participant, monkeypatch, capsys):
    from app.judge_job import claim_request
    from app.store import now_dt

    member, http = participant
    sess = Session.create(http)
    _judge_job(member, sess.sid, now_dt(), monkeypatch)  # queued for a worker, before deadline

    assert wm.main(["--member", member]) == 0
    assert "주의: Judge 워커가 잡고 있거나 곧 잡을 수 있는 JOB 1개" in capsys.readouterr().out
    assert wm.main(["--member", member, *GO]) == 2
    out = capsys.readouterr().out
    assert "--judge-stopped" in out and "CONTROL" in out
    get_client().update_item(  # a worker takes it: running with a live lease
        **claim_request(member, sess.sid, "first", me="t/p", now=now_dt(), authorization_id="x")
    )
    assert wm.main(["--member", member, *GO]) == 2
    assert "--judge-stopped" in capsys.readouterr().out
    assert len(_jw(member, sess.sid)) == 1 and _queue(sess.sid) and _tombstones(member) == []

    assert wm.main(["--member", member, *GO, "--judge-stopped"]) == 0
    assert _jw(member, sess.sid) == [] and _queue(sess.sid) == []
    assert wm.query_pk(pk(member)) == []


def test_a_job_closed_without_a_worker_does_not_need_judge_stopped(participant, monkeypatch):
    from app.store import now_dt

    member, http = participant
    sess = Session.create(http)
    _judge_job(member, sess.sid, now_dt(), monkeypatch, enqueue=False)  # worker_disabled path
    assert wm.main(["--member", member, *GO]) == 0
    assert _jw(member, sess.sid) == []


@pytest.mark.parametrize(
    "ref",
    [
        "blobs/judge/{m}/OTHER/u1.json",  # another session's raw-answer prefix
        "snapshots/{m}/{sid}/0-x.json",  # the member's own prefix, but not the Judge's
        "legacy/{m}-raw.json",  # "outside": never deleted for a JW# item
        "blobs/judge/{m}/{sid}/../../x.json",
    ],
)
def test_a_judge_reference_outside_its_session_prefix_stops_apply(
    participant, monkeypatch, ref, capsys
):
    member, http = participant
    sess = Session.create(http)
    bad = ref.format(m=member, sid=sess.sid)
    _judge_worked(member, sess.sid, monkeypatch, raw_ref=bad)

    assert wm.main(["--member", member]) == 0
    assert "지우지 않는 참조 blob: 1개" in capsys.readouterr().out
    flags = ["--delete-outside-refs", "--allow-missing-blobs", "--judge-stopped"]
    assert wm.main(["--member", member, *GO, *flags]) == 2
    assert "다른 참가자" in capsys.readouterr().out
    assert len(_jw(member, sess.sid)) == 4 and _tombstones(member) == []
    for item in _jw(member, sess.sid):  # clean up by hand
        get_client().delete_item(TableName=table(), Key=_key_of(item))
    wm.main(["--member", member, *GO])


def test_a_rerun_finds_judge_items_of_sessions_named_by_an_earlier_tombstone(
    participant, monkeypatch, capsys
):
    from app.judge_job import QUEUE_PK

    member, http = participant
    sess = Session.create(http)
    _judge_worked(member, sess.sid, monkeypatch)
    real = wm.delete_items

    def fail_on_judge(items):
        if any(i["PK"]["S"].startswith("JW#") for i in items):
            raise RuntimeError("network down")
        return real(items)

    monkeypatch.setattr(wm, "delete_items", fail_on_judge)
    assert wm.main(["--member", member, *GO]) == 1
    assert "중단: RuntimeError: network down" in capsys.readouterr().out
    monkeypatch.setattr(wm, "delete_items", real)
    assert _queue(sess.sid) == []  # the pointer went before the blobs
    # As if the M# items had gone too (e.g. deleted by hand): only the tombstone names the sid.
    real(wm.query_pk(pk(member)))
    assert len(_jw(member, sess.sid)) == 4

    assert wm.main(["--member", member]) == 0
    assert "  JW#CALL: 2" in capsys.readouterr().out
    assert wm.main(["--member", member, *GO]) == 0
    assert _jw(member, sess.sid) == []
    assert not [q for q in wm.query_pk(QUEUE_PK) if q.get("member", {}).get("S") == member]


def test_versioned_bucket_loses_every_raw_answer_version_of_the_member_only(
    participant, monkeypatch
):
    member, http = participant
    fake = _versioned(monkeypatch)
    sess = Session.create(http)
    raw = _judge_worked(member, sess.sid, monkeypatch)
    fake.put_object("data-bucket", raw, b"{}", "application/json")  # an older version
    fake.delete_objects("data-bucket", {"Objects": [{"Key": raw}]})  # and a marker on top
    fake.put_object("data-bucket", raw, b"{}", "application/json")
    neighbour = f"blobs/judge/{member}0/{sess.sid}/u1-nova-1-1.json"  # user10 next to user1
    fake.put_object("data-bucket", neighbour, b"{}", "application/json")

    plan = wm.discover(member, None)
    assert wm.summary(plan)["judge"]["blob_versions"] == 3
    assert len([v for v in plan.blob_versions if v.key == raw]) == 4  # 3 versions + 1 marker
    assert wm.main(["--member", member, *GO]) == 0
    assert set(fake.versions) == {neighbour}


def test_the_control_item_stays_and_the_tombstone_counts_the_judge_deletes(
    participant, monkeypatch, capsys
):
    from app.judge_job import control_item_key

    member, http = participant
    sess = Session.create(http)
    _judge_worked(member, sess.sid, monkeypatch)
    control = {**control_item_key(), "paused": {"BOOL": False}, "member": s(member)}
    get_client().put_item(TableName=table(), Item=control)

    assert wm.main(["--member", member, *GO]) == 0
    out = capsys.readouterr().out
    assert (
        "그중 Judge 자동 실행: JW# 항목 4개, 큐 포인터 1개, 원본 응답 blob 버전·삭제 마커 1개"
        in out
    )
    assert get_client().get_item(TableName=table(), Key=control_item_key())["Item"] == control
    [tomb] = _tombstones(member)
    deleted = json.loads(tomb["deleted"]["S"])
    assert (
        deleted["judge_items"],
        deleted["judge_queue_pointers"],
        deleted["judge_blob_objects"],
    ) == (4, 1, 1)
    with pytest.raises(RuntimeError, match="CONTROL"):
        wm.delete_items([control])
    get_client().delete_item(TableName=table(), Key=control_item_key())


def test_a_released_job_before_its_deadline_still_needs_judge_stopped(participant, monkeypatch):
    from app.judge_job import claim_request, release_request
    from app.store import now_dt

    member, http = participant
    sess = Session.create(http)
    _judge_job(member, sess.sid, now_dt(), monkeypatch)
    db = get_client()
    db.update_item(
        **claim_request(member, sess.sid, "first", me="t/p", now=now_dt(), authorization_id="x")
    )
    db.update_item(**release_request(member, sess.sid, me="t/p", epoch=1, now=now_dt()))
    plan = wm.discover(member, None)
    assert plan.judge_active(wm.now_iso()) == [sess.sid]  # another worker may claim it (b)
    assert wm.main(["--member", member, *GO]) == 2
    assert wm.main(["--member", member, *GO, "--judge-stopped"]) == 0
    assert _jw(member, sess.sid) == [] and _queue(sess.sid) == []


def test_a_queue_pointer_names_a_session_no_other_record_names(participant, monkeypatch, capsys):
    from datetime import timedelta

    from app.store import now_dt

    member, http = participant
    sess = Session.create(http)
    _judge_job(member, sess.sid, now_dt() - timedelta(seconds=1000), monkeypatch)
    wm.delete_items(wm.query_pk(pk(member)))  # M# gone by hand, no tombstone
    assert wm.discover(member, None).session_ids == []

    assert wm.main(["--member", member]) == 0
    assert "  JW#JOB: 1" in capsys.readouterr().out
    # --session does not widen to other sessions' pointers.
    assert wm.discover(member, ["other-sid"]).judge_queue == []
    assert wm.main(["--member", member, *GO]) == 0
    assert _jw(member, sess.sid) == [] and _queue(sess.sid) == []


def test_a_pointer_only_session_is_found_again_after_a_failed_run(participant, monkeypatch):
    """The pointer goes before the JW# items: the tombstone keeps the session for a re-run."""
    from datetime import timedelta

    from app.judge_job import job_pk
    from app.store import now_dt

    member, http = participant
    sess = Session.create(http)
    _judge_job(member, sess.sid, now_dt() - timedelta(seconds=1000), monkeypatch)
    wm.delete_items(wm.query_pk(pk(member)))  # M# gone by hand, no tombstone
    real = wm.delete_items

    def fail_on_jw(items):
        if any(i["PK"]["S"].startswith(job_pk(member, "")) for i in items):
            raise RuntimeError("boom")
        return real(items)

    monkeypatch.setattr(wm, "delete_items", fail_on_jw)
    assert wm.main(["--member", member, *GO]) == 1
    assert _queue(sess.sid) == [] and len(_jw(member, sess.sid)) == 1
    [tomb] = _tombstones(member)
    assert tomb["status"]["S"] == "incomplete"
    assert [v["S"] for v in tomb["judge_session_ids"]["L"]] == [sess.sid]

    monkeypatch.setattr(wm, "delete_items", real)
    assert wm.main(["--member", member, *GO]) == 0
    assert _jw(member, sess.sid) == []


def test_scan_check_names_a_judge_partition_not_found_by_key(participant, monkeypatch, capsys):
    import scripts.usage_report as ur
    from app.judge_job import job_pk

    member, http = participant
    sess = Session.create(http)
    _judge_worked(member, sess.sid, monkeypatch)  # found by key: not listed
    orphan = {"PK": s(job_pk(member, "orphan-sid")), "SK": s("JOB")}
    get_client().put_item(TableName=table(), Item=orphan)
    desc = {"TableSizeBytes": 4096, "BillingModeSummary": {"BillingMode": "PAY_PER_REQUEST"}}
    monkeypatch.setattr(ur, "describe", lambda: desc)

    assert wm.main(["--member", member, "--scan-check"]) == 0
    out = capsys.readouterr().out
    assert "그 밖에 키에 이 참가자가 나오는 항목: 1개" in out
    assert f"  JW#{member}#orphan-sid JOB\n" in out
    assert "--session orphan-sid로 다시 실행하면 지웁니다." in out

    assert wm.main(["--member", member, "--session", "orphan-sid", *GO]) == 0
    assert _jw(member, "orphan-sid") == []
    assert wm.main(["--member", member, *GO]) == 0
