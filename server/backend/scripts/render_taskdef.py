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
"""

import argparse
import json
import re
import sys
from pathlib import Path

# These two modules have no dependencies, so the deploy job's plain python3 can import them.
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from app.model_catalog import parse_choices  # noqa: E402
from app.research_viewers import parse_viewers  # noqa: E402

TEMPLATE = Path(__file__).resolve().parents[1] / "taskdef.template.json"
PLACEHOLDER = re.compile(r"\$\{([A-Z_]+)\}")


def render(values: dict[str, str]) -> dict:
    text = TEMPLATE.read_text()
    missing = sorted({m for m in PLACEHOLDER.findall(text) if m not in values})
    if missing:
        raise SystemExit(f"missing values: {', '.join(missing)}")
    return json.loads(PLACEHOLDER.sub(lambda m: json.dumps(values[m.group(1)])[1:-1], text))


def values_from(
    env: str,
    outputs: dict,
    image: str,
    git_sha: str,
    model: str,
    model_choices: str = "",
    research_viewers: str = "[]",
) -> dict:
    task, backend = outputs["task_settings"], outputs["github_actions_backend"]
    if not image.startswith(task["ecr_repository_url"] + ":"):
        raise SystemExit("image must be in this environment's ECR repository")
    if model_choices.strip() and env != "pilot":
        raise SystemExit("--bedrock-model-choices is pilot only")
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
    )
    print(json.dumps(render(values), indent=2))


if __name__ == "__main__":
    main()
