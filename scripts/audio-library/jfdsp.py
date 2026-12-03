#!/usr/bin/env python3
"""The JF Effect Originals toolkit: everything a track in the audio library is made of.

Every track in `tracks/` is an original piece written for JF Effect, so the
business owns it outright and it can sit under any post, in any country, with
no licence to track. Two kinds of sound go into them:

  - Recorded instruments that are in the public domain (CC0 1.0): Versilian
    Studios' VS Chamber Orchestra 2: Community Edition (VSCO-2-CE) and the
    Versilian Community Sample Library (VCSL): upright piano, cello section
    (spiccato, sustain), violin section, F horn, tenor trombone, tuba, timpani,
    concert bass drum, woodblock and claves, from the npm packages
    @minicut/music-samples-1 and -2 (1.0.0), which carry the original LICENSE
    files (docs/licenses/audio-library.md). The same packages made "Main Event".
  - Everything else is synthesized here: kicks, 808s, snares, claps, hats,
    cowbells, basses, synth leads, pads, plucks, keys, risers and impacts.

A track is a `Track` (tempo, bars, named buses), a `build(T)` that places
sounds on the buses, and `T.mixdown()` that balances them, adds space, ducks
the music under the kick, wraps the tail onto the start (so a post's clip can
loop with no seam) and masters it. Deterministic: the same script renders the
same file every time.
"""
from __future__ import annotations

import functools
import math
import os
import re
from dataclasses import dataclass, field

import numpy as np
from scipy import signal
from scipy.ndimage import minimum_filter1d

SR = 48000
V = "VSCO-2-CE"


def mtof(m: float) -> float:
    return 440.0 * 2 ** ((m - 69) / 12)


NOTE = {"C": 0, "C#": 1, "D": 2, "D#": 3, "E": 4, "F": 5, "F#": 6, "G": 7, "G#": 8, "A": 9, "A#": 10, "B": 11}


def note(name: str) -> int:
    """'C4' → 60, 'F#2' → 42 (scientific pitch)."""
    m = re.fullmatch(r"([A-G]#?)(-?\d)", name)
    if not m:
        raise ValueError(name)
    return NOTE[m.group(1)] + 12 * (int(m.group(2)) + 1)


# ── recorded instruments (CC0) ───────────────────────────────────────────────


@dataclass
class Sample:
    path: str
    midi: int
    vel: int
    rr: int


def _vsco_midi(name: str, octave: int) -> int:
    # VSCO names a note an octave below concert pitch (its cello "C1" is 65.4 Hz, C2)
    return NOTE[name] + 12 * (octave + 2)


def samples_root() -> str:
    root = os.environ.get("JF_SAMPLES")
    if not root or not os.path.isdir(root):
        raise SystemExit("set JF_SAMPLES to the folder holding s1/ and s2/ (build.sh downloads them)")
    return root


def scan(sub: str, pattern: str, midi_of=_vsco_midi) -> list[Sample]:
    root = samples_root()
    out: list[Sample] = []
    for pkg in ("s1", "s2"):
        d = os.path.join(root, pkg, "package", sub)
        if not os.path.isdir(d):
            continue
        for f in sorted(os.listdir(d)):
            m = re.match(pattern, f)
            if not m:
                continue
            g = m.groupdict()
            out.append(Sample(os.path.join(d, f), midi_of(g["n"], int(g["o"])), int(g.get("v") or 1), int(g.get("rr") or 1)))
    if not out:
        raise SystemExit(f"no samples in {sub}")
    return out


@functools.lru_cache(maxsize=None)
def load(path: str) -> np.ndarray:
    import soundfile as sf

    x, sr = sf.read(path, always_2d=True, dtype="float32")
    if x.shape[1] == 1:
        x = np.repeat(x, 2, axis=1)
    x = x[:, :2]
    if sr != 44100:
        x = signal.resample(x, int(len(x) * 44100 / sr), axis=0).astype(np.float32)
    env = np.abs(x).max(axis=1)
    peak = env.max() or 1.0
    i = int(np.argmax(env > peak * 0.01))
    i = max(0, i - int(0.004 * 44100))
    return x[i:]


@functools.lru_cache(maxsize=None)
def pitched(path: str, semis: float, seconds: float) -> np.ndarray:
    """The sample at 48 kHz, `semis` higher, `seconds` long (FFT resampling)."""
    src = load(path)
    step = 2 ** (semis / 12) * 44100 / SR
    want = int(seconds * SR)
    take = min(len(src), int(math.ceil(want * step)) + 64)
    seg = src[:take].copy()
    t = min(256, max(1, len(seg) // 4))
    seg[-t:] *= np.linspace(1, 0, t)[:, None]
    out = signal.resample(seg, max(1, int(len(seg) / step)), axis=0).astype(np.float32)
    if len(out) < want:
        out = np.concatenate([out, np.zeros((want - len(out), 2), np.float32)])
    return out[:want]


def pick(samples: list[Sample], midi: int, vel: int, rr: int | None = None) -> Sample:
    best = min(abs(s.midi - midi) for s in samples)
    near = [s for s in samples if abs(s.midi - midi) == best]
    near.sort(key=lambda s: (abs(s.vel - vel), s.midi))
    v = near[0].vel
    same = [s for s in near if s.vel == v]
    if rr is not None and len(same) > 1:
        return same[rr % len(same)]
    return same[0]


class Instruments:
    """The CC0 instruments, scanned once."""

    @functools.cached_property
    def piano(self) -> list[Sample]:
        # VSCO-2-CE upright piano: "Player_dyn2_rr1_NNN.wav", one sample a major third apart; the
        # number maps to MIDI 21 + 2·NNN (measured: 010 is F2 87.3 Hz, 024 is A4 441.8 Hz, 030 is A5)
        out: list[Sample] = []
        for path in self.listing(V, "Keys", "Upright Piano"):
            m = re.search(r"Player_dyn(?P<v>\d)_rr(?P<rr>\d)_(?P<k>\d{3})\.wav$", path)
            if m:
                out.append(Sample(path, 21 + 2 * int(m.group("k")), int(m.group("v")), int(m.group("rr"))))
        if not out:
            raise SystemExit("no piano samples")
        return out

    def woodblock(self, loud: bool = True, rr: int = 1) -> np.ndarray:
        return self.file("VCSL", "Idiophones", "Struck Idiophones", "Woodblock", f"wood_click_{'f' if loud else 'pp'}_rr{rr}.wav")

    def claves(self) -> np.ndarray:
        return self.file("VCSL", "Idiophones", "Struck Idiophones", "Claves", "Claves1_Hit_v2_rr1_Mid.wav")

    @functools.cached_property
    def spic(self) -> list[Sample]:
        return scan(f"{V}/Strings/Cello Section/spic", r"spic_(?P<n>[A-G]#?)(?P<o>\d)_v(?P<v>\d)_RR(?P<rr>\d)\.wav")

    @functools.cached_property
    def cello(self) -> list[Sample]:
        return scan(f"{V}/Strings/Cello Section/susvib", r"susvib_(?P<n>[A-G]#?)(?P<o>\d)_v(?P<v>\d)_(?P<rr>\d)\.wav")

    @functools.cached_property
    def violin(self) -> list[Sample]:
        return scan(f"{V}/Strings/Violin Section/susVib", r"VlnEns_susVib_(?P<n>[A-G]#?)(?P<o>\d)_v(?P<v>\d)\.wav")

    @functools.cached_property
    def horn(self) -> list[Sample]:
        return scan(f"{V}/Brass/F Horn/sus", r"MOHorn_sus_(?P<n>[A-G]#?)(?P<o>\d)_v(?P<v>\d)_(?P<rr>\d)\.wav")

    @functools.cached_property
    def tbn(self) -> list[Sample]:
        return scan(f"{V}/Brass/Tenor Trombone/sus", r"tenortbn_sus_(?P<n>[A-G]#?)(?P<o>\d)_v(?P<v>\d)_(?P<rr>\d)\.wav")

    @functools.cached_property
    def tuba(self) -> list[Sample]:
        return scan(f"{V}/Brass/Tuba/sus", r"Tuba3_sus_(?P<n>[A-G]#?)(?P<o>\d)_v(?P<v>\d)_rr(?P<rr>\d)_Mid\.wav")

    def file(self, *parts: str) -> np.ndarray:
        root = samples_root()
        for pkg in ("s1", "s2"):
            p = os.path.join(root, pkg, "package", *parts)
            if os.path.exists(p):
                return load(p)
        raise SystemExit(f"missing sample {'/'.join(parts)}")

    def timpani(self, rr: int = 1) -> np.ndarray:
        return self.file(V, "Percussion", "Timpani", f"Timpani1_Hit_v3_rr{rr}_Sum.wav")

    def bass_drum(self, loud: bool = True) -> np.ndarray:
        return self.file(V, "VSCO 1 Percussion", "drums", "bass", "bdrum_fff_1.wav" if loud else "bdrum_ff_1.wav")

    def listing(self, *parts: str) -> list[str]:
        root = samples_root()
        out = []
        for pkg in ("s1", "s2"):
            d = os.path.join(root, pkg, "package", *parts)
            if os.path.isdir(d):
                out += [os.path.join(d, f) for f in sorted(os.listdir(d))]
        return out


INST = Instruments()


def resample_semis(x: np.ndarray, semis: float, src_sr: int = 44100) -> np.ndarray:
    step = 2 ** (semis / 12) * src_sr / SR
    return signal.resample(x, max(1, int(len(x) / step)), axis=0).astype(np.float32)


# ── basic signal helpers ─────────────────────────────────────────────────────


class Rand:
    def __init__(self, seed: int):
        self.g = np.random.default_rng(seed)

    def noise(self, seconds: float) -> np.ndarray:
        return self.g.standard_normal(int(seconds * SR)).astype(np.float32)

    def uniform(self, a: float = 0.0, b: float = 1.0) -> float:
        return float(self.g.uniform(a, b))


R = Rand(2026)


def stereo(x: np.ndarray) -> np.ndarray:
    return x if x.ndim == 2 else np.stack([x, x], axis=1)


def fade(x: np.ndarray, attack: float, release: float) -> np.ndarray:
    x = x.copy()
    a = min(len(x), int(attack * SR))
    r = min(len(x), int(release * SR))
    if a:
        ramp = np.linspace(0, 1, a)
        x[:a] *= ramp[:, None] if x.ndim == 2 else ramp
    if r:
        curve = np.cos(np.linspace(0, math.pi / 2, r)) ** 2
        x[-r:] *= curve[:, None] if x.ndim == 2 else curve
    return x


def adsr(n: int, a: float, d: float, s: float, r: float, hold: float | None = None) -> np.ndarray:
    """Attack / decay / sustain level / release, over n samples (release at the end)."""
    env = np.full(n, s, dtype=np.float32)
    ai, di, ri = int(a * SR), int(d * SR), int(r * SR)
    ai = min(ai, n)
    if ai:
        env[:ai] = np.linspace(0, 1, ai)
    di = min(di, max(0, n - ai))
    if di:
        env[ai : ai + di] = np.linspace(1, s, di)
    ri = min(ri, n)
    if ri:
        env[n - ri :] = env[n - ri] * np.linspace(1, 0, ri) ** 1.5
    return env


def butter(x: np.ndarray, kind: str, freq, order: int = 2) -> np.ndarray:
    sos = signal.butter(order, freq, btype=kind, fs=SR, output="sos")
    return signal.sosfilt(sos, x, axis=0).astype(np.float32)


def sweep_lowpass(x: np.ndarray, f0: float, f1: float, q: float = 0.9, curve: float = 1.0) -> np.ndarray:
    """A low-pass whose cutoff moves f0 → f1 across the signal (block-wise biquads, state carried between blocks)."""
    mono = x.ndim == 1
    y = stereo(x).astype(np.float64)
    n = len(y)
    block = 512
    out = np.zeros_like(y)
    zi = np.zeros((1, 2, 2))
    for s in range(0, n, block):
        p = (s / max(1, n - 1)) ** curve
        fc = min(f0 * (f1 / f0) ** p, SR * 0.45)
        b, a = signal.iirfilter(2, fc, btype="lowpass", ftype="butter", fs=SR) if q <= 0.75 else _reso_lp(fc, q)
        sos = np.concatenate([b, a])[None, :]
        seg = y[s : s + block]
        o, zi = signal.sosfilt(sos, seg, axis=0, zi=zi)
        out[s : s + block] = o
    out = out.astype(np.float32)
    return out[:, 0] if mono else out


def _reso_lp(fc: float, q: float):
    w0 = 2 * math.pi * fc / SR
    alpha = math.sin(w0) / (2 * q)
    c = math.cos(w0)
    b = np.array([(1 - c) / 2, 1 - c, (1 - c) / 2])
    a = np.array([1 + alpha, -2 * c, 1 - alpha])
    return b / a[0], a / a[0]


def saturate(x: np.ndarray, drive: float) -> np.ndarray:
    return (np.tanh(drive * x) / math.tanh(drive)).astype(np.float32)


def normalize(x: np.ndarray, peak: float = 1.0) -> np.ndarray:
    return (x * (peak / (np.abs(x).max() + 1e-9))).astype(np.float32)


def pan_gain(pan: float) -> np.ndarray:
    a = (pan + 1) * math.pi / 4
    return np.array([math.cos(a), math.sin(a)], dtype=np.float32) * math.sqrt(2)


def widen(x: np.ndarray, ms: float = 11.0) -> np.ndarray:
    """A Haas widener for pads: the right channel a few ms later, mono-safe enough at low levels."""
    y = stereo(x).copy()
    d = int(ms / 1000 * SR)
    y[d:, 1] = y[:-d, 1] if d else y[:, 1]
    return y


def phase_osc(freq: np.ndarray | float, n: int) -> np.ndarray:
    f = np.broadcast_to(np.asarray(freq, dtype=np.float64), (n,))
    return 2 * np.pi * np.cumsum(f) / SR


def saw(freq, n: int, bandlimit: bool = True) -> np.ndarray:
    ph = phase_osc(freq, n)
    y = signal.sawtooth(ph).astype(np.float32)
    if bandlimit:
        y = butter(y, "lowpass", 16000)
    return y


def square(freq, n: int, duty: float = 0.5) -> np.ndarray:
    return signal.square(phase_osc(freq, n), duty).astype(np.float32)


def sine(freq, n: int) -> np.ndarray:
    return np.sin(phase_osc(freq, n)).astype(np.float32)


# ── drums ────────────────────────────────────────────────────────────────────


def kick(kind: str = "trap") -> np.ndarray:
    """Kicks: 'trap' (round, short click), 'house' (punchy, tight), 'techno' (long, rumbly), 'boombap' (dusty), 'hard' (distorted, hardstyle)."""
    spec = {
        "trap": (0.45, 46, 120, 0.03, 0.20, 0.35, 2.2),
        "house": (0.38, 50, 160, 0.022, 0.13, 0.45, 2.6),
        "techno": (0.6, 44, 140, 0.03, 0.32, 0.3, 3.0),
        "boombap": (0.36, 55, 110, 0.028, 0.12, 0.25, 1.8),
        "hard": (0.55, 52, 260, 0.045, 0.30, 0.4, 9.0),
        "soft": (0.4, 52, 90, 0.025, 0.14, 0.12, 1.4),
    }[kind]
    dur, base, punch, ptime, decay, click, drive = spec
    n = int(dur * SR)
    t = np.arange(n) / SR
    f = base + punch * np.exp(-t / ptime)
    body = np.sin(phase_osc(f, n)) * np.exp(-t / decay)
    if kind == "hard":
        # the hardstyle kick's long pitched tail
        body = body * 0.6 + np.sin(phase_osc(base * (1 + 0.15 * np.exp(-t / 0.2)), n)) * np.exp(-t / 0.25) * 0.8
    clk = butter(R.noise(dur), "highpass", 2500) * np.exp(-t / 0.004) * click
    y = saturate(body + clk, drive)
    if kind == "hard":
        y = butter(y, "lowpass", 5200)
    if kind == "boombap":
        y = butter(y, "lowpass", 3800)
    return fade(y, 0.0005, 0.04)


def snare(kind: str = "tight") -> np.ndarray:
    """'tight' (trap/drill rim-ish snare), 'fat' (boom bap / pop), 'gated' (synthwave, a big room cut short)."""
    dur = {"tight": 0.32, "fat": 0.45, "gated": 0.55}[kind]
    n = int(dur * SR)
    t = np.arange(n) / SR
    tone_f = {"tight": 230, "fat": 190, "gated": 200}[kind]
    tone = np.sin(phase_osc(tone_f * (1 + 0.5 * np.exp(-t / 0.01)), n)) * np.exp(-t / 0.06)
    nz = butter(R.noise(dur), "bandpass", [1200, 9000]) * np.exp(-t / {"tight": 0.07, "fat": 0.12, "gated": 0.2}[kind])
    y = tone * 0.6 + nz * 0.9
    if kind == "gated":
        gate = np.where(t < 0.22, 1.0, np.exp(-(t - 0.22) / 0.015))
        y = y * gate
    return fade(saturate(normalize(y), 1.6), 0.0005, 0.03)


def clap(tail: float = 0.13) -> np.ndarray:
    n = int(0.7 * SR)
    t = np.arange(n) / SR
    env = np.zeros(n, dtype=np.float32)
    for k, d in enumerate((0.0, 0.009, 0.019, 0.031)):
        tt = np.clip(t - d, 0, None)
        env += np.where(t >= d, np.exp(-tt / (0.007 if k < 3 else tail)), 0) * (0.8 if k < 3 else 1.0)
    nz = butter(butter(R.noise(0.7), "bandpass", [750, 3200]), "highpass", 450)
    body = np.sin(2 * np.pi * 185 * t) * np.exp(-t / 0.045) * 0.5
    y = nz * env + body
    y = np.tanh(1.6 * y / (np.abs(y).max() + 1e-9))
    return fade(y.astype(np.float32), 0.0005, 0.08)


def rim() -> np.ndarray:
    n = int(0.12 * SR)
    t = np.arange(n) / SR
    y = np.sin(phase_osc(1700, n)) * np.exp(-t / 0.012) + butter(R.noise(0.12), "bandpass", [2000, 6000]) * np.exp(-t / 0.006) * 0.6
    return fade(normalize(y.astype(np.float32), 0.9), 0.0003, 0.02)


METAL = (205.3, 304.4, 369.6, 522.7, 540.0, 800.0)


@functools.lru_cache(maxsize=None)
def hat(decay: float) -> np.ndarray:
    n = int((decay * 6 + 0.02) * SR)
    t = np.arange(n) / SR
    y = sum(signal.square(2 * np.pi * f * 1.02 * t) for f in METAL).astype(np.float32)
    y = butter(butter(y, "bandpass", [7000, 13500], 3), "highpass", 6500)
    y = y + butter(R.noise(n / SR), "highpass", 9000) * 0.25
    y = y * np.exp(-t / decay)
    y = y / (np.abs(y).max() + 1e-9)
    return fade(y.astype(np.float32), 0.0003, 0.01)


def shaker(decay: float = 0.05) -> np.ndarray:
    n = int(0.18 * SR)
    t = np.arange(n) / SR
    env = (t / 0.012) * np.exp(1 - t / 0.012) if decay < 0.04 else np.minimum(t / 0.01, 1) * np.exp(-t / decay)
    y = butter(R.noise(0.18), "bandpass", [4500, 12000]) * env
    return fade(normalize(y.astype(np.float32), 0.8), 0.0005, 0.02)


def cowbell(midi_offset: float = 0.0) -> np.ndarray:
    """The phonk cowbell (two square waves a sixth apart, band-passed, a quick decay). Pitched by semitones."""
    n = int(0.5 * SR)
    t = np.arange(n) / SR
    k = 2 ** (midi_offset / 12)
    y = square(587 * k, n) * 0.6 + square(845 * k, n) * 0.5
    y = butter(y, "bandpass", [450 * k, 3500 * k], 2)
    env = np.exp(-t / 0.09) * 0.75 + np.exp(-t / 0.012) * 0.6
    return fade(normalize((y * env).astype(np.float32), 0.9), 0.0004, 0.05)


def tom(midi: float) -> np.ndarray:
    n = int(0.5 * SR)
    t = np.arange(n) / SR
    f = mtof(midi) * (1 + 0.6 * np.exp(-t / 0.03))
    y = np.sin(phase_osc(f, n)) * np.exp(-t / 0.18) + butter(R.noise(0.5), "lowpass", 2500) * np.exp(-t / 0.02) * 0.2
    return fade(saturate(y.astype(np.float32), 1.6), 0.0005, 0.05)


def crash(decay: float = 1.4) -> np.ndarray:
    n = int((decay * 3) * SR)
    t = np.arange(n) / SR
    y = sum(signal.square(2 * np.pi * f * 1.37 * t + i) for i, f in enumerate(METAL)).astype(np.float32) * 0.25
    y = butter(y + R.noise(n / SR) * 0.8, "highpass", 3500) * np.exp(-t / decay)
    y = np.stack([y, np.roll(y, 97)], axis=1)
    return fade(normalize(y, 0.8), 0.001, 0.3)


# ── bass ─────────────────────────────────────────────────────────────────────


def b808(midi: float, dur: float, glide: tuple[float, float] | None = None, drive: float = 2.2, decay: float = 2.2, distort: float = 0.0) -> np.ndarray:
    """An 808: a sine with a fast pitch punch and a long fade, saturated so a phone speaker hears it.
    glide=(at seconds, semitones). distort>0 adds the phonk/drill grit."""
    rel = 0.06
    n = int((dur + rel) * SR)
    t = np.arange(n) / SR
    f = np.full(n, mtof(midi))
    f *= 1 + 0.9 * np.exp(-t / 0.01)
    if glide:
        at, semis = glide
        f *= 2 ** (semis * np.clip((t - at) / 0.07, 0, 1) / 12)
    y = np.sin(phase_osc(f, n))
    y = np.tanh(drive * (y + 0.18)) - math.tanh(drive * 0.18)
    y = y / np.tanh(drive * 1.18) + 0.1 * y * y
    if distort > 0:
        y = np.tanh((1 + 6 * distort) * y) / math.tanh(1 + 6 * distort)
    amp = np.exp(-t / decay)
    y = butter(y * amp, "lowpass", 2600 + 2000 * distort)
    return fade(y.astype(np.float32), 0.002, rel)


def sub(midi: float, dur: float, drive: float = 1.2) -> np.ndarray:
    n = int(dur * SR)
    y = sine(mtof(midi), n)
    y = saturate(y, drive) * adsr(n, 0.005, 0.1, 0.9, 0.04)
    return y


def reese(midi: float, dur: float, cutoff: float = 900) -> np.ndarray:
    """A detuned-saw bass (drum and bass, dark techno), low-passed."""
    n = int(dur * SR)
    f = mtof(midi)
    y = saw(f * 0.995, n) + saw(f * 1.006, n) + 0.5 * sine(f / 2, n)
    y = butter(y, "lowpass", cutoff, 4)
    return (saturate(y * 0.5, 1.5) * adsr(n, 0.01, 0.1, 0.85, 0.06)).astype(np.float32)


def pluck_bass(midi: float, dur: float, cutoff: float = 1400) -> np.ndarray:
    """A house / disco bass: a saw with a quick filter envelope."""
    n = int(dur * SR)
    y = saw(mtof(midi), n) * 0.7 + square(mtof(midi), n, 0.3) * 0.3
    t = np.arange(n) / SR
    # emulate a filter envelope by blending a bright and a dark copy
    dark = butter(y, "lowpass", cutoff * 0.25, 2)
    bright = butter(y, "lowpass", cutoff, 2)
    k = np.exp(-t / 0.07)
    y = bright * k + dark * (1 - k)
    return (saturate(y, 1.4) * adsr(n, 0.003, 0.15, 0.6, 0.03)).astype(np.float32)


# ── melodic synths ───────────────────────────────────────────────────────────


def supersaw(midis: list[float], dur: float, voices: int = 7, detune: float = 0.18, cutoff: float = 7000, a: float = 0.02, r: float = 0.25, s: float = 0.85) -> np.ndarray:
    """Stacked detuned saws (trance / hardstyle / synthwave chords), stereo."""
    n = int(dur * SR)
    L = np.zeros(n, np.float32)
    Rr = np.zeros(n, np.float32)
    for m in midis:
        f = mtof(m)
        for v in range(voices):
            d = (v - (voices - 1) / 2) / max(1, (voices - 1) / 2) * detune
            k = 2 ** (d / 12)
            ph0 = (v * 0.37) % 1
            y = signal.sawtooth(phase_osc(f * k, n) + 2 * np.pi * ph0).astype(np.float32)
            p = (v / max(1, voices - 1)) * 2 - 1
            g = pan_gain(p * 0.8)
            L += y * g[0]
            Rr += y * g[1]
    y = np.stack([L, Rr], axis=1) / (len(midis) * voices) ** 0.5
    y = butter(y, "lowpass", cutoff, 2)
    env = adsr(n, a, 0.2, s, r)
    return (y * env[:, None]).astype(np.float32)


def pad(midis: list[float], dur: float, cutoff: float = 2200, a: float = 0.8, r: float = 1.2, warmth: float = 0.5) -> np.ndarray:
    """A soft analog pad: detuned saws and a sine, low-passed, slow attack, widened."""
    n = int(dur * SR)
    y = np.zeros(n, np.float32)
    for m in midis:
        f = mtof(m)
        y += saw(f * 0.997, n) * 0.35 + saw(f * 1.004, n) * 0.35 + sine(f, n) * warmth
    y = butter(y / max(1, len(midis)) ** 0.5, "lowpass", cutoff, 2)
    env = adsr(n, a, 0.5, 0.85, r)
    return widen((y * env).astype(np.float32), 14)


def fm_keys(midi: float, dur: float, vel: float = 0.8, bright: float = 1.0) -> np.ndarray:
    """An electric piano (FM: a 1:1 carrier with a decaying modulator, plus the tine's bell partial)."""
    n = int((dur + 0.6) * SR)
    t = np.arange(n) / SR
    f = mtof(midi)
    idx = (1.6 * bright * vel) * np.exp(-t / 0.35) + 0.25
    mod = np.sin(2 * np.pi * f * t) * idx
    car = np.sin(2 * np.pi * f * t + mod)
    tine = np.sin(2 * np.pi * f * 14 * t) * np.exp(-t / 0.03) * 0.08 * vel
    env = np.exp(-t / (1.2 + 0.8 * (60 / max(30, midi)))) * np.minimum(1, t / 0.003)
    y = (car + tine) * env
    # release after dur
    rel = np.ones(n)
    k = int(dur * SR)
    rel[k:] = np.exp(-(t[k:] - dur) / 0.12)
    return fade((y * rel * vel).astype(np.float32), 0.001, 0.05)


def bell(midi: float, dur: float = 2.0, vel: float = 0.8) -> np.ndarray:
    """A dark trap bell (FM, inharmonic 3.5:1)."""
    n = int(dur * SR)
    t = np.arange(n) / SR
    f = mtof(midi)
    mod = np.sin(2 * np.pi * f * 3.5 * t) * 2.2 * np.exp(-t / 0.4)
    y = np.sin(2 * np.pi * f * t + mod) * np.exp(-t / 0.9) * np.minimum(1, t / 0.002)
    return fade((y * vel).astype(np.float32), 0.001, 0.2)


def pluck(midi: float, dur: float = 1.0, bright: float = 0.6, vel: float = 0.8) -> np.ndarray:
    """Karplus–Strong: a plucked string / synth pluck."""
    f = mtof(midi)
    n = int(dur * SR)
    p = max(2, int(SR / f))
    buf = R.g.uniform(-1, 1, p).astype(np.float32)
    buf = butter(buf, "lowpass", 800 + 9000 * bright) if p > 20 else buf
    out = np.empty(n, np.float32)
    damp = 0.4975 + 0.002 * bright
    for i in range(n):
        j = i % p
        out[i] = buf[j]
        buf[j] = damp * (buf[j] + buf[(j + 1) % p])
    return fade((out * vel).astype(np.float32), 0.001, 0.05)


def lead(midi: float, dur: float, kind: str = "saw", glide_from: float | None = None, vib: float = 0.0, cutoff: float = 4000) -> np.ndarray:
    """A mono lead ('saw', 'square', 'sine'), optional glide in and vibrato."""
    n = int((dur + 0.08) * SR)
    t = np.arange(n) / SR
    f = np.full(n, mtof(midi))
    if glide_from is not None:
        f = mtof(glide_from) + (mtof(midi) - mtof(glide_from)) * np.clip(t / 0.06, 0, 1)
    if vib:
        f = f * (1 + vib * np.sin(2 * np.pi * 5.5 * t) * np.clip((t - 0.15) / 0.2, 0, 1))
    if kind == "saw":
        y = signal.sawtooth(phase_osc(f, n)).astype(np.float32)
    elif kind == "square":
        y = signal.square(phase_osc(f, n)).astype(np.float32)
    else:
        y = np.sin(phase_osc(f, n)).astype(np.float32)
    y = butter(y, "lowpass", cutoff, 2)
    return (y * adsr(n, 0.008, 0.12, 0.8, 0.08)).astype(np.float32)


def arp_note(midi: float, dur: float, cutoff: float = 3000) -> np.ndarray:
    n = int(dur * SR)
    y = saw(mtof(midi), n) * 0.6 + square(mtof(midi) * 2, n, 0.25) * 0.2
    t = np.arange(n) / SR
    y = butter(y, "lowpass", cutoff, 2) * (np.exp(-t / max(0.05, dur * 0.6)))
    return fade(y.astype(np.float32), 0.002, 0.02)


# ── texture and transitions ─────────────────────────────────────────────────


def vinyl(seconds: float, crackle: float = 0.6) -> np.ndarray:
    n = int(seconds * SR)
    hiss = butter(R.noise(seconds), "bandpass", [800, 7000]) * 0.03
    pops = np.zeros(n, np.float32)
    count = int(seconds * 9 * crackle)
    for _ in range(count):
        i = int(R.uniform(0, n - 200))
        k = int(R.uniform(20, 120))
        pops[i : i + k] += R.g.standard_normal(k).astype(np.float32) * np.exp(-np.arange(k) / 15) * R.uniform(0.05, 0.5)
    y = hiss + butter(pops, "highpass", 1200)
    return np.stack([y, np.roll(y, 431)], axis=1).astype(np.float32)


def riser(seconds: float, top: float = 7000) -> np.ndarray:
    """Noise through a band-pass that climbs, swelling into the downbeat."""
    x = R.noise(seconds).astype(np.float64)
    n = len(x)
    out = np.zeros(n)
    block = 512
    zi = np.zeros((1, 2))
    for s in range(0, n, block):
        p = s / n
        fc = 250 * (top / 250) ** (p**1.6)
        sos = signal.butter(1, [fc * 0.8, min(fc * 1.25, SR * 0.45)], btype="bandpass", fs=SR, output="sos")
        o, zi = signal.sosfilt(sos, x[s : s + block], zi=zi)
        out[s : s + block] = o
    out *= np.linspace(0, 1, n) ** 2.2
    out /= np.abs(out).max() + 1e-9
    out = out.astype(np.float32)
    return np.stack([out, np.roll(out, 113)], axis=1)


def downlifter(seconds: float) -> np.ndarray:
    return riser(seconds)[::-1].copy()


def reverse_swell(seconds: float) -> np.ndarray:
    n = int(seconds * SR)
    t = np.arange(n) / SR
    y = butter(R.noise(seconds), "highpass", 3500) * np.exp(-(seconds - t) / 0.45)
    y /= np.abs(y).max() + 1e-9
    return np.stack([y, np.roll(y, 211)], axis=1)


def sub_drop(seconds: float = 1.6) -> np.ndarray:
    n = int(seconds * SR)
    t = np.arange(n) / SR
    f = 30 + 52 * np.exp(-t / 0.35)
    y = np.sin(phase_osc(f, n)) * np.exp(-t / 0.55)
    return fade(np.tanh(1.5 * y).astype(np.float32), 0.003, 0.2)


def impact(boom: bool = True) -> np.ndarray:
    """A cinematic hit: the CC0 concert bass drum and a sub drop together."""
    bd = resample_semis(INST.bass_drum(boom)[: int(4 * 44100)], -1)
    bd = fade(bd, 0.001, 1.2)
    sd = stereo(sub_drop(1.6))
    n = max(len(bd), len(sd))
    out = np.zeros((n, 2), np.float32)
    out[: len(bd)] += bd * 0.9
    out[: len(sd)] += sd * 0.6
    return out


# ── space ────────────────────────────────────────────────────────────────────


def hall_ir(seconds: float, rt60: float, low_cut: float, high_cut: float, predelay: float, seed: int = 7) -> np.ndarray:
    g = np.random.default_rng(seed)
    n = int(seconds * SR)
    t = np.arange(n) / SR
    decay = np.exp(-6.9 * t / rt60)
    chans = []
    for _ in range(2):
        x = g.standard_normal(n).astype(np.float32) * decay
        dark = butter(x, "lowpass", high_cut * 0.35)
        mix = np.clip(t / rt60, 0, 1)
        x = x * (1 - mix) + dark * mix
        x = butter(butter(x, "highpass", low_cut), "lowpass", high_cut)
        chans.append(x)
    ir = np.stack(chans, axis=1)
    ir = np.concatenate([np.zeros((int(predelay * SR), 2), np.float32), ir])
    return (ir / np.sqrt((ir**2).sum(axis=0).mean())).astype(np.float32)


def convolve(x: np.ndarray, ir: np.ndarray) -> np.ndarray:
    x = stereo(x)
    return np.stack([signal.fftconvolve(x[:, c], ir[:, c])[: len(x)] for c in range(2)], axis=1).astype(np.float32)


def delay(x: np.ndarray, seconds: float, feedback: float = 0.35, mix: float = 0.3, pingpong: bool = True, tone: float = 4500) -> np.ndarray:
    x = stereo(x)
    d = int(seconds * SR)
    out = np.zeros_like(x)
    tap = x.copy()
    for k in range(1, 7):
        tap = butter(tap, "lowpass", tone) * feedback if k > 1 else butter(tap, "lowpass", tone) * mix
        shifted = np.zeros_like(x)
        shifted[d * k :] = tap[: len(x) - d * k] if d * k < len(x) else 0
        if pingpong and k % 2 == 1:
            shifted = shifted[:, ::-1]
        out += shifted
    return out.astype(np.float32)


# ── the track ────────────────────────────────────────────────────────────────


def loudness_gain(x: np.ndarray, target_rms_db: float) -> float:
    rms = math.sqrt(float((x.astype(np.float64) ** 2).mean()) + 1e-12)
    return 10 ** (target_rms_db / 20) / rms


def follower(trigger: np.ndarray, release: float) -> np.ndarray:
    env = np.abs(stereo(trigger)).max(axis=1)
    k = math.exp(-1 / (release * SR))
    out = signal.lfilter([1 - k], [1, -k], env)
    out = np.maximum(out, env)
    return out / (out.max() + 1e-9)


def limiter(x: np.ndarray, ceiling_db: float = -1.0, look: float = 0.005, release: float = 0.12) -> np.ndarray:
    ceiling = 10 ** (ceiling_db / 20)
    peak = np.abs(x).max(axis=1)
    need = np.minimum(1.0, ceiling / np.maximum(peak, 1e-9))
    w = int(look * SR)
    g = minimum_filter1d(need, size=2 * w + 1, mode="nearest")
    k = math.exp(-1 / (release * SR))
    # instant attack (the look-ahead minimum already leads), exponential recovery
    smooth = signal.lfilter([1 - k], [1, -k], g, zi=[g[0] * k])[0]
    sm = np.minimum(g, smooth)
    return np.clip(x * sm[:, None], -ceiling, ceiling)


@dataclass
class Track:
    bpm: float
    bars: int
    seed: int = 1
    tail: float = 6.0
    buses: dict[str, np.ndarray] = field(default_factory=dict)

    def __post_init__(self):
        self.beat = 60 / self.bpm
        self.bar = 4 * self.beat
        self.sixteenth = self.beat / 4
        self.loop = int(round(self.bars * self.bar * SR))
        self.n = self.loop + int(self.tail * SR)
        self.rand = Rand(self.seed)

    def t(self, bar: float, beat: float = 0.0) -> float:
        """Bar (1-based) and beat (0-based quarter notes) → seconds."""
        return (bar - 1) * self.bar + beat * self.beat

    def place(self, bus: str, at: float, x: np.ndarray, gain: float = 1.0, pan: float = 0.0):
        if bus not in self.buses:
            self.buses[bus] = np.zeros((self.n, 2), dtype=np.float32)
        x = stereo(np.asarray(x, dtype=np.float32))
        i = int(round(at * SR))
        if i >= self.n:
            return
        if i < 0:
            x = x[-i:]
            i = 0
        k = min(len(x), self.n - i)
        self.buses[bus][i : i + k] += x[:k] * pan_gain(pan) * gain

    def human(self, amount: float = 0.006) -> float:
        """A little timing looseness (seconds) for hats and keys."""
        return self.rand.uniform(-amount, amount)

    def mixdown(
        self,
        levels: dict[str, float],
        *,
        hall: dict[str, float] | None = None,
        plate: dict[str, float] | None = None,
        duck: dict[str, float] | None = None,
        duck_by: str = "kick",
        duck_release: float = 0.16,
        hp: dict[str, float] | None = None,
        lp: dict[str, float] | None = None,
        glue: tuple[str, ...] = ("kick", "bass", "snare", "clap"),
        master_rms: float = -15.5,
        ceiling: float = -1.2,
        hall_rt: float = 2.4,
        master_lp: float = 16000,
        lofi: float = 0.0,
    ) -> np.ndarray:
        """Balance the buses (RMS dB over the loop), add space, duck under the kick, wrap the tail, master."""
        stems: dict[str, np.ndarray] = {}
        for name, x in self.buses.items():
            y = x
            if hp and name in hp:
                y = butter(y, "highpass", hp[name])
            if lp and name in lp:
                y = butter(y, "lowpass", lp[name])
            lvl = levels.get(name)
            if lvl is None:
                raise SystemExit(f"no level for bus '{name}'")
            seg = y[: self.loop]
            if float(np.abs(seg).max()) < 1e-7:
                stems[name] = y
                continue
            stems[name] = y * loudness_gain(seg, lvl)
        if duck and duck_by in stems:
            env = follower(stems[duck_by], duck_release)[:, None]
            for name, depth in duck.items():
                if name in stems:
                    stems[name] = stems[name] * (10 ** (-depth * env / 20)).astype(np.float32)
        wet = np.zeros((self.n, 2), np.float32)
        if hall:
            ir = hall_ir(min(4.0, hall_rt * 1.4), hall_rt, 180, 7500, 0.025)
            send = sum((stems[k] * v for k, v in hall.items() if k in stems), np.zeros((self.n, 2), np.float32))
            wet += convolve(send, ir) * 0.55
        if plate:
            ir2 = hall_ir(1.4, 1.0, 300, 9500, 0.012, seed=11)
            send2 = sum((stems[k] * v for k, v in plate.items() if k in stems), np.zeros((self.n, 2), np.float32))
            wet += convolve(send2, ir2) * 0.45
        music = sum(stems.values()) + wet
        dr = [stems[g] for g in glue if g in stems]
        if dr:
            drums = sum(dr)
            music = music - drums + np.tanh(1.25 * drums) / 1.25
        # wrap the tail round so the end runs into the start (a seamless loop)
        loop = music[: self.loop].copy()
        loop[: self.n - self.loop] += music[self.loop :]
        pre = np.concatenate([loop[-SR:], loop])
        pre = butter(butter(pre, "highpass", 26), "lowpass", master_lp)
        if lofi > 0:
            # tape: a soft top, a little wow
            pre = butter(pre, "lowpass", 16000 - 9000 * lofi)
        loop = pre[SR:]
        loop *= loudness_gain(loop, master_rms)
        three = np.concatenate([loop, loop, loop])
        three = limiter(three, ceiling)
        return three[self.loop : 2 * self.loop].astype(np.float32)


def report(y: np.ndarray, name: str = "") -> dict:
    """Objective checks a track has to pass before it ships (the agent can't listen, the numbers can)."""
    mono = y.mean(axis=1).astype(np.float64)
    peak = float(np.abs(y).max())
    rms = math.sqrt(float((mono**2).mean()) + 1e-20)
    f, p = signal.welch(mono, SR, nperseg=8192)
    tot = p.sum() + 1e-30
    bands = {
        "sub<60": p[f < 60].sum() / tot,
        "low60-250": p[(f >= 60) & (f < 250)].sum() / tot,
        "mid250-2k": p[(f >= 250) & (f < 2000)].sum() / tot,
        "high2k-8k": p[(f >= 2000) & (f < 8000)].sum() / tot,
        "air>8k": p[f >= 8000].sum() / tot,
    }
    # loudness over 3 s windows: no dead stretch, no section 10 dB under the rest
    w = 3 * SR
    wins = [math.sqrt(float((mono[i : i + w] ** 2).mean()) + 1e-20) for i in range(0, len(mono) - w, w)]
    wins_db = [20 * math.log10(v) for v in wins]
    corr = float(np.corrcoef(y[:, 0], y[:, 1])[0, 1]) if y.shape[1] == 2 else 1.0
    out = {
        "name": name,
        "seconds": round(len(y) / SR, 2),
        "peak_dbfs": round(20 * math.log10(peak + 1e-12), 2),
        "rms_dbfs": round(20 * math.log10(rms), 2),
        "crest_db": round(20 * math.log10((peak + 1e-12) / rms), 2),
        "dc": round(float(mono.mean()), 5),
        "lr_correlation": round(corr, 3),
        "quietest_3s_db_vs_median": round(min(wins_db) - float(np.median(wins_db)), 2) if wins_db else 0.0,
        "bands": {k: round(float(v), 3) for k, v in bands.items()},
        "clipped_samples": int((np.abs(y) >= 0.999).sum()),
    }
    return out
