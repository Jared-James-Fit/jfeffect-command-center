"""Old School: golden-era boom bap in C minor at 90 BPM, written for JF Effect.

An original piece (nothing licensed from anyone). The soul piano loop is the
CC0 upright piano from VSCO-2-CE and the horn stabs are its CC0 F horn and
tenor trombone, all played from the note tables below; everything else is
synthesized in jfdsp or in this file: the dusty kick, the fat snare with its
room, the swung hats, the shaker, the walking upright bass (a plucked, woody
sine with its harmonics and a finger thump), the crashes, the noise swells,
the reversed piano swells (the CC0 piano played backwards) and the vinyl.

Harmony, one chord a bar, a jazzy minor loop in C:
  Cm9 · Fm9 · Abmaj7 · G7b9
(i9 · iv9 · VImaj7 · V7b9, the V borrowing B natural from C harmonic minor).
The piano voices them close and moves by step (Eb3 G3 Bb3 D4 · F3 Ab3 Eb4 G4 ·
Ab3 C4 Eb4 G4 · F3 Ab3 B3 D4, the last falling back into the first), the bass
has the roots, and nothing ever rubs: no two sounding notes sit a semitone or
a minor ninth apart (the G7b9's own G under A flat excepted), which `_check`
proves for every note in the track before anything renders.

The hook is the piano's 4-bar phrase on top of the chords: a falling D-C-B flat
to G and back up, a C-E flat-C sigh, a reach up to G5 over the A flat, and the
dominant's B-A flat-B-D turn that drops back into the top of the loop.

Form (32 bars, about 85 s, the last bar running straight back into the first):
   1–4   intro: the piano loop alone behind a low-pass that opens like a
         record being turned up, vinyl, the bass on soft long roots; a rim and
         8th hats from bar 3, the bass walking in bar 4, a snare fill and a
         reversed piano swell into
   5–12  the beat: a dusty kick (one, the a of two, the and of three, moving
         round over the 4 bars), a fat snare on two and four with its room,
         swung 16th hats, the upright walking (the root on one, chord tones,
         a step into the next root) with dead-note rakes, the piano loop; a
         shaker and ghost snares join at bar 9, a fill at bar 12 and a noise
         fall into
  13–16  the break: half-time drums (snare on three), the chords drop out and
         the piano's melody plays alone with a ping-pong echo over the walking
         bass; the trombones swell in on long low chord tones in 15–16, a
         snare roll and a reversed swell into
  17–24  the hook: the full beat with open hats and the shaker, and the horns
         (F horn and trombone together) stabbing every downbeat, a crash on
         the way in
  25–32  the hook again, bigger: the horns answer themselves on the and of
         three over the Fm9 and the G7b9, the piano's melody doubled an octave
         up from bar 29; bar 32's drums stop after beat two, the last horn
         stab hangs, the piano's low-pass closes back to where the intro
         starts and the bass walks down D to C, so the loop has no seam.
"""
from __future__ import annotations

import functools
import os
import sys
from typing import NamedTuple

import numpy as np
from scipy import signal

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import jfdsp as J  # noqa: E402

BPM = 90
BARS = 32
SEED = 9032

META = {
    "slug": "old-school",
    "title": "Old School",
    "artist": "JF Effect",
    "genres": ["boom_bap", "hip_hop"],
    "moods": ["confident", "nostalgic", "focused"],
    "intensity": 3,
    "bpm": BPM,
    "key": "C minor",
    "categories": ["volume", "lifestyle", "heavy_day"],
    "description": "Golden-era boom bap in C minor: a soulful upright piano loop, dusty swung drums, "
    "a walking upright bass and horn stabs. Made for volume days, long sessions and gym lifestyle clips.",
    # the hook, where the horns come in (bar 17)
    "preview_start": round(16 * 4 * 60 / BPM, 2),
    "loop": True,
}

S16 = 60 / BPM / 4
SWING = 0.22  # an odd 16th lands at 61% of its 8th (MPC-style swing), in 16ths

# ── harmony (pitch classes; MIDI 60 = C4) ────────────────────────────────────

NAT_MINOR = {0, 2, 3, 5, 7, 8, 10}  # C D Eb F G Ab Bb
HARM_MINOR = {0, 2, 3, 5, 7, 8, 11}  # C D Eb F G Ab B (the V7b9's scale)

CHORDS = [
    # name, root pc, chord tones, tensions the melody may use off the downbeat, scale,
    # piano voicing, brass stab (trombones, horns)
    {"name": "Cm9", "root": 0, "pcs": {0, 3, 7, 10, 2}, "tens": {5}, "scale": NAT_MINOR,
     "keys": [51, 55, 58, 62], "tbn": [48, 55], "horn": [70, 74]},  # Eb3 G3 Bb3 D4 / C3 G3 · Bb4 D5
    {"name": "Fm9", "root": 5, "pcs": {5, 8, 0, 3, 7}, "tens": {10}, "scale": NAT_MINOR,
     "keys": [53, 56, 63, 67], "tbn": [41, 48], "horn": [65, 72]},  # F3 Ab3 Eb4 G4 / F2 C3 · F4 C5
    {"name": "Abmaj7", "root": 8, "pcs": {8, 0, 3, 7}, "tens": {10}, "scale": NAT_MINOR,
     "keys": [56, 60, 63, 67], "tbn": [44, 51], "horn": [72, 75]},  # Ab3 C4 Eb4 G4 / Ab2 Eb3 · C5 Eb5
    {"name": "G7b9", "root": 7, "pcs": {7, 11, 2, 5, 8}, "tens": set(), "scale": HARM_MINOR,
     "keys": [53, 56, 59, 62], "tbn": [43, 53], "horn": [71, 74]},  # F3 Ab3 B3 D4 / G2 F3 · B4 D5
]

# the piano's chord comp in a bar: (16th step, length in 16ths, velocity)
COMP = [(0, 10, 1.0), (10, 6, 0.78)]

# the hook, (16th step, MIDI, length in 16ths), one bar per chord
MELODY = [
    [(0, 74, 3), (3, 72, 3), (6, 70, 4), (10, 67, 2), (12, 70, 4)],  # D5 C5 Bb4 G4 Bb4
    [(0, 72, 4), (4, 75, 2), (6, 72, 4), (10, 70, 2), (12, 67, 4)],  # C5 Eb5 C5 Bb4 G4
    [(0, 75, 3), (3, 79, 3), (6, 75, 4), (10, 72, 2), (12, 70, 4)],  # Eb5 G5 Eb5 C5 Bb4
    [(0, 74, 3), (3, 71, 3), (6, 68, 4), (10, 71, 2), (12, 74, 2), (14, 71, 2)],  # D5 B4 Ab4 B4 D5 B4
]

# the walking upright: (16th step, MIDI, length in 16ths), root on one, a step into the next root
WALK = [
    [(0, 36, 3.3), (4, 43, 3.3), (8, 46, 3.3), (12, 43, 3.3)],  # C2 G2 Bb2 G2 → F
    [(0, 41, 3.3), (4, 44, 3.3), (8, 48, 3.3), (12, 46, 3.3)],  # F2 Ab2 C3 Bb2 → Ab
    [(0, 44, 3.3), (4, 48, 3.3), (8, 39, 3.3), (12, 41, 3.3)],  # Ab2 C3 Eb2 F2 → G
    [(0, 43, 3.3), (4, 47, 3.3), (8, 50, 3.3), (12, 38, 3.3)],  # G2 B2 D3 D2 → C
]
ROOT_BASS = [36, 41, 44, 43]  # C2 F2 Ab2 G2, the intro's long roots

# the break's echo: a dotted 8th, two taps
ECHO = 3
ECHO_TAPS = [(1, 0.42), (2, 0.2)]

# the reversed piano swell into a section: G and D, common to the G7b9 it swells over and the Cm9 it lands on
REVERSE_NOTES = [67, 74, 79]
REVERSE_INTO = (5, 17)

# ── drums (16th steps in a bar) ──────────────────────────────────────────────

KICKS = [[0, 7, 10], [0, 3, 10], [0, 7, 10], [0, 10, 14]]  # per bar of the 4-bar loop
KICKS_HALF = [[0, 10], [0, 10], [0, 10], [0, 7, 10]]
# fills into the next section: bar → (kicks, [(snare step, velocity)]) from step 12 on (bar 16: from 8 on)
FILLS = {
    4: ([10], [(12, 0.55), (13, 0.32), (14, 0.7), (15, 0.88)]),
    8: ([], [(12, 0.95), (14, 0.3)]),
    12: ([14], [(12, 0.95), (13, 0.45), (14, 0.65), (15, 0.85)]),
    16: ([8, 12], [(8 + j, 0.3 + 0.06 * j) for j in range(8)]),
    20: ([], [(12, 0.95), (14, 0.3), (15, 0.2)]),
    24: ([14], [(12, 0.95), (13, 0.45), (14, 0.65), (15, 0.85)]),
    28: ([14], [(12, 0.95), (14, 0.3), (15, 0.2)]),
}
HAT_VEL = [0.95, 0.32, 0.62, 0.4]  # per 16th inside a beat


def section(bar: int) -> str:
    if bar <= 4:
        return "intro"
    if bar <= 12:
        return "verse"
    if bar <= 16:
        return "break"
    if bar <= 24:
        return "hook"
    return "hook2"


def chord_of(bar: int) -> dict:
    return CHORDS[(bar - 1) % 4]


# ── the score: every pitched note, written as data, checked, then rendered ───


class N(NamedTuple):
    part: str  # chord · mel · mel8 (octave double) · echo1/echo2 · bass · tbn · horn · tbn_swell · rev
    bar: int
    step: float
    length: float  # in 16ths
    midi: int
    vel: float


# how long each part rings after it's let go (seconds): the damper, the string, the brass player's breath
REL_PIANO = 0.07
REL_BASS = 0.05
REL_BRASS = 0.11
REL_SWELL = 0.12
REL = {"chord": REL_PIANO, "mel": REL_PIANO, "mel8": REL_PIANO, "echo1": REL_PIANO, "echo2": REL_PIANO,
       "bass": REL_BASS, "tbn": REL_BRASS, "horn": REL_BRASS, "tbn_swell": REL_SWELL, "rev": 0.0}


def swing_of(step: float) -> float:
    """How late a 16th lands, in 16ths: the odd ones are pushed back by the swing."""
    return SWING if int(step) == step and int(step) % 2 == 1 else 0.0


def held(n: N) -> float:
    """How long a note is held before its release, in 16ths: as written, cut so its release is over by the bar
    line (nothing rings into the next chord). The reversed piano's 'release' is its attack, landing on the bar."""
    if n.part == "rev":
        return n.length
    return round(min(n.length, 16 - n.step - swing_of(n.step) - REL[n.part] / S16), 4)


def sounding(n: N) -> tuple[float, float]:
    """Where a note sounds, swing and release included, in 16ths from the top of the track."""
    a = (n.bar - 1) * 16 + n.step + swing_of(n.step)
    return a, a + held(n) + REL[n.part] / S16


def score() -> list[N]:
    out: list[N] = []
    for bar in range(1, BARS + 1):
        sec = section(bar)
        ci = (bar - 1) % 4
        ch = CHORDS[ci]

        # piano chords (not in the break)
        if sec != "break":
            for step, ln, vel in COMP:
                if step == 0 and sec in ("hook", "hook2"):
                    vel *= 0.8  # under the horn stab the loop sits back a little, so the '1' doesn't pile up
                for m in ch["keys"]:
                    out.append(N("chord", bar, step, ln, m, vel))

        # piano melody, doubled an octave up from bar 29
        for step, m, ln in MELODY[ci]:
            acc = 1.0 if step % 4 == 0 else 0.86
            if step == 0 and sec in ("hook", "hook2"):
                acc = 0.8  # the horns double this note on top: the stab carries the accent
            out.append(N("mel", bar, step, ln, m, acc))
            if bar >= 29:
                out.append(N("mel8", bar, step, ln, m + 12, 0.35 * acc))
            # the break's ping-pong echo, a dotted 8th apart, written out (only taps that end inside
            # the bar, so an echo never rings over the next chord)
            if sec == "break":
                for k, g in ECHO_TAPS:
                    if step + ECHO * k + ln <= 16:
                        out.append(N(f"echo{k}", bar, step + ECHO * k, ln, m, g * acc))

        # bass: long roots in the intro, walking from bar 4; dead-note rakes on the 2nd and 4th bars
        if sec == "intro" and bar < 4:
            out.append(N("bass", bar, 0, 14, ROOT_BASS[ci], 0.7))
        else:
            for step, m, ln in WALK[ci]:
                v = 1.0 if step == 0 else 0.84
                out.append(N("bass", bar, step, ln, m, v))
            if sec in ("verse", "hook", "hook2") and ci in (1, 3):
                out.append(N("bass", bar, 15, 0.6, WALK[ci][-1][1], 0.3))

        # horns: a stab on every downbeat in the second half, an answer on the and of three in 25–32
        if sec in ("hook", "hook2"):
            stabs = [(0, 2.4, 1.0)]
            if sec == "hook2" and ci in (1, 3):
                stabs.append((10, 1.6, 0.72))
            for step, ln, vel in stabs:
                for m in ch["tbn"]:
                    out.append(N("tbn", bar, step, ln, m, 0.75 * vel))  # the trombones are the body, the horns the edge
                for m in ch["horn"]:
                    out.append(N("horn", bar, step, ln, m, vel))

        # the trombones' swell into the hook: long roots and fifths, bars 15–16
        if bar in (15, 16):
            for m in ch["tbn"]:
                out.append(N("tbn_swell", bar, 0, 16, m, 0.7))

        # reversed piano into bars 5 and 17 (it sits on the G7b9's last two beats)
        if bar + 1 in REVERSE_INTO:
            for m in REVERSE_NOTES:
                out.append(N("rev", bar, 8, 8, m, 1.0))
    return out


def _dist(a: int, b: int) -> int:
    d = (a - b) % 12
    return min(d, 12 - d)


def _check(notes: list[N]):
    for c in CHORDS:
        assert c["pcs"] <= c["scale"] and c["tens"] <= c["scale"], c["name"]
        assert all(m % 12 in c["pcs"] for m in c["keys"] + c["tbn"] + c["horn"]), c["name"]
    for i, c in enumerate(CHORDS):
        assert WALK[i][0][1] % 12 == c["root"] and ROOT_BASS[i] % 12 == c["root"], c["name"]
        # the walk's last note steps (by a tone or less, or the same note) into the next root
        nxt = CHORDS[(i + 1) % 4]["root"]
        assert _dist(WALK[i][-1][1], nxt) <= 2, c["name"]
    for n in notes:
        c = chord_of(n.bar)
        pc = n.midi % 12
        assert pc in c["scale"], n
        if n.part in ("chord", "bass") and n.step == 0:
            assert pc in (c["pcs"] if n.part == "chord" else {c["root"]}), n
        if n.part in ("chord", "tbn", "horn", "tbn_swell"):
            assert pc in c["pcs"], n
        if n.part in ("mel", "mel8") or n.part.startswith("echo"):
            assert pc in c["pcs"] or (pc in c["tens"] and (n.step != 0 or n.part.startswith("echo"))), n
        if n.part == "rev":
            assert pc in c["pcs"] and pc in chord_of(n.bar % BARS + 1)["pcs"], n
    # no two notes sounding together a semitone or a minor ninth apart (the V7b9's root under its b9 excepted),
    # counting every release, and nothing ringing past its own bar line into the next chord
    by_step: dict[int, list[N]] = {}
    for n in notes:
        a, b = sounding(n)
        assert held(n) > 0 and b <= n.bar * 16 + 1e-6, n
        for k in range(int(np.floor(a)), int(np.ceil(b - 1e-6))):
            by_step.setdefault(k % (BARS * 16), []).append(n)
    for k, here in by_step.items():
        for i, a in enumerate(here):
            for b in here[i + 1 :]:
                lo, hi = sorted((a.midi, b.midi))
                if hi - lo and (hi - lo) % 12 == 1:
                    c = chord_of(k // 16 + 1)
                    assert c["name"] == "G7b9" and lo % 12 == 7 and hi % 12 == 8, (k, a, b)


# ── sounds ───────────────────────────────────────────────────────────────────


@functools.lru_cache(maxsize=None)
def piano(midi: int, seconds: float) -> np.ndarray:
    s = J.pick(J.INST.piano, midi, 2)
    return J.fade(J.pitched(s.path, midi - s.midi, seconds + REL_PIANO), 0.002, REL_PIANO)


@functools.lru_cache(maxsize=None)
def dark_piano(midi: int, seconds: float) -> np.ndarray:
    """An echo tap: the same piano note, darker, as a tape delay would give it back."""
    return J.butter(piano(midi, seconds), "lowpass", 2600)


@functools.lru_cache(maxsize=None)
def upright(midi: int, dur: float, vel: float) -> np.ndarray:
    """A plucked upright bass: a sine whose 2nd to 4th harmonics fade fast (the woody attack), a small
    pitch sag as the string settles, a finger thump, a quick fall to a soft sustain, warmed and low-passed."""
    n = int((dur + REL_BASS) * J.SR)
    t = np.arange(n) / J.SR
    f = J.mtof(midi) * (1 + 0.012 * np.exp(-t / 0.025))
    ph = J.phase_osc(f, n)
    y = (
        np.sin(ph)
        + 0.5 * np.sin(2 * ph) * np.exp(-t / 0.3)
        + 0.28 * np.sin(3 * ph) * np.exp(-t / 0.13)
        + 0.12 * np.sin(4 * ph) * np.exp(-t / 0.06)
    )
    env = np.minimum(1, t / 0.004) * (0.5 + 0.5 * np.exp(-t / 0.14)) * np.exp(-t / 1.3)
    rng = np.random.default_rng(midi * 7 + 3)
    thump = J.butter(rng.standard_normal(n).astype(np.float32), "lowpass", 700) * np.exp(-t / 0.012) * 0.4
    y = J.saturate((y * env * 0.7 + thump).astype(np.float32), 1.5)
    y = J.butter(y, "lowpass", 2000)
    return J.fade((y * vel).astype(np.float32), 0.001, REL_BASS)


@functools.lru_cache(maxsize=None)
def brass(kind: str, midi: int, dur: float) -> np.ndarray:
    """A brass stab cut from the CC0 sustain samples the way a producer chops a hit off a record: the slow swell
    skipped and the rest of it levelled (so a note never peaks a beat after it lands), a quick attack with a little
    bite, a short tail; each note brought to the same level."""
    samples = J.INST.horn if kind == "horn" else J.INST.tbn
    s = J.pick(samples, midi, 3)
    rel = REL_BRASS
    head = J.pitched(s.path, midi - s.midi, 1.0)
    # skip the swell: start where the note first reaches 60% of its level over its first second
    env = np.abs(head).max(axis=1)
    w = int(0.01 * J.SR)
    frames = env[: len(env) // w * w].reshape(-1, w).max(axis=1)
    first = int(np.argmax(frames >= 0.6 * frames.max()))
    skip = min(0.2, max(0.03, first * 0.01 - 0.008))
    x = J.pitched(s.path, midi - s.midi, skip + dur + rel)[int(skip * J.SR) :]
    # a slow leveller (40 ms windows, several cycles of the lowest trombone note, never lifting anything more than
    # 10 dB) flattens what's left of the player's swell, then the stab's own shape: the bite at the front
    w = int(0.04 * J.SR)
    lvl = np.sqrt(np.convolve((x**2).mean(axis=1), np.ones(w) / w, mode="same"))
    x = x / np.maximum(lvl, 0.32 * lvl.max())[:, None]
    t = np.arange(len(x)) / J.SR
    x = x * (0.8 + 0.2 * np.exp(-t / 0.05))[:, None]
    x = x / (float(np.sqrt((x**2).mean())) + 1e-9) * 0.12
    x = J.saturate(x, 1.4)
    return J.fade(x, 0.012, rel)


@functools.lru_cache(maxsize=None)
def brass_swell(midi: int, dur: float) -> np.ndarray:
    """The trombones' long notes in the break: the sample's own swell, a slow fade in, its release over by the bar
    line (the score shortens the held part, so the A flat never rings into the G7b9's G)."""
    s = J.pick(J.INST.tbn, midi, 2)
    rel = REL_SWELL
    x = J.pitched(s.path, midi - s.midi, dur + rel)
    x = x / (float(np.sqrt((x**2).mean())) + 1e-9) * 0.25
    return J.fade(x, dur * 0.55, rel)


@functools.lru_cache(maxsize=None)
def reverse_piano(seconds: float) -> np.ndarray:
    n = int(seconds * J.SR)
    x = np.zeros((n, 2), np.float32)
    for m in REVERSE_NOTES:
        y = piano(m, seconds)[:n]
        x[: len(y)] += y
    x = x[::-1].copy()
    return J.fade(x, 0.2, 0.004)


def tuned(x: np.ndarray, hz: float, to_midi: int) -> np.ndarray:
    return J.resample_semis(x, float(12 * np.log2(J.mtof(to_midi) / hz)), src_sr=J.SR)


KICK_MIDI = 36  # C2: the tonic, a chord tone of Cm9, Fm9 and Abmaj7, a 7th under the G7b9's B
KNOCK_MIDI = 48  # C3, the same note an octave up


def dusty_kick() -> np.ndarray:
    """The boom bap kick as one hit: the dusty body tuned to C2 with a soft one under it for weight, a short
    pitched knock an octave up (the 'boom' a phone speaker can play), and a 4 ms band-passed click (the 'bap'
    of the beater, 1.5–4 kHz) at about -14 dB, so it knocks on small speakers instead of being only sub."""
    body = J.stereo(tuned(J.kick("boombap"), 55, KICK_MIDI))
    soft = J.stereo(tuned(J.kick("soft"), 52, KICK_MIDI))
    n = max(len(body), len(soft))
    y = np.zeros((n, 2), np.float32)
    y[: len(body)] += body
    y[: len(soft)] += 0.5 * soft
    knock = J.fade(J.stereo(J.tom(KNOCK_MIDI)[: int(0.12 * J.SR)]), 0.0005, 0.04)
    y[: len(knock)] += 0.3 * knock
    k = int(0.004 * J.SR)
    rng = np.random.default_rng(KICK_MIDI)
    clk = J.butter(rng.standard_normal(k * 3).astype(np.float32), "bandpass", [1500, 4000])[:k]
    clk = clk / (np.abs(clk).max() + 1e-9) * np.exp(-np.arange(k) / (0.0012 * J.SR))
    y[:k] += J.stereo(clk.astype(np.float32)) * 10 ** (-14 / 20) * float(np.abs(y).max())
    return J.fade(y, 0.0003, 0.04)


def auto_lowpass(x: np.ndarray, cutoff_at) -> np.ndarray:
    """A low-pass whose cutoff follows `cutoff_at(seconds)` (block-wise biquads, state carried)."""
    y = x.astype(np.float64)
    out = np.zeros_like(y)
    zi = np.zeros((1, 2, 2))
    block = 512
    for s in range(0, len(y), block):
        fc = min(float(cutoff_at((s + block / 2) / J.SR)), J.SR * 0.45)
        sos = signal.butter(2, fc, btype="lowpass", fs=J.SR, output="sos")
        o, zi = signal.sosfilt(sos, y[s : s + block], axis=0, zi=zi)
        out[s : s + block] = o
    return out.astype(np.float32)


# ── the track ────────────────────────────────────────────────────────────────


def render() -> np.ndarray:
    notes = score()
    _check(notes)
    T = J.Track(bpm=BPM, bars=BARS, seed=SEED)
    s16 = T.sixteenth
    loop_s = BARS * T.bar

    def at(bar: int, step: float) -> float:
        return T.t(bar) + (step + swing_of(step)) * s16

    # ── pitched parts from the score ──
    for n in notes:
        when = at(n.bar, n.step)
        sec = section(n.bar)
        seconds = round(held(n) * s16, 4)  # the release follows, inside the bar
        if n.part == "chord":
            # rolled a touch bottom to top, the way a hand lands
            roll = CHORDS[(n.bar - 1) % 4]["keys"].index(n.midi) * 0.009
            T.place("piano", when + roll + T.human(0.002), piano(n.midi, round(seconds - roll, 4)), 0.55 * n.vel, -0.14)
        elif n.part in ("mel", "mel8"):
            x = piano(n.midi, seconds)
            g = n.vel * (0.95 if sec != "break" else 1.05)
            w = when + T.human(0.003)
            T.place("piano", w, x, g, 0.16 if n.part == "mel" else 0.3)
        elif n.part.startswith("echo"):
            # ping-pong: the first tap left, the second right
            T.place("piano", when, dark_piano(n.midi, seconds), n.vel, -0.55 if n.part == "echo1" else 0.55)
        elif n.part == "bass":
            T.place("bass", when, upright(n.midi, seconds, n.vel), 1.0)
        elif n.part in ("tbn", "horn"):
            ch = chord_of(n.bar)
            pan = (-0.32 if n.midi < 50 else -0.18) if n.part == "tbn" else (0.22 if n.midi == min(ch["horn"]) else 0.36)
            # a section a hair behind the kick (the trombones 5 ms, the horns 9), so the '1' isn't one stacked peak
            T.place("horns", when + (0.009 if n.part == "horn" else 0.005), brass(n.part, n.midi, seconds), n.vel, pan)
        elif n.part == "tbn_swell":
            T.place("horns", when, brass_swell(n.midi, seconds), 0.42 * n.vel, -0.25 if n.midi < 50 else 0.2)

    # the reversed piano swells (Cm9's common tones with the G7b9) peaking on the section's downbeat
    for b in REVERSE_INTO:
        rp = reverse_piano(round(2 * T.beat, 4))
        T.place("rev", T.t(b) - len(rp) / J.SR, rp, 1.0, 0.05)

    # ── drums ──
    KICK = dusty_kick()
    SNARE = tuned(J.snare("fat"), 190, 55)  # the body on G3
    RIM = J.butter(J.rim(), "lowpass", 5000)
    # hats and the crash a little crushed, as if sampled off a record (it also takes the spikes off their peaks)
    HAT = J.saturate(J.resample_semis(J.hat(0.032), -3, src_sr=J.SR), 2.5)
    HAT_SOFT = J.saturate(J.resample_semis(J.hat(0.022), -3, src_sr=J.SR), 2.5)
    OHAT = J.saturate(J.resample_semis(J.hat(0.13), -3, src_sr=J.SR), 2.0)
    SHAKER = J.shaker(0.045)
    CRASH = J.saturate(J.crash(1.6), 2.0)
    LAZY = 0.012  # the snare a touch behind the beat

    def kick(bar: int, step: float, v: float):
        T.place("kick", at(bar, step), KICK, v)

    def snare(bar: int, step: float, v: float):
        T.place("snare", at(bar, step) + LAZY, SNARE, v, 0.03)

    for bar in range(1, BARS + 1):
        sec = section(bar)
        ci = (bar - 1) % 4
        last = bar == BARS  # bar 32: the drums stop after beat two, back to the intro
        fill = FILLS.get(bar)  # (kick steps, [(snare step, velocity)]) replacing the bar's own from step 12 (8 in 16)
        cut = 8 if bar == 16 else 12  # where a fill takes over

        # kick and snare
        kicks: list[int] = []
        snares: list[tuple[float, float]] = []
        if sec in ("verse", "hook", "hook2"):
            kicks = list(KICKS[ci])
            snares = [(4, 0.9), (12, 0.95)]
            if (sec != "verse" or bar >= 9) and ci in (1, 3):
                snares += [(7, 0.17), (15, 0.2)]  # ghost notes
        elif sec == "break":
            kicks = list(KICKS_HALF[ci])
            snares = [(8, 0.95)]
            T.place("rim", at(bar, 4), RIM, 0.3, -0.15)
            T.place("rim", at(bar, 12), RIM, 0.3, -0.15)
        elif sec == "intro" and bar >= 3:
            T.place("rim", at(bar, 4), RIM, 0.35, -0.15)
            T.place("rim", at(bar, 12), RIM, 0.35, -0.15)
        if fill:
            fk, fs = fill
            kicks = [k for k in kicks if k < cut] + list(fk)
            snares = [x for x in snares if x[0] < cut] + list(fs)
        if last:
            kicks = [k for k in kicks if k < 8]
            snares = [x for x in snares if x[0] < 8]
        for k in sorted(set(kicks)):
            kick(bar, k, 1.0 if k == 0 else 0.8)
        for st, v in snares:
            snare(bar, st, v)

        # hats: swung 16ths in the beat, 8ths in the break and the intro
        if sec in ("verse", "hook", "hook2"):
            for s in range(16):
                if last and s >= 8:
                    continue
                v = HAT_VEL[s % 4]
                pan = 0.28 if s % 2 == 0 else 0.18
                T.place("hats", at(bar, s) + T.human(0.004), HAT if v > 0.5 else HAT_SOFT, v * (0.9 + 0.2 * T.rand.uniform()), pan)
        elif sec == "break" or (sec == "intro" and bar >= 3):
            for s in range(0, 16, 2):
                v = (0.7 if s % 4 == 0 else 0.5) * (0.75 if sec == "intro" else 1.0)
                T.place("hats", at(bar, s) + T.human(0.004), HAT_SOFT, v, 0.25)
        if (sec == "verse" and ci == 3) or (sec in ("hook", "hook2") and not last):
            T.place("ohat", at(bar, 14), OHAT, 0.55 if sec == "verse" else 0.62, -0.22)
        if (sec == "verse" and bar >= 9) or sec in ("hook", "hook2", "break"):
            for s in range(16):
                if last and s >= 8:
                    continue
                v = 0.55 if s % 4 == 2 else (0.32 if s % 2 == 0 else 0.2)
                T.place("shaker", at(bar, s) + T.human(0.004), SHAKER, v, -0.32)

    # crashes where the horns come in and come back bigger
    T.place("crash", T.t(17), CRASH, 1.0, 0.15)
    T.place("crash", T.t(25), CRASH, 0.8, -0.1)

    # ── transitions ──
    T.place("fx", T.t(4, 2), J.reverse_swell(2 * T.beat), 0.45)
    T.place("fx", T.t(12, 3), J.downlifter(T.beat + T.bar * 0.5), 0.35)
    T.place("fx", T.t(16, 2), J.reverse_swell(2 * T.beat), 0.35)
    T.place("fx", T.t(15), J.riser(2 * T.bar, top=5000), 0.3)
    T.place("fx", T.t(24, 3), J.reverse_swell(T.beat), 0.4)

    # the record: crackle and hiss under everything (exactly the loop's length, so it never doubles)
    vin = J.vinyl(loop_s, crackle=0.55)
    r = float(np.sqrt((vin**2).mean()))
    T.place("vinyl", 0.0, np.tanh(vin / (6 * r)) * 6 * r, 1.0)

    # ── the piano's filter: opening in the intro, open through the track, closing over bar 32's last beats ──
    lo, hi = 480.0, 12000.0
    open_end = 4 * T.bar
    close_start = T.t(32, 2)

    def piano_cut(sec_t: float) -> float:
        s = sec_t % loop_s
        if s < open_end:
            p = s / open_end
            return lo * (hi / lo) ** (p**1.6)
        if s >= close_start:
            p = (s - close_start) / (loop_s - close_start)
            return hi * (lo / hi) ** (p**0.8)
        return hi

    T.buses["piano"] = auto_lowpass(T.buses["piano"], piano_cut)
    # a little grit, as if lifted off a record
    T.buses["piano"] = J.saturate(T.buses["piano"] * 1.6, 1.3) / 1.6

    return T.mixdown(
        {
            "piano": -17.5,
            "bass": -18.0,
            "kick": -18.5,
            "snare": -20.0,
            "rim": -43.0,
            "hats": -28.5,
            "ohat": -35.0,
            "shaker": -34.0,
            "horns": -23.5,
            "rev": -36.0,
            "crash": -33.0,
            "fx": -38.0,
            "vinyl": -34.0,
        },
        hall={"piano": 0.16, "horns": 0.22, "rev": 0.3, "snare": 0.06, "fx": 0.25, "crash": 0.1},
        plate={"snare": 0.32, "rim": 0.2, "horns": 0.1},
        duck={"bass": 1.5, "piano": 0.8, "vinyl": 1.5},
        hp={"piano": 130, "horns": 110, "rev": 200, "hats": 5000, "ohat": 4000, "shaker": 3000,
            "snare": 120, "rim": 300, "crash": 3500, "fx": 250, "vinyl": 700, "kick": 30, "bass": 32},
        lp={"piano": 7800, "horns": 6500, "snare": 8500, "hats": 11000, "vinyl": 7000, "bass": 2200, "kick": 5000},
        glue=("kick", "bass", "snare"),
        master_rms=-15.0,
        ceiling=-1.3,
        hall_rt=1.7,
        master_lp=14500,
        lofi=0.2,
    )
