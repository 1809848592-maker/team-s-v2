from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime, timedelta

import pytest
from sqlalchemy import select

from app.models import LoginAttemptWindow
from app.services import auth

HEADERS = {"X-CSRF-Protection": "1"}
PASSWORD = "safe-test-password"


def _post(client, username="Researcher", password="incorrect-password"):
    return client.post(
        "/api/auth/login", json={"username": username, "password": password}, headers=HEADERS
    )


def test_failed_attempts_limit_registered_and_unknown_equally(auth_environment):
    client = auth_environment.client
    client.post(
        "/api/auth/register",
        json={"username": "Researcher", "password": PASSWORD},
        headers=HEADERS,
    )
    client.post("/api/auth/logout", headers=HEADERS)
    for name in ("Researcher", "missing-user"):
        for _ in range(10):
            assert _post(client, name).status_code == 401
        response = _post(client, name)
        assert response.status_code == 429
        assert 1 <= int(response.headers["retry-after"]) <= 900
    assert _post(client, "researcher", PASSWORD).status_code == 429
    with auth_environment.sessions() as db:
        windows = db.scalars(select(LoginAttemptWindow)).all()
        assert len(windows) == 2
        assert all(len(row.failures) == 10 for row in windows)
        assert all("Researcher" not in row.key_hash for row in windows)


def test_success_clears_failures_and_window_expires(auth_environment):
    client = auth_environment.client
    client.post(
        "/api/auth/register",
        json={"username": "Researcher", "password": PASSWORD},
        headers=HEADERS,
    )
    for _ in range(9):
        assert _post(client).status_code == 401
    assert _post(client, password=PASSWORD).status_code == 200
    with auth_environment.sessions() as db:
        assert db.scalars(select(LoginAttemptWindow)).all() == []
    for _ in range(10):
        assert _post(client).status_code == 401
    assert _post(client).status_code == 429
    with auth_environment.sessions() as db:
        row = db.scalar(select(LoginAttemptWindow))
        expired = datetime.now(UTC) - timedelta(minutes=16)
        row.failures = [expired.isoformat()] * 10
        row.last_failed_at = expired
        db.commit()
    assert _post(client, password=PASSWORD).status_code == 200


def test_limit_is_scoped_to_address(auth_environment):
    settings = auth_environment.client.app.state.settings
    with auth_environment.sessions() as db:
        auth.register(db, "Researcher", PASSWORD, settings)
    for _ in range(10):
        with auth_environment.sessions() as db:
            with pytest.raises(auth.InvalidCredentialsError):
                auth.login(db, "Researcher", "wrong-password", settings, client_ip="192.0.2.1")
    with auth_environment.sessions() as db:
        with pytest.raises(auth.LoginRateLimitedError):
            auth.login(db, "Researcher", PASSWORD, settings, client_ip="192.0.2.1")
    with auth_environment.sessions() as db:
        user, _ = auth.login(db, "Researcher", PASSWORD, settings, client_ip="192.0.2.2")
        assert user.username == "Researcher"


def test_concurrent_failures_cannot_bypass_limit(auth_environment):
    settings = auth_environment.client.app.state.settings

    def attempt(_):
        with auth_environment.sessions() as db:
            try:
                auth.login(db, "missing-user", "wrong-password", settings, client_ip="192.0.2.3")
            except auth.InvalidCredentialsError:
                return 401
            except auth.LoginRateLimitedError:
                return 429
        raise AssertionError("Unknown account unexpectedly logged in")

    with ThreadPoolExecutor(max_workers=12) as executor:
        outcomes = list(executor.map(attempt, range(12)))
    assert outcomes.count(401) == 10
    assert outcomes.count(429) == 2


def test_concurrent_expired_keys_are_cleaned_without_deadlock(auth_environment):
    settings = auth_environment.client.app.state.settings
    for name in ("stale-one", "stale-two"):
        with auth_environment.sessions() as db:
            with pytest.raises(auth.InvalidCredentialsError):
                auth.login(db, name, "wrong-password", settings, client_ip="192.0.2.4")
    expired = datetime.now(UTC) - timedelta(minutes=16)
    with auth_environment.sessions() as db:
        for row in db.scalars(select(LoginAttemptWindow)).all():
            row.failures = [expired.isoformat()]
            row.last_failed_at = expired
        db.commit()

    def attempt(name):
        with auth_environment.sessions() as db:
            with pytest.raises(auth.InvalidCredentialsError):
                auth.login(db, name, "wrong-password", settings, client_ip="192.0.2.4")

    with ThreadPoolExecutor(max_workers=2) as executor:
        list(executor.map(attempt, ("stale-one", "stale-two")))
