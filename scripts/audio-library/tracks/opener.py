"""Opener: epic cinematic orchestra in D minor at 92 BPM, lifting to F major and then D major, 32 bars, about 83 s.

An original piece written for JF Effect. Nothing in it is licensed from anyone:
the orchestra is CC0 recordings (VSCO-2-CE: cello section spiccato and
sustain, violin section, F horn, tenor trombone, tuba, timpani, concert bass
drum) played from the note tables below, and the low synth pulse, sub, taiko
toms, snare, shaker, cymbals, risers, swells and impacts are synthesized in
jfdsp or in this file.

Harmony, two bars a chord, every pitched note derived from the chord table
(`_check_harmony` and `ok()` refuse to render a note that leaves its chord; the
one exception is a melody's marked passing tone, which `_check_melody` clears
only when it is in the scale, at most a beat long, moves by step the same way
to a chord tone, and sits no semitone or minor ninth from any held voice):
  tension  Dm  Bb  Dm  A     i VI i V over a D pedal feel
  theme    Dm  Bb  Gm  A     i VI iv V, the A major's C# pulling home
  lift     F   C   Bb  C     the relative major (I V IV V in F), out of the A
                             major by a chromatic mediant
  triumph  D   Bb  C   D     D major with the borrowed bVI and bVII, the
                             C-to-D step the classic film "arrival"

The hook is the horn theme: a rising D-F-A triad, held, answered a step lower
and climbing again, its seventh bar walking A-B-C# by step (a passing B) up to
E before it turns home (bars 1-8 of the theme). First in D minor in the horns'
dark middle octave doubled by trombones in unison; then in the last eight bars
turned major (F# for F): two horns (two recorded layers, so the hook keeps one
horn colour, never a horn stretched up a fifth) and a trombone in unison,
cellos below and violins in two octaves above, its second bar ending on A (a
horn-call turn up to D and back, no F# sliding into the F) and its sixth bar
running G-A-B-C by step into the peak D. Wherever it sings, the low brass is
only the tuba and one trombone on the roots (and the triumph's braams), so
nothing else holds its pitches.

Form:
   1-8   tension: cello spiccato 8ths on the chord (16ths from bar 5), the low
         synth pulse opening its filter, cellos holding the chord and violins
         high and quiet on its top two notes, timpani on each chord; from bar 5
         a low brass swell and a taiko heartbeat; a riser, timpani roll and tom
         fill into
   9-16  theme: impact, the horn theme in D minor with trombones, tuba and a
         trombone on the roots, a taiko march with a half-time snare; the
         spiccato and strings a step back; the violins step out for
         the theme's first half and come back high at bar 13; a tom fill into
  17-24  lift: F major; the drums thin to air and the violins sing alone (their
         own bus, the violin pad out of the way) over soft horn chords: C-F up
         to A, back to G, then F-Bb up to a high D and C, and a G-C-E run into
         the stop; the march and a high hybrid arp come in at bar 21, then
         timpani and snare rolls and a two-bar riser climb to the stop
  25-32  triumph: the biggest impact, the theme in D major with the whole
         orchestra, brass braams on every chord (the brass a little scooped at
         650 Hz so the theme and violins carry), the sub dropping to a low D
         under each D chord, a driving full-time groove and a crash on every
         chord; bar 32 lands one last, lighter hit and rings out (strings and
         brass hold the D major to the bar line in a diminuendo, the ostinato,
         pulse and the theme's last notes fade, no fill) and a reverse swell
         leads back to bar 1, whose impact restarts the tension (the mixdown
         wraps the tail onto the start, so the loop has no seam)

Voicing note: a low D's own 5th harmonic is an F#, a major third, so every
chord's third is doubled two octaves above the cellos' root (and, where the
theme isn't singing, given to a trombone in the low brass), keeping the minor
chords minor.
"""
from __future__ import annotations

import functools
import math

import numpy as np
from scipy import signal

import jfdsp as d

BPM = 92
BARS = 32
SEED = 9208

META = {
    "slug": "opener",
    "title": "Opener",
    "artist": "JF Effect",
    "genres": ["cinematic"],
    "moods": ["epic", "uplifting", "emotional"],
    "intensity": 4,
    "bpm": BPM,
    "key": "D minor",
    "categories": ["competition", "pr_attempt", "cinematic_edit", "transformation"],
    "description": (
        "Cinematic orchestra that starts tense in D minor and builds to a triumphant D major finish: "
        "horns, strings, timpani and big impacts. Made for meet day, a PR attempt or a before and after."
    ),
    # the triumph (bar 25)
    "preview_start": round(24 * 4 * 60 / BPM, 2),
    "loop": True,
}

# ── harmony as data ─────────────────────────────────────────────────────────

CHORD_PCS = {
    "Dm": (2, 5, 9),  # D F A
    "Bb": (10, 2, 5),  # Bb D F
    "Gm": (7, 10, 2),  # G Bb D
    "A": (9, 1, 4),  # A C# E
    "F": (5, 9, 0),  # F A C
    "C": (0, 4, 7),  # C E G
    "D": (2, 6, 9),  # D F# A
}

D_MINOR = {2, 4, 5, 7, 9, 10, 0}
SCALES = {
    "tension": D_MINOR | {1},  # plus the harmonic minor's C# (only in the A major chord)
    "theme": D_MINOR | {1, 11},  # and the melodic minor's B, only on the way up to the C# (RISING_ONLY)
    "lift": {5, 7, 9, 10, 0, 2, 4},  # F major
    "triumph": {2, 4, 6, 7, 9, 10, 0, 5, 11},  # D major with the borrowed Bb and C (bVI, bVII); over the C, D mixolydian's B
}
# scale tones a passing tone may use only while climbing (the melodic minor's raised sixth)
RISING_ONLY = {"theme": {11}}
SECTIONS = [("tension", 1, 8), ("theme", 9, 16), ("lift", 17, 24), ("triumph", 25, 32)]
PROG = {
    "tension": ["Dm", "Bb", "Dm", "A"],
    "theme": ["Dm", "Bb", "Gm", "A"],
    "lift": ["F", "C", "Bb", "C"],
    "triumph": ["D", "Bb", "C", "D"],
}


def section(bar: int) -> str:
    for name, a, b in SECTIONS:
        if a <= bar <= b:
            return name
    raise ValueError(bar)


def first_bar(sec: str) -> int:
    return next(a for name, a, _ in SECTIONS if name == sec)


def chord_at(bar: int) -> str:
    sec = section(bar)
    return PROG[sec][(bar - first_bar(sec)) // 2]


def tones_in(pcs, lo: int, hi: int) -> list[int]:
    return [m for m in range(lo, hi + 1) if m % 12 in pcs]


def lowest(pc: int, lo: int) -> int:
    m = lo
    while m % 12 != pc:
        m += 1
    return m


def build_voicings() -> dict:
    out = {}
    for name, pcs in CHORD_PCS.items():
        root, third_pc, fifth_pc = pcs
        third = (third_pc - root) % 12
        low = lowest(root, 36)  # C2..B2: cellos, spiccato, the synth pulse
        out[name] = {
            "pcs": set(pcs),
            "third": third,
            "bass": lowest(root, 31),  # G1..F#2: tuba and sub
            "low": low,
            # open voicing: root, fifth, the third an octave up and again two octaves up, where it's
            # heard over the low root's own 5th harmonic (a major third that would blur a minor chord)
            "cello": [low, low + 7, low + 12 + third, low + 24 + third],
            "tbn3": lowest(third_pc, 50),  # the low brass's third, D3..C#4
            "vln": tones_in(pcs, 69, 81)[-2:],  # violins: the top two chord tones A4..A5
            "horn": tones_in(pcs, 53, 62)[:2],  # the horns' soft chord in the lift
            "arp": tones_in(pcs, 72, 91)[:5],  # the hybrid arp's ladder, C5..G6
        }
    return out


V = build_voicings()


def timp_tunings() -> dict:
    """The timpani's low drum rings near 89.6 Hz: for each chord its root and fifth within a fifth of that."""
    out = {}
    for name, pcs in CHORD_PCS.items():
        picks = []
        for pc in (pcs[0], pcs[2]):
            cands = [m for m in range(36, 56) if m % 12 == pc]
            best = min(cands, key=lambda m: abs(12 * math.log2(d.mtof(m) / 89.6)))
            picks.append(round(12 * math.log2(d.mtof(best) / 89.6), 3))
        out[name] = picks  # (root, fifth) in semitones from the drum's own pitch
    return out


TIMP = timp_tunings()

# The horn theme over one 8-bar phrase, written in the horns' upper octave (the D minor statement plays it
# an octave down, the D major one in both octaves): (bar in phrase 1-8, beat, midi, beats)
THEME_MINOR = [
    (1, 0, 62, 2), (1, 2, 65, 1), (1, 3, 69, 1),  # Dm: D F A
    (2, 0, 69, 3), (2, 3, 65, 1),
    (3, 0, 65, 2), (3, 2, 62, 1), (3, 3, 65, 1),  # Bb: F D F
    (4, 0, 70, 2), (4, 2, 74, 2),  # Bb D
    (5, 0, 74, 2), (5, 2, 70, 1), (5, 3, 67, 1),  # Gm: D Bb G
    (6, 0, 70, 2), (6, 2, 67, 2),
    (7, 0, 69, 2), (7, 2, 71, 1, "pass"), (7, 3, 73, 1),  # A: A, then B passing up to C#
    (8, 0, 76, 2), (8, 2, 73, 1), (8, 3, 69, 1),  # E C# A (the A is common to the F major that follows)
]
THEME_MAJOR = [
    (1, 0, 62, 2), (1, 2, 66, 1), (1, 3, 69, 1),  # D: D F# A, the minor theme turned major
    (2, 0, 69, 2), (2, 2, 74, 1), (2, 3, 69, 1),  # A, a horn-call turn up to D and back to A (no F# into the F)
    (3, 0, 65, 2), (3, 2, 62, 1), (3, 3, 65, 1),  # Bb: F D F
    (4, 0, 70, 2), (4, 2, 74, 2),
    (5, 0, 72, 2), (5, 2, 67, 1), (5, 3, 64, 1),  # C: C G E
    (6, 0, 67, 1), (6, 1, 69, 1, "pass"), (6, 2, 71, 1, "pass"), (6, 3, 72, 1),  # G A B C, running up by step to the D
    (7, 0, 74, 4),  # D: the peak
    (8, 0, 74, 3), (8, 3, 69, 1),  # D, then A (common to D minor) back into bar 1
]
# the violins' line in the lift: (bar in section 1-8, beat, midi, beats), climbing to its top at the stop
LIFT_LINE = [
    (1, 0, 72, 2), (1, 2, 77, 2),  # F: C F
    (2, 0, 81, 4),  # A
    (3, 0, 79, 4),  # C: G
    (4, 0, 76, 2), (4, 2, 79, 2),  # E G
    (5, 0, 77, 2), (5, 2, 82, 2),  # Bb: F Bb
    (6, 0, 86, 4),  # D, the line's high point so far
    (7, 0, 84, 4),  # C: C
    (8, 0, 79, 1), (8, 1, 84, 1), (8, 2, 88, 1.5),  # G C E, up into the stop
]
# where each line is played (the octaves it's doubled in, relative to the table)
LINES = {"theme": (THEME_MINOR, (-12,)), "triumph": (THEME_MAJOR, (-12, 0, 12)), "lift": (LIFT_LINE, (0, -12))}


def notes(line):
    """(bar in phrase, beat, midi, beats, passing?) for each note of a melody table."""
    for n in line:
        yield n[0], n[1], n[2], n[3], len(n) > 4

# ── rhythm as data (16 steps a bar) ─────────────────────────────────────────

# spiccato tokens: R root, 5 fifth, 8 octave, 3 the third above the octave
OSTINATO_8 = [(0, "R", 1.0), (2, "R", 0.7), (4, "8", 0.8), (6, "R", 0.9), (8, "R", 1.0), (10, "5", 0.7), (12, "3", 0.85), (14, "R", 0.75)]
OSTINATO_16 = [
    (0, "R", 1.0), (1, "R", 0.55), (2, "8", 0.7), (3, "R", 0.95), (4, "R", 0.55), (5, "5", 0.7),
    (6, "R", 0.95), (7, "8", 0.6), (8, "R", 1.0), (9, "R", 0.55), (10, "8", 0.7), (11, "R", 0.95),
    (12, "5", 0.7), (13, "R", 0.6), (14, "3", 0.9), (15, "5", 0.65),
]
# the low pulse: 8ths, (step, token)
PULSE_8 = [(0, "R"), (2, "R"), (4, "R"), (6, "8"), (8, "R"), (10, "R"), (12, "5"), (14, "8")]
PULSE_16 = [(s, "8" if s % 4 == 2 else "R") for s in range(16)]

GROOVES = {
    # a heartbeat under the tension
    "heart": {"tom_lo": [(0, 1.0), (3, 0.6), (8, 0.85), (11, 0.55)]},
    # the theme's taiko march, a half-time snare on 3
    "march": {
        "boom": [(0, 1.0), (10, 0.65)],
        "tom_lo": [(0, 1.0), (3, 0.55), (6, 0.8), (10, 0.9), (13, 0.5)],
        "tom_hi": [(14, 0.5)],
        "snare": [(8, 1.0)],
    },
    # the lift's open air
    "air": {"boom": [(0, 0.75)], "tom_lo": [(0, 0.7), (6, 0.4), (10, 0.55)]},
    # building: 8th toms
    "build": {"boom": [(0, 0.9)], "tom_lo": [(s, 0.55 + 0.3 * (s % 4 == 0)) for s in range(0, 16, 2)], "snare": [(8, 0.8)]},
    # the triumph: full-time backbeat, busy toms
    "drive": {
        "boom": [(0, 1.0), (6, 0.6), (10, 0.8)],
        "tom_lo": [(0, 1.0), (3, 0.6), (6, 0.85), (8, 0.7), (10, 0.9), (11, 0.5), (14, 0.75)],
        "tom_hi": [(2, 0.4), (7, 0.45), (13, 0.5), (15, 0.55)],
        "snare": [(4, 1.0), (12, 1.0)],
        "shaker": [(s, 0.9 if s % 4 == 0 else 0.55 if s % 2 == 0 else 0.4) for s in range(16)],
    },
}
GROOVE_PLAN = {
    **{b: "heart" for b in (5, 6, 7, 8)},
    **{b: "march" for b in range(9, 17)},
    **{b: "air" for b in (17, 18, 19, 20)},
    **{b: "march" for b in (21, 22)},
    23: "build",
    **{b: "drive" for b in range(25, 32)},
}
# the arp: an index into the chord's ladder for each 16th (up, back, up higher)
ARP_STEPS = [0, 2, 1, 3, 2, 1, 0, 2, 1, 3, 2, 4, 3, 2, 1, 2]
# fills: (bar, from step); toms alternating high and low in 16ths, getting louder
FILLS = {8: 8, 12: 12, 16: 8, 20: 12, 28: 12}  # none in bar 32: it rings out into the loop's start
IMPACT_BARS = (1, 9, 17, 25, 32)


# ── checks ──────────────────────────────────────────────────────────────────


# passing tones `_check_melody` has cleared: (bar, beat, pitch class)
PASSING: set[tuple[int, float, int]] = set()


def ok(bar: int, midi: int, passing_at: float | None = None) -> int:
    """Refuse any pitched note that isn't a tone of the bar's chord. A melody's passing tone is let
    through only at the bar and beat (`passing_at`) that `_check_melody` has already cleared."""
    ch = chord_at(bar)
    if passing_at is not None:
        assert (bar, passing_at, midi % 12) in PASSING, (bar, passing_at, ch, midi)
        return midi
    assert midi % 12 in CHORD_PCS[ch], (bar, ch, midi)
    return midi


def held_voices(name: str, sec: str) -> list[int]:
    """Every note sounding under a chord in a section, as render() voices it: cellos, tuba and sub (an
    octave down under the triumph's D), the ostinato and pulse, the root trombone, the violins' pad
    (out of the lift), the trombones' fifth and third (tension and lift), the lift's horn chords and the
    triumph's braams."""
    v = V[name]
    out = v["cello"] + [v["bass"], v["bass"] - 12, v["bass"] + 12, v["low"], v["low"] + 7, v["low"] + 12]
    if sec != "lift":
        out += v["vln"]
    if sec in ("tension", "lift"):
        out += [v["bass"] + 19, v["tbn3"]]
    if sec == "lift":
        out += v["horn"]
    if sec == "triumph":
        out += [v["low"] + 19]
    return out


def _check_melody(sec: str):
    """Chord tones everywhere, except a marked passing tone: in the section's scale, a beat long at most,
    moving by step (one or two semitones), the same way, to a chord tone (two passing tones in a row at
    most), and in every octave the line is doubled never a semitone or a minor ninth from a held voice."""
    line, shifts = LINES[sec]
    b0 = first_bar(sec)
    seq = sorted(((b0 + pb - 1, beat, m, beats, p) for pb, beat, m, beats, p in notes(line)), key=lambda n: (n[0], n[1]))
    for i, (bar, beat, m, beats, p) in enumerate(seq):
        assert beat + beats <= 4, (sec, bar)
        if i + 1 < len(seq):
            nb, nbeat = seq[i + 1][0], seq[i + 1][1]
            assert (nb - bar) * 4 + nbeat - beat >= beats - 1e-9, (sec, bar, "overlap")
        if not p:
            ok(bar, m)
            continue
        assert beats <= 1 and m % 12 in SCALES[sec] and m % 12 not in CHORD_PCS[chord_at(bar)], (sec, bar, m)
        j, rising = i, None
        while True:
            assert j + 1 < len(seq), (sec, bar, m, "unresolved")
            a, b = seq[j], seq[j + 1]
            step = b[2] - a[2]
            assert 1 <= abs(step) <= 2 and (rising is None or (step > 0) == rising), (sec, bar, m, "not a step")
            assert (b[0] - a[0]) * 4 + b[1] - a[1] <= a[3] + 1e-9, (sec, bar, m, "a gap before the resolution")
            rising = step > 0
            assert rising or a[2] % 12 not in RISING_ONLY.get(sec, set()), (sec, bar, m, "the melodic minor's B falls")
            if not b[4]:
                ok(b[0], b[2])
                break
            j += 1
            assert j - i < 2, (sec, bar, m, "more than two passing tones")
        for sh in shifts:
            for h in held_voices(chord_at(bar), sec):
                assert abs(m + sh - h) not in (1, 13), (sec, bar, m + sh, h, "rubs a held voice")
        PASSING.add((bar, beat, m % 12))


def passing_pc(bar: int, beat: float) -> int | None:
    """The pitch class of a passing tone sounding at this bar and beat (so the arp can step around it)."""
    for b, at, pc in PASSING:
        if b == bar and at <= beat < at + 1:
            return pc
    return None


def _check_harmony():
    for sec, chords in PROG.items():
        for ch in chords:
            assert set(CHORD_PCS[ch]) <= SCALES[sec], (sec, ch)
    for name, v in V.items():
        held = v["cello"] + v["vln"] + v["horn"] + [v["bass"], v["low"], v["tbn3"]]
        for m in held:
            assert m % 12 in v["pcs"], (name, m)
        for a in held:
            for b in held:
                assert (a - b) % 12 not in (1, 11), (name, a, b)
        assert len(v["arp"]) == 5 and max(ARP_STEPS) < 5, name
        for tok in ("R", "5", "8", "3"):
            assert spic_note(name, tok) % 12 in v["pcs"], (name, tok)
    PASSING.clear()
    for sec in LINES:
        _check_melody(sec)
    for name, (r, f) in TIMP.items():
        assert abs(r) <= 6.6 and abs(f) <= 6.6, name


def spic_note(name: str, tok: str) -> int:
    v = V[name]
    return {"R": v["low"], "5": v["low"] + 7, "8": v["low"] + 12, "3": v["low"] + 12 + v["third"]}[tok]


# ── instruments ─────────────────────────────────────────────────────────────


@functools.lru_cache(maxsize=None)
def _read(path: str, semis: float, start: float, seconds: float) -> np.ndarray:
    """`seconds` of the sample from `start` (both in output seconds), `semis` higher, 48 kHz."""
    src = d.load(path)
    step = 2 ** (semis / 12) * 44100 / d.SR
    i0 = int(start * d.SR * step)
    want = int(seconds * d.SR)
    take = min(len(src) - i0, int(math.ceil(want * step)) + 64)
    seg = src[i0 : i0 + take].copy()
    t = min(256, max(1, len(seg) // 4))
    seg[-t:] *= np.linspace(1, 0, t)[:, None]
    if i0:
        seg[:t] *= np.linspace(0, 1, t)[:, None]
    out = signal.resample(seg, max(1, int(len(seg) / step)), axis=0).astype(np.float32)
    if len(out) < want:
        out = np.concatenate([out, np.zeros((want - len(out), 2), np.float32)])
    return out[:want]


@functools.lru_cache(maxsize=None)
def _sustain_seconds(path: str) -> float:
    """How long the recorded note holds (source seconds): until it falls 4 dB under its sustain level."""
    x = d.load(path).mean(axis=1).astype(np.float64)
    w = int(0.05 * 44100)
    k = len(x) // w
    env = np.sqrt((x[: k * w].reshape(k, w) ** 2).mean(axis=1) + 1e-20)
    level = np.percentile(env[2:], 80) if k > 4 else env.max()
    above = np.nonzero(env >= level * 10 ** (-4 / 20))[0]
    end = (above[-1] + 1) * w / 44100 if len(above) else len(x) / 44100
    return min(end, 0.85 * len(x) / 44100)


@functools.lru_cache(maxsize=None)
def _note_level(path: str, semis: float) -> float:
    """The note's RMS over its first second after the attack (to level-match velocity layers)."""
    x = _read(path, semis, 0.0, 1.2)
    seg = x[int(0.08 * d.SR) :].astype(np.float64)
    return math.sqrt(float((seg**2).mean()) + 1e-12)


def held(samples, midi: int, vel: int, dur: float, release: float, attack: float = 0.004, rr=None, norm: bool = True, cents: float = 0.0, start: float = 0.0) -> np.ndarray:
    """A sampled note `dur` long plus its release, level-matched (gains, not sample layers, set the
    dynamics; the velocity layer only picks the timbre). Samples that don't hold long enough are
    extended by crossfading in their own sustain from a third of the way in (no hole, no second attack).
    `start` skips into the recording (output seconds): a sustained violin takes ~0.3 s to bloom, so a
    quick note starts past its slow bow-in, the way a sampler's start offset plays a short note."""
    s = d.pick(samples, midi, vel, rr)
    semis = midi - s.midi + cents / 100
    total = round(dur + release, 3)
    usable = round(_sustain_seconds(s.path) / 2 ** (semis / 12) - start, 3)
    scale = 0.1 / _note_level(s.path, semis) if norm else 1.0
    if total <= usable or usable < 1.4:
        x = _read(s.path, semis, start, total) * scale
    else:
        n = int(total * d.SR)
        x = np.zeros((n, 2), np.float32)
        xf = 0.5
        nx = int(xf * d.SR)
        down = np.cos(np.linspace(0, math.pi / 2, nx))[:, None]
        up = np.sin(np.linspace(0, math.pi / 2, nx))[:, None]
        first = _read(s.path, semis, start, usable).copy()
        first[-nx:] *= down
        x[: len(first)] += first[: n]
        pos = usable - xf
        loop_from = round(start + usable * 0.35, 3)
        span = round(start + usable - loop_from, 3)
        while pos < total - 0.01:
            seg = _read(s.path, semis, loop_from, span).copy()
            seg[:nx] *= up
            seg[-nx:] *= down
            i = int(pos * d.SR)
            k = min(len(seg), n - i)
            x[i : i + k] += seg[:k]
            pos += span - xf
        x *= scale
    return d.fade(x, attack, release)


@functools.lru_cache(maxsize=None)
def _spic_level(path: str, semis: float) -> float:
    x = _read(path, semis, 0.0, 0.2).astype(np.float64)
    return math.sqrt(float((x**2).mean()) + 1e-12)


def spic(midi: int, vel: int, rr: int) -> np.ndarray:
    """One spiccato stroke, level-matched across samples (the accent is the gain and the louder layer's bite)."""
    s = d.pick(d.INST.spic, midi, vel, rr)
    semis = midi - s.midi
    x = _read(s.path, semis, 0.0, 0.26) * (0.12 / _spic_level(s.path, semis))
    return d.fade(x, 0.002, 0.06)


@functools.lru_cache(maxsize=None)
def pulse_note(midi: int, dur: float, cutoff: float) -> np.ndarray:
    """The hybrid low pulse: two detuned saws and a sine an octave down, gated, low-passed, a little grit."""
    n = int((dur + 0.03) * d.SR)
    f = d.mtof(midi)
    y = d.saw(f * 0.997, n) * 0.45 + d.saw(f * 1.004, n) * 0.45 + d.sine(f / 2, n) * 0.8
    y = d.butter(y, "lowpass", cutoff, 2)
    t = np.arange(n) / d.SR
    env = np.minimum(1, t / 0.004) * (0.45 + 0.55 * np.exp(-t / 0.09))
    y = d.saturate(y * env, 1.8)
    return d.fade(y.astype(np.float32), 0.002, 0.03)


@functools.lru_cache(maxsize=None)
def arp(midi: int, dur: float) -> np.ndarray:
    """The arp's note: jfdsp's saw-and-square arp, softened so it glints over the strings instead of buzzing."""
    return d.butter(d.arp_note(midi, dur, cutoff=2600), "highpass", 400)


@functools.lru_cache(maxsize=None)
def taiko(midi: int) -> np.ndarray:
    """A low tom with a skin slap and a longer body: the ensemble drum under the orchestra."""
    body = d.tom(midi)
    n = len(body)
    t = np.arange(n) / d.SR
    slap = d.butter(d.Rand(midi).noise(n / d.SR), "bandpass", [180, 1400]) * np.exp(-t / 0.035) * 0.5
    low = np.sin(2 * np.pi * d.mtof(midi) * 0.5 * t) * np.exp(-t / 0.22) * 0.5 * np.minimum(1, t / 0.004)
    y = body + slap + low
    return d.fade(d.normalize(y.astype(np.float32), 0.9), 0.0005, 0.06)


@functools.lru_cache(maxsize=None)
def timpani(semis: float, rr: int) -> np.ndarray:
    x = d.INST.timpani(rr)[: int(4 * 44100)]
    return d.fade(d.resample_semis(x, semis), 0.001, 1.1)


@functools.lru_cache(maxsize=None)
def boom(big: bool) -> np.ndarray:
    # the concert bass drum's low mode (~35.5 Hz) up a semitone sits near D1
    x = d.INST.bass_drum(big)[: int(4 * 44100)]
    return d.fade(d.resample_semis(x, 1.0), 0.001, 1.3)


@functools.lru_cache(maxsize=None)
def big_snare() -> np.ndarray:
    """A cinematic snare: the fat snare with a clap layer for width."""
    s = d.snare("fat")
    c = d.clap(0.16)
    n = max(len(s), len(c))
    y = np.zeros(n, np.float32)
    y[: len(s)] += s
    y[: len(c)] += c * 0.55
    return d.normalize(y, 0.9)


def dim(x: np.ndarray, from_s: float, to_db: float) -> np.ndarray:
    """A diminuendo: full level until `from_s`, then falling to `to_db` by the note's end (the ring-out)."""
    n = len(x)
    i = int(from_s * d.SR)
    if i >= n:
        return x
    env = np.ones(n, np.float32)
    env[i:] = 10 ** (to_db * np.linspace(0, 1, n - i) ** 0.7 / 20)
    return (x * env[:, None]).astype(np.float32)


def peaking(x: np.ndarray, f0: float, gain_db: float, q: float) -> np.ndarray:
    """An RBJ peaking EQ (a bell cut or boost at f0)."""
    a_ = 10 ** (gain_db / 40)
    w0 = 2 * math.pi * f0 / d.SR
    alpha = math.sin(w0) / (2 * q)
    c = math.cos(w0)
    b = np.array([1 + alpha * a_, -2 * c, 1 - alpha * a_])
    a = np.array([1 + alpha / a_, -2 * c, 1 - alpha / a_])
    return signal.lfilter(b / a[0], a / a[0], x, axis=0).astype(np.float32)


# ── the piece ───────────────────────────────────────────────────────────────


def render() -> np.ndarray:
    _check_harmony()
    T = d.Track(bpm=BPM, bars=BARS, seed=SEED)
    six, beat, bar_s = T.sixteenth, T.beat, T.bar
    INST = d.INST
    RING_REL = 0.6
    RING_DUR = round(2 * bar_s - RING_REL - 0.02, 3)
    SUB_DROP = d.sub_drop(1.8)
    CRASH = d.crash(2.2)
    SHAKE = d.shaker(0.035)
    SN = big_snare()

    def impact(at: float, name: str, size: float):
        T.place("boom", at, boom(size > 0.7), 0.6 + 0.4 * size)
        T.place("timp", at, timpani(TIMP[name][0], 1), 0.5 + 0.5 * size, -0.1)
        T.place("sub", at, SUB_DROP, 0.4 + 0.5 * size)
        T.place("cym", at, CRASH, 0.25 + 0.4 * size, 0.2)

    def ring(x: np.ndarray, b0: int, to_db: float = -9.0) -> np.ndarray:
        """Bar 31's chord rings out: it holds through bar 32, fading toward the loop's quiet start."""
        return dim(x, T.t(BARS) - T.t(b0), to_db) if b0 == BARS - 1 else x

    chord_starts = list(range(1, BARS + 1, 2))

    # ── sustained strings: cellos on the chord, violins high from the theme's second half ──
    for b0 in chord_starts:
        sec = section(b0)
        name = chord_at(b0)
        v = V[name]
        dur = 2 * bar_s - 0.18
        rel = 0.45
        if b0 == 23:
            dur = bar_s + 3.5 * beat - 0.05  # the stop before the triumph
            rel = 0.12
        if b0 == 31:
            dur, rel = RING_DUR, RING_REL  # the ring-out: held to bar 32's bar line, gone before bar 1's D minor
        g = {"tension": 0.5, "theme": 0.46, "lift": 0.56, "triumph": 0.9}[sec]
        vel = 3 if sec in ("lift", "triumph") else 1
        for j, m in enumerate(v["cello"]):
            att = 0.6 if sec == "tension" else 0.25
            x = ring(held(INST.cello, ok(b0, m), vel, dur, rel, attack=att, rr=j), b0)
            T.place("strings", T.t(b0), x, g * (0.62, 0.5, 0.62, 0.55)[j], (-0.35, 0.05, 0.3, -0.1)[j])
        # the violins' pad sits out the lift, where their line sings on its own
        if (sec == "theme" and b0 >= 13) or sec in ("triumph", "tension"):
            vg = {"tension": 0.26 if b0 < 5 else 0.32, "theme": 0.34, "triumph": 0.45}[sec]
            for j, m in enumerate(v["vln"]):
                x = ring(held(INST.violin, ok(b0, m), 1 if sec != "triumph" else 2, dur, rel, attack=0.5), b0)
                T.place("strings", T.t(b0), x, vg, 0.4 if j else -0.4)

    # ── low brass: tuba on the root, re-struck each chord; a swell in the tension; horn chords in the lift ──
    for b0 in chord_starts:
        sec = section(b0)
        name = chord_at(b0)
        v = V[name]
        if sec == "tension" and b0 < 5:
            continue
        dur = 2 * bar_s - 0.2
        rel = 0.4
        if b0 == 23:
            dur, rel = bar_s + 3.5 * beat - 0.05, 0.12
        tdur = dur * 0.6
        if b0 == 31:
            dur, rel = RING_DUR, RING_REL
            tdur = dur  # the whole low brass holds the ring-out
        tv = 2 if sec == "tension" else 3
        att = 0.9 if sec == "tension" else 0.08
        k = 0.5 if sec == "lift" else 1.0  # the lift's trombones sit well under the violins' line
        T.place("brass", T.t(b0), ring(held(INST.tuba, ok(b0, v["bass"]), tv, dur, rel, attack=att), b0), {"tension": 0.65, "lift": 0.5}.get(sec, 0.75))
        T.place("brass", T.t(b0), ring(held(INST.tbn, ok(b0, v["bass"] + 12), 2, tdur, rel, attack=att), b0), 0.4 * k, -0.25)
        if sec in ("tension", "lift"):
            # wherever the horn theme sings, the low brass is only the tuba and this one trombone on the
            # roots (and the triumph's braams): the fifth and third would hold the theme's own pitches
            T.place("brass", T.t(b0), ring(held(INST.tbn, ok(b0, v["bass"] + 19), 2, tdur, rel, attack=att), b0), 0.24 * k, 0.25)
            T.place("brass", T.t(b0), ring(held(INST.tbn, ok(b0, v["tbn3"]), 2, tdur, rel, attack=att), b0), 0.36 * k, 0.05)
        if sec == "lift":
            for j, m in enumerate(v["horn"]):
                T.place("brass", T.t(b0), held(INST.horn, ok(b0, m), 2, dur, rel, attack=0.35), 0.22, (-0.2, 0.2)[j])
        if sec == "triumph":
            # the braam: trombones and horns on the root and fifth, fortissimo, every chord
            T.place("brass", T.t(b0), held(INST.tbn, ok(b0, v["low"] + 12), 3, bar_s * 0.9, 0.5, attack=0.03), 0.62, -0.3)
            T.place("brass", T.t(b0), held(INST.horn, ok(b0, v["low"] + 19), 3, bar_s * 0.9, 0.5, attack=0.03), 0.52, 0.3)

    # ── the theme: horns and trombones ──
    for sec in ("theme", "triumph"):
        b0 = first_bar(sec)
        for pb, bt, m, beats, p in notes(LINES[sec][0]):
            bar = b0 + pb - 1
            pa = bt if p else None
            at = T.t(bar, bt) - 0.02  # brass speaks a little late
            dur = beats * beat - 0.04
            rel = 0.32
            lo = ok(bar, m - 12, pa)  # the horns' dark middle octave, D3..E4
            if sec == "theme":
                T.place("theme", at, held(INST.horn, lo, 3, dur, rel, attack=0.02), 1.0, -0.15)
                T.place("theme", at, held(INST.tbn, lo, 2, dur, rel, attack=0.02), 0.66, 0.2)
            else:
                hi = ok(bar, m, pa)
                # bar 32, the ring-out: the last D fades (6 dB across its three beats), the A leading back
                # to bar 1 is lighter
                k = (0.75 if bt == 0 else 0.6) if bar == BARS else 1.0
                fall = -6.0 if bar == BARS and bt == 0 else 0.0

                def out(x: np.ndarray, fall: float = fall) -> np.ndarray:
                    return dim(x, 0.0, fall) if fall else x

                # a2 horns in the low octave (two recorded layers, the second a few cents sharp and a hair
                # late), so the hook keeps one horn colour; the octave above is the violins'
                T.place("theme", at, out(held(INST.horn, lo, 4, dur, rel, attack=0.02)), 1.0 * k, -0.2)
                T.place("theme", at + 0.011, out(held(INST.horn, lo, 2, dur, rel, attack=0.03, cents=4.0)), 0.8 * k, 0.12)
                T.place("theme", at, out(held(INST.tbn, lo, 3, dur, rel, attack=0.02)), 0.75 * k, 0.3)
                # strings double: violins an octave up and in unison, cellos an octave down
                vst = 0.16 if beats <= 1 else 0.05  # quarter notes start past the violins' slow bloom
                T.place("violins", at + 0.02, out(held(INST.violin, ok(bar, m + 12, pa), 2, dur, rel, attack=0.03, start=vst)), 0.9 * k, 0.3)
                T.place("violins", at + 0.02, out(held(INST.violin, hi, 2, dur, rel, attack=0.03, start=vst)), 0.85 * k, -0.3)
                T.place("strings", at + 0.02, out(held(INST.cello, lo, 3, dur, rel, attack=0.05)), 0.5 * k, -0.2)

    # ── the violins' line in the lift ──
    b0 = first_bar("lift")
    for pb, bt, m, beats, p in notes(LIFT_LINE):
        bar = b0 + pb - 1
        pa = bt if p else None
        dur = beats * beat - 0.05
        rel = 0.12 if bar == 24 else 0.3
        quick = beats <= 1.5
        att, st0 = (0.02, 0.2) if quick else (0.08, 0.06)  # the quick notes speak at once
        x = held(INST.violin, ok(bar, m, pa), 2, dur, rel, attack=att, start=st0)
        swell = 1.0 + 0.08 * max(0, bar - 20)  # a crescendo from bar 21 into the stop
        T.place("line", T.t(bar, bt), x, 0.75 * swell, 0.2)
        lower = held(INST.violin, ok(bar, m - 12, pa), 1, dur, rel, attack=att + 0.02, start=st0)
        T.place("line", T.t(bar, bt), lower, (0.55 if bar == 24 else 0.4) * swell, -0.25)

    # ── cello spiccato: the engine ──
    for bar in range(1, BARS + 1):
        sec = section(bar)
        name = chord_at(bar)
        t0 = T.t(bar)
        pat = OSTINATO_8 if bar <= 4 else OSTINATO_16
        g = {"tension": 0.78 if bar <= 4 else 0.8, "theme": 0.78, "lift": 0.64, "triumph": 0.84}[sec]
        for j, (step, tok, acc) in enumerate(pat):
            if bar == 24 and step >= 14:
                continue
            if bar == BARS and tok == "3":
                tok = "8"
            m = ok(bar, spic_note(name, tok))
            vel = 2 if acc > 0.9 else 1
            x = spic(m, vel, rr=j + bar)
            out = 1.0 - 0.5 * step / 15 if bar == BARS else 1.0  # the ring-out: down to half by beat 4
            T.place("spic", t0 + step * six + T.human(0.003), x, g * acc * out * (0.92 + 0.1 * T.rand.uniform()), -0.2 + 0.1 * (j % 2))

    # ── the low pulse: its filter opens through the tension; 16ths into the triumph ──
    for bar in range(1, BARS + 1):
        sec = section(bar)
        name = chord_at(bar)
        t0 = T.t(bar)
        v = V[name]
        pat = PULSE_16 if bar in (23, 24) else PULSE_8
        if sec == "tension":
            cutoff = round(260 * (1100 / 260) ** ((bar - 1) / 7), -1)
            g = 0.7
        elif sec == "lift" and bar <= 20:
            cutoff, g = 700.0, 0.6
        elif sec == "triumph":
            cutoff, g = 1500.0, 1.0
        else:
            cutoff, g = 1100.0, 0.85
        step_len = 2 if pat is PULSE_8 else 1
        for step, tok in pat:
            if bar == 24 and step >= 14:
                continue
            m = v["low"] + {"R": 0, "5": 7, "8": 12}[tok]
            ok(bar, m)
            acc = 1.0 if step % 8 == 0 else 0.75
            out = 1.0 - 0.5 * step / 15 if bar == BARS else 1.0
            T.place("pulse", t0 + step * six, pulse_note(m, round(step_len * six * 0.82, 4), cutoff), g * acc * out)

    # ── sub under the theme's second half and the triumph ──
    for b0 in chord_starts:
        sec = section(b0)
        if not ((sec == "theme" and b0 >= 13) or sec == "triumph" or b0 in (21, 23)):
            continue
        dur = 2 * bar_s - 0.1 if b0 != 23 else bar_s + 3.5 * beat - 0.05
        m = V[chord_at(b0)]["bass"]
        if sec == "triumph" and chord_at(b0) == "D":
            m -= 12  # D1, 37 Hz: the arrival's tonic gets a sub of its own, under the tuba and spiccato's D2
        T.place("sub", T.t(b0), d.sub(ok(b0, m), dur, drive=1.6), 0.95 if sec == "triumph" else 0.7)

    # ── the hybrid arp: 16ths high on the chord, bars 21-31 and the first half of 32, through a dotted-8th echo ──
    a0 = T.t(21)
    abuf = np.zeros((int((12 * bar_s + 3.0) * d.SR), 2), np.float32)
    for bar in range(21, 33):
        name = chord_at(bar)
        ladder = V[name]["arp"]
        sec = section(bar)
        g = 0.36 if sec == "lift" else 0.48
        for step, idx in enumerate(ARP_STEPS):
            if (bar == 24 and step >= 14) or (bar == 32 and step >= 8):
                continue
            m = ladder[idx]
            pt = passing_pc(bar, step / 4)
            if pt is not None and (m - pt) % 12 in (1, 11):
                m = min((x for x in ladder if (x - pt) % 12 not in (1, 11)), key=lambda x: abs(x - m))
            m = ok(bar, m)
            x = arp(m, round(six * 0.9, 4))
            acc = 1.0 if step % 4 == 0 else 0.7
            i = int(round((T.t(bar) + step * six - a0) * d.SR))
            abuf[i : i + len(x)] += d.stereo(x) * d.pan_gain(0.25 if step % 2 else -0.25) * g * acc
    abuf = abuf + d.delay(abuf, 3 * six, feedback=0.32, mix=0.3, tone=3800)
    T.place("arp", a0, abuf)

    # ── percussion: grooves, fills, timpani ──
    for bar in range(1, BARS + 1):
        name = chord_at(bar)
        t0 = T.t(bar)
        lo_m = V[name]["low"]  # the toms tuned to the chord: root low, fifth high
        hi_m = lo_m + 7
        groove = GROOVES.get(GROOVE_PLAN.get(bar, ""), {})
        fill_from = FILLS.get(bar, 16)
        for kind, hits in groove.items():
            for step, vel in hits:
                if step >= fill_from:
                    continue
                at = t0 + step * six
                if kind == "boom":
                    if step == 0 and bar in IMPACT_BARS:
                        continue  # the impact's own bass drum is the downbeat
                    T.place("boom", at, boom(False), vel * 0.8)
                elif kind == "tom_lo":
                    T.place("perc", at + T.human(0.002), taiko(lo_m), vel, -0.15)
                elif kind == "tom_hi":
                    T.place("perc", at + T.human(0.002), taiko(hi_m), vel * 0.85, 0.3)
                elif kind == "snare":
                    T.place("snare", at, SN, vel)
                elif kind == "shaker":
                    T.place("cym", at + T.human(0.004), SHAKE, vel * 0.22, 0.35)
        if bar in FILLS:
            s0 = FILLS[bar]
            steps = list(range(s0, 16))
            for k, s in enumerate(steps):
                v = 0.45 + 0.55 * (k + 1) / len(steps)
                T.place("perc", t0 + s * six, taiko(hi_m if k % 2 == 0 else lo_m), v, 0.3 if k % 2 == 0 else -0.2)
                if bar in (8, 16) and k >= len(steps) - 4:
                    T.place("snare", t0 + s * six, SN, 0.3 + 0.12 * k / len(steps))

        # timpani on each chord: the root on one; in the triumph the fifth on three
        r, f = TIMP[name]
        if (bar - 1) % 2 == 0 and bar not in (1, 9, 17, 25):
            T.place("timp", t0, timpani(r, 1 + bar % 2), {"tension": 0.55, "lift": 0.55, "triumph": 0.62}.get(section(bar), 0.7), -0.1)
        if section(bar) == "triumph" and bar != 32:
            T.place("timp", t0 + 8 * six, timpani(f, 2), 0.6, 0.15)

    # timpani rolls: into the theme (bar 8), into the lift (bar 16's last beat) and the long climb (23-24)
    def roll(bar_from: int, beat_from: float, beats: float, per_beat: int, g0: float, g1: float):
        name = chord_at(bar_from)
        r, f = TIMP[name]
        n = int(beats * per_beat)
        for j in range(n):
            at = T.t(bar_from, beat_from) + j * beat / per_beat
            bar = int(at // bar_s) + 1
            rr, ff = TIMP[chord_at(bar)]
            T.place("timp", at, timpani(rr if j % 2 == 0 else ff, 1 + j % 2), g0 + (g1 - g0) * (j / max(1, n - 1)) ** 1.4, 0.25 if j % 2 else -0.25)

    roll(8, 1, 3, 4, 0.12, 0.6)
    roll(16, 3, 1, 6, 0.15, 0.5)
    roll(23, 0, 4, 4, 0.08, 0.28)
    roll(24, 0, 3.5, 8, 0.18, 0.42)
    # the snare roll into the stop: 16ths, then 32nds
    t24 = T.t(24)
    hits = [s * six for s in range(0, 8)] + [8 * six + k * six / 2 for k in range(12)]
    for k, at in enumerate(hits):
        T.place("snare", t24 + at, SN, 0.12 + 0.55 * (k / len(hits)) ** 1.5)

    # ── impacts, cymbals, transitions ──
    impact(T.t(1), "Dm", 0.8)  # the loop comes back round to the tension
    impact(T.t(9), "Dm", 0.85)  # one bass drum (tuned to D) and the sub drop: no second, detuned drum
    impact(T.t(17), "F", 0.45)
    impact(T.t(25), "D", 1.0)
    T.place("cym", T.t(27), CRASH, 0.5, 0.25)
    T.place("cym", T.t(29), CRASH, 0.5, -0.2)
    T.place("cym", T.t(31), CRASH, 0.6, 0.2)
    impact(T.t(32), "D", 0.5)
    T.place("cym", T.t(13), CRASH, 0.35, -0.2)
    T.place("cym", T.t(21), CRASH, 0.3, -0.2)

    T.place("fx", T.t(8), d.riser(bar_s), 0.55)
    T.place("fx", T.t(8, 2), d.reverse_swell(2 * beat), 0.45)
    T.place("fx", T.t(16, 3), d.reverse_swell(beat), 0.4)
    T.place("fx", T.t(17), d.downlifter(bar_s), 0.25)
    T.place("fx", T.t(23), d.fade(d.riser(2 * bar_s), 0.0, 0.01), 0.45)
    T.place("fx", T.t(24, 2), d.fade(d.reverse_swell(2 * beat), 0.0, 0.01), 0.55)
    T.place("fx", T.t(25), d.downlifter(2 * bar_s), 0.3)
    T.place("fx", T.t(28, 3), d.reverse_swell(beat), 0.3)
    T.place("fx", T.t(32, 2), d.reverse_swell(2 * beat), 0.5)  # back round into bar 1

    # the triumph's brass scooped 2 dB around 650 Hz, so the horn theme and the violins carry over the braams
    br = T.buses["brass"]
    w = np.zeros(len(br), np.float32)
    i25 = int(T.t(25) * d.SR)
    ramp = int(0.03 * d.SR)
    w[i25:] = 1.0
    w[i25 - ramp : i25] = np.linspace(0, 1, ramp)
    T.buses["brass"] = br * (1 - w)[:, None] + peaking(br, 650, -2.0, 0.8) * w[:, None]

    return T.mixdown(
        {
            "spic": -20.5, "strings": -22.0, "violins": -24.0, "line": -19.0, "theme": -17.8, "brass": -22.5,
            "pulse": -24.0, "sub": -23.0, "perc": -22.0, "boom": -23.0, "timp": -23.0,
            "snare": -28.0, "cym": -29.0, "fx": -30.0, "arp": -29.0,
        },
        hall={"spic": 0.22, "strings": 0.4, "violins": 0.45, "line": 0.45, "theme": 0.38, "brass": 0.35, "perc": 0.22, "timp": 0.4, "snare": 0.35, "boom": 0.15, "fx": 0.25, "arp": 0.3},
        plate={"snare": 0.3, "perc": 0.08},
        duck={"pulse": 3.0, "sub": 1.5},
        duck_by="boom",
        hp={"spic": 60, "strings": 55, "violins": 180, "line": 180, "theme": 70, "brass": 35, "pulse": 30, "perc": 45, "snare": 160, "cym": 2500, "fx": 150, "timp": 35, "arp": 500},
        lp={"spic": 7500, "strings": 12000, "violins": 12000, "line": 9000, "theme": 9000, "brass": 9000, "pulse": 2500, "sub": 200, "perc": 7000, "cym": 11000, "fx": 9000, "arp": 7000},
        glue=("perc", "boom", "snare"),
        master_rms=-14.8,
        ceiling=-1.2,
        hall_rt=2.6,
    )
