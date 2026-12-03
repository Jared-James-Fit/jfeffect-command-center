#!/usr/bin/env python3
"""Render one track and print its checks.

  JF_SAMPLES=<samples dir> python3 scripts/audio-library/render_one.py tracks/<slug>.py --out <dir>

Writes <dir>/<slug>.wav (48 kHz float) and prints {"meta": ..., "report": ..., "problems": [...]}.
A track ships only with no problems.
"""
from __future__ import annotations

import argparse
import importlib.util
import json
import os
import sys

here = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, here)
import jfdsp  # noqa: E402
from vocab import CATEGORIES, GENRES, MOODS  # noqa: E402


def load_track(path: str):
    spec = importlib.util.spec_from_file_location("track", path)
    mod = importlib.util.module_from_spec(spec)
    assert spec and spec.loader
    spec.loader.exec_module(mod)
    return mod


def problems_of(meta: dict, rep: dict) -> list[str]:
    out = []
    for k in ("slug", "title", "genres", "moods", "intensity", "bpm", "key", "categories", "description", "preview_start"):
        if k not in meta:
            out.append(f"META missing {k}")
    for g in meta.get("genres", []):
        if g not in GENRES:
            out.append(f"unknown genre {g}")
    for m in meta.get("moods", []):
        if m not in MOODS:
            out.append(f"unknown mood {m}")
    for c in meta.get("categories", []):
        if c not in CATEGORIES:
            out.append(f"unknown category {c}")
    if not 1 <= int(meta.get("intensity", 0)) <= 5:
        out.append("intensity must be 1..5")
    if not 55 <= rep["seconds"] <= 110:
        out.append(f"length {rep['seconds']}s (55–110 s)")
    if rep["peak_dbfs"] > -1.0:
        out.append(f"peak {rep['peak_dbfs']} dBFS (≤ -1.0)")
    calm = int(meta.get("intensity", 3)) <= 2
    lo, hi = (-20.0, -14.5) if calm else (-17.0, -12.5)
    if not lo <= rep["rms_dbfs"] <= hi:
        out.append(f"rms {rep['rms_dbfs']} dBFS (want {lo}..{hi})")
    if rep["clipped_samples"]:
        out.append(f"{rep['clipped_samples']} clipped samples")
    if abs(rep["dc"]) > 0.002:
        out.append(f"dc offset {rep['dc']}")
    if rep["quietest_3s_db_vs_median"] < -14:
        out.append(f"a 3 s stretch {rep['quietest_3s_db_vs_median']} dB under the rest (dead air)")
    if not 0.2 <= rep["lr_correlation"] <= 0.97:
        out.append(f"stereo correlation {rep['lr_correlation']} (0.2..0.97)")
    if rep["bands"]["air>8k"] > 0.12:
        out.append("too much >8 kHz energy (harsh)")
    if rep["bands"]["sub<60"] + rep["bands"]["low60-250"] < 0.15 and not calm:
        out.append("no low end")
    if not 0 <= float(meta.get("preview_start", -1)) < rep["seconds"] - 10:
        out.append("preview_start must leave 10 s")
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("track")
    ap.add_argument("--out", required=True)
    a = ap.parse_args()
    mod = load_track(a.track)
    meta = dict(mod.META)
    y = mod.render()
    os.makedirs(a.out, exist_ok=True)
    import soundfile as sf

    path = os.path.join(a.out, f"{meta['slug']}.wav")
    sf.write(path, y, jfdsp.SR, subtype="FLOAT")
    rep = jfdsp.report(y, meta["slug"])
    print(json.dumps({"meta": meta, "report": rep, "problems": problems_of(meta, rep), "wav": path}, indent=1))


if __name__ == "__main__":
    main()
