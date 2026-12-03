"""Warm-Up Set: tech house in A minor at 124 BPM, written for JF Effect.

An original piece (nothing licensed from anyone). Every sound is synthesized in
jfdsp or in this file: the house kick, clap, tight snare, rim, shaker, open
hats, tuned bongos (jfdsp's tom, pitched up), the rolling pluck bass and its
sine sub, the plucked hook (a Karplus-Strong pluck from jfdsp on top of two
detuned saws with a filter envelope, plus jfdsp's arp voice), the supersaw
chord stabs, the pad, the risers and swells; the only recording is the CC0
concert bass drum (VSCO-2-CE) inside jfdsp's impacts.

Harmony, one chord a bar, round and round: Am7 · Am7 · Fadd9 · G
(i · i · VI · VII in A natural minor). The bass plays the roots (A1 · F1 · G1)
with octave jumps and the fifth; the stabs and the pad voice-lead in close
position around C4 and never hold two notes a semitone apart.

Drums are house: the kick on every quarter (16th steps 0 4 8 12), the clap on
two and four (4 12), open hats on the off-beat 8ths (2 6 10 14), a shaker on
every 16th accented on the off-beat, a syncopated rim (3 10 13), and in the
busier sections bongos tuned to A4 and D5. The odd 16ths are swung a touch
(10% of a 16th late), so the shaker, the rim, the bass ghost notes and the
hook's pickups lean back.

The hook is a one-bar rhythm on the dotted 3-3-2 grid (steps 0 3 6 8 10 13)
that arpeggiates each chord and walks its top note E5 · G5 · F5 · G5; its
answer (hook B) climbs to A5 and B5 with pickups on the off 16ths. The G bar
before each new section (and before hook B in the drop) ends with a run up
into the next bar, and the bass walks up root, fifth, octave under it. A dotted-8th
ping-pong echo sits behind it, louder in the breakdown.

Form (44 bars, about 85 s, the last bar running straight back into the first):
   1–8   intro: kick, the rolling bass, shaker and rim, the hook behind a
         low-pass that opens from 380 Hz to fully open over eight bars; the
         clap and open hats come in at bar 5, a riser and a snare roll in
         bars 7–8, a reverse swell into
   9–16  groove A: crash and impact, the full groove, hook A, bass groove A
  17–24  groove B: bass groove B (more octave jumps, an extra push), hook B,
         offbeat chord stabs, bongos; a snare roll and a downlifter into
  25–32  breakdown: the kick and bass drop out, a pad and a held sub carry the
         chords, the hook slows to long notes with a big echo (25–28), then
         hook A returns behind a filter that opens again (29–32) over a
         4-bar riser and a clap build (quarters, 8ths, 16ths rising in pitch);
         the last beat of bar 32 is a breath before
  33–40  the drop back in: impact and crash, everything at once, hook A
         doubled an octave up, then hook B (37–40), stabs, bongos, the pad
         underneath, a snare layered on the clap
  41–44  outro: the hook's low-pass closes back down to where the intro
         starts, the clap and open hats drop out after bar 42, a soft reverse
         swell runs into bar 1.

Every pitched note comes from the scale and chord data below and is checked
(`_check`) before anything renders: strong 16ths (on the beat) are chord
tones, weak ones are chord tones or scale tones a whole tone or more from
every chord tone, bass notes are chord tones on the bar's root, and no
voicing holds a semitone.
"""
from __future__ import annotations

import functools
import os
import sys

import numpy as np

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import jfdsp as J  # noqa: E402

BPM = 124
BARS = 44
SEED = 12407
SWING = 0.10  # odd 16ths late by this share of a 16th

META = {
    "slug": "warm-up-set",
    "title": "Warm-Up Set",
    "artist": "JF Effect",
    "genres": ["house"],
    "moods": ["focused", "playful", "uplifting"],
    "intensity": 3,
    "bpm": BPM,
    "key": "A minor",
    "categories": ["warm_up", "cardio", "volume", "lifestyle"],
    "description": "Tech house with a four-on-the-floor kick, a rolling bass and a bouncy plucked hook. "
    "Steady and upbeat for warm-ups, cardio and easy volume work.",
    # the drop back in after the breakdown (bar 33)
    "preview_start": round(32 * 4 * 60 / BPM, 2),
    "loop": True,
}

# ── harmony (pitch classes; MIDI 60 = C4) ────────────────────────────────────

SCALE = {9, 11, 0, 2, 4, 5, 7}  # A natural minor: A B C D E F G
CHORDS = [  # (name, chord pcs), one a bar
    ("Am7", {9, 0, 4, 7}),
    ("Am7", {9, 0, 4, 7}),
    ("Fadd9", {5, 9, 0, 7}),
    ("G", {7, 11, 2}),
]
BASS_ROOT = [33, 33, 29, 31]  # A1 · A1 · F1 · G1 (55, 55, 44, 49 Hz)
INTERVAL = {"R": 0, "O": 12, "5": 7}  # root, octave, fifth (E over A, C over F, D over G)
STAB = [  # close voicings around C4
    [60, 64, 67, 69],  # C4 E4 G4 A4
    [60, 64, 67, 69],
    [60, 65, 67, 69],  # C4 F4 G4 A4
    [59, 62, 67, 71],  # B3 D4 G4 B4
]
PAD = [  # the same chords a fourth lower
    [57, 60, 64, 67],  # A3 C4 E4 G4
    [57, 60, 64, 67],
    [57, 60, 65, 67],  # A3 C4 F4 G4
    [55, 59, 62, 67],  # G3 B3 D4 G4
]

# ── the hook (16th step, MIDI, length in 16ths) per chord ────────────────────

# Hook A: the 3-3-2 grid (0 3 6 8 10 13), an arpeggio under a top line E5 · G5 · F5 · G5.
HOOK_A = [
    [(0, 76, 1), (3, 72, 1), (6, 69, 1), (8, 72, 1), (10, 76, 1), (13, 74, 1)],
    [(0, 76, 1), (3, 72, 1), (6, 69, 1), (8, 72, 1), (10, 79, 1), (13, 76, 1)],
    [(0, 77, 1), (3, 72, 1), (6, 69, 1), (8, 72, 1), (10, 77, 1), (13, 79, 1)],
    [(0, 79, 1), (3, 74, 1), (6, 71, 1), (8, 74, 1), (10, 79, 1), (13, 76, 1)],
]
# Hook B, the answer: up to A5 and B5, pickups on the off 16ths.
HOOK_B = [
    [(0, 81, 1), (2, 79, 1), (3, 76, 1), (6, 72, 1), (8, 76, 1), (10, 79, 1), (11, 81, 1), (14, 76, 1)],
    [(0, 81, 1), (3, 76, 1), (6, 79, 1), (8, 76, 1), (10, 72, 1), (13, 74, 1), (14, 76, 1)],
    [(0, 81, 1), (2, 77, 1), (3, 72, 1), (6, 77, 1), (8, 81, 1), (10, 79, 1), (11, 77, 1), (14, 72, 1)],
    [(0, 79, 1), (3, 74, 1), (6, 79, 1), (8, 83, 1), (10, 81, 1), (12, 79, 1), (14, 76, 1)],
]
# The breakdown: the hook slowed to its long notes.
HOOK_SLOW = [
    [(0, 76, 4), (6, 72, 3), (10, 69, 6)],
    [(0, 76, 4), (6, 79, 4), (12, 76, 4)],
    [(0, 77, 4), (6, 72, 3), (10, 69, 6)],
    [(0, 79, 6), (8, 74, 4), (12, 71, 4)],
]
# The G bar that ends an 8-bar phrase: a run up into the next bar (into hook A's E5, or hook B's A5).
RUN_INTO_A = [(0, 79, 1), (3, 74, 1), (6, 71, 1), (8, 74, 1), (10, 79, 1), (12, 67, 1), (13, 69, 1), (14, 71, 1), (15, 74, 1)]
RUN_INTO_B = [(0, 79, 1), (3, 74, 1), (6, 71, 1), (8, 74, 1), (10, 76, 1), (12, 74, 1), (13, 76, 1), (14, 79, 1)]

# ── drums and bass (16th steps in a bar) ─────────────────────────────────────

KICK_STEPS = [0, 4, 8, 12]  # four on the floor
CLAP_STEPS = [4, 12]  # two and four
OHAT_STEPS = [2, 6, 10, 14]  # the off-beat 8ths
SHAKER_VEL = [0.5, 0.62, 1.0, 0.66]  # per 16th inside a beat, the off-beat accented
RIM = [(3, 0.85), (10, 0.6), (13, 0.75)]
BONGO = {"lo": 69, "hi": 74}  # A4 and D5
BONGOS = [(3, "hi", 0.7), (6, "lo", 0.9), (7, "hi", 0.55), (11, "hi", 0.7), (14, "lo", 0.85), (15, "hi", 0.5)]
STAB_STEPS = [(6, 1.0), (14, 0.85)]  # the 'and' of two and of four

# (step, R/O/5, length in 16ths, velocity): the rolling bass after each kick
GROOVE_A = [(2, "R", 1, 1.0), (3, "O", 1, 0.72), (6, "R", 1, 1.0), (7, "R", 1, 0.55), (10, "R", 1, 1.0), (11, "O", 1, 0.72), (14, "5", 1, 0.9), (15, "R", 1, 0.6)]
GROOVE_B = [(2, "R", 1, 1.0), (3, "O", 1, 0.75), (5, "R", 1, 0.5), (6, "O", 1, 0.95), (7, "R", 1, 0.6), (10, "R", 1, 1.0), (11, "O", 1, 0.75), (13, "5", 1, 0.7), (14, "O", 2, 0.9)]
PICKUP = [(13, "R", 1, 0.7), (14, "5", 1, 0.85), (15, "O", 1, 0.9)]  # a phrase's last bar walks up


def section(bar: int) -> str:
    if bar <= 8:
        return "intro"
    if bar <= 16:
        return "A"
    if bar <= 24:
        return "B"
    if bar <= 32:
        return "break"
    if bar <= 40:
        return "drop"
    return "outro"


def chord_index(bar: int) -> int:
    return (bar - 1) % 4


def phrase_end(bar: int) -> bool:
    return bar in (8, 16, 24, 32, 36, 40, 44)


def hook_for(bar: int) -> list[tuple[int, int, int]]:
    ci = chord_index(bar)
    if phrase_end(bar):
        nxt = bar + 1 if bar < BARS else 1
        return RUN_INTO_B if hook_for_kind(nxt) == "B" else RUN_INTO_A
    kind = hook_for_kind(bar)
    return {"A": HOOK_A, "B": HOOK_B, "slow": HOOK_SLOW}[kind][ci]


def hook_for_kind(bar: int) -> str:
    sec = section(bar)
    if sec == "B" or (sec == "drop" and bar >= 37):
        return "B"
    if sec == "break" and bar <= 28:
        return "slow"
    return "A"


def bass_for(bar: int) -> list[tuple[int, str, int, float]]:
    sec = section(bar)
    line = GROOVE_B if sec in ("B", "drop") else GROOVE_A
    if phrase_end(bar):
        line = [n for n in line if n[0] < 13] + PICKUP
    return line


def _dist(a: int, b: int) -> int:
    d = (a - b) % 12
    return min(d, 12 - d)


def _passing(pcs: set[int]) -> set[int]:
    """Scale tones a whole tone or more from every chord tone."""
    return {p for p in SCALE if all(_dist(p, c) > 1 for c in pcs)}


def _check():
    for name, pcs in CHORDS:
        assert pcs <= SCALE, name
    for ci, (name, pcs) in enumerate(CHORDS):
        assert BASS_ROOT[ci] % 12 == {"Am7": 9, "Fadd9": 5, "G": 7}[name], name
        for voicing in (STAB[ci], PAD[ci]):
            assert all(m % 12 in pcs for m in voicing), (name, voicing)
            assert all(_dist(a, b) != 1 for i, a in enumerate(voicing) for b in voicing[i + 1 :]), (name, voicing)
        for m in BONGO.values():
            assert m % 12 in pcs or m % 12 in _passing(pcs), (name, m)
    for bar in range(1, BARS + 1):
        name, pcs = CHORDS[chord_index(bar)]
        for step, m, length in hook_for(bar):
            pc = m % 12
            assert pc in SCALE, (bar, step, m)
            if step % 4 == 0 or length >= 3:
                assert pc in pcs, (bar, step, m, name)
            else:
                assert pc in pcs or pc in _passing(pcs), (bar, step, m, name)
            assert step + length <= 16, (bar, step, length)
        root = BASS_ROOT[chord_index(bar)]
        last = -1
        for step, what, length, _ in bass_for(bar):
            assert (root + INTERVAL[what]) % 12 in pcs, (bar, step, what)
            assert step > last and step + length <= 16, (bar, step)
            last = step + length - 1


# ── sounds ───────────────────────────────────────────────────────────────────

SR = J.SR


@functools.lru_cache(maxsize=None)
def ks(midi: int) -> np.ndarray:
    """jfdsp's Karplus-Strong pluck (a per-sample loop, so kept short and cached)."""
    return J.fade(J.pluck(midi, 0.3, bright=0.75, vel=1.0), 0.001, 0.08)


@functools.lru_cache(maxsize=None)
def hook_voice(midi: int, steps: int, sixteenth: float) -> np.ndarray:
    """The hook: two detuned saws with a fast filter envelope, a pluck for the attack and jfdsp's arp voice."""
    long = steps >= 3
    dur = steps * sixteenth + (0.3 if long else 0.24)
    n = int(dur * SR)
    t = np.arange(n) / SR
    f = J.mtof(midi)
    osc = 0.5 * J.saw(f * 0.996, n) + 0.5 * J.saw(f * 1.005, n)
    bright = J.butter(osc, "lowpass", 6000, 2)
    dark = J.butter(osc, "lowpass", 850, 2)
    k = np.exp(-t / (0.09 if long else 0.045))
    y = bright * k + dark * (1 - k)
    y = y * np.exp(-t / (0.34 if long else 0.13)) * np.minimum(1, t / 0.0015)
    p = ks(midi)
    y[: len(p)] += 0.55 * p[: min(len(p), n)]
    a = J.arp_note(midi, min(dur, 0.3), cutoff=3800)
    y[: len(a)] += 0.3 * a
    return J.fade(J.saturate(y.astype(np.float32) * 0.8, 1.3), 0.001, 0.05)


@functools.lru_cache(maxsize=None)
def bass_voice(midi: int, steps: int, sixteenth: float, cutoff: float) -> np.ndarray:
    """A short, bouncy pluck bass (jfdsp's pluck_bass) with a sine sub under it."""
    dur = steps * sixteenth * 0.86
    y = J.pluck_bass(midi, dur, cutoff=cutoff)
    sm = midi if midi < 40 else midi - 12
    y = y + 0.3 * J.sub(sm, dur, drive=1.2)
    return J.fade(y, 0.002, 0.02)


@functools.lru_cache(maxsize=None)
def stab(ci: int) -> np.ndarray:
    return J.fade(J.supersaw(STAB[ci], 0.3, voices=5, detune=0.12, cutoff=3400, a=0.002, r=0.06, s=0.0), 0.001, 0.05)


@functools.lru_cache(maxsize=None)
def bongo(which: str) -> np.ndarray:
    return J.butter(J.tom(BONGO[which]), "highpass", 180)


@functools.lru_cache(maxsize=None)
def clap_up(semis: float) -> np.ndarray:
    return J.resample_semis(CLAP, semis, src_sr=SR)


@functools.lru_cache(maxsize=None)
def snare_up(semis: float) -> np.ndarray:
    return J.resample_semis(SNARE, semis, src_sr=SR)


KICK = J.kick("house")
CLAP = J.clap(0.15)
SNARE = J.snare("tight")
RIM_HIT = J.rim()
SHAKER_SOFT = J.shaker(0.03)
SHAKER_ACC = J.shaker(0.05)
OHAT = J.hat(0.085)
CHAT = J.hat(0.022)
CRASH = J.crash(1.6)


class Lane:
    """A stretch of bars rendered on its own (so it can be filtered as a whole) and then placed."""

    def __init__(self, T: J.Track, first: int, last: int, tail: float = 0.6):
        self.T = T
        self.at = T.t(first)
        self.x = np.zeros((int(((last - first + 1) * T.bar + tail) * SR), 2), np.float32)

    def put(self, at: float, y: np.ndarray, gain: float = 1.0, pan: float = 0.0):
        y = J.stereo(np.asarray(y, np.float32))
        i = int(round((at - self.at) * SR))
        k = min(len(y), len(self.x) - i)
        if k > 0:
            self.x[i : i + k] += y[:k] * J.pan_gain(pan) * gain


# ── the track ────────────────────────────────────────────────────────────────


def render() -> np.ndarray:
    _check()
    T = J.Track(bpm=BPM, bars=BARS, seed=SEED)
    s16 = T.sixteenth

    def at(bar: int, step: float) -> float:
        late = SWING * s16 if int(step) == step and int(step) % 2 == 1 else 0.0
        return T.t(bar) + step * s16 + late

    lanes = {
        "intro": Lane(T, 1, 8, tail=0.5),
        "main": Lane(T, 9, 24, tail=1.0),
        "break1": Lane(T, 25, 28, tail=1.0),
        "break2": Lane(T, 29, 32, tail=0.5),
        "drop": Lane(T, 33, 40, tail=1.0),
        "outro": Lane(T, 41, 44, tail=0.35),
    }

    def lane_of(bar: int) -> Lane:
        sec = section(bar)
        if sec == "intro":
            return lanes["intro"]
        if sec in ("A", "B"):
            return lanes["main"]
        if sec == "break":
            return lanes["break1"] if bar <= 28 else lanes["break2"]
        if sec == "drop":
            return lanes["drop"]
        return lanes["outro"]

    for bar in range(1, BARS + 1):
        sec = section(bar)
        ci = chord_index(bar)
        t0 = T.t(bar)
        root = BASS_ROOT[ci]
        drums = sec != "break"
        busy = sec in ("B", "drop")

        # ── hook ──
        lane = lane_of(bar)
        for step, m, length in hook_for(bar):
            acc = 1.0 if step in (0, 8) else (0.9 if step % 2 == 0 else 0.8)
            g = acc * (0.95 + 0.1 * T.rand.uniform())
            lane.put(at(bar, step), hook_voice(m, length, s16), g)
            if sec == "drop":
                lane.put(at(bar, step), hook_voice(m + 12, length, s16), 0.32 * g, 0.2)

        # ── kick ──
        if drums:
            for k in KICK_STEPS:
                T.place("kick", t0 + k * s16, KICK, 1.0 if k == 0 else 0.94)

        # ── bass ──
        if drums:
            cutoff = 1800.0 if sec == "drop" else (1550.0 if sec == "B" else 1300.0)
            for step, what, length, vel in bass_for(bar):
                m = root + INTERVAL[what]
                T.place("bass", at(bar, step), bass_voice(m, length, s16, cutoff), vel)

        # ── clap and fills ──
        clap_on = (sec in ("A", "B", "drop")) or (sec == "intro" and bar >= 5) or (sec == "outro" and bar <= 42)
        if clap_on:
            for s in CLAP_STEPS:
                if bar in (24, 40) and s == 12:
                    continue  # the roll takes beat four
                T.place("clap", t0 + s * s16 + 0.003, CLAP, 1.0)
                if sec == "drop":
                    T.place("clap", t0 + s * s16, SNARE, 0.35)
        if bar == 8:
            for j, step in enumerate(range(8, 16)):
                T.place("roll", at(bar, step), snare_up(j * 0.35), 0.3 + 0.07 * j)
        if bar == 16:
            T.place("roll", at(bar, 14), SNARE, 0.45)
            T.place("roll", at(bar, 15), SNARE, 0.6)
        if bar in (24, 40):
            for j, step in enumerate(range(12, 16)):
                T.place("roll", at(bar, step), snare_up(j * 0.5), 0.55 + 0.1 * j)

        # ── shaker, every 16th ──
        if sec != "break" or bar >= 29:
            sg = 1.0
        else:
            sg = 0.55
        for j in range(16):
            if bar == 32 and j >= 12:
                break
            v = SHAKER_VEL[j % 4]
            x = SHAKER_ACC if j % 4 == 2 else SHAKER_SOFT
            T.place("shaker", max(0.0, at(bar, j) + T.human(0.003)), x, sg * v * (0.92 + 0.16 * T.rand.uniform()), 0.22 if j % 2 else -0.08)

        # ── open hats on the off-beats ──
        ohat_on = (sec in ("A", "B", "drop")) or (sec == "intro" and bar >= 5) or (sec == "outro" and bar <= 42)
        if ohat_on:
            for s in OHAT_STEPS:
                if bar in (24, 40) and s == 14:
                    continue
                T.place("ohat", t0 + s * s16 + T.human(0.002), OHAT, 0.85 if s in (2, 10) else 0.95, -0.18)

        # ── rim ──
        if drums:
            for step, v in RIM:
                T.place("rim", at(bar, step), RIM_HIT, v * (0.9 if sec != "drop" else 1.05), 0.3)

        # ── bongos and stabs in the busy sections ──
        if busy:
            for step, which, v in BONGOS:
                T.place("perc", at(bar, step) + T.human(0.002), bongo(which), v, -0.35 if which == "lo" else 0.4)
            for step, v in STAB_STEPS:
                T.place("stab", at(bar, step), stab(ci), v)
            if sec == "drop" and bar % 2 == 0:
                T.place("stab", at(bar, 11), stab(ci), 0.55)

        # ── the breakdown build ──
        if bar in (29, 30):
            for s in (0, 4, 8, 12):
                T.place("roll", t0 + s * s16, clap_up(0.0), 0.32 + 0.05 * (bar - 29))
        if bar == 31:
            for j, s in enumerate(range(0, 16, 2)):
                T.place("roll", t0 + s * s16, clap_up(j * 0.25), 0.4 + 0.03 * j)
            for j in range(16):
                T.place("ohat", t0 + j * s16 + T.human(0.002), CHAT, 0.25 + 0.25 * j / 16, 0.15)
        if bar == 32:
            for j in range(12):
                T.place("roll", t0 + j * s16, clap_up(2.0 + j * 0.3), 0.5 + 0.035 * j)
                T.place("roll", t0 + j * s16, snare_up(3.0 + j * 0.3), 0.25 + 0.03 * j)
                T.place("ohat", t0 + j * s16 + T.human(0.002), CHAT, 0.5 + 0.3 * j / 12, 0.15)

        if bar in (9, 17, 33, 37):
            T.place("crash", t0, CRASH, 1.0 if bar != 37 else 0.6, 0.1)

    # ── harmony beds in the breakdown and the drop ──
    runs = []  # (first bar, bars, chord index) for consecutive bars of the same chord
    bar = 25
    while bar <= 40:
        ci = chord_index(bar)
        span = 2 if ci == 0 else 1
        runs.append((bar, span, ci))
        bar += span
    for first, span, ci in runs:
        sec = section(first)
        dur = span * T.bar
        if first + span - 1 == 32:
            dur -= T.beat  # the breath before the drop
        if sec == "break":
            cutoff = 1300.0 if first < 29 else 1300.0 + (first - 29) * 650.0
            T.place("pad", T.t(first), J.pad(PAD[ci], dur, cutoff=cutoff, a=0.35, r=0.35, warmth=0.55), 1.0)
            T.place("sub", T.t(first), J.fade(J.sub(BASS_ROOT[ci], dur - 0.02, drive=1.3), 0.08, 0.25), 1.0)
        else:
            T.place("pad", T.t(first), J.pad(PAD[ci], dur, cutoff=2600, a=0.08, r=0.3, warmth=0.4), 0.42)

    # ── the hook's filters and echo ──
    sweeps = {
        "intro": (380, 7800, 1.4),
        "break1": (2000, 950, 1.0),
        "break2": (950, 7800, 1.6),
        "outro": (7800, 380, 0.75),
    }
    hook = np.zeros((T.n, 2), np.float32)
    for name, lane in lanes.items():
        x = lane.x
        if name in sweeps:
            f0, f1, curve = sweeps[name]
            x = J.sweep_lowpass(x, f0, f1, q=1.1, curve=curve)
        i = int(round(lane.at * SR))
        k = min(len(x), T.n - i)
        hook[i : i + k] += x[:k]
    echo = J.delay(hook, 3 * s16, feedback=0.36, mix=1.0, tone=3600)
    send = np.full(T.n, 0.2, np.float32)
    b25, b29 = int(round(T.t(25) * SR)), int(round(T.t(29) * SR))
    ramp = int(0.5 * SR)
    send[b25:b29] = 0.5
    send[b25 - ramp : b25] = np.linspace(0.2, 0.5, ramp)
    send[b29 : b29 + ramp] = np.linspace(0.5, 0.2, ramp)
    T.place("hook", 0.0, hook + echo * send[:, None], 1.0)

    # ── transitions ──
    T.place("fx", T.t(7), J.riser(2 * T.bar, top=7500), 0.55)
    T.place("fx", T.t(8, 3), J.reverse_swell(T.beat), 0.4)
    T.place("impact", T.t(9), J.impact(False), 0.45)
    T.place("fx", T.t(16, 3), J.reverse_swell(T.beat), 0.3)
    T.place("fx", T.t(24, 2), J.downlifter(2 * T.beat + T.bar), 0.4)
    T.place("impact", T.t(25), J.impact(False), 0.4)
    T.place("fx", T.t(29), J.riser(4 * T.bar - T.beat, top=8000), 0.75)
    T.place("fx", T.t(32, 3), J.reverse_swell(T.beat), 0.5)
    T.place("impact", T.t(33), J.impact(True), 0.85)
    T.place("fx", T.t(36, 3), J.reverse_swell(T.beat), 0.3)
    T.place("fx", T.t(44, 2), J.reverse_swell(2 * T.beat), 0.3)  # round the loop into bar 1

    return T.mixdown(
        {
            "kick": -16.0,
            "bass": -17.5,
            "sub": -30.0,
            "clap": -23.5,
            "roll": -32.0,
            "shaker": -28.0,
            "ohat": -27.5,
            "rim": -31.5,
            "perc": -31.0,
            "hook": -20.0,
            "stab": -28.5,
            "pad": -27.5,
            "crash": -33.0,
            "fx": -31.0,
            "impact": -31.0,
        },
        hall={"pad": 0.3, "hook": 0.14, "stab": 0.18, "clap": 0.1, "fx": 0.25, "impact": 0.2, "perc": 0.08},
        plate={"clap": 0.25, "rim": 0.12, "roll": 0.2},
        duck={"bass": 6.0, "pad": 5.0, "hook": 2.5, "stab": 3.5, "sub": 6.0, "fx": 2.0, "shaker": 1.0},
        duck_release=0.14,
        hp={"hook": 240, "stab": 220, "pad": 120, "shaker": 3200, "ohat": 6000, "rim": 450, "perc": 220, "clap": 230,
            "roll": 200, "crash": 3500, "fx": 200, "kick": 28, "bass": 28, "sub": 24},
        lp={"bass": 5000, "sub": 220, "hook": 11000, "shaker": 13000},
        glue=("kick", "bass", "clap"),
        master_rms=-14.0,
        ceiling=-1.2,
        hall_rt=1.8,
        master_lp=16000,
    )
