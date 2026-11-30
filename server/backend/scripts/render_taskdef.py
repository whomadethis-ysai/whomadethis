"""Fill taskdef.template.json for one environment (SPEC 3.2).

The environment's values come from `terraform output -json env` (server/infra/envs/<env>),
so nothing account-specific is committed:

    terraform -chdir=../infra/envs/pilot output -json env > /tmp/env.json
    uv run python -m scripts.render_taskdef --env pilot --outputs /tmp/env.json \\
        --image <ecr repo url>:<git sha> --git-sha <git sha> > /tmp/taskdef.json
    aws ecs register-task-definition --cli-input-json file:///tmp/taskdef.json

BEDROCK_MODEL_ID stays empty (mock answers) unless --bedrock-model-id is given.
BEDROCK_MODEL_CHOICES stays empty (no model picker) unless --bedrock-model-choices is given
("*" or comma-separated ids from app/model_catalog.py; pilot only).
RESEARCH_VIEWERS stays [] (nobody reads the shared research dashboard) unless
--research-viewers is given: a JSON list of member ids, e.g. '["member2","member4"]'.

The study (--env study; outputs from `terraform -chdir=../infra/envs/study output -json env`,
kept by the lead as STUDY_ENV_OUTPUTS) is rendered by hand, never by GitHub Actions:
  - --bedrock-model-id is required and must be in app/model_catalog.py (the server refuses to
    start otherwise); --bedrock-model-choices is refused.
  - --study-variants: JSON list of the variants that may start sessions (STUDY_VARIANTS,
    default [] = none), e.g. '["junhyun-review","rubric-copyright"]'.
  - --judge-disclosure-enabled true|false: the Chapter v6 Judge A/B consent (default false).
  - --required-consent-version: the consent version a participant must have agreed to (and chosen
    a writing method under) before starting a session (REQUIRED_CONSENT_VERSION, default "" = not
    enforced), e.g. 'study-consent-v1'. It must be in app/consent_version.py APPROVED_CONSENTS
    (the server refuses to start otherwise), which never holds a placeholder text. Set it when the
    onboarding screens and the approved wording ship.
  - --study-test-members: JSON list of test accounts that skip the consent and onboarding checks
    and whose sessions get META is_test=true (STUDY_TEST_MEMBERS, default
    '["lead","member1","member2","member3","member4"]').
  - --judge-enqueue-enabled true|false: put frozen sessions on the Judge worker queue
    (JUDGE_ENQUEUE_ENABLED; turn on only after the worker runs, design 8 "켜는 순서").
  - --judge-enqueue-test-only true|false: while the queue is on, only test sessions (META
    is_test) may start v7 and be queued (JUDGE_ENQUEUE_TEST_ONLY, server default true). Set false
    only when v7 opens to participants (server/infra/README.md "켜는 순서").
  - --judge-deadline-sec: seconds from the Chapter freeze to the JOB deadline (JUDGE_DEADLINE_SEC,
    1-3600). The three are left out of the task definition unless given (server default: off,
    test only, 300).
  - --judge-method judge-v1-2x2|judge-b6-pnoexample-2x2: the Judge method a newly frozen JOB
    names (JUDGE_METHOD; left out unless given, server default judge-v1-2x2).
  These add STUDY_VARIANTS, JUDGE_DISCLOSURE_ENABLED, REQUIRED_CONSENT_VERSION,
  STUDY_TEST_MEMBERS (and the Judge queue and method settings when given) to the container
  environment of the study only; they are refused with --env pilot, whose task definition stays
  byte-identical.

--service judge-worker (study only) renders taskdef.judge-worker.template.json instead: the Judge
worker (python -m judge_worker), image <ecr repo url>:worker-<git sha> from the same repository,
512 CPU / 1024 MB, stopTimeout 120, init process, no port, the module's `judge_worker` outputs
(task role, log group). It needs, all at once (the worker refuses to start otherwise):
  --judge-authorization-id <id>               the lead's written approval of the paid runs
  --billable-transport explicitly-approved    COWRITE_JUDGE_BILLABLE_TRANSPORT
  --judge-prices-file <path in the image>     verified price cards of both Judge models
and starts paused (JUDGE_WORKER_PAUSED=true) unless --worker-paused false: resuming takes this
and `judge_control --resume` (CONTROL). The API-only flags are refused with it. Optional, added to
the environment only when given (left out, the rendering is byte for byte what it was):
  --judge-per-model-concurrency 1-8           JUDGE_PER_MODEL_CONCURRENCY (worker default 2)
  --judge-session-budget-usd <= 10            JUDGE_SESSION_BUDGET_USD (worker default 1.00)
  --judge-daily-cap-usd <= 100                JUDGE_DAILY_CAP_USD (worker default 30; CONTROL
                                              daily_cap_usd still lowers it)
"""

from __future__ import annotations  # the deploy runner's python3 may predate `str | None`

import argparse
import json
import re
import sys
from decimal import Decimal
from pathlib import Path

# These modules have no dependencies, so the deploy job's plain python3 can import them.
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from app.consent_version import (  # noqa: E402
    DEFAULT_STUDY_TEST_MEMBERS,
    check_required_consent_version,
    check_study_consent_version,
    parse_study_test_members,
)
from app.judge_methods import JUDGE_METHODS  # noqa: E402
from app.model_catalog import BY_ID, parse_choices  # noqa: E402
from app.research_viewers import parse_viewers  # noqa: E402
from app.study_variants import parse_study_variants  # noqa: E402

TEMPLATE = Path(__file__).resolve().parents[1] / "taskdef.template.json"
WORKER_TEMPLATE = Path(__file__).resolve().parents[1] / "taskdef.judge-worker.template.json"
WORKER_TAG_PREFIX = "worker-"
BILLABLE_FLAG = "explicitly-approved"  # same as judge_worker.config.BILLABLE_FLAG
PLACEHOLDER = re.compile(r"\$\{([A-Z_]+)\}")
# Container variables only the study's task definition carries (added before GIT_SHA), so the
# pilot's rendering stays what it was.
STUDY_ONLY_ENV = (
    "STUDY_VARIANTS",
    "JUDGE_DISCLOSURE_ENABLED",
    "REQUIRED_CONSENT_VERSION",
    "STUDY_TEST_MEMBERS",
    "JUDGE_ENQUEUE_ENABLED",
    "JUDGE_ENQUEUE_TEST_ONLY",
    "JUDGE_DEADLINE_SEC",
    "JUDGE_METHOD",
)
# Optional Judge worker settings: in the worker task definition only when given, so a rendering
# without them stays byte for byte what it was. Checked again by judge_worker/config.py at start.
WORKER_OPTIONAL_ENV = (
    "JUDGE_PER_MODEL_CONCURRENCY",
    "JUDGE_SESSION_BUDGET_USD",
    "JUDGE_DAILY_CAP_USD",
)
STUDY_FLAGS = (
    "--study-variants, --judge-disclosure-enabled, --required-consent-version, "
    "--study-test-members, --judge-enqueue-enabled, --judge-enqueue-test-only, "
    "--judge-deadline-sec and --judge-method are study only"
)


def render(values: dict[str, str], template: Path = TEMPLATE) -> dict:
    text = template.read_text()
    missing = sorted({m for m in PLACEHOLDER.findall(text) if m not in values})
    if missing:
        raise SystemExit(f"missing values: {', '.join(missing)}")
    td = json.loads(PLACEHOLDER.sub(lambda m: json.dumps(values[m.group(1)])[1:-1], text))
    names = STUDY_ONLY_ENV + WORKER_OPTIONAL_ENV
    extra = [{"name": name, "value": values[name]} for name in names if name in values]
    if extra:
        environment = td["containerDefinitions"][0]["environment"]
        at = next(i for i, e in enumerate(environment) if e["name"] == "GIT_SHA")
        environment[at:at] = extra
    return td


def values_from(
    env: str,
    outputs: dict,
    image: str,
    git_sha: str,
    model: str,
    model_choices: str = "",
    research_viewers: str = "[]",
    study_variants: str | None = None,
    judge_disclosure_enabled: str | None = None,
    required_consent_version: str | None = None,
    study_test_members: str | None = None,
    judge_enqueue_enabled: str | None = None,
    judge_deadline_sec: str | None = None,
    judge_enqueue_test_only: str | None = None,
    judge_method: str | None = None,
) -> dict:
    task, backend = outputs["task_settings"], outputs["github_actions_backend"]
    if not image.startswith(task["ecr_repository_url"] + ":"):
        raise SystemExit("image must be in this environment's ECR repository")
    if image.split(":")[-1].startswith(WORKER_TAG_PREFIX):
        raise SystemExit("worker-<sha> is the Judge worker image (--service judge-worker)")
    if model_choices.strip() and env != "pilot":
        raise SystemExit("--bedrock-model-choices is pilot only")
    study = {}
    if env == "study":
        # Same rule as the server's startup check (app/config.py), so a bad value fails here.
        if model not in BY_ID:
            raise SystemExit(
                "--env study needs --bedrock-model-id with a model of app/model_catalog.py"
            )
        try:
            names = parse_study_variants("[]" if study_variants is None else study_variants)
        except ValueError as e:
            raise SystemExit(f"--study-variants: {e}") from e
        judge = "false" if judge_disclosure_enabled is None else judge_disclosure_enabled
        if judge not in ("true", "false"):
            raise SystemExit("--judge-disclosure-enabled must be true or false")
        try:
            consent = check_study_consent_version(
                check_required_consent_version(required_consent_version or "")
            )
        except ValueError as e:
            raise SystemExit(f"--required-consent-version: {e}") from e
        try:
            testers = parse_study_test_members(
                json.dumps(DEFAULT_STUDY_TEST_MEMBERS)
                if study_test_members is None
                else study_test_members
            )
        except ValueError as e:
            raise SystemExit(f"--study-test-members: {e}") from e
        study = {
            "STUDY_VARIANTS": json.dumps(names, separators=(",", ":")),
            "JUDGE_DISCLOSURE_ENABLED": judge,
            "REQUIRED_CONSENT_VERSION": consent,
            "STUDY_TEST_MEMBERS": json.dumps(testers, ensure_ascii=False, separators=(",", ":")),
        }
        # Left out unless given, so a study rendering without them stays what it was.
        if judge_enqueue_enabled is not None:
            if judge_enqueue_enabled not in ("true", "false"):
                raise SystemExit("--judge-enqueue-enabled must be true or false")
            study["JUDGE_ENQUEUE_ENABLED"] = judge_enqueue_enabled
        if judge_enqueue_test_only is not None:
            if judge_enqueue_test_only not in ("true", "false"):
                raise SystemExit("--judge-enqueue-test-only must be true or false")
            study["JUDGE_ENQUEUE_TEST_ONLY"] = judge_enqueue_test_only
        if judge_deadline_sec is not None:
            # Same range as the server's startup check (app/config.py check_judge_deadline).
            if not re.fullmatch(r"[1-9][0-9]{0,3}", judge_deadline_sec) or not (
                1 <= int(judge_deadline_sec) <= 3600
            ):
                raise SystemExit("--judge-deadline-sec must be 1-3600 seconds")
            study["JUDGE_DEADLINE_SEC"] = judge_deadline_sec
        if judge_method is not None:
            # Same list as the server's startup check (app/config.py check_judge_method).
            if judge_method not in JUDGE_METHODS:
                raise SystemExit(f"--judge-method must be one of {', '.join(JUDGE_METHODS)}")
            study["JUDGE_METHOD"] = judge_method
    elif (
        study_variants,
        judge_disclosure_enabled,
        required_consent_version,
        study_test_members,
        judge_enqueue_enabled,
        judge_deadline_sec,
        judge_enqueue_test_only,
        judge_method,
    ) != (None,) * 8:
        raise SystemExit(STUDY_FLAGS)
    try:
        parse_choices(model_choices)  # fail here, not when the new task starts
    except ValueError as e:
        raise SystemExit(str(e)) from e
    try:
        viewers = parse_viewers(research_viewers)  # same check as the server's startup
    except ValueError as e:
        raise SystemExit(f"--research-viewers: {e}") from e
    return {
        "FAMILY": f"cowrite-{env}-api",
        "APP_ENV": env,
        "AWS_REGION": "ap-northeast-2",
        "IMAGE": image,
        "GIT_SHA": git_sha,
        "BEDROCK_MODEL_ID": model,
        "BEDROCK_MODEL_CHOICES": model_choices,
        "RESEARCH_VIEWERS": json.dumps(viewers, ensure_ascii=False, separators=(",", ":")),
        "TASK_EXEC_ROLE_ARN": backend["TASK_EXEC_ROLE_ARN"],
        "TASK_ROLE_ARN": backend["TASK_ROLE_ARN"],
        "DDB_TABLE": task["ddb_table"],
        "DATA_BUCKET": task["data_bucket"],
        "CONFIG_BUCKET": task["config_bucket"],
        "TOKENS_PARAM_NAME": task["tokens_param_name"],
        "ORIGIN_VERIFY_ARN": task["origin_verify_arn"],
        "LOG_GROUP": task["log_group"],
        **study,
    }


def worker_values_from(
    env: str,
    outputs: dict,
    image: str,
    git_sha: str,
    model: str,
    authorization_id: str | None,
    billable_transport: str | None,
    prices_file: str | None,
    worker_paused: str = "true",
    per_model_concurrency: str | None = None,
    session_budget_usd: str | None = None,
    daily_cap_usd: str | None = None,
) -> dict:
    """Values of taskdef.judge-worker.template.json (--service judge-worker, study only)."""
    if env != "study":
        raise SystemExit("--service judge-worker is study only")
    task, backend = outputs["task_settings"], outputs["github_actions_backend"]
    worker = outputs.get("judge_worker") or {}
    if not worker.get("task_role_arn") or not worker.get("log_group"):
        raise SystemExit("outputs have no judge_worker block (apply judge_worker.tf first)")
    if image != f"{task['ecr_repository_url']}:{WORKER_TAG_PREFIX}{git_sha}":
        raise SystemExit("image must be <this environment's ECR repository>:worker-<git sha>")
    if model not in BY_ID:
        raise SystemExit(
            "--env study needs --bedrock-model-id with a model of app/model_catalog.py"
        )
    if not (authorization_id or "").strip():
        raise SystemExit("--judge-authorization-id is required for the Judge worker")
    if billable_transport != BILLABLE_FLAG:
        raise SystemExit(f"--billable-transport must be {BILLABLE_FLAG}")
    if not (prices_file or "").startswith("/"):
        raise SystemExit("--judge-prices-file must be an absolute path inside the image")
    if worker_paused not in ("true", "false"):
        raise SystemExit("--worker-paused must be true or false")
    optional: dict[str, str] = {}
    if per_model_concurrency is not None:
        if not re.fullmatch(r"[1-8]", per_model_concurrency):
            raise SystemExit("--judge-per-model-concurrency must be 1-8")
        optional["JUDGE_PER_MODEL_CONCURRENCY"] = per_model_concurrency
    for flag, name, value, ceiling in (
        ("--judge-session-budget-usd", "JUDGE_SESSION_BUDGET_USD", session_budget_usd, "10"),
        ("--judge-daily-cap-usd", "JUDGE_DAILY_CAP_USD", daily_cap_usd, "100"),
    ):
        if value is None:
            continue
        # Plain decimal strings only (no exponent); the same ceilings as app.judge_job.
        if not re.fullmatch(r"(0|[1-9][0-9]*)(\.[0-9]{1,6})?", value) or Decimal(value) > Decimal(
            ceiling
        ):
            raise SystemExit(f"{flag} must be a decimal USD amount up to {ceiling}")
        if name == "JUDGE_SESSION_BUDGET_USD" and Decimal(value) == 0:
            raise SystemExit(f"{flag} must be above 0")
        optional[name] = value
    return {
        "FAMILY": f"cowrite-{env}-judge-worker",
        "APP_ENV": env,
        "AWS_REGION": "ap-northeast-2",
        "IMAGE": image,
        "GIT_SHA": git_sha,
        "BEDROCK_MODEL_ID": model,
        "JUDGE_AUTHORIZATION_ID": authorization_id.strip(),
        "COWRITE_JUDGE_BILLABLE_TRANSPORT": billable_transport,
        "JUDGE_PRICES_FILE": prices_file,
        "JUDGE_WORKER_PAUSED": worker_paused,
        "TASK_EXEC_ROLE_ARN": backend["TASK_EXEC_ROLE_ARN"],
        "TASK_ROLE_ARN": worker["task_role_arn"],
        "DDB_TABLE": task["ddb_table"],
        "DATA_BUCKET": task["data_bucket"],
        "LOG_GROUP": worker["log_group"],
        **optional,
    }


# API-only flags and their argparse defaults: refused with --service judge-worker when changed.
API_ONLY = {
    "bedrock_model_choices": "",
    "research_viewers": "[]",
    "study_variants": None,
    "judge_disclosure_enabled": None,
    "required_consent_version": None,
    "study_test_members": None,
    "judge_enqueue_enabled": None,
    "judge_deadline_sec": None,
    "judge_enqueue_test_only": None,
    "judge_method": None,
}
WORKER_ONLY = {
    "judge_authorization_id": None,
    "billable_transport": None,
    "judge_prices_file": None,
    "worker_paused": None,
    "judge_per_model_concurrency": None,
    "judge_session_budget_usd": None,
    "judge_daily_cap_usd": None,
}


def main() -> None:
    p = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    p.add_argument("--env", required=True, choices=["pilot", "study"])
    p.add_argument(
        "--service",
        default="api",
        choices=["api", "judge-worker"],
        help="api (default) or judge-worker (study only)",
    )
    p.add_argument("--outputs", required=True, help="terraform output -json env")
    p.add_argument("--image", required=True)
    p.add_argument("--git-sha", required=True)
    p.add_argument("--bedrock-model-id", default="")
    p.add_argument(
        "--bedrock-model-choices", default="", help='"*" or comma-separated ids; empty = off'
    )
    p.add_argument(
        "--research-viewers",
        default="[]",
        help='JSON list of member ids who may read the research dashboard; "[]" = nobody',
    )
    p.add_argument(
        "--study-variants",
        default=None,
        help='study only: JSON list of variants that may start sessions; "[]" (default) = none',
    )
    p.add_argument(
        "--judge-disclosure-enabled",
        default=None,
        choices=["true", "false"],
        help="study only: Chapter v6 Judge A/B consent (default false)",
    )
    p.add_argument(
        "--required-consent-version",
        default=None,
        help='study only: approved consent version required before POST /sessions; "" = off',
    )
    p.add_argument(
        "--study-test-members",
        default=None,
        help="study only: JSON list of test accounts that skip the consent and onboarding "
        "checks (default lead and member1-member4)",
    )
    p.add_argument(
        "--judge-enqueue-enabled",
        default=None,
        choices=["true", "false"],
        help="study only: put frozen sessions on the Judge worker queue (default: left out = off)",
    )
    p.add_argument(
        "--judge-enqueue-test-only",
        default=None,
        choices=["true", "false"],
        help="study only: while the queue is on, only test sessions (META is_test) start v7 "
        "and are queued (default: left out = true)",
    )
    p.add_argument(
        "--judge-deadline-sec",
        default=None,
        help="study only: JOB deadline after the Chapter freeze, 1-3600 s (left out = 300)",
    )
    p.add_argument(
        "--judge-method",
        default=None,
        choices=list(JUDGE_METHODS),
        help="study only: the Judge method of newly frozen JOBs (left out = judge-v1-2x2)",
    )
    p.add_argument("--judge-authorization-id", default=None, help="judge-worker only")
    p.add_argument("--billable-transport", default=None, help="judge-worker only")
    p.add_argument("--judge-prices-file", default=None, help="judge-worker only")
    p.add_argument(
        "--worker-paused",
        default=None,
        choices=["true", "false"],
        help="judge-worker only: JUDGE_WORKER_PAUSED (default true)",
    )
    p.add_argument(
        "--judge-per-model-concurrency",
        default=None,
        help="judge-worker only: converse calls in flight per model, 1-8 (left out = 2)",
    )
    p.add_argument(
        "--judge-session-budget-usd",
        default=None,
        help="judge-worker only: spend reserved per session, up to 10 (left out = 1.00)",
    )
    p.add_argument(
        "--judge-daily-cap-usd",
        default=None,
        help="judge-worker only: the worker's UTC-day cap, up to 100 (left out = 30); the "
        "CONTROL daily_cap_usd (judge_control --daily-cap) still lowers it",
    )
    a = p.parse_args()
    outputs = json.loads(Path(a.outputs).read_text())
    if a.service == "judge-worker":
        if any(getattr(a, name) != default for name, default in API_ONLY.items()):
            raise SystemExit("API flags are not taken with --service judge-worker")
        values = worker_values_from(
            a.env,
            outputs,
            a.image,
            a.git_sha,
            a.bedrock_model_id,
            a.judge_authorization_id,
            a.billable_transport,
            a.judge_prices_file,
            a.worker_paused or "true",
            a.judge_per_model_concurrency,
            a.judge_session_budget_usd,
            a.judge_daily_cap_usd,
        )
        print(json.dumps(render(values, WORKER_TEMPLATE), indent=2))
        return
    if any(getattr(a, name) != default for name, default in WORKER_ONLY.items()):
        raise SystemExit(
            "--judge-authorization-id, --billable-transport, --judge-prices-file, "
            "--worker-paused and the --judge-per-model-concurrency, --judge-session-budget-usd, "
            "--judge-daily-cap-usd settings are --service judge-worker only"
        )
    values = values_from(
        a.env,
        outputs,
        a.image,
        a.git_sha,
        a.bedrock_model_id,
        a.bedrock_model_choices,
        a.research_viewers,
        a.study_variants,
        a.judge_disclosure_enabled,
        a.required_consent_version,
        a.study_test_members,
        a.judge_enqueue_enabled,
        a.judge_deadline_sec,
        a.judge_enqueue_test_only,
        a.judge_method,
    )
    print(json.dumps(render(values), indent=2))


if __name__ == "__main__":
    main()
