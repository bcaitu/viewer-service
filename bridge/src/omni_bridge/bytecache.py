import threading
from collections import OrderedDict
from collections.abc import Callable


# least-recently-used bytes with a hard total size: the only memory the bridge keeps of images between requests
class ByteCache:
    def __init__(self, max_bytes: int) -> None:
        self.max_bytes = max_bytes
        self.items: OrderedDict[str, bytes] = OrderedDict()
        self.size = 0
        self.hits = 0
        self.misses = 0
        self.lock = threading.Lock()

    def get(self, key: str, load: Callable[[], bytes]) -> bytes:
        with self.lock:
            if key in self.items:
                self.items.move_to_end(key)
                self.hits += 1
                return self.items[key]
            self.misses += 1
        value = load()
        if len(value) <= self.max_bytes // 4:
            with self.lock:
                if key not in self.items:
                    self.items[key] = value
                    self.size += len(value)
                while self.size > self.max_bytes and self.items:
                    _, old = self.items.popitem(last=False)
                    self.size -= len(old)
        return value
