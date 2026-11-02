# writes app/src/dictionary.json (tag -> name) for the viewer's tag list; run it with the bridge venv
import json
from pathlib import Path

from pydicom.datadict import DicomDictionary

out = Path(__file__).resolve().parent.parent / "app" / "src" / "dictionary.json"
names = {f"{tag:08X}": entry[2] for tag, entry in sorted(DicomDictionary.items()) if entry[2]}
out.write_text(json.dumps(names, separators=(",", ":")))
print(f"{len(names)} tags -> {out}")
