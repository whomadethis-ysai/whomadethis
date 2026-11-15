from functools import lru_cache
from pathlib import Path

from pydantic_settings import BaseSettings, SettingsConfigDict

REPO_ROOT = Path(__file__).resolve().parents[3]
CONTRACT_VERSION = "2.6.0"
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
    bedrock_model_id: str | None = None
    ai_rate_per_min: int = 10
    ai_rate_per_day: int = 200
    llm_timeout_sec: int = 25
    git_sha: str = "local"


@lru_cache
def get_settings() -> Settings:
    return Settings()
