"""Record missing project consent as an explicit review failure.

Revision ID: 0024_review_consent_error
Revises: 0023_login_rate_limit
"""
from alembic import op

revision = "0024_review_consent_error"
down_revision = "0023_login_rate_limit"
branch_labels = None
depends_on = None


def upgrade():
    op.drop_constraint("ck_review_jobs_error", "review_jobs", type_="check")
    op.create_check_constraint(
        "ck_review_jobs_error", "review_jobs",
        "last_error IS NULL OR last_error IN ('pipeline_not_ready', 'execution_error', "
        "'timeout', 'lease_expired', 'stale_workflow', 'quota_exceeded', 'consent_required')",
    )


def downgrade():
    # Do not misrepresent recorded consent failures as a different historical cause.
    op.execute("UPDATE review_jobs SET last_error = NULL WHERE last_error = 'consent_required'")
    op.drop_constraint("ck_review_jobs_error", "review_jobs", type_="check")
    op.create_check_constraint(
        "ck_review_jobs_error", "review_jobs",
        "last_error IS NULL OR last_error IN ('pipeline_not_ready', 'execution_error', "
        "'timeout', 'lease_expired', 'stale_workflow', 'quota_exceeded')",
    )
