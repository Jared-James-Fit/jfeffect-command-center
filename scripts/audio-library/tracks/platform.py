"""Platform: UK drill in G minor at 142 BPM, written for JF Effect.

An original piece (nothing licensed from anyone). Every sound is either
synthesized in jfdsp (the sliding 808, kick, snare, clap, hats, rim, pad,
risers, sub drops) or one of its CC0 recordings from VSCO-2-CE / VCSL: the
upright piano that carries the melody, the cello section's spiccato doubling it
in octaves, the violin section's high held notes, the timpani and concert bass
drum inside the impacts, and the claves.

Harmony, one chord a bar: Gm · Eb · Cm · D (i · VI · iv · V in G harmonic
minor; the D major's F# is the eerie leading tone). The 808 follows the roots
(G1 · Eb2 · C2 · D2) and slides, the defining sound: across the bar line into the
next root (the semitone slide D2 → Eb2 into the Eb bar, the fourth down G2 → D2
into the D bar), up to the fifth or the octave inside a bar, and down into the
next section. Each slide takes about a 16th (a semitone) to a dotted 16th (an
octave), longer in the slow sections, so it smears rather than steps. The 808 is
a sine pushed through an asymmetric shaper and a grit stage (with a parallel
saturated copy of its 250–1500 Hz band), so its notes and slides carry on a
phone speaker as well as in the sub.

Drums are UK drill: the snare and clap on beat 3 of every bar (half time), the
skippy kick on the 808's hits (0 · 6 · 10 in the Gm and Cm bars, 3 · 7 in the
Eb and D bars, so every other downbeat has no kick and the 808 slides into it),
the displaced second snare on the last push of every other bar (quiet in drop 1,
harder from hook B, two of them in the last drop), bouncing hats (x.xx / xx.x
groups) with 8th and 16th triplet bursts, a rim on the off 16ths, claves in drop 2.

The hook leans: on beat 4 of the Gm bar the b6 sighs onto the fifth (Eb5 → D5),
on the D bar the b13 onto the fifth (Bb4 → A4), and in hook B Bb5 → A5. The
leaning note is a 16th that stops just before its resolution; the 808 sits on a
note a third or more from it, and the violins in drop 2 climb Bb4 · Bb4 · C5 · D5
so nothing held rubs it.

Form (48 bars, about 81 s, the last bar running straight back into the first):
   1–4   the walk-out: a quiet hat ticking like a clock and the rim, the piano
         hook behind a low-pass that opens, the 808's roots held and sliding, a
         dark pad; the cellos join in bar 3 behind the same low-pass, the hats
         bounce in bar 4, then the 808 and hats cut on beat 4 of bar 4
   5–12  drop 1: impact, drill drums, 808 pattern A, piano hook A (falling
         arpeggios in a dotted 3-3-4 rhythm) doubled by spiccato cellos an
         octave down; a snare fill into
  13–20  hook B: the answer an octave higher in straight 8ths with the long
         note on the snare, busier bouncing hats, harder ghost snares; the 808
         dives out of bar 20 into
  21–28  the break: drums out but the clap and rim, the piano's hook slowed to
         two notes a bar with an echo, violins high and held (D5 → Eb5 → Eb5 →
         D5, the eerie b6 leaning on the fifth), long 808 slides; from bar 25
         the cellos and hats come back, a riser and a snare roll, a cut on beat 4
  29–44  drop 2, harder: impact, 808 pattern B (octave jumps, a kick on the
         last 16th push, more grit), the piano in octaves, the cellos a second
         octave down where it stays above the 808 (D3 and up), claves, violins;
         hook A for 8 bars then hook B; the 808 dives out of bar 44
  45–48  the outro: the drums peel off, the piano and cellos close behind the
         low-pass, the cellos thin out, the hats and rim ease down to the walk-
         out's level, a soft reverse swell, back into the walk-out of bar 1

Every pitched note comes from the scale and chord data below and is checked
(`_check`) before anything renders: strong 16ths are chord tones, weak ones are
chord tones or scale tones a whole tone or more from every chord tone, except a
leaning note (one 16th, resolving straight on to the chord tone a semitone
away); no note rings into the next bar a semitone from its chord, no voicing
holds a semitone, no note is a minor second from a held voice (the pad, the
violins) or a semitone from the note the 808 sits on.
"""
from __future__ import annotations

import functools
import os
import sys

import numpy as np

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import jfdsp as J  # noqa: E402

BPM = 142
BARS = 48
SEED = 1426

META = {
    "slug": "platform",
    "title": "Platform",
    "artist": "JF Effect",
    "genres": ["drill"],
    "moods": ["dark", "focused", "confident"],
    "intensity": 4,
    "bpm": BPM,
    "key": "G minor",
    "categories": ["competition", "heavy_day", "cinematic_edit"],
    "description": "UK drill in G minor: sliding 808s, skippy kicks and triplet hats under a dark piano "
    "and cello line. Made for walking out on the platform and for heavy days.",
    # drop 2 (bar 29)
    "preview_start": round(28 * 4 * 60 / BPM, 2),
    "loop": True,
}

# ── harmony (pitch classes; MIDI 60 = C4) ────────────────────────────────────

SCALE = {7, 9, 10, 0, 2, 3, 6}  # G harmonic minor: G A Bb C D Eb F#
CHORDS = [  # (name, root pc, chord pcs), one a bar
    ("Gm", 7, {7, 10, 2}),
    ("Eb", 3, {3, 7, 10}),
    ("Cm", 0, {0, 3, 7}),
    ("D", 2, {2, 6, 9}),
]
PAD = [  # close voicings around G3, the F#3 under the D the only voice that moves by a semitone (in time)
    [55, 58, 62],  # G3 Bb3 D4
    [55, 58, 63],  # G3 Bb3 Eb4
    [55, 60, 63],  # G3 C4 Eb4
    [54, 57, 62],  # F#3 A3 D4
]
VIOLIN = [74, 75, 75, 74]  # the break: D5 · Eb5 · Eb5 · D5 (with an octave under it)
# drop 2: a line that climbs to the V (Bb4 · Bb4 · C5 · D5), clear of the hook's leaning notes
# (the Eb5 sigh would rub a minor second against a held D5)
VIOLIN_B = [70, 70, 72, 74]

# ── the piano hook (step, MIDI, length in 16ths) per chord ───────────────────

# Hook A: falling arpeggios in a dotted 3-3-4 rhythm, then three 8ths climbing back; on beat 4
# of the Gm bar the b6 leans on the fifth (Eb5 → D5) and on the D bar the b13 on the fifth
# (Bb4 → A4), the two sighs that make it eerie.
HOOK_A = [
    [(0, 74, 3), (3, 70, 3), (6, 67, 4), (10, 70, 2), (12, 75, 1), (13, 74, 1), (14, 72, 2)],
    [(0, 75, 3), (3, 70, 3), (6, 67, 4), (10, 70, 2), (12, 75, 2), (14, 72, 2)],
    [(0, 72, 3), (3, 67, 3), (6, 63, 4), (10, 67, 2), (12, 75, 2), (14, 72, 2)],
    [(0, 69, 3), (3, 66, 3), (6, 62, 4), (10, 66, 2), (12, 70, 1), (13, 69, 1), (14, 74, 2)],
]
# Hook B, the answer: an octave of energy higher, straight 8ths, the long note on the snare.
HOOK_B = [
    [(0, 79, 2), (2, 74, 2), (4, 70, 2), (6, 74, 2), (8, 79, 4), (12, 74, 2), (14, 72, 2)],
    [(0, 79, 2), (2, 75, 2), (4, 70, 2), (6, 75, 2), (8, 82, 4), (12, 79, 2), (14, 75, 2)],
    [(0, 79, 2), (2, 75, 2), (4, 72, 2), (6, 75, 2), (8, 79, 4), (12, 75, 2), (14, 72, 2)],
    [(0, 78, 2), (2, 74, 2), (4, 69, 2), (6, 74, 2), (8, 78, 4), (12, 82, 1), (13, 81, 1), (14, 74, 2)],
]
# The break: the hook slowed to its long notes.
BREAK = [
    [(0, 74, 6), (6, 67, 10)],
    [(0, 75, 6), (6, 67, 10)],
    [(0, 72, 6), (6, 67, 6), (12, 72, 4)],
    [(0, 69, 6), (6, 66, 6), (12, 62, 4)],
]

# ── the 808 (step, kind, MIDI) per chord: "hit" retriggers (with the kick), "slide" glides
#    legato and arrives on the step, "stop" ends the note ─────────────────────

BASS_A = [
    [(0, "hit", 31), (6, "hit", 31), (10, "hit", 31), (13, "slide", 38)],
    [(0, "slide", 39), (3, "hit", 39), (7, "hit", 39), (10, "slide", 34), (14, "slide", 36)],
    [(0, "hit", 36), (6, "hit", 36), (10, "hit", 36), (13, "slide", 43)],
    # the D bar goes up to D3 under the hook's Bb sigh (a third from it, never the A a semitone away)
    [(0, "slide", 38), (3, "hit", 38), (7, "hit", 38), (10, "slide", 50), (14, "slide", 42)],
]
BASS_B = [  # octave jumps and a push on the last 16ths
    [(0, "hit", 31), (3, "slide", 43), (6, "hit", 31), (10, "hit", 31), (12, "slide", 34), (14, "hit", 38)],
    [(0, "slide", 39), (3, "hit", 39), (5, "slide", 46), (7, "hit", 39), (11, "slide", 34), (14, "slide", 36)],
    [(0, "hit", 36), (3, "slide", 48), (6, "hit", 36), (10, "hit", 36), (12, "slide", 31), (14, "hit", 43)],
    [(0, "slide", 38), (3, "hit", 38), (5, "slide", 50), (7, "hit", 38), (10, "slide", 45), (12, "slide", 50), (14, "slide", 42)],
]
BASS_LONG = [  # intro, break and outro: one held note a bar, sliding
    [(0, "hit", 31), (13, "slide", 38)],
    [(0, "slide", 39), (12, "slide", 34)],
    [(0, "hit", 36), (12, "slide", 43)],
    [(0, "slide", 38), (12, "slide", 45)],
]
BASS_OVERRIDE = {
    4: [(0, "slide", 38), (8, "slide", 45), (12, "stop", None)],  # the cut before drop 1
    20: [(0, "slide", 38), (3, "hit", 38), (7, "hit", 38), (10, "slide", 50), (13, "slide", 33)],  # the dive into the break
    28: [(0, "slide", 38), (8, "slide", 45), (12, "stop", None)],  # the cut before drop 2
    44: [(0, "slide", 38), (3, "hit", 38), (7, "hit", 38), (10, "slide", 50), (14, "slide", 38)],  # the octave dive out
    48: [(0, "slide", 38), (12, "slide", 50), (15, "stop", None)],  # up the octave, stops inside the loop, bar 1 retriggers
}

# ── drums (16th steps in a bar) ──────────────────────────────────────────────

SNARE_STEP = 8  # beat 3: the half-time backbeat
# even bars (Eb, D): the displaced second snare on the last push (step, gain), what makes drill skip
GHOST = {"A": [(14, 0.3)], "A2": [(14, 0.45)], "B": [(14, 0.45)], "B2": [(11, 0.28), (14, 0.45)]}
RIM = ([3, 13], [5, 11])  # odd bars, even bars
CLAVES = ([2, 12], [10, 15])
HAT_CELL = {  # one beat of hats, as fractions of the beat
    "e": [0.0, 0.5],
    "b": [0.0, 0.5, 0.75],  # x . x x  (the drill bounce)
    "k": [0.0, 0.25, 0.75],  # x x . x
    "t": [0.0, 1 / 3, 2 / 3],  # 8th triplets
    "T": [j / 6 for j in range(6)],  # 16th triplets
    "R": [j / 8 for j in range(8)],  # 32nds (a fill)
    "s": [0.0, 0.25, 0.5, 0.75],
    "q": [0.0],
    "-": [],
}
HATS = {  # two bars, four cells a bar
    "A": [["e", "b", "e", "t"], ["e", "b", "T", "e"]],
    "A2": [["b", "k", "b", "t"], ["e", "b", "T", "b"]],
    "B": [["b", "k", "b", "t"], ["b", "k", "T", "b"]],
}
HATS_BAR = {  # one-off bars: the walk-out ticks in (1-3) the way the outro thins out (47-48)
    1: ["q", "q", "q", "q"],  # a clock ticking
    2: ["q", "q", "q", "q"],
    3: ["e", "e", "e", "e"],
    4: ["e", "b", "T", "-"],
    25: ["e", "e", "e", "e"],
    26: ["e", "e", "e", "t"],
    27: ["e", "b", "t", "T"],
    28: ["s", "s", "T", "-"],
    47: ["e", "e", "e", "t"],
    48: ["e", "-", "e", "-"],
}
HAT_GAIN = {1: 0.42, 2: 0.45, 3: 0.5, 47: 0.85, 48: 0.65}


def section(bar: int) -> str:
    if bar <= 4:
        return "intro"
    if bar <= 12:
        return "A"
    if bar <= 20:
        return "A2"
    if bar <= 28:
        return "break"
    if bar <= 36:
        return "B"
    if bar <= 44:
        return "B2"
    return "outro"


DRUMS = ("A", "A2", "B", "B2")


def ci(bar: int) -> int:
    return (bar - 1) % 4


def bass_for(bar: int):
    if bar in BASS_OVERRIDE:
        return BASS_OVERRIDE[bar]
    sec = section(bar)
    if sec in ("A", "A2"):
        return BASS_A[ci(bar)]
    if sec in ("B", "B2"):
        return BASS_B[ci(bar)]
    return BASS_LONG[ci(bar)]


def melody_for(bar: int):
    sec = section(bar)
    if sec in ("A2", "B2"):
        return HOOK_B[ci(bar)]
    if sec == "break":
        return BREAK[ci(bar)]
    return HOOK_A[ci(bar)]


# ── checks: every note in key and on its chord ───────────────────────────────

PIANO_REL = 0.15  # seconds a piano note rings past its length
LEAN_CUT = 0.025  # a leaning note stops this much before its 16th is over
LEAN_REL = 0.05  # and fades over this, so the semitone never rings under its resolution


def _dist(a: int, b: int) -> int:
    d = (a - b) % 12
    return min(d, 12 - d)


def _ok_weak(pc: int, chord: set[int]) -> bool:
    """A chord tone, or a scale tone at least a whole tone from every chord tone."""
    return pc in SCALE and (pc in chord or all(_dist(pc, c) > 1 for c in chord))


def is_lean(mel, i: int, pcs: set[int]) -> bool:
    """A leaning note (an appoggiatura): one 16th long, a scale tone outside the chord that moves
    straight on, the next 16th, to the chord tone a semitone away (the b6 on the fifth, Eb → D).
    Allowed on any step; the resolution is what the ear keeps."""
    step, m, ln = mel[i]
    if ln != 1 or i + 1 >= len(mel) or m % 12 in pcs or m % 12 not in SCALE:
        return False
    s2, m2, _ = mel[i + 1]
    return s2 == step + 1 and m2 % 12 in pcs and abs(m - m2) == 1


def held(bar: int) -> list[int]:
    """The voices sustained through a bar: the pad, and the violins (with their octave) where they play."""
    c, sec = ci(bar), section(bar)
    v = list(PAD[c])
    line = VIOLIN if sec == "break" else VIOLIN_B if sec in ("B", "B2") else None
    if line:
        v += [line[c], line[c] - 12]
    return v


def cello_doubles(bar: int, m: int) -> list[tuple[int, float]]:
    """(MIDI, relative gain) of the spiccato cellos under a piano note: an octave down, and in drop 2
    two octaves down too while that stays at D3 or above (lower, it sits in the 808's register and
    only muddies it). A double that would rub a minor second against a held voice is left out."""
    out = [(m - 12, 1.0)]
    if section(bar) in ("B", "B2") and m - 24 >= 50:
        out.append((m - 24, 0.6))
    hv = held(bar)
    return [(n, g) for n, g in out if all(abs(n - v) != 1 for v in hv)]


def bass_at(bar: int, step: int) -> int | None:
    """The note the 808 has arrived on at a step (None once it's stopped)."""
    now = None
    for s_, kind, m in bass_for(bar):
        if s_ > step:
            break
        now = None if kind == "stop" else m
    return now


def _check():
    s16 = 60 / BPM / 4
    for name, root, pcs in CHORDS:
        assert pcs <= SCALE and root in pcs, name
    for i, (name, root, pcs) in enumerate(CHORDS):
        v = PAD[i] + [VIOLIN[i], VIOLIN[i] - 12, VIOLIN_B[i], VIOLIN_B[i] - 12]
        assert all(m % 12 in pcs for m in v), name
        assert all(_dist(a, b) != 1 for k, a in enumerate(PAD[i]) for b in PAD[i][k + 1 :]), name
    for bar in range(1, BARS + 1):
        name, root, pcs = CHORDS[ci(bar)]
        nxt = CHORDS[ci(bar + 1 if bar < BARS else 1)][2]
        ev = [e for e in bass_for(bar) if e[1] != "stop"]
        # the bass follows the roots: each bar's first 808 note is the chord's root
        assert ev[0][0] == 0 and ev[0][2] % 12 == root, (bar, ev[0])
        for step, kind, m in ev:
            pc = m % 12
            assert 24 <= m <= 50, (bar, m)
            assert pc in pcs if step % 4 == 0 else _ok_weak(pc, pcs), (bar, step, m, name)
        mel = melody_for(bar)
        hv = held(bar)
        for i, (step, m, ln) in enumerate(mel):
            pc = m % 12
            lean = is_lean(mel, i, pcs)
            assert lean or (pc in pcs if step % 4 == 0 else _ok_weak(pc, pcs)), (bar, step, m, name)
            rings = (ln * s16 - LEAN_CUT + LEAN_REL) if lean else (ln * s16 + PIANO_REL)
            if step + rings / s16 > 16:  # rings into the next chord: never a semitone from it
                assert _ok_weak(pc, nxt), (bar, step, m, "rings into the next chord")
            # never a minor second against a held voice (the piano and its octave)
            assert all(abs(n - v) != 1 for n in (m, m + 12) for v in hv), (bar, step, m, "rubs a held voice")
            # never a semitone from the note the 808 is sitting on
            b = bass_at(bar, step)
            assert b is None or _dist(pc, b % 12) != 1, (bar, step, m, b, "a semitone from the 808")
            # no two piano notes overlapping a semitone apart (a leaning note only by its short fade)
            if i + 1 < len(mel):
                s2, m2, _ = mel[i + 1]
                over = step * s16 + rings - s2 * s16
                if over > 0 and _dist(pc, m2 % 12) == 1:
                    assert lean and over <= 0.03, (bar, step, m, m2)


# ── sounds ───────────────────────────────────────────────────────────────────


@functools.lru_cache(maxsize=None)
def _shaper_dc(drive: float, bias: float) -> float:
    ph = np.linspace(0, 2 * np.pi, 4096, endpoint=False)
    y = np.sin(ph)
    return float(np.mean((np.tanh(drive * (y + bias)) - np.tanh(drive * bias)) / np.tanh(drive * (1 + bias))))


def drill808(
    points: list[tuple[float, float]],
    dur: float,
    glide: float = 0.12,
    decay: float = 2.4,
    drive: float = 2.2,
    grit: float = 0.35,
    mid: float = 0.3,
) -> np.ndarray:
    """One 808 note: a sine with a pitch punch at its start that glides (legato, no retrigger)
    through `points` [(seconds from the start, MIDI)], arriving on each point's time; a wide
    slide (an octave) takes a little longer than a step to a neighbour.

    Two stages make it a drill 808 a phone speaker can hear: an asymmetric shaper (a biased
    tanh plus a squared term) that adds the octaves and the fifth (H2, H3, H4), then the grit,
    a symmetric tanh (jfdsp's b808 `distort` stage) that fills in H5 to H8 so the notes and
    their slides read above 200 Hz, where a phone's speaker starts; `mid` adds a parallel
    copy of its 250–1500 Hz band, saturated, about 10 dB down. The upper harmonics are part
    of the 808's tone (every piano and cello note carries the same ones), not notes: the 808
    plays one note at a time, so its distortion makes no new pitches."""
    rel = 0.025
    n = int((dur + rel) * J.SR)
    t = np.arange(n) / J.SR
    ts, ms = [0.0], [float(points[0][1])]
    for at, m in points[1:]:
        g = glide * (0.85 + 0.45 * min(1.0, abs(m - ms[-1]) / 12))
        start = max(ts[-1] + 1e-4, at - g)
        ts += [start, max(start + 1e-4, at)]
        ms += [ms[-1], float(m)]
    semis = np.interp(t, ts, ms)
    f = 440.0 * 2 ** ((semis - 69) / 12) * (1 + 0.9 * np.exp(-t / 0.01))
    y = np.sin(J.phase_osc(f, n))
    bias = 0.35
    z = (np.tanh(drive * (y + bias)) - np.tanh(drive * bias)) / np.tanh(drive * (1 + bias))
    z = z - _shaper_dc(drive, bias) + 0.25 * (y * y - 0.5)
    k = 1 + 6 * grit * (drive / 2.2)
    z = np.tanh(k * z) / np.tanh(k)
    if mid > 0:
        band = J.butter(z, "bandpass", [250, 1500])
        z = z + mid * np.tanh(3.0 * band) / np.tanh(3.0)
    z = J.butter(z * np.exp(-t / decay), "lowpass", 4500)
    return J.fade(z.astype(np.float32), 0.002, rel)


@functools.lru_cache(maxsize=None)
def piano(midi: int, seconds: float, rel: float = PIANO_REL) -> np.ndarray:
    s = J.pick(J.INST.piano, midi, 2)
    return J.fade(J.pitched(s.path, midi - s.midi, seconds + rel), 0.002, rel)


@functools.lru_cache(maxsize=None)
def _detune_cents(path: str, midi: int) -> float:
    """How far a recorded note sits from its name, in cents, measured on its first three
    harmonics; only trusted (and corrected) when they agree. A section's spiccato drifts a
    little (the C4 sample is about +22 cents), and the cellos double the piano, so it shows."""
    x = J.load(path)
    seg = x[int(0.03 * 44100) : int(0.4 * 44100)].mean(axis=1)
    big = 1 << 18
    sp = np.abs(np.fft.rfft(seg * np.hanning(len(seg)), n=big))
    f = np.fft.rfftfreq(big, 1 / 44100)
    out = []
    for h in (1, 2, 3):
        want = J.mtof(midi) * h
        sel = (f > want * 2 ** -0.06) & (f < want * 2 ** 0.06)
        out.append(1200 * np.log2(f[int(np.argmax(sp * sel))] / want))
    if max(out) - min(out) < 12 and abs(float(np.median(out))) > 8:
        return float(np.median(out))
    return 0.0


@functools.lru_cache(maxsize=None)
def spic(midi: int, seconds: float, vel: int, rr: int, rel: float = 0.08) -> np.ndarray:
    s = J.pick(J.INST.spic, midi, vel, rr)
    semis = midi - s.midi - _detune_cents(s.path, s.midi) / 100
    return J.fade(J.pitched(s.path, semis, seconds + rel), 0.002, rel)


@functools.lru_cache(maxsize=None)
def violin(midi: int, seconds: float) -> np.ndarray:
    s = J.pick(J.INST.violin, midi, 1)
    return J.fade(J.pitched(s.path, midi - s.midi, seconds), 0.35, 0.45)


@functools.lru_cache(maxsize=None)
def hat_at(decay: float, semis: float) -> np.ndarray:
    h = J.hat(decay)
    return h if semis == 0 else J.resample_semis(h, semis, src_sr=J.SR)


@functools.lru_cache(maxsize=None)
def snare_up(semis: float) -> np.ndarray:
    return J.resample_semis(SNARE, semis, src_sr=J.SR)


@functools.lru_cache(maxsize=None)
def impact(big: bool) -> np.ndarray:
    """The concert bass drum, a timpani tuned to G2 (its low drum rings at 89.6 Hz, +1.54 semitones)
    and a sub drop."""
    bd = J.fade(J.resample_semis(J.INST.bass_drum(big)[: int(4 * 44100)], -1), 0.001, 1.2)
    tp = J.fade(J.resample_semis(J.INST.timpani(1)[: int(3 * 44100)], 1.54), 0.001, 1.0)
    sd = J.stereo(J.sub_drop(1.6))
    n = max(len(bd), len(tp), len(sd))
    out = np.zeros((n, 2), np.float32)
    out[: len(bd)] += bd * 0.85
    out[: len(tp)] += tp * (0.55 if big else 0.4)
    out[: len(sd)] += sd * (0.6 if big else 0.4)
    return out


KICK = J.kick("house")
KICK_BODY = J.kick("trap")
SNARE = J.snare("tight")
CLAP = J.clap(0.12)
RIM_X = J.rim()
# the claves' click is a very sharp spike: rounded off a little so it ticks instead of cracking
CLAVES_X = J.saturate(J.butter(J.resample_semis(J.INST.claves()[: int(0.4 * 44100)], 0), "lowpass", 6000) * 1.6, 1.8)


def swell(seconds: float) -> np.ndarray:
    """jfdsp's reverse swell, with a 12 ms fade at its peak so it never cuts off hard on the downbeat."""
    return J.fade(J.reverse_swell(seconds), 0.0, 0.012)


class Lane:
    """A stretch of bars rendered on its own (to be filtered or echoed as a whole), then placed."""

    def __init__(self, T: J.Track, first: int, last: int, tail: float = 2.0):
        self.at = T.t(first)
        self.x = np.zeros((int(((last - first + 1) * T.bar + tail) * J.SR), 2), np.float32)

    def put(self, at: float, y: np.ndarray, gain: float = 1.0, pan: float = 0.0):
        y = J.stereo(np.asarray(y, np.float32))
        i = int(round((at - self.at) * J.SR))
        if i < 0:
            y, i = y[-i:], 0
        k = min(len(y), len(self.x) - i)
        if k > 0:
            self.x[i : i + k] += y[:k] * J.pan_gain(pan) * gain


# ── the track ────────────────────────────────────────────────────────────────


def render() -> np.ndarray:
    _check()
    T = J.Track(bpm=BPM, bars=BARS, seed=SEED)
    s16 = T.sixteenth

    # ── 808: gather every event, then render one note per hit ──
    events: list[tuple[float, str, int | None, int]] = []
    for bar in range(1, BARS + 1):
        for step, kind, m in bass_for(bar):
            events.append((T.t(bar) + step * s16, kind, m, bar))
    notes: list[dict] = []
    for at, kind, m, bar in events:
        if kind == "stop":
            if notes and notes[-1]["end"] is None:
                notes[-1]["end"] = at
            continue
        if kind == "hit" or not notes or notes[-1]["end"] is not None:
            if notes and notes[-1]["end"] is None:
                notes[-1]["end"] = at
            notes.append({"at": at, "pts": [(0.0, m)], "end": None, "bar": bar, "kick": kind == "hit"})
        else:
            notes[-1]["pts"].append((at - notes[-1]["at"], m))
    if notes[-1]["end"] is None:
        notes[-1]["end"] = T.t(BARS + 1) - 0.01
    for nt in notes:
        sec = section(nt["bar"])
        long_ = sec in ("intro", "break", "outro")
        dur = nt["end"] - nt["at"] - 0.004
        hard = sec in ("B", "B2")
        y = drill808(
            nt["pts"],
            dur,
            glide=0.15 if long_ else 0.12,
            decay=3.2 if long_ else 2.4,
            drive=2.8 if hard else 2.2,
            grit=0.45 if hard else 0.35,
        )
        T.place("bass", nt["at"], y, 0.85 if sec == "intro" else 1.0)
        if nt["kick"] and sec in DRUMS:
            T.place("kick", nt["at"], KICK, 1.0)
            T.place("kick", nt["at"], KICK_BODY, 0.35)

    # ── lanes for the filtered intro and outro (piano and cellos each), the echoed break ──
    intro_lane = Lane(T, 1, 4, tail=0.8)
    outro_lane = Lane(T, 45, 48, tail=1.0)
    break_lane = Lane(T, 21, 28, tail=3.0)
    intro_spic = Lane(T, 1, 4, tail=0.8)
    outro_spic = Lane(T, 45, 48, tail=1.0)

    for bar in range(1, BARS + 1):
        sec = section(bar)
        c = ci(bar)
        t0 = T.t(bar)
        odd = bar % 2 == 1
        phrase_end = sec in DRUMS and (bar - 4) % 8 == 0  # bars 12, 20, 36, 44

        # ── piano and cellos ──
        lane = intro_lane if sec == "intro" else outro_lane if sec == "outro" else break_lane if sec == "break" else None
        sp_lane = intro_spic if sec == "intro" else outro_spic if sec == "outro" else None
        mel = melody_for(bar)
        pcs = CHORDS[c][2]
        for j, (step, m, ln) in enumerate(mel):
            at = max(0.0, t0 + step * s16 + T.human(0.003))
            lean = is_lean(mel, j, pcs)
            secs = round(ln * s16 - (LEAN_CUT if lean else 0.0), 4)
            rel = LEAN_REL if lean else PIANO_REL
            acc = (1.0 if step in (0, 8) else 0.82) * (1.2 if sec in ("A2", "B2") else 1.0)
            p = piano(m, secs, rel)
            if lane is not None:
                lane.put(at, p, acc, -0.12)
                if sec == "break":
                    lane.put(at, piano(m + 12, secs, rel), 0.35 * acc, 0.2)
            else:
                T.place("piano", at, p, acc, -0.12)
                if sec in ("B", "B2"):
                    T.place("piano", at, piano(m + 12, secs, rel), 0.42 * acc, 0.15)
            # the cellos' spiccato, an octave (and in drop 2 two octaves) under the piano;
            # the break's cellos play hook A's rhythm instead (below)
            if (sec == "intro" and bar < 3) or sec == "break":
                continue
            sp_secs = round(min(ln * s16, 0.32) - (LEAN_CUT if lean else 0.0), 4)
            sp_rel = LEAN_REL if lean else 0.08
            vel = 2 if step in (0, 8) or sec in ("A", "B", "B2") else 1
            g = {"intro": 0.6, "break": 0.55, "outro": 0.75}.get(sec, 1.0) * (1.0 if step in (0, 8) else 0.85)
            if bar >= 47:  # the outro's cellos thin out into the loop: 0.75 → 0.4 across bars 47-48
                g *= 1.0 - (0.35 / 0.75) * ((bar - 47) * 16 + step) / 32
            for k, (n, rg) in enumerate(cello_doubles(bar, m)):
                y = spic(n, sp_secs, vel if k == 0 else 2, j + bar + k, sp_rel)
                pan = 0.25 if k == 0 else -0.3
                if sp_lane is not None:
                    sp_lane.put(at, y, rg * g, pan)
                else:
                    T.place("spic", at, y, rg * g, pan)
        if sec == "break" and bar >= 25:
            # the cellos come back under the slow piano with hook A's rhythm, building
            for j, (step, m, ln) in enumerate(HOOK_A[c]):
                lean = is_lean(HOOK_A[c], j, pcs)
                at = t0 + step * s16
                g = (0.35 + 0.12 * (bar - 25)) * (1.0 if step == 0 else 0.8)
                for n, _ in cello_doubles(bar, m)[:1]:
                    secs = round(min(ln * s16, 0.3) - (LEAN_CUT if lean else 0.0), 4)
                    T.place("spic", at, spic(n, secs, 1, j + bar, LEAN_REL if lean else 0.08), g, 0.25)

        # ── pad ──
        cutoff = {"intro": 750, "outro": 750, "break": 900, "A": 1150, "A2": 1300}.get(sec, 1600)
        T.place("pad", t0, J.pad(PAD[c], T.bar, cutoff=cutoff, a=0.06, r=0.3, warmth=0.55), 1.0)

        # ── violins: the break and drop 2 ──
        if sec in ("break", "B", "B2"):
            v = VIOLIN[c] if sec == "break" else VIOLIN_B[c]
            g = 1.0 if sec == "break" else 0.7
            T.place("violins", t0, violin(v, round(T.bar - 0.02, 4)), g, 0.3)
            T.place("violins", t0, violin(v - 12, round(T.bar - 0.02, 4)), 0.6 * g, -0.3)

        # ── drums ──
        hat_cells = None
        if bar in HATS_BAR:
            hat_cells = HATS_BAR[bar]
        elif sec in DRUMS:
            hat_cells = list(HATS[sec if sec in HATS else "B"][0 if odd else 1])
            if (bar - 1) % 4 == 3:
                hat_cells[3] = "R" if phrase_end else "T"
        elif sec == "outro" and bar <= 46:
            hat_cells = list(HATS["A"][0 if odd else 1])
        if hat_cells:
            for b, cell in enumerate(hat_cells):
                pts = HAT_CELL[cell]
                roll = cell in ("T", "R")
                for j, f in enumerate(pts):
                    at = t0 + (b + f) * T.beat + T.human(0.003)
                    if roll:
                        v = 0.35 + 0.45 * j / max(1, len(pts) - 1)
                        semis = (j * 0.5) if cell == "R" else 0.0
                    else:
                        v = (0.85 if b != 2 else 0.7) if j == 0 else 0.5
                        semis = 0.0
                    dec = 0.03 if v > 0.6 else 0.022
                    pan = 0.22 if j % 2 == 0 else 0.1
                    v *= HAT_GAIN.get(bar, 1.0)
                    T.place("hats", at, hat_at(dec, semis), v * (0.9 + 0.2 * T.rand.uniform()), pan)

        if sec in DRUMS:
            T.place("snare", t0 + SNARE_STEP * s16, SNARE, 1.0)
            T.place("clap", t0 + SNARE_STEP * s16 + 0.003, CLAP, 0.9 if sec in ("B", "B2") else 0.7)
            if not odd and not phrase_end:
                for step, gain in GHOST.get(sec, []):
                    T.place("snare", t0 + step * s16, SNARE, gain)
            if phrase_end:
                for j, s in enumerate((12, 13, 14, 15)):
                    T.place("snare", t0 + s * s16, snare_up(j * 0.6), 0.3 + 0.15 * j)
        elif sec == "break":
            T.place("clap", t0 + SNARE_STEP * s16, CLAP, 0.55)
            if bar >= 27:
                T.place("snare", t0 + SNARE_STEP * s16, SNARE, 0.7)
            if bar == 28:
                for j in range(12):  # a 16th snare roll climbing into the cut
                    T.place("snare", t0 + j * s16, snare_up(j * 0.4), 0.25 + 0.05 * j)
        elif sec == "outro" and bar <= 46:
            T.place("snare", t0 + SNARE_STEP * s16, SNARE, 0.6)
            T.place("clap", t0 + SNARE_STEP * s16 + 0.003, CLAP, 0.45)

        # rim through everything, quiet across the loop's seam (bars 47-48 into 1-2)
        rim_g = 0.75 if sec in DRUMS else 0.3 if bar <= 2 else 0.42 if bar >= 47 else 0.55
        for step in RIM[0 if odd else 1]:
            if bar in (4, 28) and step >= 12:
                continue
            T.place("rim", t0 + step * s16 + T.human(0.002), RIM_X, rim_g, -0.35)
        if sec in ("B", "B2"):
            for s in CLAVES[0 if odd else 1]:
                T.place("perc", t0 + s * s16, CLAVES_X, 0.8, 0.4)

    # ── process the lanes ──
    T.place("piano", intro_lane.at, J.sweep_lowpass(intro_lane.x, 650, 8000, q=1.0, curve=1.6), 1.0)
    T.place("piano", outro_lane.at, J.sweep_lowpass(outro_lane.x, 7000, 650, q=1.0, curve=0.8), 1.0)
    T.place("spic", intro_spic.at, J.sweep_lowpass(intro_spic.x, 650, 8000, q=1.0, curve=1.6), 1.0)
    T.place("spic", outro_spic.at, J.sweep_lowpass(outro_spic.x, 7000, 650, q=1.0, curve=0.8), 1.0)
    bx = break_lane.x
    T.place("piano", break_lane.at, bx + J.delay(bx, 3 * s16, feedback=0.38, mix=0.4, tone=3500), 1.0)

    # ── transitions ──
    T.place("fx", T.t(3), J.riser(2 * T.bar - T.beat), 0.55)
    T.place("fx", T.t(4, 2), swell(2 * T.beat), 0.5)
    T.place("impact", T.t(5), impact(True), 1.0)
    T.place("fx", T.t(12, 3), swell(T.beat), 0.35)
    T.place("fx", T.t(20, 2), J.downlifter(2 * T.beat + T.bar), 0.4)
    T.place("impact", T.t(21), impact(False), 0.7)
    T.place("fx", T.t(25), J.riser(4 * T.bar - T.beat), 0.7)
    T.place("fx", T.t(28, 2), swell(2 * T.beat), 0.55)
    T.place("impact", T.t(29), impact(True), 1.0)
    T.place("fx", T.t(36, 3), swell(T.beat), 0.35)
    T.place("fx", T.t(44, 2), J.downlifter(2 * T.beat + T.bar), 0.4)
    T.place("impact", T.t(45), impact(False), 0.6)
    T.place("fx", T.t(48, 1), swell(3 * T.beat), 0.25)  # round the loop into bar 1, kept low: bar 1 is the quiet walk-out

    # the upright piano is a dark recording (its 2-6 kHz sits ~45 dB under its body): a gentle
    # shelf (no saturation, so no new pitches) lifts what's there, so the lead keeps the hook's
    # articulation over its cello double
    pb = T.buses["piano"]
    T.buses["piano"] = pb + 2.5 * J.butter(pb, "highpass", 2000)

    return T.mixdown(
        {
            "kick": -17.5,
            "bass": -15.0,
            "snare": -21.0,
            "clap": -24.5,
            "hats": -27.5,
            "rim": -30.5,
            "perc": -34.5,
            "piano": -20.5,
            "spic": -24.0,
            "pad": -28.0,
            "violins": -30.0,
            "fx": -30.0,
            "impact": -27.0,
        },
        hall={"piano": 0.3, "spic": 0.15, "pad": 0.3, "violins": 0.45, "clap": 0.12, "rim": 0.1, "fx": 0.25, "impact": 0.2},
        plate={"snare": 0.22, "clap": 0.3},
        duck={"bass": 3.5, "pad": 3.0, "piano": 1.0, "spic": 1.0, "violins": 2.0, "fx": 2.0},
        hp={"kick": 38, "bass": 26, "piano": 120, "spic": 85, "pad": 120, "violins": 250, "hats": 6000, "rim": 300, "perc": 500, "snare": 150, "clap": 250, "fx": 180},
        lp={"piano": 9000, "spic": 2200, "violins": 7500},
        glue=("kick", "bass", "snare", "clap"),
        master_rms=-14.0,
        ceiling=-1.2,
        hall_rt=2.3,
        master_lp=15500,
    )
