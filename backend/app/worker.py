"""短事务领取任务，在有硬超时的子进程里执行审核。"""

import json
import logging
import multiprocessing
import os
import signal
import time
from collections.abc import Callable
from dataclasses import dataclass
from datetime import UTC, datetime
from multiprocessing.connection import Connection
from queue import Empty, Queue
from threading import Event, Thread

from sqlalchemy.orm import Session

from app.review.debug_records import LocalReviewDebugStore, ReviewDebugError
from app.review.project_linkage import run_project_linkage_review
from app.review.runner import DeliveryReviewInput, PipelineNotReadyError, run_delivery_review
from app.services import project_linkage
from app.services.llm_usage import QuotaExceededError
from app.services.model_disclosure import ModelConsentRequiredError
from app.services.review_jobs import claim_next, complete_job, fail_job

logger = logging.getLogger(__name__)

_MAX_RESULT_BYTES = 64 * 1024
_POLL_SECONDS = 0.05
ReviewHandler = Callable[[DeliveryReviewInput], dict]


@dataclass(frozen=True)
class _ExecutionResult:
    result: dict | None = None
    error_code: str | None = None
    stopped: bool = False
    retry_at: datetime | None = None


def _error_message(code: str) -> bytes:
    return json.dumps({"kind": "error", "error_code": code}).encode("utf-8")


def _execute_child(sender: Connection, handler: ReviewHandler, review: DeliveryReviewInput) -> None:
    # 审核器及第三方库的正文、异常和密钥不能通过 stdout/stderr 进入服务日志。
    try:
        with open(os.devnull, "w") as sink:
            os.dup2(sink.fileno(), 1)
            os.dup2(sink.fileno(), 2)
        result = handler(review)
        if not isinstance(result, dict):
            raise TypeError
        message = json.dumps(
            {"kind": "result", "result": result}, ensure_ascii=True, allow_nan=False
        ).encode("utf-8")
        if len(message) > _MAX_RESULT_BYTES:
            message = _error_message("execution_error")
    except PipelineNotReadyError:
        message = _error_message("pipeline_not_ready")
    except ModelConsentRequiredError:
        message = _error_message("consent_required")
    except QuotaExceededError as error:
        if not isinstance(error.retry_at, datetime) or error.retry_at.tzinfo is None:
            message = _error_message("execution_error")
        else:
            message = json.dumps(
                {
                    "kind": "error",
                    "error_code": "quota_exceeded",
                    "retry_at": error.retry_at.astimezone(UTC).isoformat(),
                }
            ).encode("utf-8")
    except BaseException:
        message = _error_message("execution_error")
    try:
        sender.send_bytes(message)
    except (BrokenPipeError, EOFError, OSError):
        pass
    finally:
        sender.close()


def _receive_result(
    receiver: Connection, results: Queue[_ExecutionResult], finished: Event
) -> None:
    outcome = _ExecutionResult(error_code="execution_error")
    try:
        while not finished.is_set():
            if receiver.poll(_POLL_SECONDS):
                # recv_bytes 在残缺帧上可能等待；独立接收线程不会阻塞硬超时和停止信号。
                message = json.loads(receiver.recv_bytes(_MAX_RESULT_BYTES))
                if isinstance(message, dict):
                    if message.get("kind") == "result" and isinstance(message.get("result"), dict):
                        outcome = _ExecutionResult(result=message["result"])
                    elif message.get("kind") == "error" and message.get("error_code") in {
                        "pipeline_not_ready",
                        "execution_error",
                        "quota_exceeded",
                        "consent_required",
                    }:
                        code = message["error_code"]
                        retry_at = None
                        if code == "quota_exceeded":
                            value = message.get("retry_at")
                            if not isinstance(value, str) or len(value) > 40:
                                raise ValueError
                            retry_at = datetime.fromisoformat(value)
                            if retry_at.tzinfo is None:
                                raise ValueError
                            retry_at = retry_at.astimezone(UTC)
                        outcome = _ExecutionResult(error_code=code, retry_at=retry_at)
                break
        else:
            return
    except (EOFError, OSError, ValueError, TypeError, RecursionError):
        pass
    if not finished.is_set():
        results.put_nowait(outcome)


def _run_handler(
    handler: ReviewHandler,
    review: DeliveryReviewInput,
    timeout_seconds: float,
    stopped: Event,
) -> _ExecutionResult:
    if stopped.is_set():
        return _ExecutionResult(stopped=True)
    context = multiprocessing.get_context("spawn")
    receiver, sender = context.Pipe(duplex=False)
    process = context.Process(target=_execute_child, args=(sender, handler, review))
    results: Queue[_ExecutionResult] = Queue(maxsize=1)
    finished = Event()
    reader = Thread(target=_receive_result, args=(receiver, results, finished), daemon=True)
    started = False
    reader_started = False
    deadline = time.monotonic() + timeout_seconds
    try:
        process.start()
        started = True
        # 父进程必须关闭写端；子进程崩溃或被杀后，接收端才能可靠得到 EOF。
        sender.close()
        reader.start()
        reader_started = True
        while True:
            if stopped.is_set():
                return _ExecutionResult(stopped=True)
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                return _ExecutionResult(error_code="timeout")
            try:
                outcome = results.get(timeout=min(_POLL_SECONDS, remaining))
                if stopped.is_set():
                    return _ExecutionResult(stopped=True)
                if time.monotonic() >= deadline:
                    return _ExecutionResult(error_code="timeout")
                return outcome
            except Empty:
                pass
    except Exception:
        return _ExecutionResult(error_code="execution_error")
    finally:
        finished.set()
        sender.close()
        if started:
            if process.is_alive():
                process.terminate()
            process.join(timeout=1)
            if process.is_alive():
                process.kill()
                process.join(timeout=1)
        if reader_started:
            reader.join(timeout=1)
        receiver.close()
        if not started or not process.is_alive():
            process.close()


def run_once(
    sessions: Callable[[], Session],
    *,
    handler: ReviewHandler = run_delivery_review,
    timeout_seconds: float = 1200,
    lease_grace_seconds: float = 30,
    max_attempts: int = 3,
    retry_delay_seconds: float = 5,
    stopped: Event | None = None,
) -> bool:
    stopped = stopped if stopped is not None else Event()
    if stopped.is_set():
        return False
    with sessions() as db:
        claim = claim_next(
            db,
            timeout_seconds=timeout_seconds,
            lease_grace_seconds=lease_grace_seconds,
            max_attempts=max_attempts,
            retry_delay_seconds=retry_delay_seconds,
        )
        # 即使没有可领取项，过期租约的恢复也需要提交。
        db.commit()
    if claim is None:
        return False
    review = DeliveryReviewInput(
        job_id=claim.job_id,
        delivery_id=claim.delivery_id,
        project_id=claim.project_id,
        attempt=claim.attempt,
        workflow_revision=claim.workflow_revision,
    )
    outcome = _run_handler(handler, review, timeout_seconds, stopped)
    if outcome.stopped or stopped.is_set():
        # 停止只结束子进程，保留租约；重启后由持久队列恢复，不能伪造审核失败。
        return True
    with sessions() as db:
        if outcome.result is not None:
            complete_job(db, claim, outcome.result, retry_delay_seconds=retry_delay_seconds)
        else:
            code = outcome.error_code or "execution_error"
            fail_job(
                db,
                claim,
                code,
                retryable=code != "pipeline_not_ready",
                retry_delay_seconds=retry_delay_seconds,
                retry_at=outcome.retry_at,
            )
        db.commit()
    return True


def main() -> None:
    # 导入 worker 和生成 spawn 子进程不会初始化数据库或读取本机配置。
    from app.config import get_settings
    from app.db import SessionLocal, engine

    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    stopped = Event()

    def stop(signum: int, frame: object) -> None:
        stopped.set()

    signal.signal(signal.SIGTERM, stop)
    signal.signal(signal.SIGINT, stop)
    settings = get_settings()
    debug_store = LocalReviewDebugStore(settings.review_debug_path)
    next_debug_cleanup = 0.0
    prefer_project = False
    logger.info("后台审核 worker 已启动")
    try:
        while not stopped.is_set():
            if time.monotonic() >= next_debug_cleanup:
                try:
                    debug_store.purge_expired()
                except ReviewDebugError:
                    logger.warning("审核调试记录清理暂时失败，将在下一周期重试")
                next_debug_cleanup = time.monotonic() + 3600
            try:
                # 两条持久队列轮流优先；任一类任务持续到达都不会饿死另一类。
                turns = (
                    (run_project_once, run_once) if prefer_project else (run_once, run_project_once)
                )
                prefer_project = not prefer_project
                processed = False
                for turn in turns:
                    processed = turn(
                        SessionLocal,
                        timeout_seconds=settings.review_job_timeout_seconds,
                        lease_grace_seconds=settings.review_job_lease_grace_seconds,
                        max_attempts=settings.review_job_max_attempts,
                        retry_delay_seconds=settings.review_job_retry_delay_seconds,
                        stopped=stopped,
                    )
                    if processed:
                        break
            except Exception:
                logger.warning("后台任务暂时无法处理，将重试；详细异常不写入日志")
                processed = False
            if not processed:
                stopped.wait(settings.worker_poll_seconds)
    finally:
        engine.dispose()
        logger.info("Worker 已停止")


def run_project_once(
    sessions,
    *,
    handler=run_project_linkage_review,
    timeout_seconds=1200,
    lease_grace_seconds=30,
    max_attempts=3,
    retry_delay_seconds=5,
    stopped=None,
):
    """项目队列共享相同硬超时和停止行为，不借用任何交付状态。"""
    stopped = stopped if stopped is not None else Event()
    if stopped.is_set():
        return False
    with sessions() as db:
        claim = project_linkage.claim_next(
            db,
            timeout_seconds=timeout_seconds,
            lease_grace_seconds=lease_grace_seconds,
            max_attempts=max_attempts,
            retry_delay_seconds=retry_delay_seconds,
        )
        db.commit()
    if claim is None:
        return False
    outcome = _run_handler(handler, claim, timeout_seconds, stopped)
    if outcome.stopped or stopped.is_set():
        return True
    with sessions() as db:
        if outcome.result is not None:
            project_linkage.complete_job(
                db, claim, outcome.result, retry_delay_seconds=retry_delay_seconds
            )
        else:
            # Project linkage has a separate error contract; retain its existing
            # generic handling until it gains a dedicated consent failure state.
            code = outcome.error_code or "execution_error"
            if code == "consent_required":
                code = "execution_error"
            project_linkage.fail_job(
                db,
                claim,
                code,
                retryable=outcome.error_code not in {"pipeline_not_ready", "consent_required"},
                retry_delay_seconds=retry_delay_seconds,
                retry_at=outcome.retry_at,
            )
        db.commit()
    return True


if __name__ == "__main__":
    main()
