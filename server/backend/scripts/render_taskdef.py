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
  These four add STUDY_VARIANTS, JUDGE_DISCLOSURE_ENABLED, REQUIRED_CONSENT_VERSION and
  STUDY_TEST_MEMBERS to the container environment of the study only; they are refused with
  --env pilot, whose task definition stays byte-identical.
"""

from __future__ import annotations  # the deploy runner's python3 may predate `str | None`

import argparse
import json
import re
import sys
from pathlib import Path

# These modules have no dependencies, so the deploy job's plain python3 can import them.
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from app.consent_version import (  # noqa: E402
    DEFAULT_STUDY_TEST_MEMBERS,
    check_required_consent_version,
    check_study_consent_version,
    parse_study_test_members,
)
from app.model_catalog import BY_ID, parse_choices  # noqa: E402
from app.research_viewers import parse_viewers  # noqa: E402
from app.study_variants import parse_study_variants  # noqa: E402

TEMPLATE = Path(__file__).resolve().parents[1] / "taskdef.template.json"
PLACEHOLDER = re.compile(r"\$\{([A-Z_]+)\}")
# Container variables only the study's task definition carries (added before GIT_SHA), so the
# pilot's rendering stays what it was.
STUDY_ONLY_ENV = (
    "STUDY_VARIANTS",
    "JUDGE_DISCLOSURE_ENABLED",
    "REQUIRED_CONSENT_VERSION",
    "STUDY_TEST_MEMBERS",
)
STUDY_FLAGS = (
    "--study-variants, --judge-disclosure-enabled, --required-consent-version and "
    "--study-test-members are study only"
)


def render(values: dict[str, str]) -> dict:
    text = TEMPLATE.read_text()
    missing = sorted({m for m in PLACEHOLDER.findall(text) if m not in values})
    if missing:
        raise SystemExit(f"missing values: {', '.join(missing)}")
    td = json.loads(PLACEHOLDER.sub(lambda m: json.dumps(values[m.group(1)])[1:-1], text))
    extra = [{"name": name, "value": values[name]} for name in STUDY_ONLY_ENV if name in values]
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
) -> dict:
    task, backend = outputs["task_settings"], outputs["github_actions_backend"]
    if not image.startswith(task["ecr_repository_url"] + ":"):
        raise SystemExit("image must be in this environment's ECR repository")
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
    elif (
        study_variants,
        judge_disclosure_enabled,
        required_consent_version,
        study_test_members,
    ) != (None,) * 4:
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


def main() -> None:
    p = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    p.add_argument("--env", required=True, choices=["pilot", "study"])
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
    a = p.parse_args()
    outputs = json.loads(Path(a.outputs).read_text())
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
    )
    print(json.dumps(render(values), indent=2))


if __name__ == "__main__":
    main()
