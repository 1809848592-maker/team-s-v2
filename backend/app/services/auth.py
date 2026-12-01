import hashlib
import json
import math
from datetime import UTC, datetime, timedelta

from sqlalchemy import delete, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.config import Settings
from app.events import record_event
from app.models import AuthSession, LoginAttemptWindow, User
from app.security import new_token, password_hash, token_hash, verify_password

COOKIE_NAME = "teams_v2_session"
# 未注册账号也执行一次相同的密码运算，避免以快速失败泄露账号存在性。
_DUMMY_HASH = password_hash("unused-password-for-timing")


class UsernameTakenError(Exception):
    pass


class InvalidCredentialsError(Exception):
    pass


class LoginRateLimitedError(Exception):
    def __init__(self, retry_after: int):
        self.retry_after = retry_after


class UnauthenticatedError(Exception):
    pass


def _create_session(db: Session, user: User, settings: Settings, previous_token: str | None) -> str:
    now = datetime.now(UTC)
    db.execute(delete(AuthSession).where(AuthSession.expires_at <= now))
    if previous_token:
        db.execute(delete(AuthSession).where(AuthSession.token_hash == token_hash(previous_token)))
    raw = new_token()
    db.add(
        AuthSession(
            token_hash=token_hash(raw),
            user_id=user.id,
            expires_at=now + timedelta(seconds=settings.session_ttl_seconds),
        )
    )
    return raw


def register(
    db: Session,
    username: str,
    password: str,
    settings: Settings,
    previous_token: str | None = None,
) -> tuple[User, str]:
    user = User(
        username=username, username_key=username.casefold(), password_hash=password_hash(password)
    )
    db.add(user)
    try:
        db.flush()
    except IntegrityError as error:
        db.rollback()
        raise UsernameTakenError from error
    raw = _create_session(db, user, settings, previous_token)
    record_event(
        db,
        actor_id=user.id,
        event_type="user_registered",
        object_type="user",
        object_id=user.id,
        details={"username": user.username},
    )
    db.commit()
    return user, raw


def login(
    db: Session,
    username: str,
    password: str,
    settings: Settings,
    previous_token: str | None = None,
    client_ip: str | None = None,
) -> tuple[User, str]:
    window = None
    now = datetime.now(UTC)
    if client_ip is not None:
        # Row locks serialize attempts from the same normalized account and address,
        # including concurrent first attempts. Only the hash is stored.
        key = hashlib.sha256(
            json.dumps([username.casefold(), client_ip], ensure_ascii=False).encode()
        ).hexdigest()
        # Cleanup must commit before locking the current key: otherwise two
        # requests could each hold a stale row the other needs.
        with Session(bind=db.get_bind()) as cleanup:
            expired = (
                select(LoginAttemptWindow.key_hash)
                .where(LoginAttemptWindow.last_failed_at <= now - timedelta(minutes=15))
                .limit(100)
                .with_for_update(skip_locked=True)
            )
            cleanup.execute(
                delete(LoginAttemptWindow).where(LoginAttemptWindow.key_hash.in_(expired))
            )
            cleanup.commit()
        db.execute(
            insert(LoginAttemptWindow)
            .values(key_hash=key, failures=[], last_failed_at=now)
            .on_conflict_do_nothing(index_elements=[LoginAttemptWindow.key_hash])
        )
        window = db.scalar(
            select(LoginAttemptWindow).where(LoginAttemptWindow.key_hash == key).with_for_update()
        )
        # The timestamp must be read after waiting for any concurrent attempt.
        now = datetime.now(UTC)
        failures = [
            stamp
            for stamp in window.failures
            if datetime.fromisoformat(stamp) > now - timedelta(minutes=15)
        ]
        if len(failures) >= 10:
            wait = datetime.fromisoformat(failures[0]) + timedelta(minutes=15) - now
            db.rollback()
            raise LoginRateLimitedError(max(1, math.ceil(wait.total_seconds())))
    user = db.scalar(select(User).where(User.username_key == username.casefold()))
    valid = verify_password(password, user.password_hash if user else _DUMMY_HASH)
    if not user or not valid:
        if window is not None:
            window.failures = [*failures, now.isoformat()]
            window.last_failed_at = now
            db.commit()
        raise InvalidCredentialsError
    if window is not None:
        db.delete(window)
    raw = _create_session(db, user, settings, previous_token)
    record_event(
        db, actor_id=user.id, event_type="user_logged_in", object_type="user", object_id=user.id
    )
    db.commit()
    return user, raw


def current_user(db: Session, raw: str | None) -> User:
    if not raw:
        raise UnauthenticatedError
    user = db.scalar(
        select(User)
        .join(AuthSession, AuthSession.user_id == User.id)
        .where(
            AuthSession.token_hash == token_hash(raw),
            AuthSession.expires_at > datetime.now(UTC),
        )
    )
    if not user:
        raise UnauthenticatedError
    return user


def logout(db: Session, raw: str | None) -> None:
    if raw:
        user_id = db.scalar(
            delete(AuthSession)
            .where(AuthSession.token_hash == token_hash(raw))
            .returning(AuthSession.user_id)
        )
        if user_id is not None:
            record_event(
                db,
                actor_id=user_id,
                event_type="user_logged_out",
                object_type="user",
                object_id=user_id,
            )
            db.commit()
