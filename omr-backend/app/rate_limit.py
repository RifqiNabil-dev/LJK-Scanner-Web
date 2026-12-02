from collections import OrderedDict, deque
import os
import threading
import time
from typing import Callable, Deque

from fastapi import HTTPException, Request

TRUSTED_PROXIES = {
    ip.strip()
    for ip in os.getenv("TRUSTED_PROXY_IPS", "127.0.0.1,::1").split(",")
    if ip.strip()
}


def get_client_ip(request: Request) -> str:
    """Ambil IP klien hanya dari header proxy jika koneksi datang dari proxy tepercaya."""
    peer_ip = request.client.host if request.client else "unknown"
    if peer_ip in TRUSTED_PROXIES:
        cf_ip = request.headers.get("cf-connecting-ip", "").strip()
        if cf_ip:
            return cf_ip[:64]

        forwarded = request.headers.get("x-forwarded-for", "")
        if forwarded:
            first_ip = forwarded.split(",")[0].strip()
            if first_ip:
                return first_ip[:64]

    return peer_ip[:64]


class SlidingWindowRateLimiter:
    """Rate limiter in-memory dengan batas kapasitas keras (LRU eviction)."""

    def __init__(self, max_keys: int = 10_000) -> None:
        self._buckets: OrderedDict[str, Deque[float]] = OrderedDict()
        self._lock = threading.Lock()
        self._max_keys = max_keys

    def check(
        self,
        key: str,
        max_requests: int,
        window_seconds: int,
        detail: str = "Terlalu banyak permintaan. Tunggu beberapa saat lalu coba lagi.",
    ) -> None:
        now = time.monotonic()
        cutoff = now - window_seconds

        with self._lock:
            if len(self._buckets) >= self._max_keys and key not in self._buckets:
                stale_keys = [
                    k for k, q in self._buckets.items() if not q or q[-1] < cutoff
                ]
                for stale in stale_keys:
                    self._buckets.pop(stale, None)
                while len(self._buckets) >= self._max_keys:
                    self._buckets.popitem(last=False)

            bucket = self._buckets.get(key)
            if bucket is None:
                bucket = deque()
                self._buckets[key] = bucket
            else:
                self._buckets.move_to_end(key)

            while bucket and bucket[0] <= cutoff:
                bucket.popleft()

            if len(bucket) >= max_requests:
                raise HTTPException(status_code=429, detail=detail)

            bucket.append(now)


rate_limiter = SlidingWindowRateLimiter()


def limit_requests(
    scope: str, max_requests: int, window_seconds: int = 60
) -> Callable[[Request], None]:
    def dependency(request: Request) -> None:
        client_ip = get_client_ip(request)
        rate_limiter.check(f"{scope}:{client_ip}", max_requests, window_seconds)

    return dependency
