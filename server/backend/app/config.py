from functools import lru_cache
from pathlib import Path

from pydantic import field_validator, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

from app.consent_version import (
    DEFAULT_STUDY_TEST_MEMBERS,
    check_required_consent_version,
    check_study_consent_version,
    check_study_test_members,
)
from app.judge_methods import JUDGE_METHODS
from app.model_catalog import BY_ID, parse_choices
from app.research_viewers import check_viewers
from app.study_variants import check_study_variants

REPO_ROOT = Path(__file__).resolve().parents[3]
CONTRACT_VERSION = "2.30.0"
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
    # Automatic Judge wait (results UI -judge-ab-v7, contract 2.28.0; app/judge_job.py). The JOB
    # written at the Chapter freeze closes JUDGE_DEADLINE_SEC after the freeze (deadline_at).
    # Provisional 300 s until the paid measurement run (design 1.3).
    judge_deadline_sec: int = 300
    # Whether the JOB is put on the worker queue (worker_expected=true + JUDGEQ pointer). Off by
    # default: the JOB is still written (worker_expected=false) and the wait ends at the deadline
    # the same way for A and B, with end_reason worker_disabled; no worker ever claims it.
    judge_enqueue_enabled: bool = False
    # While the queue is on in the study, only test sessions (META is_test, STUDY_TEST_MEMBERS)
    # may start a v7 session or put a JOB on the queue (#99 review: the M6 paid run comes before
    # participants get v7). Default true; set false (render_taskdef --judge-enqueue-test-only
    # false) only when v7 opens to participants. Ignored outside APP_ENV=study.
    judge_enqueue_test_only: bool = True
    # The method a newly frozen JOB names (JOB.method, part of its job_key). Default V1, so the
    # V1 job_key and run_id stay byte for byte; judge-b6-pnoexample-2x2 sends the vendored B6
    # wire with the P-noexample prompt. Any other value refuses the start.
    judge_method: str = "judge-v1-2x2"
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
    # Variants that may start sessions in the study (POST /sessions, contract 2.25.0): a JSON
    # list of variant names. Default [] -> nobody can start one. Ignored outside APP_ENV=study.
    study_variants: list[str] = []
    # Consent version a participant must have agreed to (PUT /participant/consent) before
    # POST /sessions in the study (contract 2.26.0). Default "" -> not enforced. Ignored outside
    # APP_ENV=study.
    required_consent_version: str = ""
    # The study's test accounts (JSON list of member ids, contract 2.26.0): their sessions skip
    # the consent, onboarding and onboarding-variant checks (STUDY_VARIANTS still applies) and get
    # META is_test=true. Ignored outside APP_ENV=study.
    study_test_members: list[str] = list(DEFAULT_STUDY_TEST_MEMBERS)
    # The deployed commit (render_taskdef --git-sha). Unset locally ("local").
    git_sha: str = "local"

    @field_validator("bedrock_model_choices")
    @classmethod
    def check_model_choices(cls, v: str | None) -> str | None:
        parse_choices(v)
        return v

    @field_validator("judge_deadline_sec")
    @classmethod
    def check_judge_deadline(cls, v: int) -> int:
        if not 1 <= v <= 3600:
            raise ValueError("JUDGE_DEADLINE_SEC must be 1-3600 seconds")
        return v

    @field_validator("judge_method")
    @classmethod
    def check_judge_method(cls, v: str) -> str:
        if v not in JUDGE_METHODS:
            raise ValueError(f"JUDGE_METHOD must be one of {', '.join(JUDGE_METHODS)}")
        return v

    @field_validator("research_viewers")
    @classmethod
    def check_research_viewers(cls, v: list[str]) -> list[str]:
        return check_viewers(v)

    @field_validator("study_variants")
    @classmethod
    def check_study_variant_names(cls, v: list[str]) -> list[str]:
        return check_study_variants(v)

    @field_validator("required_consent_version")
    @classmethod
    def check_required_consent(cls, v: str) -> str:
        return check_required_consent_version(v)

    @field_validator("study_test_members")
    @classmethod
    def check_test_members(cls, v: list[str]) -> list[str]:
        return check_study_test_members(v)

    @model_validator(mode="after")
    def study_consent_is_approved(self) -> Settings:
        # The study asks only for a consent text in APPROVED_CONSENTS (app/consent_version.py).
        if self.app_env == "study":
            check_study_consent_version(self.required_consent_version)
        return self

    @model_validator(mode="after")
    def model_choices_pilot_only(self) -> Settings:
        # The study keeps one model for every request (research condition, AGENTS 7.4).
        if self.app_env == "study" and parse_choices(self.bedrock_model_choices):
            raise ValueError("BEDROCK_MODEL_CHOICES is pilot only (APP_ENV=study)")
        return self

    @model_validator(mode="after")
    def study_needs_a_catalog_model(self) -> Settings:
        # The study never answers with the mock model, and its one model must be a reviewed
        # catalog entry (its region and parameters are known): refuse to start otherwise.
        if self.app_env == "study" and (self.bedrock_model_id or "") not in BY_ID:
            raise ValueError(
                "APP_ENV=study needs BEDROCK_MODEL_ID set to a model of app/model_catalog.py, "
                f"got {self.bedrock_model_id!r}"
            )
        return self

    @property
    def server_git_sha(self) -> str:
        """GIT_SHA as stored in session META, AI REQ and METRICS records (contract 2.27.0): the
        deployed commit, "" when the server runs without one (local default "local")."""
        return "" if self.git_sha in ("", "local") else self.git_sha

    @property
    def is_local(self) -> bool:
        return self.app_env == "local"

    def study_variant_allowed(self, variant: str) -> bool:
        """POST /sessions: in the study only the listed variants start sessions."""
        return self.app_env != "study" or variant in self.study_variants

    @property
    def enforced_consent_version(self) -> str:
        """POST /sessions: the consent version required in the study, "" when not enforced."""
        return self.required_consent_version if self.app_env == "study" else ""

    @property
    def is_study(self) -> bool:
        return self.app_env == "study"

    def is_study_test_member(self, member_id: str) -> bool:
        """The study's test accounts (STUDY_TEST_MEMBERS); always False outside the study."""
        return self.app_env == "study" and member_id in self.study_test_members

    def judge_enqueue_allowed(self, *, is_test: bool) -> bool:
        """Whether a v7 session may start and its frozen JOB go on the worker queue: the queue is
        on (JUDGE_ENQUEUE_ENABLED) and, in the study while JUDGE_ENQUEUE_TEST_ONLY, the session
        is a test session (META is_test)."""
        if not self.judge_enqueue_enabled:
            return False
        return not (self.app_env == "study" and self.judge_enqueue_test_only) or is_test

    @property
    def reopen_allowed(self) -> bool:
        return self.app_env != "study" if self.allow_reopen is None else self.allow_reopen


@lru_cache
def get_settings() -> Settings:
    return Settings()
