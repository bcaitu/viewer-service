import logging
import threading

log = logging.getLogger("viewer_service")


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


def report_problem(kind: str, text: str) -> None:
    log.error("%s: %s", kind, text)
    metrics.count("viewer_alerts_total", kind=kind)
