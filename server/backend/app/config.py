from functools import lru_cache
from pathlib import Path

from pydantic import field_validator, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

from app.model_catalog import parse_choices
from app.research_viewers import check_viewers

REPO_ROOT = Path(__file__).resolve().parents[3]
CONTRACT_VERSION = "2.24.0"
BACKEND_VERSION = "0.2.0"


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", extra="ignore")

    app_env: str = "local"
    aws_region: str = "ap-northeast-2"
    ddb_table: str = "cowrite-local"
    ddb_endpoint_url: str | None = "http://localhost:8001"
    cors_allow_origins: list[str] = ["http://localhost:3000"]
    # JSON {"<sha256 of token>": "<member_id>"}; unset in local env -> built-in dev tokens.
    tokens_local_json: str | None = None
    buttons_local_dir: str = str(REPO_ROOT / "editor" / "variants")
    # Local stand-in for the S3 data bucket.
    data_local_dir: str = str(REPO_ROOT / "server" / ".local-blobs")
    # Deployed environments (APP_ENV other than local), SPEC 4.7. Empty -> the local stand-ins.
    data_bucket: str | None = None
    config_bucket: str | None = None
    tokens_param_name: str | None = None
    origin_verify_header: str | None = None
    judge_disclosure_enabled: bool = False
    judge_standard_pilot_enabled: bool = False
    bedrock_model_id: str | None = None
    # Pilot-only model picker: "*" (whole catalog) or comma-separated ids from
    # app/model_catalog.py. Unset -> off. Unknown ids stop the server at startup.
    bedrock_model_choices: str | None = None
    bedrock_max_concurrency: int = 4
    ai_rate_per_min: int = 10
    ai_rate_per_day: int = 200
    llm_timeout_sec: int = 25
    # "다시 고치기" from the self-assessment back to writing (SPEC 5.3). Unset -> on everywhere
    # except the study, which decides it separately.
    allow_reopen: bool | None = None
    # Members who may read the shared research dashboard snapshot (GET /research/dashboard,
    # contract 2.23.0): a JSON list of member ids. Default [] -> nobody, in every environment.
    research_viewers: list[str] = []
    git_sha: str = "local"

    @field_validator("bedrock_model_choices")
    @classmethod
    def check_model_choices(cls, v: str | None) -> str | None:
        parse_choices(v)
        return v

    @field_validator("research_viewers")
    @classmethod
    def check_research_viewers(cls, v: list[str]) -> list[str]:
        return check_viewers(v)

    @model_validator(mode="after")
    def model_choices_pilot_only(self) -> Settings:
        # The study keeps one model for every request (research condition, AGENTS 7.4).
        if self.app_env == "study" and parse_choices(self.bedrock_model_choices):
            raise ValueError("BEDROCK_MODEL_CHOICES is pilot only (APP_ENV=study)")
        return self

    @property
    def is_local(self) -> bool:
        return self.app_env == "local"

    @property
    def reopen_allowed(self) -> bool:
        return self.app_env != "study" if self.allow_reopen is None else self.allow_reopen


@lru_cache
def get_settings() -> Settings:
    return Settings()
