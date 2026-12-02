import asyncio
from collections import OrderedDict
from dataclasses import dataclass
import json
import threading
import time
from typing import Any, AsyncIterator, Literal
import uuid

from fastapi import Request

LiveSlotKind = Literal["ai_draft", "omr_result"]

DRAFT_TTL_SECONDS = 30 * 60  # 30 menit
MAX_ACTIVE_SLOTS = 200
MAX_SAVED_DRAFT_IDS = 500
MAX_SUBSCRIBERS_PER_EXAM = 5
MAX_TOTAL_SUBSCRIBERS = 100
HEARTBEAT_SECONDS = 20.0


@dataclass
class LiveSlot:
    draft_id: str
    kind: LiveSlotKind
    payload: dict[str, Any]
    updated_at: float


def _format_sse(event: dict[str, Any]) -> str:
    data = json.dumps(event, ensure_ascii=False, separators=(",", ":"))
    return f"data: {data}\n\n"


class LiveSyncHub:
    """Hub sinkronisasi real-time ringan (1 draf aktif per ruang kerja & ujian)."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._slots: OrderedDict[tuple[str, int], LiveSlot] = OrderedDict()
        self._saved_ids: OrderedDict[str, float] = OrderedDict()
        self._subscribers: dict[
            tuple[str, int], set[tuple[asyncio.AbstractEventLoop, asyncio.Queue[str | None]]]
        ] = {}
        self._is_shutting_down = False

    def _evict_expired_locked(self, now: float) -> None:
        expired_keys = [
            key
            for key, slot in self._slots.items()
            if now - slot.updated_at > DRAFT_TTL_SECONDS
        ]
        for key in expired_keys:
            self._slots.pop(key, None)

        while len(self._slots) > MAX_ACTIVE_SLOTS:
            self._slots.popitem(last=False)

        while len(self._saved_ids) > MAX_SAVED_DRAFT_IDS:
            self._saved_ids.popitem(last=False)

    @staticmethod
    def _enqueue_message(queue: asyncio.Queue[str | None], message: str | None) -> None:
        if queue.full():
            try:
                queue.get_nowait()
            except asyncio.QueueEmpty:
                pass
        try:
            queue.put_nowait(message)
        except asyncio.QueueFull:
            pass

    def _broadcast_locked(self, key: tuple[str, int], event: dict[str, Any]) -> None:
        subs = list(self._subscribers.get(key, ()))
        if not subs:
            return
        formatted = _format_sse(event)
        for loop, queue in subs:
            if not loop.is_closed():
                loop.call_soon_threadsafe(self._enqueue_message, queue, formatted)

    def publish_scan(
        self,
        teacher_code: str,
        exam_id: int,
        kind: LiveSlotKind,
        payload: dict[str, Any],
    ) -> str:
        draft_id = uuid.uuid4().hex
        enriched = {**payload, "draft_id": draft_id}
        now = time.monotonic()
        key = (teacher_code, exam_id)

        with self._lock:
            self._evict_expired_locked(now)
            self._slots[key] = LiveSlot(
                draft_id=draft_id,
                kind=kind,
                payload=enriched,
                updated_at=now,
            )
            self._slots.move_to_end(key)
            self._broadcast_locked(
                key,
                {
                    "type": "scan_updated",
                    "draft_id": draft_id,
                    "kind": kind,
                    "payload": enriched,
                },
            )

        return draft_id

    def is_already_saved(self, draft_id: str | None) -> bool:
        if not draft_id:
            return False
        with self._lock:
            return draft_id in self._saved_ids

    def mark_saved_and_clear(
        self,
        teacher_code: str,
        exam_id: int,
        draft_id: str | None,
        student_identifier: str,
    ) -> None:
        now = time.monotonic()
        key = (teacher_code, exam_id)

        with self._lock:
            if draft_id:
                self._saved_ids[draft_id] = now
                self._saved_ids.move_to_end(draft_id)
            self._evict_expired_locked(now)

            current = self._slots.get(key)
            cleared_id = draft_id or (current.draft_id if current else "")
            if current is not None and (not draft_id or current.draft_id == draft_id):
                self._slots.pop(key, None)

            self._broadcast_locked(
                key,
                {
                    "type": "draft_cleared",
                    "draft_id": cleared_id,
                    "reason": "saved",
                    "student_identifier": student_identifier,
                },
            )

    def discard(
        self,
        teacher_code: str,
        exam_id: int,
        draft_id: str | None = None,
    ) -> bool:
        now = time.monotonic()
        key = (teacher_code, exam_id)

        with self._lock:
            self._evict_expired_locked(now)
            current = self._slots.get(key)
            if current is None:
                return False
            if draft_id and current.draft_id != draft_id:
                return False

            self._slots.pop(key, None)
            self._broadcast_locked(
                key,
                {
                    "type": "draft_cleared",
                    "draft_id": current.draft_id,
                    "reason": "discarded",
                },
            )
            return True

    def can_accept_subscriber(self, teacher_code: str, exam_id: int) -> bool:
        key = (teacher_code, exam_id)
        with self._lock:
            if self._is_shutting_down:
                return False
            if len(self._subscribers.get(key, ())) >= MAX_SUBSCRIBERS_PER_EXAM:
                return False
            total = sum(len(subs) for subs in self._subscribers.values())
            return total < MAX_TOTAL_SUBSCRIBERS

    def shutdown(self) -> None:
        with self._lock:
            self._is_shutting_down = True
            for subs in self._subscribers.values():
                for loop, queue in list(subs):
                    if not loop.is_closed():
                        loop.call_soon_threadsafe(self._enqueue_message, queue, None)

    async def subscribe(
        self,
        teacher_code: str,
        exam_id: int,
        request: Request,
    ) -> AsyncIterator[str]:
        loop = asyncio.get_running_loop()
        queue: asyncio.Queue[str | None] = asyncio.Queue(maxsize=16)
        key = (teacher_code, exam_id)
        entry = (loop, queue)
        now = time.monotonic()

        with self._lock:
            if self._is_shutting_down:
                return
            current_subs = self._subscribers.get(key, set())
            total_subs = sum(len(subs) for subs in self._subscribers.values())
            if (
                len(current_subs) >= MAX_SUBSCRIBERS_PER_EXAM
                or total_subs >= MAX_TOTAL_SUBSCRIBERS
            ):
                return
            self._evict_expired_locked(now)
            self._subscribers.setdefault(key, set()).add(entry)
            active = self._slots.get(key)

        try:
            if active is not None:
                yield _format_sse(
                    {
                        "type": "snapshot",
                        "draft_id": active.draft_id,
                        "kind": active.kind,
                        "payload": active.payload,
                    }
                )
            else:
                yield _format_sse({"type": "connected"})

            while True:
                if await request.is_disconnected():
                    break
                try:
                    message = await asyncio.wait_for(
                        queue.get(), timeout=HEARTBEAT_SECONDS
                    )
                except asyncio.TimeoutError:
                    yield ": heartbeat\n\n"
                    continue

                if message is None:
                    break
                yield message
        finally:
            with self._lock:
                subs = self._subscribers.get(key)
                if subs is not None:
                    subs.discard(entry)
                    if not subs:
                        self._subscribers.pop(key, None)


live_sync = LiveSyncHub()
