from viewer_service.storage.cache import ByteCache


def test_the_cache_never_holds_more_than_its_limit_and_drops_the_oldest_first():
    cache = ByteCache(1000)
    for k in range(10):
        cache.get(f"k{k}", lambda k=k: bytes([k]) * 200)
    assert cache.size <= 1000
    assert "k9" in cache.items and "k0" not in cache.items
    assert cache.get("k9", lambda: b"reloaded") == bytes([9]) * 200


def test_a_value_bigger_than_a_quarter_of_the_cache_is_served_but_not_kept():
    cache = ByteCache(1000)
    assert cache.get("big", lambda: b"x" * 600) == b"x" * 600
    assert "big" not in cache.items
