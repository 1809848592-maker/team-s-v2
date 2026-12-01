"""默认执行预算应覆盖单段交付审核的模型与数据库时限。"""

import tomllib
from pathlib import Path

from app.config import Settings
from app.review.citations import DATABASE_BUDGET_SECONDS


def test_default_budget_covers_single_pass_and_repairs(monkeypatch):
    monkeypatch.delenv("REVIEW_JOB_TIMEOUT_SECONDS", raising=False)
    monkeypatch.delenv("REVIEW_JOB_LEASE_GRACE_SECONDS", raising=False)
    settings = Settings(_env_file=None)
    path = Path(__file__).resolve().parents[1] / "app/review/models.toml"
    with path.open("rb") as stream:
        reviewers = tomllib.load(stream)["reviewers"]
    names = ("spec_compliance", "citation_extract", "citation_alignment", "logic", "linkage")
    bounded_calls = 2 * sum(reviewers[name]["timeout_seconds"] for name in names)
    assert settings.review_job_timeout_seconds > bounded_calls + DATABASE_BUDGET_SECONDS
    assert settings.review_job_lease_grace_seconds >= 5
