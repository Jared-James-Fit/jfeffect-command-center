"""Hard Mode: euphoric hardstyle in B minor at 150 BPM, written for JF Effect.

An original piece (nothing licensed from anyone). It is built only from what
jfdsp synthesizes and the CC0 recordings it ships with: the distorted
hardstyle kick (jfdsp's 'hard' kick as the punch, with a tuned, driven tail
layered on in this file, so the tail sings the bass note of every bar), the
reverse bass that swells into each kick, wide supersaw leads with an octave
under them and a square for focus, supersaw chords, an analog pad, a saw
arpeggio, the CC0 upright piano (VSCO-2-CE) carrying the melody in the
breakdown, the clap, a tight snare for the fills and the build roll, closed and
open hats, a shaker, a crash, risers, a swept noise wash, reverse swells, a
downlifter and the impact (the CC0 concert bass drum with a sub drop).

Harmony, one chord a bar, round and round: Bm · G · D · A (i · VI · III · VII),
the euphoric minor loop. The kick's tail follows the chord roots (B1, G1, D2,
A1), so the kick is the bassline, the way euphoric hardstyle tunes its kicks;
on the tonic bars it sits on B, the key. The scale, the chords, every voicing,
the hook and every drum, bass and arp step are data below; `_check()` builds
every pitched note the track plays (kick tails, reverse bass, pad, chords,
arp, lead and its layers, harmony, piano) and refuses to render one outside
B natural minor, a chord part outside its bar's chord, or two notes sounding
together a semitone (or a minor ninth / major seventh) apart.

The hook is the lead's 8-bar phrase, A then A': A climbs through each chord in
a dotted rhythm (D-F#-B over Bm, B-D-G over G, A-D-F# over D, C#-E-A over A)
and falls back by step; A' sings the same shape an octave of chord tones
higher, peaking on D6 three bars running and ending on a held high E over the
A chord, which pulls straight back to B minor.

Form (56 bars, 89.6 s, the last bar running straight back into the first):
   1-4   intro: the kick on every beat with its long tuned tail, off-beat
         open hats, the supersaw chords behind a low-pass that opens
   5-8   intro 2: 16th hats and the clap join, the hook (A) enters muffled
         and opens; a riser, a snare fill and a reverse swell into
   9-16  drive: a crash, kick and reverse bass rolling (boom, wub), off-beat
         supersaw chord stabs, a 16th saw arpeggio opening up; the kick drops
         out halfway through bar 16 under a riser and a snare fill
  17-20  breakdown: a crash, a soft impact and a downlifter, the kick gone,
         the analog pad and the hook (A) alone on the piano
  21-24  breakdown 2: the piano sings A' with a soft supersaw doubling it,
         the pad opens over a quiet riser; a reverse swell into
  25-32  build: a long riser (7.5 bars) and a swept noise wash, the hook on
         the full lead behind a low-pass that opens from 850 Hz to wide open,
         the chords opening with it, a snare roll in quarters, 8ths, 16ths
         and 32nds rising in pitch, a kick roll (quarters, 8ths, 16ths), then
         two beats of nothing but the held high E and a reverse swell
  33-40  drop: a crash and the impact, the long-tail kick on every beat, the
         hook A and A' full and wide, the supersaw chords pumping under it,
         clap on two and four, open hats on the off-beats; a fill into
  41-48  drop 2: a crash, kick and reverse bass, the lead now harmonized a
         chord tone below, the arpeggio back, a shaker; the kick stops for a
         snare fill at the end of bar 48
  49-52  outro: the long-tail kick, the hook (A) closing down through its
         low-pass, the chords closing too
  53-56  outro 2: kick, hats and the chords closing to where bar 1 starts, a
         reverse swell into bar 1 (the mixdown wraps the tail onto the start,
         so the loop has no seam).

The lead's dotted-8th echo is rendered a bar at a time and let go just after
each bar line, so no echo rings on over the next chord a semitone away.
"""
from __future__ import annotations

import functools
import math
import os
import sys

import numpy as np

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import jfdsp as J  # noqa: E402

BPM = 150
BARS = 56
SEED = 15056
SR = J.SR
BEAT_S = 60 / BPM
BAR_S = 4 * BEAT_S
SIX = BAR_S / 16

META = {
    "slug": "hard-mode",
    "title": "Hard Mode",
    "artist": "JF Effect",
    "genres": ["hardstyle", "edm"],
    "moods": ["hype", "aggressive", "uplifting"],
    "intensity": 5,
    "bpm": BPM,
    "key": "B minor",
    "categories": ["pr_attempt", "competition", "heavy_day"],
    "description": (
        "Euphoric hardstyle with a distorted kick on every beat, a soaring supersaw melody and a long "
        "build into the drop. Made for PR attempts, meet day and maximum effort."
    ),
    # the drop (bar 33): the impact, the long-tail kick and the full hook
    "preview_start": round(32 * BAR_S, 2),
    "loop": True,
}

# ── harmony (MIDI 60 = C4) ───────────────────────────────────────────────────

SCALE = {11, 1, 2, 4, 6, 7, 9}  # B natural minor: B C# D E F# G A
PROG = ["Bm", "G", "D", "A"]  # one chord a bar, bar 1 = Bm
CHORDS = {
    "Bm": {11, 2, 6},
    "G": {7, 11, 2},
    "D": {2, 6, 9},
    "A": {9, 1, 4},
}
ROOT_PC = {"Bm": 11, "G": 7, "D": 2, "A": 9}
VOICING = {  # close voice-leading around D4 (common tones held)
    "Bm": [59, 62, 66],  # B3 D4 F#4
    "G": [59, 62, 67],  # B3 D4 G4
    "D": [57, 62, 66],  # A3 D4 F#4
    "A": [57, 61, 64],  # A3 C#4 E4
}
PAD_ROOT = {"Bm": 47, "G": 43, "D": 50, "A": 45}  # B2 G2 D3 A2
KICK_ROOT = {"Bm": 35, "G": 31, "D": 38, "A": 33}  # B1 61.7 Hz, G1 49 Hz, D2 73.4 Hz, A1 55 Hz
ARP_TONES = {
    "Bm": [71, 74, 78, 83],  # B4 D5 F#5 B5
    "G": [71, 74, 79, 83],  # B4 D5 G5 B5
    "D": [69, 74, 78, 81],  # A4 D5 F#5 A5
    "A": [69, 73, 76, 81],  # A4 C#5 E5 A5
}
ARP_ORDER = [0, 1, 2, 1, 3, 2, 1, 2, 0, 1, 2, 1, 3, 2, 3, 2]  # index into ARP_TONES, one per 16th


def chord_of(bar: int) -> str:
    return PROG[(bar - 1) % 4]


# ── the hook: per bar of a 4-bar half, (16th step, 16ths long, midi) ────────

HOOK = {
    "A": [
        [(0, 3, 74), (3, 3, 78), (6, 4, 83), (10, 2, 81), (12, 2, 78), (14, 2, 76)],  # Bm: D F# B A F# E
        [(0, 3, 71), (3, 3, 74), (6, 4, 79), (10, 2, 76), (12, 4, 74)],  # G: B D G E D
        [(0, 3, 69), (3, 3, 74), (6, 4, 78), (10, 2, 76), (12, 2, 74), (14, 2, 78)],  # D: A D F# E D F#
        [(0, 3, 73), (3, 3, 76), (6, 6, 81), (12, 2, 78), (14, 2, 76)],  # A: C# E A F# E
    ],
    "B": [
        [(0, 3, 78), (3, 3, 83), (6, 4, 86), (10, 2, 83), (12, 2, 81), (14, 2, 78)],  # Bm: F# B D6 B A F#
        [(0, 3, 79), (3, 3, 83), (6, 4, 86), (10, 2, 83), (12, 4, 79)],  # G: G B D6 B G
        [(0, 3, 78), (3, 3, 81), (6, 4, 86), (10, 2, 81), (12, 2, 78), (14, 2, 81)],  # D: F# A D6 A F# A
        [(0, 3, 81), (3, 3, 85), (6, 10, 88)],  # A: A C#6 E6 (held)
    ],
}

# (first bar, last bar, 4-bar halves, cutoff from, to, resonance, curve, harmonized, gain)
LEAD_PLAN = [
    (5, 8, ("A",), 700, 2400, 1.2, 1.0, False, 0.85),
    (21, 24, ("B",), 1600, 3600, 0.8, 1.0, False, 0.72),  # the soft double under the piano
    (25, 32, ("A", "B"), 850, 9500, 1.5, 1.8, False, 1.0),
    (33, 40, ("A", "B"), 9500, 9500, 0.7, 1.0, False, 1.0),
    (41, 48, ("A", "B"), 9500, 9500, 0.7, 1.0, True, 1.0),
    (49, 52, ("A",), 6000, 800, 1.2, 1.0, False, 0.9),
]
PIANO_PLAN = [(17, 20, "A", 1.0), (21, 24, "B", 0.85)]  # (first, last, half, gain)
# (first bar, last bar, 'hold' or 'stab', cutoff from, to, gain)
CHORD_PLAN = [
    (1, 4, "hold", 380, 1300, 0.7),
    (5, 8, "hold", 1300, 2600, 0.8),
    (9, 16, "stab", 2600, 3800, 2.0),
    (25, 32, "hold", 650, 6500, 0.9),
    (33, 48, "hold", 5500, 5500, 1.0),
    (49, 52, "hold", 4000, 1300, 0.85),
    (53, 56, "hold", 1300, 380, 0.7),
]
PAD_PLAN = [(17, 20, 1700, 1.0), (21, 24, 3000, 1.2)]  # (first, last, cutoff, gain)
ARP_PLAN = [(9, 16, 1200, 4200, 0.9), (41, 48, 3200, 5200, 0.75)]  # (first, last, cutoff from, to, gain)

# ── drums (16th steps in a bar) ──────────────────────────────────────────────

FOUR = [0, 4, 8, 12]  # four on the floor
EIGHTHS = [0, 2, 4, 6, 8, 10, 12, 14]
OFFBEATS = [2, 6, 10, 14]
CLAP = [4, 12]  # two and four
HAT_VEL = {0: 0.42, 1: 0.24, 3: 0.3}  # closed 16ths by position inside a beat (the off-beat is the open hat)
LONG_TAIL = 0.37  # the drop kick's tail, ending just before the next beat (0.4 s)
SHORT_TAIL = 0.17  # with the reverse bass on the off-beat
ROLL_TAIL = 0.088  # 16th kick roll
SNARE_ROLL = {  # the build: bar → steps (in 16ths; halves are 32nds)
    25: [0, 4, 8, 12],
    26: [0, 4, 8, 12],
    27: EIGHTHS,
    28: EIGHTHS,
    29: list(range(16)),
    30: list(range(16)),
    31: list(range(16)),
    32: [i / 2 for i in range(16)],  # 32nds through beats one and two, then nothing
}
KICK_ROLL = {29: FOUR, 30: FOUR, 31: EIGHTHS, 32: list(range(8))}


def section(bar: int) -> str:
    for first, last, name in (
        (1, 4, "intro1"), (5, 8, "intro2"), (9, 16, "drive"), (17, 20, "break1"), (21, 24, "break2"),
        (25, 32, "build"), (33, 40, "drop1"), (41, 48, "drop2"), (49, 52, "outro1"), (53, 56, "outro2"),
    ):
        if first <= bar <= last:
            return name
    raise ValueError(bar)


def kick_steps(bar: int) -> tuple[list[float], float]:
    """Where the kick plays in a bar and how long its tail rings."""
    sec = section(bar)
    if bar in KICK_ROLL:
        return KICK_ROLL[bar], (ROLL_TAIL if bar == 32 else SHORT_TAIL)
    if sec in ("break1", "break2", "build"):
        return [], 0.0
    if sec in ("drive", "drop2"):
        return ([0, 4] if bar in (16, 48) else FOUR), SHORT_TAIL
    return FOUR, LONG_TAIL


def offbeat_steps(bar: int) -> list[int]:
    """The reverse bass and the drive's chord stabs (they stop with the kick in bars 16 and 48)."""
    if section(bar) not in ("drive", "drop2"):
        return []
    return [2] if bar in (16, 48) else OFFBEATS


def bar_start(bar: int) -> float:
    return (bar - 1) * BAR_S


def harmony_of(m: int, chord: str) -> int:
    """The highest chord tone at least a minor third under the melody."""
    h = m - 3
    while h % 12 not in CHORDS[chord]:
        h -= 1
    return h


def hook_bar(groups: tuple[str, ...], k: int) -> list[tuple[int, int, int]]:
    return HOOK[groups[k // 4]][k % 4]


# ── the score: every pitched note, from the same data render() plays ────────


def note_len(steps: int) -> float:
    return round(steps * SIX * 0.96, 4)


def score() -> list[tuple[float, float, int, str, int]]:
    """(start s, end s, midi, part, bar)."""
    ev: list[tuple[float, float, int, str, int]] = []
    for bar in range(1, BARS + 1):
        ch = chord_of(bar)
        b0 = bar_start(bar)
        steps, tail = kick_steps(bar)
        for s in steps:
            ev.append((b0 + s * SIX, b0 + s * SIX + tail, KICK_ROOT[ch], "kick", bar))
        for s in offbeat_steps(bar):
            ev.append((b0 + s * SIX, b0 + s * SIX + rb_len(), KICK_ROOT[ch], "rbass", bar))
    for first, last, groups, *_rest in LEAD_PLAN:
        harm = _rest[-2]
        for k in range(last - first + 1):
            bar = first + k
            ch = chord_of(bar)
            for step, ln, m in hook_bar(groups, k):
                s = bar_start(bar) + step * SIX
                e = s + note_len(ln)
                ev.append((s, e, m, "lead", bar))
                ev.append((s, e, m - 12, "lead_lo", bar))
                if harm:
                    ev.append((s, e, harmony_of(m, ch), "harmony", bar))
    for first, last, half, _g in PIANO_PLAN:
        for k in range(last - first + 1):
            bar = first + k
            for step, ln, m in HOOK[half][k % 4]:
                s = bar_start(bar) + step * SIX
                ev.append((s, s + note_len(ln), m, "piano", bar))
    for first, last, mode, *_ in CHORD_PLAN:
        for bar in range(first, last + 1):
            ch = chord_of(bar)
            b0 = bar_start(bar)
            if mode == "hold":
                for m in VOICING[ch]:
                    ev.append((b0, b0 + chord_len(), m, "chords", bar))
            else:
                for s in offbeat_steps(bar):
                    for m in VOICING[ch]:
                        ev.append((b0 + s * SIX, b0 + s * SIX + stab_len(), m, "chords", bar))
    for first, last, _cut, _g in PAD_PLAN:
        for bar in range(first, last + 1):
            ch = chord_of(bar)
            b0 = bar_start(bar)
            for m in VOICING[ch] + [PAD_ROOT[ch]]:
                ev.append((b0, b0 + BAR_S, m, "pad", bar))
    for first, last, *_ in ARP_PLAN:
        for bar in range(first, last + 1):
            ch = chord_of(bar)
            b0 = bar_start(bar)
            for s in range(16):
                m = ARP_TONES[ch][ARP_ORDER[s]]
                ev.append((b0 + s * SIX, b0 + s * SIX + arp_len(), m, "arp", bar))
    return ev


def rb_len() -> float:
    return round(2 * SIX - 0.006, 4)


def chord_len() -> float:
    return round(BAR_S - 0.004, 4)


def stab_len() -> float:
    return round(2 * SIX * 0.9, 4)


def arp_len() -> float:
    return round(SIX * 0.9, 4)


CHORD_PARTS = {"kick", "rbass", "chords", "pad", "arp", "harmony"}


def _dist(a: int, b: int) -> int:
    d = (a - b) % 12
    return min(d, 12 - d)


def _check():
    for name, pcs in CHORDS.items():
        assert pcs <= SCALE, name
        assert all(m % 12 in pcs for m in VOICING[name]), name
        assert all(m % 12 in pcs for m in ARP_TONES[name]), name
        assert PAD_ROOT[name] % 12 == ROOT_PC[name] and KICK_ROOT[name] % 12 == ROOT_PC[name], name
    for half in HOOK.values():
        assert len(half) == 4
        for bar_notes in half:
            for step, ln, _m in bar_notes:
                assert step + ln <= 16, bar_notes  # nothing runs over the bar line into the next chord
    ev = score()
    for s, _e, m, part, bar in ev:
        assert m % 12 in SCALE, (part, bar, m)
        if part in CHORD_PARTS:
            assert m % 12 in CHORDS[chord_of(bar)], ("off the chord", part, bar, m)
    ev.sort()
    for i, a in enumerate(ev):
        for b in ev[i + 1 :]:
            if b[0] >= a[1] - 0.004:
                break
            assert _dist(a[2], b[2]) != 1, ("semitone clash", a, b)
    # the kick is the bass: on every bar it plays, its tail is the chord root
    for s, _e, m, part, bar in ev:
        if part in ("kick", "rbass"):
            assert m == KICK_ROOT[chord_of(bar)]
    assert KICK_ROOT["Bm"] == 35  # the key: B1, 61.7 Hz


# ── sounds ───────────────────────────────────────────────────────────────────


@functools.lru_cache(maxsize=None)
def punch() -> np.ndarray:
    """jfdsp's hardstyle kick, raised two semitones (its own tail settles near A1, this puts it near B1),
    kept for its first ~60 ms: the click and the pitch sweep, the 'punch' layer of a hardstyle kick."""
    k = J.kick("hard")
    k = J.resample_semis(k, 2.0, src_sr=SR)
    n = int(0.075 * SR)
    k = k[:n].copy()
    t = np.arange(n) / SR
    env = np.where(t < 0.032, 1.0, np.cos(np.clip((t - 0.032) / 0.043, 0, 1) * math.pi / 2) ** 2)
    return (k * env).astype(np.float32)


@functools.lru_cache(maxsize=None)
def kick_hit(root: int, tail: float) -> np.ndarray:
    """The hardstyle kick: the punch, then a distorted sine tail tuned to `root`, `tail` seconds long."""
    n = int(tail * SR)
    t = np.arange(n) / SR
    f = J.mtof(root) * (1 + 1.5 * np.exp(-t / 0.028))
    ph = J.phase_osc(f, n)
    y = np.sin(ph) + 0.3 * np.sin(2 * ph)
    y = np.tanh(4.2 * y)  # the gritty square-ish tail
    y = J.butter(y.astype(np.float32), "lowpass", 3600)
    y = J.butter(y, "highpass", 28)
    fade_in = np.clip((t - 0.012) / 0.03, 0, 1)
    y = y * fade_in * 0.8
    p = punch()
    k = min(len(p), n)
    y[:k] += p[:k]
    y = J.saturate(y, 1.5)
    return J.fade(J.normalize(y, 0.95), 0.0005, min(0.03, tail * 0.25))


@functools.lru_cache(maxsize=None)
def rev_bass(root: int) -> np.ndarray:
    """The reverse bass: a driven kick-tail tone at the root, played backwards so it swells into the next kick."""
    ln = rb_len()
    n = int(ln * SR)
    t = np.arange(n) / SR
    f = J.mtof(root) * (1 + 0.5 * np.exp(-t / 0.02))
    y = np.tanh(3.4 * np.sin(J.phase_osc(f, n))) * np.exp(-t / (ln * 0.5))
    y = J.butter(y.astype(np.float32), "lowpass", 2000)
    y = y[::-1].copy()
    return J.fade(J.normalize(y, 0.9), 0.004, 0.006)


@functools.lru_cache(maxsize=None)
def saw_note(midi: int, dur: float, voices: int = 9, detune: float = 0.24, cutoff: float = 10500) -> np.ndarray:
    return J.supersaw([midi], dur, voices=voices, detune=detune, cutoff=cutoff, a=0.004, r=0.04, s=0.92)


@functools.lru_cache(maxsize=None)
def square_note(midi: int, dur: float) -> np.ndarray:
    # J.lead adds 0.08 s of release; ask for that much less so it ends with the saws
    return J.lead(midi, max(0.02, dur - 0.08), kind="square", cutoff=3000)


@functools.lru_cache(maxsize=None)
def chord_hold(name: str) -> np.ndarray:
    return J.supersaw(VOICING[name], chord_len(), voices=7, detune=0.2, cutoff=9000, a=0.012, r=0.06, s=0.9)


@functools.lru_cache(maxsize=None)
def chord_stab(name: str) -> np.ndarray:
    return J.supersaw(VOICING[name], stab_len(), voices=7, detune=0.2, cutoff=9000, a=0.003, r=0.05, s=0.55)


@functools.lru_cache(maxsize=None)
def pad_bar(name: str, cutoff: float) -> np.ndarray:
    return J.pad(VOICING[name] + [PAD_ROOT[name]], BAR_S, cutoff=cutoff, a=0.3, r=0.3, warmth=0.6)


@functools.lru_cache(maxsize=None)
def arp_hit(midi: int) -> np.ndarray:
    return J.arp_note(midi, arp_len(), cutoff=6000)


@functools.lru_cache(maxsize=None)
def piano_note(midi: int, dur: float, release: float, rr: int) -> np.ndarray:
    s = J.pick(J.INST.piano, midi, 2, rr)
    x = J.pitched(s.path, midi - s.midi, dur + release)
    # the upright's high samples are much quieter than its middle ones: level every note by its peak
    return J.fade(J.normalize(x, 0.8), 0.002, release)


@functools.lru_cache(maxsize=None)
def clap_hit() -> np.ndarray:
    return J.clap(tail=0.12)


@functools.lru_cache(maxsize=None)
def snare_hit(semis: float = 0.0) -> np.ndarray:
    sn = base_snare()
    return sn if semis == 0 else J.resample_semis(sn, semis, src_sr=SR)


@functools.lru_cache(maxsize=None)
def base_snare() -> np.ndarray:
    return J.snare("tight")


@functools.lru_cache(maxsize=None)
def open_hat() -> np.ndarray:
    return J.fade(J.hat(0.09)[: int(0.19 * SR)], 0.0003, 0.05)


@functools.lru_cache(maxsize=None)
def shaker_hit() -> np.ndarray:
    return J.shaker(0.035)


@functools.lru_cache(maxsize=None)
def crash_hit() -> np.ndarray:
    return J.crash(1.6)


def _add(buf: np.ndarray, at: float, x: np.ndarray, gain: float = 1.0):
    x = J.stereo(x)
    i = int(round(at * SR))
    k = min(len(x), len(buf) - i)
    if k > 0:
        buf[i : i + k] += x[:k] * gain


# ── the arrangement ──────────────────────────────────────────────────────────


def drums(T: J.Track):
    pulse = np.zeros(int(0.045 * SR), np.float32)
    pulse[:] = 1.0
    pulse = J.fade(pulse, 0.0, 0.006)
    for bar in range(1, BARS + 1):
        sec = section(bar)
        ch = chord_of(bar)
        b0 = T.t(bar)

        steps, tail = kick_steps(bar)
        for s in steps:
            g = 1.0
            if bar in KICK_ROLL:  # the roll builds
                g = 0.62 + 0.1 * (bar - 29) + (0.012 * s if bar == 32 else 0.0)
            T.place("kick", b0 + s * T.sixteenth, kick_hit(KICK_ROOT[ch], tail), gain=g)
            # the pump: an inaudible trigger the mixdown ducks the music by
            T.place("pump", b0 + s * T.sixteenth, pulse)

        for s in offbeat_steps(bar):
            T.place("bass", b0 + s * T.sixteenth, rev_bass(KICK_ROOT[ch]), gain=1.0)

        # clap on two and four
        if sec in ("intro2", "drive", "drop1", "drop2", "outro1"):
            for s in ([4] if bar in (16, 48) else CLAP):
                T.place("clap", b0 + s * T.sixteenth, clap_hit(), gain=1.0)

        # hats
        if sec == "intro1":
            for s in OFFBEATS:
                T.place("ohat", b0 + s * T.sixteenth, open_hat(), gain=0.7, pan=0.1)
        elif sec in ("intro2", "drive", "drop1", "drop2", "outro1", "outro2"):
            lvl = 0.75 if sec == "outro2" else 1.0
            last = 8 if bar in (16, 48) else 16
            for s in range(last):
                if s in OFFBEATS:
                    T.place("ohat", b0 + s * T.sixteenth, open_hat(), gain=0.95 * lvl, pan=0.1)
                else:
                    v = HAT_VEL[s % 4] * lvl
                    T.place("hats", b0 + s * T.sixteenth + T.human(0.0012), J.hat(0.021), gain=v, pan=-0.22)
        elif sec == "build":
            if bar >= 27:
                last = 8 if bar == 32 else 16
                v = 0.38 if bar < 29 else 0.55
                for s in range(last):
                    if s % 4 != 2:
                        T.place("hats", b0 + s * T.sixteenth, J.hat(0.018), gain=HAT_VEL[s % 4] * v * 1.6, pan=-0.22)
                    elif bar >= 29:
                        T.place("ohat", b0 + s * T.sixteenth, open_hat(), gain=0.6, pan=0.1)

        if sec == "drop2":  # the shaker on the in-between 16ths
            for s in range(1, 8 if bar == 48 else 16, 2):
                T.place("shaker", b0 + s * T.sixteenth, shaker_hit(), gain=0.7 if s % 4 == 3 else 0.45, pan=0.35)

        # fills
        if bar in (8, 40):
            for i, s in enumerate(range(12, 16)):
                T.place("snare", b0 + s * T.sixteenth, snare_hit(), gain=0.5 + 0.12 * i)
        if bar in (16, 48):
            for i, s in enumerate(range(8, 16)):
                T.place("snare", b0 + s * T.sixteenth, snare_hit(), gain=0.4 + 0.08 * i)

        # the build's snare roll, rising in pitch through bars 29-32
        if bar in SNARE_ROLL:
            pts = SNARE_ROLL[bar]
            for i, s in enumerate(pts):
                frac = (bar - 25 + i / len(pts)) / 8
                semis = 0.0 if bar < 29 else round(7 * (bar - 29 + i / len(pts)) / 4, 1)
                g = 0.3 + 0.7 * frac
                T.place("snare", b0 + s * T.sixteenth, snare_hit(semis), gain=g)

    for bar, g in ((9, 0.85), (17, 1.0), (33, 1.0), (41, 0.9), (49, 0.55)):
        T.place("crash", T.t(bar), crash_hit(), gain=g)
    T.place("impact", T.t(33), J.impact(True), gain=1.0)
    T.place("impact", T.t(17), J.impact(False), gain=0.55)


def lead(T: J.Track):
    for first, last, groups, f0, f1, q, curve, harm, gain in LEAD_PLAN:
        nb = last - first + 1
        size = int((nb * BAR_S + 0.6) * SR)
        dry = np.zeros((size, 2), np.float32)
        wet = np.zeros((size, 2), np.float32)
        hbuf = np.zeros((size, 2), np.float32)
        for k in range(nb):
            bar = first + k
            ch = chord_of(bar)
            one = np.zeros((int((BAR_S + 0.6) * SR), 2), np.float32)
            for step, ln, m in hook_bar(groups, k):
                at = step * SIX
                d = note_len(ln)
                _add(one, at, saw_note(m, d), 1.0)
                _add(one, at, saw_note(m - 12, d, 7, 0.2, 7000), 0.42)
                _add(one, at, square_note(m, d), 0.14)
                if harm:
                    _add(hbuf, k * BAR_S + at, saw_note(harmony_of(m, ch), d, 7, 0.2, 8000), 1.0)
            # the dotted-8th ping-pong echo, let go just after the bar line
            echo = J.delay(one, 3 * SIX, feedback=0.3, mix=0.24, pingpong=True, tone=4200)
            tt = np.arange(len(echo)) / SR
            hold = np.clip(1 - (tt - (BAR_S + 0.04)) / 0.14, 0, 1)
            _add(dry, k * BAR_S, one, 1.0)
            _add(wet, k * BAR_S, echo * hold[:, None], 1.0)
        buf = dry + wet
        if f1 < 9000 or f0 < 9000:
            buf = J.sweep_lowpass(buf, f0, f1, q=q, curve=curve)
        T.place("lead", T.t(first), buf, gain=gain)
        if harm:
            T.place("harm", T.t(first), hbuf, gain=1.0)


def piano(T: J.Track):
    rr = 0
    for first, last, half, pgain in PIANO_PLAN:
        notes = []
        for k in range(last - first + 1):
            bar = first + k
            for step, ln, m in HOOK[half][k % 4]:
                notes.append((bar_start(bar) + step * SIX, note_len(ln), m))
        for i, (s, d, m) in enumerate(notes):
            nxt = notes[i + 1][2] if i + 1 < len(notes) else None
            # a short damper when the next note is a semitone away, so the two never ring together
            release = 0.04 if nxt is not None and _dist(m, nxt) == 1 else 0.22
            rr += 1
            T.place("piano", s, piano_note(m, d, release, 1 + rr % 2), gain=pgain * (0.9 if d > 0.35 else 0.75))


def chords(T: J.Track):
    for first, last, mode, f0, f1, gain in CHORD_PLAN:
        nb = last - first + 1
        buf = np.zeros((int((nb * BAR_S + 0.2) * SR), 2), np.float32)
        for k in range(nb):
            bar = first + k
            ch = chord_of(bar)
            if mode == "hold":
                _add(buf, k * BAR_S, chord_hold(ch), 1.0)
            else:
                for s in offbeat_steps(bar):
                    _add(buf, k * BAR_S + s * SIX, chord_stab(ch), 1.0)
        buf = J.sweep_lowpass(buf, f0, f1, q=1.0 if f0 != f1 else 0.7, curve=1.0)
        T.place("chords", T.t(first), buf, gain=gain)


def pad(T: J.Track):
    for first, last, cutoff, g in PAD_PLAN:
        for bar in range(first, last + 1):
            T.place("pad", T.t(bar), pad_bar(chord_of(bar), cutoff), gain=g)


def arp(T: J.Track):
    for first, last, f0, f1, gain in ARP_PLAN:
        nb = last - first + 1
        buf = np.zeros((int((nb * BAR_S + 0.2) * SR), 2), np.float32)
        for k in range(nb):
            bar = first + k
            ch = chord_of(bar)
            for s in range(16):
                m = ARP_TONES[ch][ARP_ORDER[s]]
                pan = (-0.35, 0.35)[s % 2]
                x = J.stereo(arp_hit(m)) * J.pan_gain(pan)
                _add(buf, k * BAR_S + s * SIX, x, 1.0 if s % 4 == 0 else 0.78)
        buf = J.sweep_lowpass(buf, f0, f1, q=1.3, curve=1.0)
        T.place("arp", T.t(first), buf, gain=gain)


def fx(T: J.Track):
    beat = T.beat
    # into the drive
    T.place("fx", T.t(7), J.riser(2 * T.bar), gain=0.4)
    T.place("fx", T.t(8, 2), J.reverse_swell(2 * beat), gain=0.5)
    # into the breakdown
    T.place("fx", T.t(15), J.riser(2 * T.bar), gain=0.55)
    T.place("fx", T.t(16, 2), J.reverse_swell(2 * beat), gain=0.55)
    T.place("fx", T.t(17), J.downlifter(2 * T.bar), gain=0.5)
    # breakdown 2 lifts toward the build
    T.place("fx", T.t(21), J.riser(4 * T.bar, top=3500), gain=0.3)
    # into the build
    T.place("fx", T.t(24, 2), J.reverse_swell(2 * beat), gain=0.5)
    # the long riser: bar 25 to beat two of bar 32
    T.place("fx", T.t(25), J.riser(7.5 * T.bar, top=9500), gain=0.95)
    n = 7.5 * T.bar
    nz = T.rand.noise(n)
    nz = J.sweep_lowpass(nz, 300, 11000, q=1.1, curve=1.6)
    nz = nz * np.linspace(0, 1, len(nz)) ** 1.8
    T.place("noise", T.t(25), J.widen(J.normalize(nz, 0.8), 9))
    # the gap: a reverse swell into the drop
    T.place("fx", T.t(32, 2), J.reverse_swell(2 * beat), gain=0.85)
    # into drop 2, out of it, and round into bar 1
    T.place("fx", T.t(40, 2), J.reverse_swell(2 * beat), gain=0.55)
    T.place("fx", T.t(48, 2), J.reverse_swell(2 * beat), gain=0.55)
    T.place("fx", T.t(49), J.downlifter(2 * T.bar), gain=0.3)
    T.place("fx", T.t(56, 2), J.reverse_swell(2 * beat), gain=0.4)


def render() -> np.ndarray:
    _check()
    T = J.Track(bpm=BPM, bars=BARS, seed=SEED)
    drums(T)
    lead(T)
    piano(T)
    chords(T)
    pad(T)
    arp(T)
    fx(T)
    return T.mixdown(
        {
            "kick": -13.3,
            "pump": -90.0,
            "bass": -19.0,
            "lead": -15.4,
            "harm": -25.0,
            "chords": -21.0,
            "pad": -22.0,
            "piano": -22.5,
            "arp": -25.0,
            "clap": -24.0,
            "snare": -26.5,
            "hats": -28.5,
            "ohat": -27.5,
            "shaker": -33.0,
            "crash": -30.5,
            "fx": -27.0,
            "noise": -30.5,
            "impact": -28.0,
        },
        hall={
            "lead": 0.16, "harm": 0.12, "piano": 0.4, "pad": 0.3, "chords": 0.14, "arp": 0.12,
            "clap": 0.12, "snare": 0.12, "fx": 0.25, "impact": 0.2,
        },
        plate={"clap": 0.28, "snare": 0.2},
        duck={"lead": 6.0, "harm": 6.0, "chords": 10.0, "arp": 7.0, "pad": 6.0, "fx": 2.0, "noise": 3.0, "ohat": 2.0},
        duck_by="pump",
        duck_release=0.18,
        hp={
            "kick": 28, "bass": 30, "lead": 160, "harm": 220, "chords": 180, "pad": 110, "piano": 90,
            "arp": 260, "clap": 280, "snare": 200, "hats": 6500, "ohat": 5000, "shaker": 5000,
            "crash": 3000, "fx": 150, "noise": 200, "impact": 30,
        },
        lp={"hats": 13000, "ohat": 12000, "pad": 5500, "crash": 11000, "noise": 9500, "shaker": 12000},
        glue=("kick", "bass", "clap", "snare"),
        master_rms=-13.6,
        ceiling=-1.2,
        hall_rt=2.2,
    )
