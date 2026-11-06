from pydantic import BaseModel, Field

MAX_RUNS = 500_000


class Corners(BaseModel):
    lo: list[float] = Field(min_length=3, max_length=3)
    hi: list[float] = Field(min_length=3, max_length=3)


Point = list[float]


# a doctor's segmentation of one lesion: per scan image ("sop" or "sop:frame"), runs of [first pixel, length] in row-major order
class MaskIn(BaseModel):
    series_uid: str = Field(min_length=1, max_length=64)
    slices: dict[str, list[tuple[int, int]]] = Field(min_length=1, max_length=5000)
    voxels: int = Field(ge=1)
    volume_cm3: float = Field(ge=0)
    focus_lps: list[float] = Field(min_length=3, max_length=3)
    box_lps: Corners
    # the doctor's own measurement of the painted lesion, on its widest axial slice
    long_axis_mm: float | None = Field(default=None, ge=0)
    short_axis_mm: float | None = Field(default=None, ge=0)
    long_axis_lps: list[Point] | None = Field(default=None, min_length=2, max_length=2)
    short_axis_lps: list[Point] | None = Field(default=None, min_length=2, max_length=2)


def problem(mask: MaskIn, files: dict[str, dict]) -> str | None:
    by_sop = {f["sop_instance_uid"]: f for f in files.values()}
    runs = counted = 0
    for key, spans in mask.slices.items():
        sop = key.split(":")[0]
        f = by_sop.get(sop)
        if f is None or f["series_uid"] != mask.series_uid:
            return f"image {sop} is not part of the scan this lesion was drawn on"
        size = (f["rows"] or 0) * (f["columns"] or 0)
        runs += len(spans)
        for start, length in spans:
            if start < 0 or length < 1 or start + length > size:
                return f"a painted run on image {sop} lies outside its {f['columns']} x {f['rows']} pixels"
            counted += length
    if runs > MAX_RUNS:
        return "the painted lesion is too large to store"
    if counted != mask.voxels:
        return f"the mask says {mask.voxels} voxels but its runs hold {counted}"
    if any(a >= b for a, b in zip(mask.box_lps.lo, mask.box_lps.hi)):
        return "each high corner of the lesion box must be above its low corner"
    return None


def box_of(mask: MaskIn) -> list[float]:
    return [round(x, 2) for x in [*mask.box_lps.lo, *mask.box_lps.hi]]


def geometry_of(mask: dict) -> dict:
    lo, hi = mask["box_lps"]["lo"], mask["box_lps"]["hi"]
    return {"focus_lps": mask["focus_lps"], "box_lps": mask["box_lps"], "volume_cm3": mask["volume_cm3"],
            "voxels": mask["voxels"], "slices": len(mask["slices"]),
            "extent_mm": [round(b - a, 1) for a, b in zip(lo, hi)],
            **{k: mask.get(k) for k in ("long_axis_mm", "short_axis_mm", "long_axis_lps", "short_axis_lps")}}
