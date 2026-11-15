"""Fill taskdef.template.json for one environment (SPEC 3.2).

The environment's values come from `terraform output -json env` (server/infra/envs/<env>),
so nothing account-specific is committed:

    terraform -chdir=../infra/envs/pilot output -json env > /tmp/env.json
    uv run python -m scripts.render_taskdef --env pilot --outputs /tmp/env.json \\
        --image <ecr repo url>:<git sha> --git-sha <git sha> > /tmp/taskdef.json
    aws ecs register-task-definition --cli-input-json file:///tmp/taskdef.json

BEDROCK_MODEL_ID stays empty (mock answers) unless --bedrock-model-id is given.
"""

import argparse
import json
import re
from pathlib import Path

TEMPLATE = Path(__file__).resolve().parents[1] / "taskdef.template.json"
PLACEHOLDER = re.compile(r"\$\{([A-Z_]+)\}")


def render(values: dict[str, str]) -> dict:
    text = TEMPLATE.read_text()
    missing = sorted({m for m in PLACEHOLDER.findall(text) if m not in values})
    if missing:
        raise SystemExit(f"missing values: {', '.join(missing)}")
    return json.loads(PLACEHOLDER.sub(lambda m: json.dumps(values[m.group(1)])[1:-1], text))


def values_from(env: str, outputs: dict, image: str, git_sha: str, model: str) -> dict:
    task, backend = outputs["task_settings"], outputs["github_actions_backend"]
    if not image.startswith(task["ecr_repository_url"] + ":"):
        raise SystemExit("image must be in this environment's ECR repository")
    return {
        "FAMILY": f"cowrite-{env}-api",
        "APP_ENV": env,
        "AWS_REGION": "ap-northeast-2",
        "IMAGE": image,
        "GIT_SHA": git_sha,
        "BEDROCK_MODEL_ID": model,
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
    a = p.parse_args()
    outputs = json.loads(Path(a.outputs).read_text())
    values = values_from(a.env, outputs, a.image, a.git_sha, a.bedrock_model_id)
    print(json.dumps(render(values), indent=2))


if __name__ == "__main__":
    main()
