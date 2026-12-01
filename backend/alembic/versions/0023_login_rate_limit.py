"""Limit repeated failed logins per account and client address.

Revision ID: 0023_login_rate_limit
Revises: 0022_plan_self_check
"""

import sqlalchemy as sa

from alembic import op

revision = "0023_login_rate_limit"
down_revision = "0022_plan_self_check"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        "login_attempt_windows",
        sa.Column("key_hash", sa.String(64), primary_key=True),
        sa.Column("failures", sa.JSON(), nullable=False),
        sa.Column("last_failed_at", sa.DateTime(timezone=True), nullable=False),
    )
    op.create_index(
        "ix_login_attempt_windows_last_failed_at", "login_attempt_windows", ["last_failed_at"]
    )


def downgrade():
    op.drop_index("ix_login_attempt_windows_last_failed_at", table_name="login_attempt_windows")
    op.drop_table("login_attempt_windows")
