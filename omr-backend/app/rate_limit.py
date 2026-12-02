from collections import deque
import threading
import time
from typing import Callable, Deque, Dict

from fastapi import HTTPException, Request


def get_client_ip(request: Request) -> str:
    """Ambil IP klien dengan dukungan Cloudflare Tunnel & reverse proxy."""
    cf_ip = request.headers.get("cf-connecting-ip")
    if cf_ip and cf_ip.strip():
        return cf_ip.strip()

    forwarded = request.headers.get("x-forwarded-for")
    if forwarded:
        first_ip = forwarded.split(",")[0].strip()
        if first_ip:
            return first_ip

    return request.client.host if request.client else "unknown"


class SlidingWindowRateLimiter:
    """Rate limiter in-memory tanpa dependensi eksternal dengan pembersihan otomatis."""

    def __init__(self, max_keys: int = 10_000) -> None:
        self._buckets: Dict[str, Deque[float]] = {}
        self._lock = threading.Lock()
        self._max_keys = max_keys

    def check(self, key: str, max_requests: int, window_seconds: int) -> None:
        now = time.monotonic()
        cutoff = now - window_seconds

        with self._lock:
            if len(self._buckets) > self._max_keys:
                stale_keys = [
                    k for k, q in self._buckets.items() if not q or q[-1] < cutoff
                ]
                for stale in stale_keys:
                    del self._buckets[stale]

            bucket = self._buckets.setdefault(key, deque())
            while bucket and bucket[0] <= cutoff:
                bucket.popleft()

            if len(bucket) >= max_requests:
                raise HTTPException(
                    status_code=429,
                    detail="Terlalu banyak permintaan. Tunggu beberapa saat lalu coba lagi.",
                )

            bucket.append(now)


rate_limiter = SlidingWindowRateLimiter()


def limit_requests(
    scope: str, max_requests: int, window_seconds: int = 60
) -> Callable[[Request], None]:
    def dependency(request: Request) -> None:
        client_ip = get_client_ip(request)
        rate_limiter.check(f"{scope}:{client_ip}", max_requests, window_seconds)

    return dependency
