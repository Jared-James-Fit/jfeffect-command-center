#!/usr/bin/env python3
"""Render, validate and encode the original music catalogue into a staging directory.

Requires numpy, scipy, soundfile, ffmpeg and ffprobe. Supply JF_SAMPLES with
the verified CC0 sample packages (same layout as scripts/rankings-music/build.sh).
No upload or publication is performed. Nothing is installed unless every track passes.
"""
from __future__ import annotations
import argparse
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile

HERE = Path(__file__).resolve().parent

def run(*args: str) -> str:
    return subprocess.run(args, check=True, capture_output=True, text=True).stdout

def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--out", required=True, type=Path, help="New staging directory")
    opts = parser.parse_args()
    dest = opts.out.resolve()
    if dest.exists():
        raise SystemExit("Choose a new output directory; refusing to overwrite existing media")
    dest.parent.mkdir(parents=True, exist_ok=True)
    if not os.environ.get("JF_SAMPLES"):
        raise SystemExit("Set JF_SAMPLES to the verified sample directory")
    tracks = sorted((HERE / "tracks").glob("*.py"))
    if not tracks:
        raise SystemExit("No track scripts found")
    with tempfile.TemporaryDirectory(dir=dest.parent) as tmp:
        root = Path(tmp)
        stage = root / "catalog"
        stage.mkdir()
        manifest = []
        for track in tracks:
            print(f"Rendering {track.stem}", flush=True)
            result = json.loads(run(sys.executable, str(HERE / "render_one.py"), str(track), "--out", str(root)))
            meta = result["meta"]
            slug = meta["slug"]
            if slug != track.stem or not slug.replace("-", "").isalnum() or any(x["slug"] == slug for x in manifest):
                raise ValueError(f"Invalid or duplicate track slug: {slug}")
            if result["problems"]:
                raise ValueError(f"{slug}: {result['problems']}")
            target = stage / f"{slug}.m4a"
            subprocess.run(["ffmpeg", "-nostdin", "-v", "error", "-i", result["wav"], "-vn", "-c:a", "aac", "-b:a", "128k", "-ar", "48000", "-ac", "2", "-movflags", "+faststart", str(target)], check=True)
            duration = float(run("ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "default=noprint_wrappers=1:nokey=1", str(target)).strip())
            if abs(duration - float(result["report"]["seconds"])) > 0.2:
                raise ValueError(f"{slug}: encoded duration differs from source")
            manifest.append({**meta, "artist": "JF Effect Originals", "duration": duration, "asset": target.name, "sha256": hashlib.sha256(target.read_bytes()).hexdigest(), "bytes": target.stat().st_size, "quality": result["report"]})
        (stage / "manifest.json").write_text(json.dumps(manifest, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
        shutil.move(str(stage), str(dest))
    print(f"Validated {len(manifest)} tracks in {dest}")

if __name__ == "__main__":
    main()
