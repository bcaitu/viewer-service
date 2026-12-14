import json
from pathlib import Path

from pydicom.datadict import DicomDictionary

out = Path(__file__).resolve().parent.parent / "app" / "src" / "study" / "dictionary.json"
names = {f"{tag:08X}": entry[2] for tag, entry in sorted(DicomDictionary.items()) if entry[2]}
out.write_text(json.dumps(names, separators=(",", ":")))
print(f"{len(names)} tags -> {out}")
