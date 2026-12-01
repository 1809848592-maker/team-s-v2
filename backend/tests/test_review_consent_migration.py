"""The consent error constraint can be upgraded and safely downgraded."""

import importlib.util
import os
from pathlib import Path
from uuid import uuid4

import pytest
from alembic.migration import MigrationContext
from alembic.operations import Operations
from sqlalchemy import create_engine, text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.schema import CreateSchema, DropSchema


def test_consent_error_migration_round_trip():
    database_url = os.environ.get("TEST_DATABASE_URL")
    if not database_url:
        pytest.skip("Set TEST_DATABASE_URL to an isolated PostgreSQL test database")
    engine = create_engine(database_url)
    schema = f"test_consent_migration_{uuid4().hex}"
    migration_path = Path(__file__).parents[1] / "alembic/versions/0024_review_consent_error.py"
    spec = importlib.util.spec_from_file_location("review_consent_migration", migration_path)
    migration = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(migration)
    try:
        with engine.begin() as connection:
            connection.execute(CreateSchema(schema))
            connection.execute(text(f'SET LOCAL search_path TO "{schema}"'))
            connection.execute(text("""
                CREATE TABLE review_jobs (last_error varchar(32),
                    CONSTRAINT ck_review_jobs_error CHECK (last_error IS NULL OR last_error IN
                    ('pipeline_not_ready', 'execution_error', 'timeout', 'lease_expired',
                     'stale_workflow', 'quota_exceeded')))
            """))
            connection.execute(text("INSERT INTO review_jobs VALUES ('execution_error')"))
            with Operations.context(MigrationContext.configure(connection)):
                migration.upgrade()
                connection.execute(text("INSERT INTO review_jobs VALUES ('consent_required')"))
                migration.downgrade()
            values = connection.execute(text("SELECT last_error FROM review_jobs")).scalars().all()
            assert values == ["execution_error", None]
            with pytest.raises(IntegrityError), connection.begin_nested():
                connection.execute(text("INSERT INTO review_jobs VALUES ('consent_required')"))
    finally:
        with engine.begin() as connection:
            connection.execute(DropSchema(schema, cascade=True, if_exists=True))
        engine.dispose()
