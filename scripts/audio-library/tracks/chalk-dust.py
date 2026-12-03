"""Chalk Dust: drift phonk in F# minor at 132 BPM, written for JF Effect.

An original piece (nothing licensed from anyone): every sound is synthesized
in jfdsp (the cowbell, the distorted 808, kick, snare, clap, hats, pad, risers,
tape hiss) or is one of its CC0 recordings (the concert bass drum inside the
impacts). One chord a bar, F#m · D · Bm · C#m (i · VI · iv · v), the C#m's
808 sliding down a fourth back home to F#.

Form (44 bars, about 80 s, looping straight from the last bar into the first):
   1–4   intro: the cowbell hook and the dark pad behind a low-pass that opens
         up, the 808's roots soft and clean underneath, a riser and a snare
         fill into
   5–20  the drop: Memphis drums (kick on one and the gallop, snare and clap on
         two and four, rolling 16th hats with triplet and 32nd rolls at the end
         of every four bars), the distorted 808 on the kicks with slides into
         each chord, the cowbell hook (bars 5–12) and its answer an octave of
         energy higher (13–20); the 808 dives out of bar 20 into
  21–28  the break: the cowbell alone with a ping-pong echo over a low, dark
         pad, a riser from bar 25, a pitch-rising snare roll and hats in 27–28
  29–44  the second drop, harder: the 808 dirtier with octave jumps, an extra
         kick in the gallop, snare stacked with a fat snare and clap, open hats
         on the off-beats, the cowbell doubled an octave down, the pad
         brighter, crashes on the phrase starts; bar 44's swell and the 808's
         slide down to F# lead back into the intro.

Every pitched note comes from the scale and chord data below and is checked
(`_check`) before anything renders.
"""
from __future__ import annotations

import functools
import os
import sys

import numpy as np

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import jfdsp as J  # noqa: E402

BPM = 132
BARS = 44
SEED = 1322

META = {
    "slug": "chalk-dust",
    "title": "Chalk Dust",
    "artist": "JF Effect",
    "genres": ["phonk"],
    "moods": ["aggressive", "hype", "dark"],
    "intensity": 5,
    "bpm": BPM,
    "key": "F# minor",
    "categories": ["heavy_day", "pr_attempt", "volume", "lifestyle"],
    "description": "Drift phonk with a fast cowbell hook, a distorted sliding 808 and Memphis drums. "
    "Made for heavy sets, PR attempts and gym edits.",
    # the second, harder drop (bar 29)
    "preview_start": round(28 * 4 * 60 / BPM, 2),
    "loop": True,
}

# ── harmony (pitch classes; MIDI 60 = C4) ────────────────────────────────────

SCALE = {6, 8, 9, 11, 1, 2, 4}  # F# natural minor: F# G# A B C# D E
CHORDS = [  # one a bar, round and round
    ("F#m", {6, 9, 1}),
    ("D", {2, 6, 9}),
    ("Bm", {11, 2, 6}),
    ("C#m", {1, 4, 8}),
]
ROOTS_808 = [30, 38, 35, 37]  # F#1 · D2 · B1 · C#2 (46–73 Hz)
PAD = [  # close voice-leading around F#3
    [54, 57, 61],  # F#3 A3 C#4
    [54, 57, 62],  # F#3 A3 D4
    [54, 59, 62],  # F#3 B3 D4
    [56, 61, 64],  # G#3 C#4 E4
]

# The cowbell hook, (16th step, MIDI) per chord, in the drift-phonk gallop (steps 0 3 6 8 10 12 14).
# Hook A: a falling arpeggio whose top voice walks C# → D → D → C#.
HOOK_A = [
    [(0, 85), (3, 81), (6, 78), (8, 81), (10, 85), (12, 81), (14, 78)],
    [(0, 86), (3, 81), (6, 78), (8, 81), (10, 86), (12, 81), (14, 78)],
    [(0, 86), (3, 83), (6, 78), (8, 83), (10, 86), (12, 83), (14, 78)],
    [(0, 85), (3, 80), (6, 76), (8, 80), (10, 85), (12, 88), (14, 85)],
]
# Hook B, the answer: repeated top notes, a passing tone on the last 16th that pulls upward.
HOOK_B = [
    [(0, 85), (3, 85), (6, 81), (8, 78), (10, 81), (12, 85), (14, 83)],
    [(0, 86), (3, 86), (6, 81), (8, 78), (10, 81), (12, 86), (14, 88)],
    [(0, 86), (3, 86), (6, 83), (8, 78), (10, 83), (12, 86), (14, 88)],
    [(0, 85), (3, 88), (6, 85), (8, 80), (10, 76), (12, 80), (14, 83)],
]
# the last C#m of an 8-bar phrase: a run down into F#m
FILL_TAIL = [(12, 85), (13, 83), (14, 80), (15, 76)]

# ── drums (16th steps in a bar) ──────────────────────────────────────────────

KICKS = {
    "A": ([0, 7, 10], [0, 3, 10, 14]),  # odd bar, even bar
    "B": ([0, 2, 7, 10], [0, 3, 6, 10, 14]),
}
SNARE = [4, 12]  # two and four
HAT_VEL = [1.0, 0.42, 0.72, 0.46]  # per 16th inside a beat
OPEN_HATS = [2, 6, 10, 14]  # drop B: the off-beat 8ths
OCTAVE_808 = {"A": {10}, "B": {3, 10}}  # even bars: these kicks' 808 an octave up


def section(bar: int) -> str:
    if bar <= 4:
        return "intro"
    if bar <= 20:
        return "A"
    if bar <= 28:
        return "break"
    return "B"


def chord_index(bar: int) -> int:
    return (bar - 1) % 4


def hook_for(bar: int) -> list[tuple[int, int]]:
    """The cowbell line for a bar: hook A in the first half of each drop (and the intro and break's
    first half), hook B in the second; the run down on an 8-bar phrase's last bar."""
    sec = section(bar)
    ci = chord_index(bar)
    if sec == "intro":
        line = HOOK_A[ci]
    elif sec == "break":
        line = HOOK_A[ci] if bar <= 24 else HOOK_B[ci]
    else:
        start = 5 if sec == "A" else 29
        line = HOOK_A[ci] if bar - start < 8 else HOOK_B[ci]
    phrase_end = sec in ("A", "B") and (bar - (5 if sec == "A" else 29)) % 8 == 7
    if phrase_end or bar == 24:
        line = [n for n in line if n[0] < 12] + FILL_TAIL
    return line


def _dist(a: int, b: int) -> int:
    d = (a - b) % 12
    return min(d, 12 - d)


def _passing(pcs: set[int]) -> set[int]:
    """Scale tones that are no semitone from any chord tone."""
    return {p for p in SCALE if all(_dist(p, c) > 1 for c in pcs)}


def _check():
    for name, pcs in CHORDS:
        assert pcs <= SCALE, name
    for ci, (name, pcs) in enumerate(CHORDS):
        assert ROOTS_808[ci] % 12 in pcs, name
        v = PAD[ci] + [PAD[ci][0] + 12]
        assert all(m % 12 in pcs for m in v), name
        assert all(_dist(a, b) != 1 for i, a in enumerate(v) for b in v[i + 1 :]), name
    # the 808's root is the chord's root
    assert [r % 12 for r in ROOTS_808] == [6, 2, 11, 1]
    for bar in range(1, BARS + 1):
        name, pcs = CHORDS[chord_index(bar)]
        for step, m in hook_for(bar):
            pc = m % 12
            assert pc in SCALE, (bar, step, m)
            if step % 4 == 0:
                assert pc in pcs, (bar, step, m, name)
            else:
                assert pc in pcs or pc in _passing(pcs), (bar, step, m, name)


# ── sounds ───────────────────────────────────────────────────────────────────


@functools.lru_cache(maxsize=None)
def cowbell(midi: int) -> np.ndarray:
    """The phonk cowbell at a note (jfdsp's cowbell reads as D5 at offset 0), a little gritty."""
    x = J.cowbell(midi - 74)
    return J.saturate(x * 1.1, 1.8)


def dive808(midi: float, dur: float, semis: float, start: float, over: float, distort: float) -> np.ndarray:
    """jfdsp's 808 voice with a slow pitch dive (b808's glide is a fixed 70 ms slide): holds the note,
    then falls `semis` over `over` seconds from `start`, fading as it goes (the drop's exit)."""
    rel = 0.06
    n = int((dur + rel) * J.SR)
    t = np.arange(n) / J.SR
    f = np.full(n, J.mtof(midi)) * (1 + 0.9 * np.exp(-t / 0.01))
    p = np.clip((t - start) / over, 0, 1)
    f *= 2 ** (semis * p**1.6 / 12)
    y = np.sin(J.phase_osc(f, n))
    drive = 2.4
    y = np.tanh(drive * (y + 0.18)) - np.tanh(drive * 0.18)
    y = y / np.tanh(drive * 1.18) + 0.1 * y * y
    k = 1 + 6 * distort
    y = np.tanh(k * y) / np.tanh(k)
    y = J.butter(y * np.exp(-t / 2.6) * (1 - 0.7 * p), "lowpass", 2600 + 2000 * distort)
    return J.fade(y.astype(np.float32), 0.002, rel)


@functools.lru_cache(maxsize=None)
def snare_up(semis: float) -> np.ndarray:
    return J.resample_semis(SNARE_T, semis, src_sr=J.SR)


SNARE_T = J.snare("tight")
SNARE_F = J.snare("fat")
CLAP = J.clap(0.14)
KICK = J.kick("house")
KICK_BODY = J.kick("trap")
CRASH = J.crash(1.4)


class Lane:
    """A stretch of bars rendered on its own (so it can be filtered or echoed as a whole) and then placed."""

    def __init__(self, T: J.Track, first: int, last: int, tail: float = 2.5):
        self.T = T
        self.first = first
        self.at = T.t(first)
        self.x = np.zeros((int(((last - first + 1) * T.bar + tail) * J.SR), 2), np.float32)

    def put(self, at: float, y: np.ndarray, gain: float = 1.0, pan: float = 0.0):
        y = J.stereo(np.asarray(y, np.float32))
        i = int(round((at - self.at) * J.SR))
        k = min(len(y), len(self.x) - i)
        if k > 0:
            self.x[i : i + k] += y[:k] * J.pan_gain(pan) * gain


# ── the track ────────────────────────────────────────────────────────────────


def render() -> np.ndarray:
    _check()
    T = J.Track(bpm=BPM, bars=BARS, seed=SEED)
    s16 = T.sixteenth

    # lanes that get processed as a whole
    intro_bell = Lane(T, 1, 4)
    intro_pad = Lane(T, 1, 4)
    main_bell = Lane(T, 5, BARS, tail=T.n / J.SR - T.t(BARS + 1) + 0.5)

    for bar in range(1, BARS + 1):
        sec = section(bar)
        ci = chord_index(bar)
        t0 = T.t(bar)
        root = ROOTS_808[ci]
        even = bar % 2 == 0
        group_end = (bar - 1) % 4 == 3  # the 4th bar of a 4-bar group
        phrase_end = (bar - 1) % 8 == 7

        # ── cowbell ──
        lane = intro_bell if sec == "intro" else main_bell
        for step, m in hook_for(bar):
            acc = 1.0 if step in (0, 8) else (0.86 if step in (3, 6, 10, 14) else 0.74)
            g = acc * (0.95 + 0.1 * T.rand.uniform())
            pan = 0.12 if step % 2 == 0 else -0.12
            lane.put(t0 + step * s16, cowbell(m), g, pan)
            if sec == "B":
                # the second drop: doubled an octave down for weight
                lane.put(t0 + step * s16, cowbell(m - 12), 0.5 * g, -pan)

        # ── pad ──
        voicing = PAD[ci]
        if sec == "intro":
            intro_pad.put(t0, J.pad(voicing, T.bar, cutoff=1600, a=0.04, r=0.3, warmth=0.45), 1.0)
        elif sec == "break":
            T.place("pad", t0, J.pad(voicing, T.bar, cutoff=700, a=0.05, r=0.3, warmth=0.5), 0.65)
        elif sec == "A":
            T.place("pad", t0, J.pad(voicing, T.bar, cutoff=1300, a=0.03, r=0.25, warmth=0.4), 1.0)
        else:
            T.place("pad", t0, J.pad(voicing + [voicing[0] + 12], T.bar, cutoff=2100, a=0.03, r=0.25, warmth=0.4), 1.05)

        # ── intro: the 808's roots soft and clean, a fill into the drop ──
        if sec == "intro":
            T.place("bass", t0, J.sub(root, T.bar - 0.02, drive=1.4), 0.32)
            if bar == 4:
                for j, step in enumerate((12, 13, 14, 15)):
                    T.place("snare", t0 + step * s16, SNARE_T, 0.35 + 0.15 * j)
            continue

        # ── the break: cowbell over the pad, then the build ──
        if sec == "break":
            if bar == 27:
                for j in range(8):
                    T.place("snare", t0 + j * 2 * s16, snare_up(j * 0.25), 0.22 + 0.03 * j)
                for j in range(8):
                    T.place("hats", t0 + j * 2 * s16 + T.human(0.003), J.hat(0.025), 0.55, 0.15)
            if bar == 28:
                for j in range(12):
                    T.place("snare", t0 + j * s16, snare_up(2 + j * 0.25), 0.45 + 0.03 * j)
                for j in range(8):
                    T.place("snare", t0 + 3 * T.beat + j * T.beat / 8, snare_up(5 + j * 0.3), 0.8 + 0.03 * j)
                for j in range(12):
                    T.place("hats", t0 + j * s16 + T.human(0.003), J.hat(0.025), 0.4 + 0.4 * HAT_VEL[j % 4], 0.15)
            continue

        # ── drops ──
        kicks = KICKS[sec][1 if even else 0]
        for k in kicks:
            v = 1.0 if k == 0 else 0.86
            T.place("kick", t0 + k * s16, KICK, v)
            T.place("kick", t0 + k * s16, KICK_BODY, 0.45 * v)

        for s in SNARE:
            T.place("snare", t0 + s * s16, SNARE_T, 1.0)
            T.place("clap", t0 + s * s16 + 0.004, CLAP, 0.55 if sec == "A" else 0.9)
            if sec == "B":
                T.place("snare", t0 + s * s16, SNARE_F, 0.5)
        if group_end:
            T.place("snare", t0 + 15 * s16, SNARE_T, 0.32)
        if phrase_end:
            T.place("snare", t0 + 14 * s16, SNARE_T, 0.4)
            T.place("snare", t0 + 13 * s16, SNARE_T, 0.25)

        # hats: rolling 16ths, a triplet roll on the 4th bar of a group, 32nds on the 8th
        steps: list[tuple[float, float]] = [(j * s16, HAT_VEL[j % 4]) for j in range(16)]
        if group_end:
            steps = [x for x in steps if x[0] < 12 * s16 - 1e-6]
            div = 8 if phrase_end else 6
            for j in range(div):
                steps.append((3 * T.beat + j * T.beat / div, 0.35 + 0.5 * j / div))
        elif even:
            # a quick 32nd flick before the snare on four
            steps.append((10.5 * s16, 0.35))
        for at, v in steps:
            pan = 0.22 if int(round(at / s16)) % 2 == 0 else 0.12
            T.place("hats", t0 + at + T.human(0.004), J.hat(0.022 if v < 0.6 else 0.03), v * (0.9 + 0.2 * T.rand.uniform()), pan)
        if sec == "B":
            for s in OPEN_HATS:
                T.place("ohat", t0 + s * s16, J.hat(0.11), 0.6 if s in (6, 14) else 0.42, -0.25)

        # 808: on the kicks, held to the next one; the bar's last note slides into the next root
        nxt_bar = bar + 1 if bar < BARS else 1
        nxt_root = ROOTS_808[chord_index(nxt_bar)]
        distort = 0.7 if sec == "A" else 0.88
        octave = OCTAVE_808[sec] if even and (sec == "B" or bar >= 13) else set()
        for i, k in enumerate(kicks):
            end = kicks[i + 1] if i + 1 < len(kicks) else 16
            dur = (end - k) * s16 - 0.012
            m = root + 12 if k in octave else root
            g = 1.0 if k == 0 else 0.92
            if i == len(kicks) - 1 and bar == 20:
                # the drop's exit: the last 808 rings over the bar line and dives an octave into the break
                T.place("bass", t0 + k * s16, dive808(m, dur + T.beat * 2, -12, 0.08, 0.9, distort), g)
                continue
            glide = (dur - 0.13, nxt_root - m) if i == len(kicks) - 1 else None
            T.place("bass", t0 + k * s16, J.b808(m, dur, glide=glide, drive=2.4, decay=2.6, distort=distort), g)

        if bar in (5, 13, 29, 37):
            T.place("crash", t0, CRASH, 1.0, 0.1)

    # ── process the lanes ──
    ib = J.sweep_lowpass(intro_bell.x, 500, 9000, q=1.2, curve=1.8)
    T.place("cowbell", intro_bell.at, ib, 0.8)
    ip = J.sweep_lowpass(intro_pad.x, 220, 2400, q=0.9, curve=1.3)
    T.place("pad", intro_pad.at, ip, 0.95)
    # a dotted-8th ping-pong on the cowbell: loud in the break, a touch in the drops
    mb = main_bell.x
    echo = J.delay(mb, 3 * s16, feedback=0.32, mix=1.0, tone=3800)
    i21, i29 = int(round((T.t(21) - main_bell.at) * J.SR)), int(round((T.t(29) - main_bell.at) * J.SR))
    send = np.full(len(mb), 0.12, np.float32)
    ramp = int(0.4 * J.SR)
    send[i21:i29] = 0.42
    send[i21 - ramp : i21] = np.linspace(0.12, 0.42, ramp)
    send[i29 : i29 + ramp] = np.linspace(0.42, 0.12, ramp)
    T.place("cowbell", main_bell.at, mb + echo * send[:, None], 1.0)

    # ── transitions ──
    T.place("impact", T.t(1), J.impact(False), 0.45)
    T.place("fx", T.t(2, 2), J.riser(2.5 * T.bar), 0.6)
    T.place("fx", T.t(4, 3), J.reverse_swell(T.beat), 0.45)
    T.place("impact", T.t(5), J.impact(True), 0.9)
    T.place("fx", T.t(12, 2), J.reverse_swell(2 * T.beat), 0.35)
    T.place("fx", T.t(20, 2), J.downlifter(2 * T.beat + T.bar), 0.4)
    T.place("impact", T.t(21), J.impact(False), 0.6)
    T.place("fx", T.t(25), J.riser(4 * T.bar), 0.75)
    T.place("fx", T.t(28, 2), J.reverse_swell(2 * T.beat), 0.5)
    T.place("impact", T.t(29), J.impact(True), 1.0)
    T.place("fx", T.t(36, 2), J.reverse_swell(2 * T.beat), 0.35)
    T.place("fx", T.t(44, 1), J.reverse_swell(3 * T.beat), 0.4)  # round the loop into bar 1

    # Memphis tape hiss under everything
    T.place("tape", 0.0, J.vinyl(T.n / J.SR, crackle=0.35), 1.0)

    return T.mixdown(
        {
            "kick": -17.0,
            "bass": -15.5,
            "snare": -21.5,
            "clap": -25.0,
            "hats": -28.5,
            "ohat": -33.0,
            "cowbell": -20.0,
            "pad": -25.5,
            "crash": -31.0,
            "impact": -27.0,
            "fx": -29.5,
            "tape": -40.0,
        },
        hall={"pad": 0.3, "cowbell": 0.12, "snare": 0.08, "fx": 0.25, "impact": 0.2},
        plate={"clap": 0.3, "snare": 0.18},
        duck={"bass": 5.0, "pad": 4.0, "cowbell": 1.5, "fx": 2.0, "tape": 2.0},
        hp={"cowbell": 330, "pad": 110, "hats": 6000, "ohat": 5000, "crash": 3500, "fx": 180, "snare": 140, "clap": 220, "tape": 900, "kick": 30, "bass": 28},
        lp={"cowbell": 9500, "tape": 8000},
        glue=("kick", "bass", "snare", "clap"),
        master_rms=-14.0,
        ceiling=-1.2,
        hall_rt=2.0,
        master_lp=15500,
    )
