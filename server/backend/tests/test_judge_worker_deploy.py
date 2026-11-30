"""Judge worker deploy files (shell design draft section 8, M4/M5; no AWS, no Docker):
server/backend/Dockerfile (targets api and worker) and the root .dockerignore,
taskdef.judge-worker.template.json and render_taskdef --service judge-worker, the API's Judge
queue flags (the study rendering without them stays byte-identical), and the worker's Bedrock
permissions in Terraform (the two Judge models only, never another company's model).
The container smoke itself is tests/test_judge_worker_container.py (opt-in, needs Docker).
"""

from __future__ import annotations

import json
import re
import subprocess
import sys
from decimal import Decimal
from pathlib import Path

import pytest

from app import judge_job
from app.config import get_settings
from judge_worker import config as worker_config
from judge_worker import obs
from scripts import judge_converse, render_taskdef
from tests.test_aws import RENDER_OUTPUTS

BACKEND = Path(__file__).resolve().parents[1]
REPO = BACKEND.parents[1]
REPO_URL = RENDER_OUTPUTS["task_settings"]["ecr_repository_url"]
IMAGE = REPO_URL + ":abc123"
WORKER_IMAGE = REPO_URL + ":worker-abc123"
OUTPUTS = {
    **RENDER_OUTPUTS,
    "judge_worker": {"task_role_arn": "arn:worker-task", "log_group": "/ecs/cowrite-study-jw"},
}
STUDY_ARGS = (
    "--bedrock-model-id",
    "deepseek.v3.2",
    "--study-variants",
    '["junhyun-review","rubric-copyright"]',
    "--judge-disclosure-enabled",
    "true",
    "--research-viewers",
    "[]",
    "--required-consent-version",
    "study-consent-v1",
)
WORKER_ARGS = (
    "--bedrock-model-id",
    "deepseek.v3.2",
    "--judge-authorization-id",
    "lead-approval-2026-11-27",
    "--billable-transport",
    "explicitly-approved",
    "--judge-prices-file",
    "/srv/judge-prices.json",
)
OTHER_COMPANY = re.compile(r"anthropic|claude", re.IGNORECASE)


def _cli(tmp_path, env: str, image: str, *extra: str) -> subprocess.CompletedProcess:
    """The lead's call: plain python3 without the project's packages (-S)."""
    outputs = tmp_path / "outputs.json"
    outputs.write_text(json.dumps(OUTPUTS))
    script = BACKEND / "scripts" / "render_taskdef.py"
    args = ["--env", env, "--outputs", str(outputs), "--image", image, "--git-sha", "abc123"]
    return subprocess.run(
        [sys.executable, "-S", str(script), *args, *extra], capture_output=True, text=True
    )


def _env_of(taskdef: dict) -> dict:
    return {e["name"]: e["value"] for e in taskdef["containerDefinitions"][0]["environment"]}


# --- API task definition ----------------------------------------------------------------------


def test_study_api_rendering_is_byte_identical_without_the_judge_queue_flags(tmp_path):
    # tests/fixtures/taskdef-study.json was rendered by the script before --service and the
    # Judge queue flags existed (same arguments as the lead's deploy script).
    done = _cli(tmp_path, "study", IMAGE, *STUDY_ARGS)
    assert done.returncode == 0, done.stderr
    assert done.stdout == (BACKEND / "tests/fixtures/taskdef-study.json").read_text()
    done = _cli(tmp_path, "study", IMAGE, "--service", "api", *STUDY_ARGS)
    assert done.stdout == (BACKEND / "tests/fixtures/taskdef-study.json").read_text()


def test_study_api_takes_the_judge_queue_flags(tmp_path, monkeypatch):
    done = _cli(
        tmp_path,
        "study",
        IMAGE,
        *STUDY_ARGS,
        "--judge-enqueue-enabled",
        "true",
        "--judge-deadline-sec",
        "420",
    )
    assert done.returncode == 0, done.stderr
    names = [e["name"] for e in json.loads(done.stdout)["containerDefinitions"][0]["environment"]]
    assert names[-3:] == ["JUDGE_ENQUEUE_ENABLED", "JUDGE_DEADLINE_SEC", "GIT_SHA"]
    env = _env_of(json.loads(done.stdout))
    assert (env["JUDGE_ENQUEUE_ENABLED"], env["JUDGE_DEADLINE_SEC"]) == ("true", "420")
    # What the task definition carries is what the server accepts at startup.
    for name, value in env.items():
        monkeypatch.setenv(name, value)
    get_settings.cache_clear()
    try:
        settings = get_settings()
        assert settings.judge_enqueue_enabled is True and settings.judge_deadline_sec == 420
    finally:
        get_settings.cache_clear()


@pytest.mark.parametrize("value", ["true", "false"])
def test_study_api_takes_the_enqueue_test_only_flag(tmp_path, monkeypatch, value):
    """JUDGE_ENQUEUE_TEST_ONLY (#99 review, M6 isolation): rendered only when given, right after
    JUDGE_ENQUEUE_ENABLED, and read back by the server as given (default true when left out)."""
    done = _cli(
        tmp_path,
        "study",
        IMAGE,
        *STUDY_ARGS,
        "--judge-enqueue-enabled",
        "true",
        "--judge-enqueue-test-only",
        value,
    )
    assert done.returncode == 0, done.stderr
    names = [e["name"] for e in json.loads(done.stdout)["containerDefinitions"][0]["environment"]]
    assert names[-3:] == ["JUDGE_ENQUEUE_ENABLED", "JUDGE_ENQUEUE_TEST_ONLY", "GIT_SHA"]
    env = _env_of(json.loads(done.stdout))
    for name, item in env.items():
        monkeypatch.setenv(name, item)
    get_settings.cache_clear()
    try:
        assert get_settings().judge_enqueue_test_only is (value == "true")
    finally:
        get_settings.cache_clear()
    monkeypatch.delenv("JUDGE_ENQUEUE_TEST_ONLY")
    get_settings.cache_clear()
    try:
        assert get_settings().judge_enqueue_test_only is True
    finally:
        get_settings.cache_clear()
    pilot = _cli(tmp_path, "pilot", IMAGE, "--judge-enqueue-test-only", value)
    assert pilot.returncode != 0 and "study only" in pilot.stderr


@pytest.mark.parametrize(
    "extra, message",
    [
        (("--judge-enqueue-test-only", "yes"), "invalid choice"),
        (("--judge-deadline-sec", "0"), "1-3600"),
        (("--judge-deadline-sec", "3601"), "1-3600"),
        (("--judge-deadline-sec", "5m"), "1-3600"),
        (("--judge-enqueue-enabled", "yes"), "invalid choice"),
    ],
)
def test_study_api_refuses_bad_judge_queue_values(tmp_path, extra, message):
    done = _cli(tmp_path, "study", IMAGE, *STUDY_ARGS, *extra)
    assert done.returncode != 0 and message in done.stderr and done.stdout == ""


def test_judge_queue_flags_and_worker_flags_stay_out_of_other_renders(tmp_path):
    for extra in (("--judge-enqueue-enabled", "true"), ("--judge-deadline-sec", "300")):
        done = _cli(tmp_path, "pilot", IMAGE, *extra)
        assert done.returncode != 0 and "study only" in done.stderr
    done = _cli(tmp_path, "study", IMAGE, *STUDY_ARGS, "--worker-paused", "false")
    assert done.returncode != 0 and "judge-worker only" in done.stderr
    # The worker image is not an API image.
    done = _cli(tmp_path, "study", WORKER_IMAGE, *STUDY_ARGS)
    assert done.returncode != 0 and "--service judge-worker" in done.stderr


@pytest.mark.parametrize("method", ["judge-v1-2x2", "judge-b6-pnoexample-2x2"])
def test_study_api_takes_the_judge_method_flag(tmp_path, monkeypatch, method):
    """JUDGE_METHOD (the method of newly frozen JOBs): rendered only when given, before GIT_SHA,
    and read back by the server as given (default judge-v1-2x2 when left out)."""
    done = _cli(tmp_path, "study", IMAGE, *STUDY_ARGS, "--judge-method", method)
    assert done.returncode == 0, done.stderr
    names = [e["name"] for e in json.loads(done.stdout)["containerDefinitions"][0]["environment"]]
    assert names[-2:] == ["JUDGE_METHOD", "GIT_SHA"]
    env = _env_of(json.loads(done.stdout))
    assert env["JUDGE_METHOD"] == method
    for name, value in env.items():
        monkeypatch.setenv(name, value)
    get_settings.cache_clear()
    try:
        assert get_settings().judge_method == method
    finally:
        get_settings.cache_clear()
    pilot = _cli(tmp_path, "pilot", IMAGE, "--judge-method", method)
    assert pilot.returncode != 0 and "study only" in pilot.stderr
    worker = _cli(
        tmp_path,
        "study",
        WORKER_IMAGE,
        "--service",
        "judge-worker",
        *WORKER_ARGS,
        "--judge-method",
        method,
    )
    assert worker.returncode != 0 and "API flags" in worker.stderr


def test_study_api_refuses_an_unknown_judge_method(tmp_path):
    done = _cli(tmp_path, "study", IMAGE, *STUDY_ARGS, "--judge-method", "judge-b7-2x2")
    assert done.returncode != 0 and "invalid choice" in done.stderr and done.stdout == ""
    with pytest.raises(SystemExit, match="--judge-method"):
        render_taskdef.values_from(
            "study", OUTPUTS, IMAGE, "abc123", "deepseek.v3.2", judge_method="judge-b7-2x2"
        )


# --- worker task definition -------------------------------------------------------------------


def test_worker_rendering(tmp_path):
    done = _cli(tmp_path, "study", WORKER_IMAGE, "--service", "judge-worker", *WORKER_ARGS)
    assert done.returncode == 0, done.stderr
    td = json.loads(done.stdout)
    assert "${" not in done.stdout
    assert td["family"] == "cowrite-study-judge-worker"
    assert (td["cpu"], td["memory"]) == ("512", "1024")
    assert td["taskRoleArn"] == "arn:worker-task" and td["executionRoleArn"] == "arn:exec"
    (c,) = td["containerDefinitions"]
    assert c["name"] == "judge-worker" and c["image"] == WORKER_IMAGE and c["essential"]
    assert c["stopTimeout"] == 120 and c["linuxParameters"] == {"initProcessEnabled": True}
    assert "portMappings" not in c and "secrets" not in c  # no port, no origin-verify secret
    # Per-task liveness (#104): the heartbeat file obs.Heartbeat touches, judged per task.
    hc = c["healthCheck"]
    assert hc["command"][:2] == ["CMD", "/srv/server/backend/.venv/bin/python"]
    assert str(obs.HEARTBEAT_FILE) in hc["command"][-1] and "< 180" in hc["command"][-1]
    assert (hc["interval"], hc["retries"], hc["startPeriod"]) == (30, 3, 120)
    assert c["logConfiguration"]["options"]["awslogs-group"] == "/ecs/cowrite-study-jw"
    env = _env_of(td)
    assert env["APP_ENV"] == "study" and env["DDB_ENDPOINT_URL"] == ""
    assert env["JUDGE_TRANSPORT"] == "bedrock" and env["JUDGE_DISCLOSURE_ENABLED"] == "true"
    assert env["JUDGE_WORKER_PAUSED"] == "true"  # starts paused unless --worker-paused false
    assert env["COWRITE_JUDGE_BILLABLE_TRANSPORT"] == worker_config.BILLABLE_FLAG
    assert env["JUDGE_AUTHORIZATION_ID"] == "lead-approval-2026-11-27"
    assert env["BEDROCK_MODEL_ID"] == "deepseek.v3.2" and env["GIT_SHA"] == "abc123"
    # Nothing the worker never reads (tokens, config bucket, AI rate limits, study API lists).
    assert not {"TOKENS_PARAM_NAME", "CONFIG_BUCKET", "STUDY_VARIANTS", "AI_RATE_PER_MIN"} & set(
        env
    )
    # Every name the worker reads it reads unchanged (the constants are pinned in judge_job).
    assert not set(env) & set(worker_config.PINNED)
    done = _cli(
        tmp_path,
        "study",
        WORKER_IMAGE,
        "--service",
        "judge-worker",
        *WORKER_ARGS,
        "--worker-paused",
        "false",
    )
    assert _env_of(json.loads(done.stdout))["JUDGE_WORKER_PAUSED"] == "false"


KNOBS = (
    "--judge-per-model-concurrency",
    "5",
    "--judge-session-budget-usd",
    "4.5",
    "--judge-daily-cap-usd",
    "100",
)


def test_worker_settings_are_added_only_when_given(tmp_path, monkeypatch):
    plain = _cli(tmp_path, "study", WORKER_IMAGE, "--service", "judge-worker", *WORKER_ARGS)
    assert plain.returncode == 0, plain.stderr
    assert not set(render_taskdef.WORKER_OPTIONAL_ENV) & set(_env_of(json.loads(plain.stdout)))
    done = _cli(tmp_path, "study", WORKER_IMAGE, "--service", "judge-worker", *WORKER_ARGS, *KNOBS)
    assert done.returncode == 0, done.stderr
    td = json.loads(done.stdout)
    names = [e["name"] for e in td["containerDefinitions"][0]["environment"]]
    assert names[-4:] == [*render_taskdef.WORKER_OPTIONAL_ENV, "GIT_SHA"]
    rendered_env = _env_of(td)
    # Taking the three names out again gives the plain rendering back, byte for byte.
    env = td["containerDefinitions"][0]["environment"]
    env[:] = [e for e in env if e["name"] not in render_taskdef.WORKER_OPTIONAL_ENV]
    assert json.dumps(td, indent=2) == plain.stdout.rstrip("\n")
    # The same ceilings as the worker, which reads the values back.
    assert render_taskdef.WORKER_OPTIONAL_ENV == (
        "JUDGE_PER_MODEL_CONCURRENCY",
        "JUDGE_SESSION_BUDGET_USD",
        "JUDGE_DAILY_CAP_USD",
    )
    assert (judge_job.PER_MODEL_CONCURRENCY_MAX, judge_job.SESSION_BUDGET_MAX_USD) == (
        8,
        Decimal("10"),
    )
    assert judge_job.DAILY_CAP_MAX_USD == Decimal("100")
    for name, value in rendered_env.items():
        monkeypatch.setenv(name, value)
    monkeypatch.setenv("JUDGE_TRANSPORT", "fake")
    monkeypatch.setenv("APP_ENV", "local")
    get_settings.cache_clear()
    try:
        cfg = worker_config.load()
    finally:
        get_settings.cache_clear()
    assert (cfg.per_model_concurrency, cfg.session_budget_usd, cfg.daily_cap_usd) == (
        5,
        Decimal("4.5"),
        Decimal("100"),
    )


@pytest.mark.parametrize(
    "flag, value",
    [
        ("--judge-per-model-concurrency", "0"),
        ("--judge-per-model-concurrency", "9"),
        ("--judge-per-model-concurrency", "02"),
        ("--judge-session-budget-usd", "0"),
        ("--judge-session-budget-usd", "10.5"),
        ("--judge-session-budget-usd", "1e1"),
        ("--judge-daily-cap-usd", "100.01"),
        ("--judge-daily-cap-usd", "-1"),
    ],
)
def test_worker_settings_refuse_bad_values(tmp_path, flag, value):
    done = _cli(
        tmp_path, "study", WORKER_IMAGE, "--service", "judge-worker", *WORKER_ARGS, flag, value
    )
    assert done.returncode != 0 and flag in done.stderr and done.stdout == ""


def test_worker_settings_are_refused_for_the_api(tmp_path):
    done = _cli(tmp_path, "study", IMAGE, *STUDY_ARGS, "--judge-per-model-concurrency", "4")
    assert done.returncode != 0 and "judge-worker only" in done.stderr


def test_worker_rendering_is_what_the_worker_accepts(tmp_path, monkeypatch):
    """The rendered environment passes judge_worker.config.load (with a verified price file at
    the rendered path), i.e. the paid mode's three settings are all there."""
    prices = tmp_path / "prices.json"
    cards = [
        {
            **card,
            "status": "verified",
            "verified_on": "2026-11-27",
            "official_effective_date": "2026-11-25",
        }
        for card in worker_config.MOCK_PRICES
    ]
    prices.write_text(json.dumps(cards))
    args = [a if a != "/srv/judge-prices.json" else str(prices) for a in WORKER_ARGS]
    done = _cli(tmp_path, "study", WORKER_IMAGE, "--service", "judge-worker", *args)
    assert done.returncode == 0, done.stderr
    env = _env_of(json.loads(done.stdout))
    for name, value in env.items():
        monkeypatch.setenv(name, value)
    get_settings.cache_clear()
    try:
        cfg = worker_config.load()
    finally:
        get_settings.cache_clear()
    assert (cfg.app_env, cfg.transport, cfg.runner_mode) == ("study", "bedrock", "bedrock")
    assert cfg.paused_env is True and cfg.git_sha == "abc123"


@pytest.mark.parametrize("prices_state", ["missing", "provisional", "verified"])
def test_check_mode_refuses_a_rendering_without_a_verified_price_file(
    tmp_path, monkeypatch, capsys, prices_state
):
    """`python -m judge_worker --check` (run by the lead's deploy script in the built image before
    registering): a paused worker still loads the price file at start, so a missing or
    unverified file must fail here (exit 2), not as a crash loop on ECS."""
    from judge_worker.__main__ import main

    prices = tmp_path / "prices.verified.json"
    if prices_state != "missing":
        status = {
            "status": "verified",
            "verified_on": "2026-11-27",
            "official_effective_date": "2026-11-25",
        }
        cards = [
            {**card, **(status if prices_state == "verified" else {})}
            for card in worker_config.MOCK_PRICES
        ]
        prices.write_text(json.dumps(cards))
    args = [a if a != "/srv/judge-prices.json" else str(prices) for a in WORKER_ARGS]
    done = _cli(tmp_path, "study", WORKER_IMAGE, "--service", "judge-worker", *args)
    assert done.returncode == 0, done.stderr
    for name, value in _env_of(json.loads(done.stdout)).items():
        monkeypatch.setenv(name, value)
    get_settings.cache_clear()
    try:
        code = main(["--check"])
    finally:
        get_settings.cache_clear()
    err = capsys.readouterr().err
    if prices_state == "verified":
        assert code == 0 and err == ""
    else:
        assert code == 2 and "refused to start" in err
        assert ("prices.verified.json" in err) if prices_state == "missing" else ("verified" in err)


@pytest.mark.parametrize(
    "env, image, drop, add, message",
    [
        ("pilot", WORKER_IMAGE, None, (), "study only"),
        ("study", IMAGE, None, (), "worker-<git sha>"),
        ("study", REPO_URL + ":worker-other", None, (), "worker-<git sha>"),
        ("study", WORKER_IMAGE, "--judge-authorization-id", (), "--judge-authorization-id"),
        ("study", WORKER_IMAGE, "--billable-transport", (), "explicitly-approved"),
        ("study", WORKER_IMAGE, "--judge-prices-file", (), "--judge-prices-file"),
        ("study", WORKER_IMAGE, "--bedrock-model-id", (), "--bedrock-model-id"),
        ("study", WORKER_IMAGE, None, ("--study-variants", "[]"), "API flags"),
        ("study", WORKER_IMAGE, None, ("--research-viewers", '["member4"]'), "API flags"),
        ("study", WORKER_IMAGE, None, ("--judge-enqueue-enabled", "true"), "API flags"),
    ],
)
def test_worker_rendering_refuses(tmp_path, env, image, drop, add, message):
    args = list(WORKER_ARGS)
    if drop:
        at = args.index(drop)
        del args[at : at + 2]
    done = _cli(tmp_path, env, image, "--service", "judge-worker", *args, *add)
    assert done.returncode != 0 and message in done.stderr and done.stdout == ""


def test_worker_rendering_needs_the_terraform_outputs():
    outputs = dict(RENDER_OUTPUTS)  # before judge_worker.tf was applied
    with pytest.raises(SystemExit, match="judge_worker"):
        render_taskdef.worker_values_from(
            "study",
            outputs,
            WORKER_IMAGE,
            "abc123",
            "deepseek.v3.2",
            "a",
            "explicitly-approved",
            "/p",
        )


# --- image ------------------------------------------------------------------------------------


def test_dockerfile_targets_and_context():
    text = (BACKEND / "Dockerfile").read_text()
    stages = re.findall(r"^FROM (\S+) AS (\S+)$", text, re.MULTILINE)
    assert [name for _, name in stages] == ["backend", "judge-bundle", "worker", "api"]
    # Node 24 pinned by digest, same Debian release as python:3.14-slim (trixie).
    node = re.search(r"^ARG NODE_IMAGE=(\S+)$", text, re.MULTILINE).group(1)
    assert re.fullmatch(r"node:24-trixie-slim@sha256:[0-9a-f]{64}", node)
    # python base pinned by digest too, and used by the backend stage.
    py = re.search(r"^ARG PYTHON_IMAGE=(\S+)$", text, re.MULTILINE).group(1)
    assert re.fullmatch(r"python:3\.14-slim@sha256:[0-9a-f]{64}", py)
    assert stages[0] == ("${PYTHON_IMAGE}", "backend")
    assert "backend-deploy.yml" not in text and "merged to main" not in text
    worker = text[text.index("AS worker") : text.index("AS api")]
    assert "USER app" in worker and "EXPOSE" not in worker
    assert '"-m", "judge_worker"' in worker
    # B6: the bundle stage embeds the P-noexample prompt from its vendored path, and the worker
    # build runs the adapter selftest (vendor pins + phase1 case 1 golden) under the image Python.
    bundle = text[text.index("AS judge-bundle") : text.index("AS worker")]
    assert (
        "COPY server/backend/judge_worker/bottom_up/handoff/prompts/P-noexample.system.txt "
        "/src/server/backend/judge_worker/bottom_up/handoff/prompts/"
    ) in bundle
    assert "RUN .venv/bin/python -I -B judge_worker/bottom_up/adapter.py selftest" in worker
    assert worker.index("COPY server/backend/judge_worker ./judge_worker") < worker.index(
        "adapter.py selftest"
    )
    # Every repository path the stages copy is let in by the root .dockerignore.
    allowed = [
        line[1:].rstrip("/")
        for line in (REPO / ".dockerignore").read_text().splitlines()
        if line.startswith("!")
    ]
    sources = []
    for line in text.splitlines():
        if line.startswith("COPY ") and "--from=" not in line:
            sources += line.split()[1:-1]
    assert sources
    for source in sources:
        assert (REPO / source).exists(), source
        assert any(source == a or source.startswith(a + "/") for a in allowed), source
    assert (REPO / ".dockerignore").read_text().splitlines()[2] == "*"  # deny by default
    assert not (BACKEND / ".dockerignore").exists()  # the old server/backend context is gone
    # ECS Exec is not enabled for the worker: the image comments must not send the lead there.
    tf = (REPO / "server/infra/modules/cowrite-env/judge_worker.tf").read_text()
    if "enable_execute_command" not in tf:
        assert "ssmmessages" not in tf
        assert "/ ECS Exec" not in text and "from ECS Exec" not in text
        assert "ECS Exec is not enabled" in text


def test_worker_template_has_no_api_parts():
    td = json.loads((BACKEND / "taskdef.judge-worker.template.json").read_text())
    (c,) = td["containerDefinitions"]
    assert "portMappings" not in c and "secrets" not in c
    assert td["family"] == "${FAMILY}" and c["stopTimeout"] == 120


# --- models: the two Judge models only ---------------------------------------------------------


def test_worker_bedrock_permissions_are_the_two_judge_models_only():
    tf = (REPO / "server/infra/modules/cowrite-env/judge_worker.tf").read_text()
    block = re.search(r"judge_bedrock_model_arns = \[(.*?)\]", tf, re.DOTALL).group(1)
    arns = re.findall(r'"([^"]+)"', block)
    nova, deepseek = (model_id for model_id, _region in worker_config.MODEL_BY_KEY.values())
    assert set(judge_converse.MODELS) == {nova, deepseek}
    bare = nova.removeprefix("global.")
    assert sorted(arns) == sorted(
        [
            f"arn:aws:bedrock:ap-northeast-2:*:inference-profile/{nova}",
            f"arn:aws:bedrock:*::foundation-model/{bare}",
            f"arn:aws:bedrock:::foundation-model/{bare}",
            f"arn:aws:bedrock:{judge_converse.MODELS[deepseek]}::foundation-model/{deepseek}",
        ]
    )
    # The task role's only Bedrock statement uses that list; no wildcard model.
    assert tf.count("bedrock:") == tf.count("arn:aws:bedrock:") + 1
    assert "foundation-model/*" not in tf and "inference-profile/*" not in tf
    # No S3 delete for the worker (decision 9).
    assert '"s3:DeleteObject"' not in tf and '"s3:*"' not in tf


def test_no_other_company_model_in_the_worker_deploy_files():
    files = [
        BACKEND / "Dockerfile",
        REPO / ".dockerignore",
        BACKEND / "taskdef.judge-worker.template.json",
        BACKEND / "scripts/render_taskdef.py",
        BACKEND / "scripts/judge_converse.py",
        REPO / "server/infra/modules/cowrite-env/judge_worker.tf",
        REPO / "server/infra/envs/study/main.tf",
        *sorted((BACKEND / "judge_worker").glob("*.py")),
    ]
    for path in files:
        assert not OTHER_COMPANY.search(path.read_text()), path


def test_price_card_file_matches_the_models():
    # The image's JUDGE_PRICES_FILE: one card per Judge model/region. It stays "provisional"
    # until the lead checks it against https://aws.amazon.com/bedrock/pricing/ and sets
    # status "verified" + verified_on; the paid worker refuses to start before that.
    import json

    from judge_worker import config as worker_config

    cards = json.loads((BACKEND / "judge_worker" / "prices.verified.json").read_text())
    worker_config.check_prices(cards, verified=False)
    for card in cards:
        for key in ("input_usd_per_million", "output_usd_per_million"):
            assert re.fullmatch(r"\d+(\.\d{1,6})?", card[key])
        assert card["status"] in ("provisional", "verified")
        if card["status"] == "verified":
            assert card["verified_on"] and card["official_effective_date"]


def test_check_mode_lists_both_methods_and_the_b6_selftest(monkeypatch, capsys):
    """`python -m judge_worker --check` in local fake mode: both Judge methods with their system
    prompt hashes, the vendored handoff pins and the adapter selftest (phase1 case 1)."""
    from judge_worker.__main__ import main

    monkeypatch.setattr(get_settings(), "judge_disclosure_enabled", True)
    lines: list[dict] = []
    previous = obs.set_sink(lambda line: lines.append(json.loads(line)))
    try:
        assert main(["--check"]) == 0
    finally:
        obs.set_sink(previous)
    (ok,) = [line for line in lines if line["event"] == "config_ok"]
    assert ok["methods"] == {
        "judge-v1-2x2": "6580e43f563832257c3fade3d4accc2f21e978352ddcf563d8b298ee02ebe246",
        "judge-b6-pnoexample-2x2": (
            "f07f7bdc02adf30bb16aaf4943463dd8190a27349af123acd8fa499aa1ff07b7"
        ),
    }
    vendor = ok["b6_vendor"]
    assert vendor["selftest_b6_sha256"] == (
        "36fc87ddf5789613d36d5e77de496499e6f56940d5509605ceedfd4b1572edab"
    )
    assert vendor["package_files_sha256"].startswith("762f18bc")
    assert vendor["prompt_sha256"] == ok["methods"]["judge-b6-pnoexample-2x2"]
    assert capsys.readouterr().err == ""


def test_check_mode_refuses_a_failing_b6_selftest(monkeypatch, capsys):
    from judge_worker import __main__ as entry

    monkeypatch.setattr(get_settings(), "judge_disclosure_enabled", True)
    monkeypatch.setattr(entry, "B6_ADAPTER", BACKEND / "judge_worker/bottom_up/missing.py")
    assert entry.main(["--check"]) == 2
    assert "B6 adapter selftest failed" in capsys.readouterr().err
