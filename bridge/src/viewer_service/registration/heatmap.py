import base64
import binascii
import io

import numpy as np
from PIL import Image, UnidentifiedImageError
from starlette.concurrency import run_in_threadpool

from ..images import slide
from . import ai_answer

IMAGE_KEYS = ("heatmap", "image", "overlay", "result", "png")
MAX_SIDE = 16384
ASPECT_TOLERANCE = 0.02
BLEND_ALPHA = 0.45
CHANGED = 15
GREY_THRESHOLD = 0.5
GREY_SCALE = {"L": 255.0, "I;16": 65535.0, "I": 65535.0}


class HeatmapError(ValueError):
    pass


def image_of(value) -> Image.Image:
    if isinstance(value, dict):
        lowered = {k.lower(): v for k, v in value.items()}
        value = next((lowered[k] for k in IMAGE_KEYS if isinstance(lowered.get(k), str | dict)), None)
        if isinstance(value, dict):
            return image_of(value)
    if not isinstance(value, str):
        raise HeatmapError("the heatmap carries no base64 image")
    try:
        im = Image.open(io.BytesIO(base64.b64decode(value.split(",", 1)[-1], validate=True)))
    except (binascii.Error, ValueError, UnidentifiedImageError, OSError) as e:
        raise HeatmapError("the heatmap is not a base64 PNG or JPEG image") from e
    if max(im.size) > MAX_SIDE:
        raise HeatmapError(f"the heatmap is {im.size[0]} x {im.size[1]}, larger than {MAX_SIDE} pixels a side")
    try:
        im.load()
    except OSError as e:
        raise HeatmapError("the heatmap image is damaged") from e
    return im


def _turbo(x: np.ndarray) -> np.ndarray:
    r = 0.13572138 + x * (4.61539260 + x * (-42.66032258 + x * (132.13108234 + x * (-152.94239396 + x * 59.28637943))))
    g = 0.09140261 + x * (2.19418839 + x * (4.84296658 + x * (-14.18503333 + x * (4.27729857 + x * 2.82956604))))
    b = 0.10667330 + x * (12.64194608 + x * (-60.58204836 + x * (110.36276771 + x * (-89.90310912 + x * 27.34824973))))
    return np.clip(np.stack([r, g, b], axis=-1) * 255, 0, 255)


def _level(where: str, size: tuple[int, int]) -> np.ndarray:
    s = slide.open_slide(where)
    k = next((i for i, lv in enumerate(s.levels) if (lv.width, lv.height) == size), None)
    if k is None:
        raise HeatmapError(f"the heatmap is blended into a {size[0]} x {size[1]} picture of the slide, which is none of its "
                           "pyramid levels, so the colours cannot be told from the tissue; send the grey heatmap instead")
    return np.asarray(slide.level_image(s, k), np.float32)


def layer(where: str, im: Image.Image, width: int, height: int) -> tuple[bytes, list[float] | None, dict]:
    w, h = im.size
    if abs((width / w) / (height / h) - 1) > ASPECT_TOLERANCE:
        raise HeatmapError(f"the heatmap is {w} x {h} but the slide is {width} x {height}: "
                           "it was computed on a different or cropped image")
    if im.mode in GREY_SCALE or im.mode == "F":
        value = np.clip(np.asarray(im, np.float32) / GREY_SCALE.get(im.mode, 1.0), 0, 1)
        active, colours, how = value >= GREY_THRESHOLD, _turbo(value), "grey"
    elif im.mode == "RGBA" and np.asarray(im)[..., 3].min() < 255:
        rgba = np.asarray(im)
        active, colours, how = rgba[..., 3] > 0, rgba[..., :3].astype(np.float32), "layer"
    else:
        rgb = np.asarray(im.convert("RGB"), np.float32)
        base = _level(where, (w, h))
        active = np.abs(rgb - base).max(axis=2) > CHANGED
        colours, how = np.clip((rgb - (1 - BLEND_ALPHA) * base) / BLEND_ALPHA, 0, 255), "blended"
    out = np.zeros((h, w, 4), np.uint8)
    out[..., :3] = colours.astype(np.uint8)
    out[..., 3] = active * 255
    png = io.BytesIO()
    Image.fromarray(out, "RGBA").save(png, "PNG", optimize=True)
    info = {"size": [w, h], "marked_percent": round(float(active.mean() * 100), 2), "source": how}
    if not active.any():
        return png.getvalue(), None, info
    ys, xs = np.nonzero(active)
    fx, fy = width / w, height / h
    box = [float(xs.min() * fx), float(ys.min() * fy), float((xs.max() + 1) * fx), float((ys.max() + 1) * fy)]
    return png.getvalue(), box, info


async def findings_of(result: dict, files: dict[str, dict], labels: dict[str, str], n: int) -> tuple[list, list, list]:
    found, problems, warnings = [], [], []
    for file_id, value, confidence in ai_answer.heatmaps(result):
        f = files.get(file_id)
        if f is None or f.get("kind") != "slide":
            problems.append(f"FileId {file_id}: a heatmap belongs on a slide uploaded to this study")
            continue
        try:
            png, box, info = await run_in_threadpool(
                lambda: layer(slide.where_of(f), image_of(value), f["columns"], f["rows"]))
        except HeatmapError as e:
            problems.append(f"FileId {file_id}: {e}")
            continue
        if box is None:
            warnings.append(f"FileId {file_id}: the heatmap marks nothing on the slide")
            continue
        found.append({"n": n + len(found) + 1, "file_id": file_id, "sop_instance_uid": f["sop_instance_uid"], "frame": 1,
                      "box": box, "label": labels.get("heatmap", "Tumour heatmap"), "class_id": None,
                      "confidence": confidence, "kind": "heatmap", "geometry": info, "layer": png})
    return found, problems, warnings
