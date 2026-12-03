"""Mobility: ambient in D major at 70 BPM, written for JF Effect.

An original piece (nothing licensed from anyone). The melody is the CC0 upright
piano from VSCO-2-CE and the swells are the CC0 VSCO-2-CE cello section
(sustained, with vibrato), both played from the note tables below; everything
else is synthesized in jfdsp or in this file: the slow pads (jfdsp.pad's own
recipe of two detuned saws and a sine, its width rebuilt mid/side so it stays
whole on a phone's single speaker), the high shimmer pad, the round sub bass,
the heartbeat pulse (two soft sine thumps tuned to each bar's root), the
shaker, a faint bed of breathing air (high band-passed noise swelling about
every two bars), the reversed piano swells, the noise riser and downlifter and
the soft low impact (jfdsp's, whose boom is the CC0 VSCO-2-CE concert bass
drum, low-passed).

Harmony, one chord a bar, round and round (I · vi · IV · V in D major):
  Dmaj9 · Bm9 · Gmaj9 · A6sus
The pad is two layers. Under everything an open fifth, D3 + A3 (a note of all
four chords), is one held tone for the whole loop: it never restarts, and
every partial runs a whole number of cycles over the loop, so it has no seam
either. Over it three moving voices carry the chord, each a jfdsp.pad note
that only starts or stops where the chord changes and crossfades with equal
power (sine in, cosine out, 1.6 s centred on the bar line), and a note two
chords share is held straight through: so the bed never breathes out at a bar
line. The voices put each chord's root where a phone can play it:
  Dmaj9  F#3 C#4 E4    Bm9  B3 C#4 F#4    Gmaj9  G3 B3 F#4    A6sus  E4 F#4 E5
The sub plays the roots (D2 · B1 · G1 · A1) and ends each one at the bar line
with a short crossfade, so two roots never ring together.

Every pitched note is checked by `_check` before anything renders: everything
is in D major, notes on the beat are chord tones, the cello holds a note of
every chord it spans and never doubles a pad or shimmer note at the same
pitch, and no two sounding notes (pad, shimmer, bass, heartbeat, cello, piano,
the piano's echoes and the reversed swells, with every crossfade and release
counted) are ever a semitone or a minor ninth apart. That is why the melody
never plays G (F# sits over the G chord) and plays D only over the G and A
chords, after the C# before it has faded.

The hook is the piano's four-bar phrase: F#5 sighing to E5 and C#5, an answer
rising A4 · C#5 · F#5, then A5 falling through F#5 to a long D5, and B4 · D5
climbing to a held E5 that leads back to the top.

Form (24 bars, about 82 s, the last bar running straight back into the first):
   1–4   intro: a low open fifth on the piano (D3 + A3) lands the loop home,
         then the pad alone behind a low-pass that slowly opens, a quiet
         heartbeat on beats one and three, the sub barely there; a two-note
         piano hint (B4, E5) with a dotted-8th echo in bars 3–4; a reversed
         piano chord swells into
   5–8   the theme: the piano hook, the pad brighter, the sub fuller
   9–12  the cello: a soft cello line swells in above the pad (A4 · B4 · A4),
         a high shimmer pad above the chords, the heartbeat on every beat, a
         soft shaker on the off-beat 8ths, the piano answering lower down
  13–16  the lift (the preview): a riser and a low impact land it, the pad fully
         open, two cellos (C#5 falling to B4 and A4 over D3 and A2; the pad's
         D3 steps back while the cello holds it), the hook climbing to B5 and
         doubled an octave up, the shaker with 16th ghosts
  17–20  the breath: a downlifter, the pad's filter dips, one cello (F#4, then
         down to a low D3), the heartbeat back to half time, the shaker only on
         the off-beats, a long piano note or two a bar with a long echo
  21–24  outro: the hook's first bar once more, the cello's last swell (A4),
         the shaker thinning out, the pad's filter closing back to where the
         intro starts, the intro's two-note hint and a reversed piano swell
         running into bar 1, so the loop has no seam.
"""
from __future__ import annotations

import functools
import math
import os
import sys

import numpy as np
from scipy import signal

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import jfdsp as J  # noqa: E402

BPM = 70
BARS = 24
SEED = 7011

META = {
    "slug": "mobility",
    "title": "Mobility",
    "artist": "JF Effect",
    "genres": ["ambient"],
    "moods": ["calm", "emotional", "uplifting"],
    "intensity": 1,
    "bpm": BPM,
    "key": "D major",
    "categories": ["recovery", "rehab", "rest_day"],
    "description": (
        "Slow, open ambient in D major: drifting pads, a sparse upright piano melody with a long reverb, "
        "soft cello swells and a quiet heartbeat pulse. Made for mobility work, rehab sessions, recovery and rest days."
    ),
    # the lift, where the two cellos and the doubled hook come in (bar 13)
    "preview_start": round(12 * 4 * 60 / BPM, 2),
    "loop": True,
}

S16 = 60 / BPM / 4

# ── harmony (pitch classes; MIDI 60 = C4) ────────────────────────────────────

SCALE = {2, 4, 6, 7, 9, 11, 1}  # D major: D E F# G A B C#
CORE = (50, 57)  # D3 + A3: held under the whole loop (D and A are in all four chords)
CHORDS = {
    # pcs: chord tones with the extensions the name allows; voices: the pad's three moving notes over
    # the core; root: the sub (and the heartbeat); shimmer: the high pad's two notes (bars 9-16)
    "Dmaj9": {"pcs": {2, 6, 9, 1, 4}, "voices": [54, 61, 64], "root": 38, "shimmer": [76, 81]},  # F#3 C#4 E4
    "Bm9": {"pcs": {11, 2, 6, 9, 1}, "voices": [59, 61, 66], "root": 35, "shimmer": [78, 83]},  # B3 C#4 F#4
    "Gmaj9": {"pcs": {7, 11, 2, 6, 9}, "voices": [55, 59, 66], "root": 31, "shimmer": [78, 81]},  # G3 B3 F#4
    "A6sus": {"pcs": {9, 2, 4, 6}, "voices": [64, 66, 76], "root": 33, "shimmer": [78, 81]},  # E4 F#4 E5
}
# In the breath the cello holds F#4 over the Bm9 bar, so the pad's F#4 moves up to A4 there.
VOICE_OVERRIDE = {18: [59, 61, 69]}  # B3 C#4 A4
ROOT_PC = {"Dmaj9": 2, "Bm9": 11, "Gmaj9": 7, "A6sus": 9}
LOOP = ["Dmaj9", "Bm9", "Gmaj9", "A6sus"]
REVERSE_CHORD = [66, 69, 76]  # F#4 A4 E5: in both the A6sus before and the Dmaj9 after every swell
SHIMMER_BARS = range(9, 17)


def chord_at(bar: int) -> str:
    return LOOP[(bar - 1) % 4]


def voices_at(bar: int) -> list[int]:
    return VOICE_OVERRIDE.get(bar, CHORDS[chord_at(bar)]["voices"])


def section(bar: int) -> str:
    if bar <= 4:
        return "intro"
    if bar <= 8:
        return "A"
    if bar <= 12:
        return "B"
    if bar <= 16:
        return "C"
    if bar <= 20:
        return "breath"
    return "outro"


# ── the piano (step, MIDI, length in 16ths) ──────────────────────────────────

# The hook: F#5 sighing to E5 and C#5; an answer rising to F#5; A5 falling to a long D5; B4 · D5 · E5.
MEL_A = [
    [(0, 78, 6), (6, 76, 2), (8, 73, 8)],
    [(2, 69, 2), (4, 73, 4), (8, 78, 8)],
    [(0, 81, 6), (6, 78, 2), (8, 74, 8)],
    [(2, 71, 2), (4, 74, 4), (8, 76, 8)],
]
# Under the cello's entrance: the same shapes lower and sparser, an A4 pickup into the lift.
MEL_B = [
    [(4, 73, 4), (8, 76, 8)],
    [(0, 78, 8), (10, 76, 2), (12, 73, 4)],
    [(4, 71, 4), (8, 74, 8)],
    [(4, 78, 4), (8, 76, 6), (14, 69, 2)],
]
# The lift: the hook with more notes, climbing to B5, landing on E5.
MEL_C = [
    [(0, 78, 6), (6, 76, 2), (8, 73, 4), (12, 76, 4)],
    [(2, 69, 2), (4, 73, 4), (8, 78, 4), (12, 81, 4)],
    [(0, 83, 6), (6, 81, 2), (8, 78, 8)],
    [(0, 81, 4), (4, 78, 4), (8, 76, 8)],
]
# The breath: one long note a bar for the echo to answer.
MEL_BREATH = [
    [(2, 76, 10)],
    [(4, 73, 8)],
    [(2, 71, 6), (8, 69, 8)],
    [(2, 78, 10)],
]
HINT = {3: [(8, 71, 8)], 4: [(8, 76, 8)]}  # the intro's two notes (and the outro's last two bars)
HOME = [(0, 50, 12), (0, 57, 12)]  # D3 + A3, an open fifth low on the piano: the loop lands home on bar 1
OUTRO = {21: MEL_A[0], 22: [(4, 69, 4), (8, 73, 8)], 23: HINT[3], 24: HINT[4]}


def melody_for(bar: int) -> list[tuple[int, int, int]]:
    sec = section(bar)
    ci = (bar - 1) % 4
    if sec == "intro":
        return HOME if bar == 1 else HINT.get(bar, [])
    if sec == "A":
        return MEL_A[ci]
    if sec == "B":
        return MEL_B[ci]
    if sec == "C":
        return MEL_C[ci]
    if sec == "breath":
        return MEL_BREATH[ci]
    return OUTRO[bar]


def echoed(bar: int) -> bool:
    return section(bar) in ("intro", "breath", "outro")


def doubled(bar: int) -> bool:
    return section(bar) == "C"


# ── the cello (start bar, length in bars, MIDI, gain): long swells ──────────
# Pitched where the pad isn't: the singing line sits in the cello's upper register above the pad's
# voices, and where the low cello holds D3 the pad's own D3 steps back (CORE_D3_DIP).

CELLO = [
    # the entrance: A4 · B4 · A4 (A over D and Bm, B over G, A over A)
    (9, 2, 69, 0.85),
    (11, 1, 71, 0.8),
    (12, 1, 69, 0.75),
    # the lift, upper: C#5 (the maj7 of D, the 9th of Bm) falling to B4 and A4
    (13, 2, 73, 0.9),
    (15, 1, 71, 0.85),
    (16, 1, 69, 0.8),
    # the lift, lower: D3 (root of D, third of Bm), A2 (ninth of G, root of A)
    (13, 2, 50, 0.7),
    (15, 2, 45, 0.7),
    # the breath: F#4 (in D and Bm), then down to a low D3 (in G and A6sus)
    (17, 2, 66, 0.75),
    (19, 2, 50, 0.75),
    # the outro's last swell
    (21, 2, 69, 0.6),
]
CORE_D3_DIP = [b for b0, nb, m, _ in CELLO if m == CORE[0] for b in range(b0, b0 + nb)]  # bars 13-14, 19-20
DIP_LEVEL = 0.25

# ── the pulse and the shaker (16th steps in a bar) ───────────────────────────

HEART = {"half": [0, 8], "full": [0, 4, 8, 12]}
HEART_DUB = 1.3  # the second thump, 1.3 16ths (0.28 s) after the first


def heart_for(bar: int) -> list[int]:
    return HEART["full" if section(bar) in ("B", "C") else "half"]


SHAKE = {
    # off-beat 8ths leaning, on-beats light
    "B": {0: 0.28, 2: 0.55, 4: 0.28, 6: 0.55, 8: 0.28, 10: 0.55, 12: 0.28, 14: 0.55},
    # the lift adds whispered 16ths
    "C": {0: 0.3, 1: 0.14, 2: 0.6, 3: 0.17, 4: 0.3, 5: 0.14, 6: 0.6, 7: 0.17, 8: 0.3, 9: 0.14, 10: 0.6, 11: 0.17, 12: 0.3, 13: 0.14, 14: 0.6, 15: 0.2},
    # the breath and the outro: off-beats only
    "thin": {2: 0.42, 6: 0.42, 10: 0.42, 14: 0.45},
}


def shake_for(bar: int) -> dict[int, float]:
    sec = section(bar)
    if sec in ("B", "C"):
        return SHAKE[sec]
    if sec == "breath" or bar in (21, 22):
        return SHAKE["thin"]
    return {}


# ── timing of the held voices (seconds) ──────────────────────────────────────

XF = 0.8  # a moving pad voice starts this early and ends this late: a 1.6 s crossfade centred on the bar line
PAD_WARMTH = 0.4
SHIMMER_WARMTH = 0.8
REL_MEL = 0.9  # a piano note rings this long past its written length
BASS_OVER = 0.06  # a sub note runs this far past the bar line ...
BASS_FADE = 0.12  # ... fading out over its last 0.12 s while the next root comes in
REL_CELLO = 1.4
CELLO_LEAD = 0.35
ECHO = 3  # the piano's echo: a dotted 8th
ECHO_TAPS = 3
REV_SECONDS = 1.6
REV_BARS = (5, 9, 13, 21, BARS + 1)  # BARS + 1 is bar 1 again: the swell into the loop's top


def runs(notes_at, bars: list[int], cyclic: bool) -> list[tuple[int, int, int]]:
    """Each note's stretches of consecutive bars as (MIDI, first bar, last bar). A note two chords share is
    one stretch, held straight through the bar line. Cyclic: a stretch over the loop's end runs on past
    BARS (bar BARS + 1 is bar 1 again) and isn't counted twice at the top."""
    have = {b: set(notes_at(b)) for b in bars}
    out = []
    for m in sorted(set().union(*have.values())):
        on = [b for b in bars if m in have[b]]
        if cyclic and len(on) == len(bars):
            out.append((m, bars[0], bars[-1] + len(bars)))  # held all the way round (not used here)
            continue
        starts = [b for b in on if not ((b - 1) in on or (cyclic and b == bars[0] and bars[-1] in on))]
        for b in starts:
            e = b
            while True:
                nxt = e + 1
                wrapped = nxt - len(bars) if cyclic and nxt > bars[-1] else nxt
                if wrapped in on and wrapped != b:
                    e = nxt
                else:
                    break
            out.append((m, b, e))
    return out


def pad_runs():
    return runs(voices_at, list(range(1, BARS + 1)), cyclic=True)


def shimmer_runs():
    return runs(lambda b: CHORDS[chord_at(b)]["shimmer"], list(SHIMMER_BARS), cyclic=False)


# ── the checks ───────────────────────────────────────────────────────────────


def _events() -> list[tuple[float, float, int, str]]:
    """Everything pitched as (start, end, MIDI, voice) in 16ths from the top; the first two bars are
    repeated after the last so the loop's seam is checked too."""
    ev = []
    xf = XF / S16
    for k in range(-1, BARS + 3):  # a little before the top and after the end
        lo, hi = (k - 1) * 16, k * 16
        for m in CORE:
            ev.append((lo, hi, m, "core"))
    for shift in (0, BARS * 16):
        for m, b0, b1 in pad_runs():
            ev.append(((b0 - 1) * 16 - xf + shift, b1 * 16 + xf + shift, m, "pad"))
        for m, b0, b1 in shimmer_runs():
            ev.append(((b0 - 1) * 16 - xf + shift, b1 * 16 + xf + shift, m, "shimmer"))
    for k in range(1, BARS + 3):
        bar = (k - 1) % BARS + 1
        base = (k - 1) * 16
        c = CHORDS[chord_at(bar)]
        ev.append((base, base + 16 + BASS_OVER / S16, c["root"], "bass"))
        for s in heart_for(bar):
            for d in (0.0, HEART_DUB):
                ev.append((base + s + d, base + s + d + 0.4 / S16, c["root"], "heart"))
        for step, m, ln in melody_for(bar):
            end = step + ln + REL_MEL / S16
            ev.append((base + step, base + end, m, "mel"))
            if doubled(bar):
                ev.append((base + step, base + end, m + 12, "mel8"))
            if echoed(bar) and m >= 60:  # the low home fifth isn't echoed
                for tap in range(1, ECHO_TAPS + 1):
                    ev.append((base + step + tap * ECHO, base + end + tap * ECHO, m, "echo"))
        if k <= BARS:
            for b0, nb, m, _ in CELLO:
                if b0 == k:
                    ev.append((base - CELLO_LEAD / S16, base + nb * 16 + REL_CELLO / S16, m, "cello"))
        if k in REV_BARS:
            for m in REVERSE_CHORD:
                ev.append((base - REV_SECONDS / S16, base, m, "rev"))
    return ev


def _check():
    for name, c in CHORDS.items():
        assert c["pcs"] <= SCALE, name
        assert all(m % 12 in c["pcs"] for m in list(CORE) + c["voices"] + c["shimmer"]), name
        assert c["root"] % 12 == ROOT_PC[name], name
        assert ROOT_PC[name] in c["pcs"], name
        assert len(c["voices"]) == 3, name  # three moving voices in every chord: the crossfades keep the power
    for bar, vs in VOICE_OVERRIDE.items():
        assert len(vs) == 3 and all(m % 12 in CHORDS[chord_at(bar)]["pcs"] for m in vs), bar
    for bar in range(1, BARS + 1):
        pcs = CHORDS[chord_at(bar)]["pcs"]
        for step, m, ln in melody_for(bar):
            assert m % 12 in SCALE, (bar, step, m)
            if step % 4 == 0:  # notes on the beat are chord tones
                assert m % 12 in pcs, ("off the chord", bar, step, m)
            assert step + ln <= 16, (bar, step)
    for b0, nb, m, _ in CELLO:
        for b in range(b0, b0 + nb):
            assert m % 12 in CHORDS[chord_at(b)]["pcs"], ("cello off the chord", b, m)
            # the cello never doubles the pad or the shimmer at the same pitch (the pad's D3 steps back)
            held = set(voices_at(b)) | ({CORE[1]} if b in CORE_D3_DIP else set(CORE))
            if b in SHIMMER_BARS:
                held |= set(CHORDS[chord_at(b)]["shimmer"])
            assert m not in held, ("cello doubles the pad", b, m)
        assert 36 <= m <= 77, ("cello range", m)
    for m in REVERSE_CHORD:  # the swells land on Dmaj9 out of A6sus
        assert m % 12 in CHORDS["Dmaj9"]["pcs"] and m % 12 in CHORDS["A6sus"]["pcs"], m
    ev = sorted(_events())
    for i, (s1, e1, m1, v1) in enumerate(ev):
        assert m1 % 12 in SCALE, (s1, m1, v1)
        for s2, e2, m2, v2 in ev[i + 1 :]:
            if s2 >= e1:
                break
            lo, hi = sorted((m1, m2))
            # a minor second or a minor ninth between any two things sounding at once
            assert (hi - lo) % 12 != 1, ("clash", round(s1 / 16 + 1, 2), m1, v1, round(s2 / 16 + 1, 2), m2, v2)


# ── sounds ───────────────────────────────────────────────────────────────────


@functools.lru_cache(maxsize=None)
def held_voice(midi: int, n: int, warmth: float) -> np.ndarray:
    """jfdsp.pad's recipe for one note (two saws detuned 0.997 / 1.004 and a sine, low-passed at 7 kHz),
    exactly `n` samples long and periodic: every partial is rounded to a whole number of cycles over the
    loop (under 0.01 Hz off), and the filter is run over two periods so the one kept is its steady state."""
    t = np.arange(n, dtype=np.float64) / n

    def osc(f: float) -> np.ndarray:
        return 2 * np.pi * max(1, round(f * n / J.SR)) * t

    f = J.mtof(midi)
    y = 0.35 * signal.sawtooth(osc(f * 0.997)) + 0.35 * signal.sawtooth(osc(f * 1.004)) + warmth * np.sin(osc(f))
    two = J.butter(np.concatenate([y, y]).astype(np.float32), "lowpass", 7000)
    return two[n:].copy()


@functools.lru_cache(maxsize=None)
def moving_voice(midi: int, seconds: float, warmth: float, cutoff: float) -> np.ndarray:
    """One moving pad note: jfdsp.pad with a near-instant attack and release (so its own envelope adds no
    swell), then an equal-power crossfade of our own: sine in over the first 2·XF, cosine out over the
    last 2·XF, flat between. Mono (jfdsp's left channel; the width is rebuilt mid/side)."""
    x = J.pad([midi], seconds, cutoff=cutoff, a=0.05, r=0.05, warmth=warmth)[:, 0] / 0.85  # 0.85: its sustain
    n = len(x)
    t = np.arange(n) / J.SR
    w = 2 * XF
    env = np.sin(0.5 * np.pi * np.clip(t / w, 0, 1)) * np.cos(0.5 * np.pi * np.clip((t - (n / J.SR - w)) / w, 0, 1))
    return (x * env).astype(np.float32)


@functools.lru_cache(maxsize=None)
def piano(midi: int, seconds: float) -> np.ndarray:
    s = J.pick(J.INST.piano, midi, 2)
    return J.fade(J.pitched(s.path, midi - s.midi, seconds + REL_MEL), 0.002, REL_MEL)


@functools.lru_cache(maxsize=None)
def cello(midi: int, dur: float) -> np.ndarray:
    """A soft cello section note (the quiet bowing, with vibrato) swelling in, a gentle hairpin, a long
    release. Never longer than the recording itself, so the release is ours, not the file's end."""
    s = J.pick(J.INST.cello, midi, 1)
    semis = midi - s.midi
    avail = len(J.load(s.path)) / 44100 / 2 ** (semis / 12) - 0.6
    total = round(min(dur + REL_CELLO, avail), 3)
    x = J.pitched(s.path, semis, total)
    n = len(x)
    t = np.arange(n) / J.SR
    rise = np.sin(0.5 * np.pi * np.clip(t / 1.6, 0, 1)) ** 2
    hairpin = 0.72 + 0.28 * np.sin(np.pi * np.clip(t / max(total, 1e-3), 0, 1))
    y = x * (rise * hairpin)[:, None]
    y = J.butter(y, "lowpass", 4200)
    return J.fade(y.astype(np.float32), 0.01, min(REL_CELLO, total * 0.4))


@functools.lru_cache(maxsize=None)
def round_bass(midi: int, dur: float) -> np.ndarray:
    """A round, quiet sub: a sine with a touch of second harmonic so a phone hears where it is. Its last
    BASS_FADE seconds fade out (equal power) across the bar line while the next root's attack comes in."""
    n = int(dur * J.SR)
    t = np.arange(n) / J.SR
    ph = 2 * np.pi * J.mtof(midi) * t
    y = np.sin(ph) + 0.18 * np.sin(2 * ph) + 0.04 * np.sin(3 * ph)
    env = np.minimum(1, t / 0.09) * (0.8 + 0.2 * np.exp(-t / 0.6))
    y = J.butter((y * env).astype(np.float32), "lowpass", 600)
    return J.fade(y.astype(np.float32), 0.004, BASS_FADE)


@functools.lru_cache(maxsize=None)
def thump(midi: int, dub: bool) -> np.ndarray:
    """Half of a heartbeat: a soft, low sine thump on the bar's root, with a slight pitch fall and no click."""
    n = int(0.42 * J.SR)
    t = np.arange(n) / J.SR
    f = J.mtof(midi) * (1 + 0.25 * np.exp(-t / 0.018))
    ph = J.phase_osc(f, n)
    decay = 0.075 if dub else 0.11
    y = np.sin(ph) * np.exp(-t / decay) + 0.22 * np.sin(2 * ph) * np.exp(-t / (decay * 0.55))
    y = y * np.minimum(1, t / 0.006)
    y = J.butter(y.astype(np.float32), "lowpass", 240)
    return J.fade(y.astype(np.float32), 0.001, 0.08) * (0.62 if dub else 1.0)


@functools.lru_cache(maxsize=None)
def reverse_piano() -> np.ndarray:
    """The swell's three notes on the piano, reversed: it peaks right on the downbeat."""
    n = int(REV_SECONDS * J.SR)
    x = np.zeros((n, 2), np.float32)
    for m in REVERSE_CHORD:
        y = piano(m, REV_SECONDS)[:n]
        x[: len(y)] += y
    x = x[::-1].copy()
    return J.fade(x, 0.4, 0.006)


AIR_GAIN = {"intro": 0.4, "A": 0.6, "B": 0.85, "C": 1.0, "breath": 0.7, "outro": 0.45}
AIR_BREATHS = 12  # one slow breath about every two bars (a whole number over the loop)


def cyclic_env(T: J.Track, per_bar: list[float]) -> np.ndarray:
    """A gain per bar, eased from bar centre to bar centre and read round the loop, over the whole buffer
    (the tail is the top again, so whatever wraps there gets the top's gain)."""
    loop_s = T.loop / J.SR
    t = (np.arange(T.n) / J.SR) % loop_s
    centers = (np.arange(BARS) + 0.5) * T.bar
    g = np.asarray(per_bar, dtype=np.float64)
    return np.interp(t, np.concatenate([[centers[-1] - loop_s], centers, [centers[0] + loop_s]]), np.concatenate([[g[-1]], g, [g[0]]])).astype(np.float32)


def air_bed(T: J.Track) -> np.ndarray:
    """A faint, wide breath of air: two independent noises band-passed high, swelling with the sections
    and breathing slowly. Exactly the loop's length, its envelope read round the loop, so it has no seam."""
    n = T.loop
    loop_s = n / J.SR
    x = np.stack([T.rand.noise(loop_s)[:n], T.rand.noise(loop_s)[:n]], axis=1)
    x = J.butter(J.butter(x, "highpass", 2500, 2), "lowpass", 8500, 2)
    t = np.arange(n) / J.SR
    sec_env = cyclic_env(T, [AIR_GAIN[section(b)] for b in range(1, BARS + 1)])[:n]
    breath = 0.55 + 0.45 * np.sin(2 * np.pi * AIR_BREATHS * t / loop_s - np.pi / 2) ** 2
    return (x * (sec_env * breath)[:, None]).astype(np.float32)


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


def peaking(x: np.ndarray, f0: float, gain_db: float, q: float) -> np.ndarray:
    """A bell EQ (the RBJ cookbook's peaking biquad)."""
    a = 10 ** (gain_db / 40)
    w0 = 2 * math.pi * f0 / J.SR
    alpha = math.sin(w0) / (2 * q)
    b = np.array([1 + alpha * a, -2 * math.cos(w0), 1 - alpha * a])
    den = np.array([1 + alpha / a, -2 * math.cos(w0), 1 - alpha / a])
    return signal.lfilter(b / den[0], den / den[0], x, axis=0).astype(np.float32)


def mid_side(mono: np.ndarray, loop_s: float, side: float, base_ms: float, depth_ms: float, cycles: int, phase: float, side_hp: float = 350) -> np.ndarray:
    """Width with nothing lost in mono: the side is a slowly chorused copy (its LFO runs a whole number
    of cycles over the loop, so the seam never jumps), high-passed, added left and subtracted right."""
    n = len(mono)
    t = np.arange(n) / J.SR
    d = (base_ms + depth_ms * np.sin(2 * np.pi * cycles * t / loop_s + phase)) / 1000 * J.SR
    base = np.arange(n, dtype=np.float64)
    ch = np.interp(base - d, base, mono, left=0.0).astype(np.float32)
    s = J.butter(ch, "highpass", side_hp) * side
    return np.stack([mono + s, mono - s], axis=1).astype(np.float32)


# ── the track ────────────────────────────────────────────────────────────────


def render() -> np.ndarray:
    _check()
    T = J.Track(bpm=BPM, bars=BARS, seed=SEED, tail=8.0)
    s16 = T.sixteenth
    loop_s = T.loop / J.SR
    bar_s = T.bar

    def put(bus: str, at: float, x: np.ndarray, gain: float = 1.0, pan: float = 0.0):
        """Place cyclically: whatever starts before the top is split, the part before the top going at the
        loop's end; whatever runs past the end goes in the tail, which the mixdown wraps onto the start."""
        if at < 0:
            k = min(len(x), int(round(-at * J.SR)))
            T.place(bus, loop_s - k / J.SR, x[:k], gain, pan)
            if k < len(x):
                T.place(bus, 0.0, x[k:], gain, pan)
        else:
            T.place(bus, at, x, gain, pan)

    pad_gain = {"intro": 0.85, "A": 0.95, "B": 1.0, "C": 1.05, "breath": 0.9, "outro": 0.85}
    bass_gain = {"intro": 0.45, "A": 0.8, "B": 1.0, "C": 1.0, "breath": 0.7, "outro": 0.5}
    heart_gain = {"intro": 0.7, "A": 0.8, "B": 0.75, "C": 0.85, "breath": 0.8, "outro": 0.7}

    echo_send = np.zeros((T.n, 2), np.float32)
    SHAKER = J.shaker(0.035)

    # ── the pad: the held core, then the moving voices crossfading at the chord changes ──
    d3_dip = cyclic_env(T, [DIP_LEVEL if b in CORE_D3_DIP else 1.0 for b in range(1, BARS + 1)])
    for m in CORE:
        core = np.zeros(T.n, np.float32)
        core[: T.loop] = held_voice(m, T.loop, PAD_WARMTH)
        if m == CORE[0]:
            core *= d3_dip
        T.place("pad", 0.0, core)
    for m, b0, b1 in pad_runs():
        x = moving_voice(m, round((b1 - b0 + 1) * bar_s + 2 * XF, 4), PAD_WARMTH, 7000)
        put("pad", T.t(b0) - XF, x)
    T.buses["pad"] *= cyclic_env(T, [pad_gain[section(b)] for b in range(1, BARS + 1)])[:, None]

    # the shimmer: in bars 9-16, eased in under the cello and out into the breath
    for m, b0, b1 in shimmer_runs():
        x = moving_voice(m, round((b1 - b0 + 1) * bar_s + 2 * XF, 4), SHIMMER_WARMTH, 8000)
        put("shimmer", T.t(b0) - XF, x)
    tt = np.arange(T.n) / J.SR
    rise = np.clip((tt - (T.t(9) - XF)) / (XF + 3.0), 0, 1)
    fall = np.clip(((T.t(17) + XF) - tt) / (XF + 2.5), 0, 1)
    lift = 0.55 + 0.45 * np.clip((tt - (T.t(13) - 1.5)) / 2.0, 0, 1)
    shim_env = (np.sin(0.5 * np.pi * rise) * np.sin(0.5 * np.pi * fall)) ** 2 * lift
    T.buses["shimmer"] *= shim_env[:, None].astype(np.float32)

    for bar in range(1, BARS + 1):
        sec = section(bar)
        c = CHORDS[chord_at(bar)]
        t0 = T.t(bar)

        # ── the sub: each root ends just past the bar line, crossfading into the next ──
        T.place("bass", t0, round_bass(c["root"], round(bar_s + BASS_OVER, 4)), bass_gain[sec])

        # ── the heartbeat, on the bar's root ──
        for s in heart_for(bar):
            g = heart_gain[sec] * (1.0 if s in (0, 8) else 0.8)
            T.place("heart", t0 + s * s16, thump(c["root"], False), g)
            T.place("heart", t0 + (s + HEART_DUB) * s16, thump(c["root"], True), g)

        # ── the piano ──
        for step, m, ln in melody_for(bar):
            acc = 1.0 if step % 4 == 0 else 0.82
            acc *= {"intro": 0.78, "outro": 0.85, "breath": 0.9}.get(sec, 1.0)
            if m < 60:  # the low home fifth: softer, so it blooms rather than knocks
                acc *= 0.6
            when = t0 + step * s16 + T.human(0.008)
            x = piano(m, round(ln * s16, 4))
            T.place("piano", when, x, acc, 0.12)
            if doubled(bar):
                T.place("piano", when + 0.008, piano(m + 12, round(ln * s16, 4)), 0.26 * acc, 0.3)
            if echoed(bar) and m >= 60:
                i = int(round(when * J.SR))
                k = min(len(x), T.n - i)
                echo_send[i : i + k] += x[:k] * acc

        # ── the shaker ──
        for s, v in shake_for(bar).items():
            T.place("shaker", t0 + s * s16 + T.human(0.006), SHAKER, v * (0.9 + 0.2 * T.rand.uniform()), 0.35 if s % 4 == 2 else 0.2)

    # ── the cello swells ──
    for b0, nb, m, g in CELLO:
        dur = round(nb * bar_s + CELLO_LEAD, 4)
        pan = -0.25 if m >= 54 else -0.1
        T.place("cello", T.t(b0) - CELLO_LEAD, cello(m, dur), g, pan)

    # ── the piano's echo: a dotted-8th ping-pong, dark ──
    echo = J.delay(echo_send, ECHO * s16, feedback=0.38, mix=0.4, tone=3000)
    T.buses["piano"] = T.buses["piano"] + echo
    T.buses["piano"] = T.buses["piano"] + 0.6 * J.butter(T.buses["piano"], "highpass", 2600, 2)  # a little sparkle
    # the piano's own long hall: a darker, longer room than the mixdown's shared one
    ir = J.hall_ir(6.0, 4.6, 220, 7000, 0.045, seed=23)
    T.buses["piano"] = T.buses["piano"] + J.convolve(T.buses["piano"], ir) * 0.55

    # ── the air ──
    T.place("air", 0.0, air_bed(T), 1.0)

    # ── transitions ──
    for b in REV_BARS:
        rp = reverse_piano()
        put("rev", T.t(b) - len(rp) / J.SR, rp, 0.75 if b == BARS + 1 else 1.0, 0.05)
    T.place("fx", T.t(8, 2), J.reverse_swell(2 * T.beat), 0.35)  # air into the cello
    T.place("fx", T.t(11), J.riser(2 * T.bar, top=3200), 0.3)  # a slow rise into the lift
    impact = J.butter(J.impact(True), "lowpass", 320)
    T.place("fx", T.t(13), impact, 0.5)
    T.place("fx", T.t(17), J.downlifter(T.bar), 0.25)  # settling into the breath
    T.place("fx", T.t(20, 2), J.reverse_swell(2 * T.beat), 0.3)  # back up into the outro

    # ── the pads' filter: opening through the first half, dipping in the breath, closing into the loop ──
    def pad_cut(sec_t: float) -> float:
        b = (sec_t / bar_s) % BARS + 1  # the tail reads as bar 1 again (it wraps onto the start)
        if b < 5:
            base = 1500 * (2600 / 1500) ** ((b - 1) / 4)
        elif b < 9:
            base = 2600 * (3600 / 2600) ** ((b - 5) / 4)
        elif b < 13:
            base = 3600 * (4600 / 3600) ** ((b - 9) / 4)
        elif b < 17:
            base = 5200
        elif b < 21:
            p = (b - 17) / 4
            base = 5200 * (2400 / 5200) ** (p / 0.25) if p < 0.25 else 2400 * (3000 / 2400) ** ((p - 0.25) / 0.75)
        else:
            base = 3000 * (1500 / 3000) ** ((b - 21) / 4)
        lfo = 1 + 0.12 * math.sin(2 * math.pi * 6 * (sec_t % loop_s) / loop_s)
        return base * lfo

    pad = auto_lowpass(T.buses["pad"], pad_cut)[:, 0]
    pad = peaking(pad, 250, -2.5, 1.0)  # a little less of the low mids
    pad = pad + 0.9 * J.butter(pad, "highpass", 2200, 2)  # a soft presence shelf that follows the filter
    T.buses["pad"] = mid_side(pad, loop_s, side=0.55, base_ms=9.0, depth_ms=3.0, cycles=5, phase=0.0)
    shim = auto_lowpass(T.buses["shimmer"], lambda s: min(9000.0, 1.6 * pad_cut(s)))[:, 0]
    T.buses["shimmer"] = mid_side(shim, loop_s, side=0.8, base_ms=12.0, depth_ms=4.0, cycles=7, phase=1.7, side_hp=500)

    return T.mixdown(
        {
            "pad": -18.5,
            "shimmer": -26.0,
            "piano": -18.5,
            "cello": -21.5,
            "bass": -24.5,
            "heart": -29.0,
            "shaker": -37.0,
            "rev": -31.0,
            "fx": -35.0,
            "air": -36.5,
        },
        hall={"piano": 0.25, "pad": 0.22, "shimmer": 0.5, "cello": 0.45, "shaker": 0.25, "rev": 0.45, "fx": 0.35, "air": 0.2},
        duck={"pad": 0.5, "shimmer": 0.5, "bass": 1.5},
        duck_by="heart",
        duck_release=0.3,
        hp={"pad": 180, "shimmer": 300, "piano": 140, "cello": 55, "bass": 28, "heart": 25, "shaker": 3500, "rev": 200, "fx": 120, "air": 2500},
        lp={"bass": 600, "heart": 240, "shaker": 9000, "cello": 5500, "piano": 13000, "air": 9000},
        glue=(),
        master_rms=-17.5,
        ceiling=-1.5,
        hall_rt=3.4,
        master_lp=15000,
    )
