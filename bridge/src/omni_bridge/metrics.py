import logging
import threading
import time

import httpx

log = logging.getLogger("omni_bridge")
ALERT_REPEAT_SECONDS = 600


# counters and gauges in the Prometheus text format, so any Prometheus can scrape /metrics without a client library
class Metrics:
    def __init__(self) -> None:
        self.lock = threading.Lock()
        self.counters: dict[tuple[str, tuple], float] = {}
        self.gauges: dict[tuple[str, tuple], float] = {}

    def count(self, name: str, value: float = 1, **labels: str) -> None:
        key = (name, tuple(sorted(labels.items())))
        with self.lock:
            self.counters[key] = self.counters.get(key, 0) + value

    def gauge(self, name: str, value: float, **labels: str) -> None:
        with self.lock:
            self.gauges[(name, tuple(sorted(labels.items())))] = value

    def render(self, extra: dict[str, float]) -> str:
        lines = []
        with self.lock:
            series = [("counter", k, v) for k, v in self.counters.items()] + [("gauge", k, v) for k, v in self.gauges.items()]
        series += [("gauge", (name, ()), value) for name, value in extra.items()]
        typed = set()
        for kind, (name, labels), value in sorted(series, key=lambda x: x[1]):
            if name not in typed:
                lines.append(f"# TYPE {name} {kind}")
                typed.add(name)
            text = ",".join(f'{k}="{str(v)}"' for k, v in labels)
            lines.append(f"{name}{{{text}}} {value}" if text else f"{name} {value}")
        return "\n".join(lines) + "\n"


metrics = Metrics()


# one Telegram message per kind of trouble every ten minutes, so a failing loop cannot flood the chat
class Alerts:
    def __init__(self) -> None:
        self.token, self.chat, self.last = "", "", {}
        self.lock = threading.Lock()

    def configure(self, token: str, chat: str) -> None:
        self.token, self.chat = token, chat

    def send(self, kind: str, text: str) -> None:
        log.error("%s: %s", kind, text)
        metrics.count("omni_alerts_total", kind=kind)
        if not (self.token and self.chat):
            return
        now = time.monotonic()
        with self.lock:
            if now - self.last.get(kind, -ALERT_REPEAT_SECONDS) < ALERT_REPEAT_SECONDS:
                return
            self.last[kind] = now
        try:
            httpx.post(f"https://api.telegram.org/bot{self.token}/sendMessage",
                       data={"chat_id": self.chat, "text": f"[omni-viewer] {kind}: {text}"[:4000]}, timeout=10)
        except httpx.HTTPError as e:
            log.warning("telegram alert not sent: %s", e)


alerts = Alerts()
