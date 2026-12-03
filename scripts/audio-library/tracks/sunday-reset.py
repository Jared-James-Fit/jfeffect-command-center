"""Sunday Reset: warm afro house / lifestyle pop in G major at 112 BPM, written for JF Effect.

An original piece (nothing licensed from anyone). Two of its sounds are CC0
recordings from the Versilian Community Sample Library: the woodblock (played at
its own pitch, E6, and a whole tone lower, D6) and the claves (tuned down to A6),
so every tonal click sits in the key. Everything else is synthesized in jfdsp or
in this file: the bright marimba that carries the hook (a struck-bar model: the
fundamental, the marimba's two-octave and tenth partials and a mallet tick), the
soft glockenspiel that doubles the chorus hook an octave up, the plucked
highlife guitar (jfdsp's Karplus-Strong pluck), the FM electric piano stabs, the
warm pad, the round bass, the soft whistle lead, the house kick, the clap, the
shaker, the open hats, the congas (jfdsp's tom, tuned to A3 and D4), the crash,
the risers, swells and the soft impact.

Harmony, one chord a bar, round and round: Gadd9 · Em7 · Cadd9 · Dsus4 → D
(I · vi · IV · V; the fourth bar a suspended V whose G steps down to F sharp on
beat 3). The bass plays the roots in a falling line, G2 · E2 · C2 · D2, with
octave and fifth bounces and a step into each new root (D into E, D into C, E
into D, F sharp into G). The pad and the keys voice-lead in close position
around D4 (the add9s and the seventh make little whole-tone clusters, never a
semitone), and the melodies are almost all G major pentatonic, the one scale
that sits on all four chords without a semitone rub.

Drums are afro house: the kick bounces on 1, the "and" of 2, 3 and the "and" of
4 in the verses (16th steps 0 6 8 14, with a tresillo push on the fourth bar)
and goes four to the floor in the choruses (0 4 8 12, a ghost kick on the "and"
of 4 every other bar); the clap is on 2 and 4 (4 12); the shaker plays every
16th with the off-beat 8th accented; the woodblock answers on 3 6 10 11 14
(high, low, high, high, low); the claves play the one-bar son clave (0 3 6 10
12) in the choruses and the breakdown; the congas play a tumbao-style figure
with open tones on 6 7 and 14 15; open hats on the off-beat 8ths in the
choruses. The odd 16ths are swung a touch (10% of a 16th late), so the
percussion and the hook's pickups lean back.

Hooks:
  A (verses): a 3-3-2-2-3-3 marimba riff (steps 0 3 6 8 10 13) that arpeggiates
    each chord, B4 D5 E5 ..., the second pass climbing up to A5 into the chorus;
  B (choruses): the singable one, a falling call from B5 over G (B A G A G D),
    E over Em, a rising answer over C, and F sharp over the D, the last pass
    resolving long;
  the whistle (breakdown, and over the last four bars of the second chorus):
    long pentatonic notes, D G D B · B G · C D E · D F sharp A E.

Form (40 bars, about 86 s, the last bar running straight back into the first):
   1–4   intro: the pad and the marimba's hook A with a dotted-8th echo (its
         D bar landing on A, so the echo never carries an F sharp into the G),
         behind a low-pass that opens from 700 Hz, shaker and woodblock, a soft
         kick on 1 and 3, long bass roots, the clap from bar 3; a reverse swell
         into
   5–12  verse: the bouncing afro kick, clap, shaker and woodblock, the round
         bass on the kicks, offbeat electric piano stabs, hook A twice (the
         second time climbing); a conga fill and a riser into
  13–20  chorus: crash and a soft impact, the kick four to the floor, open
         hats, claves and congas, a busier bass with octave jumps, hook B
         twice (the second ending long) doubled an octave up on the
         glockenspiel; a downlifter into
  21–24  breakdown: the kick and clap drop out, the pad and held bass roots,
         the whistle's melody, the marimba in sparse echoed fragments, claves
         and a light shaker; a two-bar riser and a clap build (8ths, then 16ths)
         into
  25–32  second chorus: everything back, a plucked highlife guitar rolling
         under hook B, the whistle answering over the last four bars; a conga
         fill into
  33–36  the verse again, lighter: hook A, no congas or claves
  37–40  outro: the kick back to 1 and 3, the clap drops out after bar 38, the
         marimba's low-pass closes back down to where the intro starts, and a
         reverse swell runs into bar 1, so the loop has no seam.

Every pitched note comes from the scale and chord data below and is checked
(`_check`) before anything renders: strong 16ths (on the beat) are chord tones,
the bass starts every bar on its chord's root and plays only chord tones, and
no two notes sounding together (pad, keys, guitar, bass, marimba and its echo,
glockenspiel, whistle, woodblock, claves, congas) are ever a semitone or a minor
ninth apart, and no melody note (or its echo) sits a major seventh over the held
pad or bass, across the loop's seam too.
"""
from __future__ import annotations

import functools
import os
import sys

import numpy as np
from scipy import signal

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import jfdsp as J  # noqa: E402

BPM = 112
BARS = 40
SEED = 11207

META = {
    "slug": "sunday-reset",
    "title": "Sunday Reset",
    "artist": "JF Effect",
    "genres": ["pop", "house"],
    "moods": ["uplifting", "playful", "chill"],
    "intensity": 2,
    "bpm": BPM,
    "key": "G major",
    "categories": ["lifestyle", "rest_day", "transformation"],
    "description": "Warm, sunny afro house in G major: a bouncy kick, shaker and woodblock groove, "
    "a bright marimba hook, soft pads and a round bass. Made for rest days, progress posts and slow weekends.",
    # the second chorus (bar 25): the hook, the guitar and the whistle together
    "preview_start": round(24 * 4 * 60 / BPM, 2),
    "loop": True,
}

S16 = 60 / BPM / 4
SWING = 0.10  # an odd 16th lands 10% of a 16th late

# ── harmony (pitch classes; MIDI 60 = C4) ────────────────────────────────────

SCALE = {7, 9, 11, 0, 2, 4, 6}  # G major: G A B C D E F#
CHORDS = {
    # pcs: chord tones with their colour; pad / keys: close voicings; root and fifth for the bass
    "Gadd9": {"pcs": {7, 11, 2, 9}, "pad": [55, 59, 62, 69], "keys": [59, 62, 67, 69], "root": 43, "fifth": 50},
    "Em7": {"pcs": {4, 7, 11, 2}, "pad": [55, 59, 62, 64], "keys": [59, 62, 64, 67], "root": 40, "fifth": 47},
    "Cadd9": {"pcs": {0, 4, 7, 2}, "pad": [55, 60, 62, 64], "keys": [60, 62, 64, 67], "root": 36, "fifth": 43},
    "Dsus4": {"pcs": {2, 7, 9}, "pad": [55, 57, 62], "keys": [57, 62, 67], "root": 38, "fifth": 45},
    "D": {"pcs": {2, 6, 9}, "pad": [54, 57, 62], "keys": [57, 62, 66], "root": 38, "fifth": 45},
}
LOOP = ["Gadd9", "Em7", "Cadd9", "Dsus4"]  # one a bar; the sus turns into D on beat 3
# the bass's step into the next bar's root (a tone of the current chord)
APPROACH = {"Gadd9": 38, "Em7": 38, "Cadd9": 40, "Dsus4": 42}  # D2→E2, D2→C2, E2→D2, F#2→G2
APPROACH_CHORD = {"Gadd9": "Gadd9", "Em7": "Em7", "Cadd9": "Cadd9", "Dsus4": "D"}

# the tonal percussion (MIDI of its pitch): all in the key, and none a semitone from any chord tone
WOOD_HI, WOOD_LO, CLAVES, CONGA_HI, CONGA_LO = 88, 86, 93, 62, 57  # E6, D6, A6, D4, A3


def chord_at(bar: int, step: float) -> str:
    name = LOOP[(bar - 1) % 4]
    if name == "Dsus4" and step >= 8:
        return "D"
    return name


# ── melodies: (step, MIDI, length in 16ths) per bar of the 4-bar loop ───────

# Hook A: a 3-3-2-2-3-3 riff arpeggiating each chord.
HOOK_A = [
    [(0, 71, 3), (3, 74, 3), (6, 76, 2), (8, 74, 2), (10, 71, 3), (13, 69, 3)],
    [(0, 71, 3), (3, 74, 3), (6, 76, 2), (8, 79, 2), (10, 76, 3), (13, 74, 3)],
    [(0, 76, 3), (3, 79, 3), (6, 76, 2), (8, 74, 2), (10, 72, 3), (13, 69, 3)],
    [(0, 74, 3), (3, 76, 3), (6, 74, 2), (8, 78, 2), (10, 76, 3), (13, 74, 3)],
]
# The second pass: the C bar reaches A5, the D bar climbs into the chorus.
HOOK_A2 = [
    HOOK_A[0],
    HOOK_A[1],
    [(0, 76, 3), (3, 79, 3), (6, 81, 2), (8, 79, 2), (10, 76, 3), (13, 74, 3)],
    [(0, 74, 3), (3, 76, 3), (6, 74, 2), (8, 78, 2), (10, 81, 2), (12, 78, 2), (14, 81, 2)],
]
# Hook B: the call falls from B5, the answer rises over C and lands on F sharp.
HOOK_B = [
    [(0, 83, 3), (3, 81, 3), (6, 79, 2), (8, 81, 2), (10, 79, 2), (12, 74, 4)],
    [(0, 79, 3), (3, 76, 3), (6, 74, 2), (8, 76, 6), (14, 79, 2)],
    [(0, 76, 3), (3, 79, 3), (6, 81, 2), (8, 79, 2), (10, 76, 2), (12, 74, 4)],
    [(0, 74, 3), (3, 76, 3), (6, 81, 2), (8, 78, 3), (11, 76, 1), (12, 78, 2), (14, 81, 2)],
]
# Its second pass ends long, on F sharp, stepping down to D for the next G.
HOOK_B2 = HOOK_B[:3] + [[(0, 74, 3), (3, 76, 3), (6, 81, 2), (8, 78, 6), (14, 74, 2)]]
# The intro and outro's D bar lands on A instead of F sharp, so the echo never carries an F
# sharp over the next bar's G.
HOOK_A_ECHO = HOOK_A[:3] + [[(0, 74, 3), (3, 76, 3), (6, 74, 2), (8, 81, 2), (10, 76, 3), (13, 74, 3)]]
# The breakdown's marimba: two notes a bar for the echo to answer.
FRAG = [
    [(0, 79, 2), (10, 74, 2)],
    [(0, 76, 2), (10, 67, 2)],
    [(0, 76, 2), (10, 72, 2)],
    [(0, 74, 2), (8, 81, 2)],
]
# The whistle: long pentatonic notes.
WHISTLE = [
    [(2, 74, 6), (8, 79, 4), (12, 74, 2), (14, 71, 2)],
    [(0, 71, 10), (12, 67, 4)],
    [(2, 72, 4), (6, 74, 2), (8, 76, 6), (14, 74, 2)],
    [(0, 74, 6), (8, 78, 4), (12, 81, 2), (14, 76, 1.6)],
]

# ── comping (16th steps) ─────────────────────────────────────────────────────

STABS = [(2, 0.62), (6, 0.5), (10, 0.6), (14, 0.46)]  # offbeat electric piano stabs
STAB_LEN = 1.2
# the highlife guitar: a rolling figure through the chord's keys voicing (index into it)
GUITAR = [(0, 0), (2, 2), (3, 3), (6, 1), (8, 0), (10, 2), (11, 3), (14, 1)]

# ── drums (16th steps in a bar) ──────────────────────────────────────────────

KICK_V = [[0, 6, 8, 14], [0, 6, 8, 14], [0, 6, 8, 14], [0, 3, 6, 8, 14]]
KICK_C = [0, 4, 8, 12]
CLAP = [4, 12]
SHAKER_VEL = [0.34, 0.22, 0.8, 0.28]  # per 16th inside a beat: the off-beat 8th leads
WOOD = [(3, "hi", 0.75), (6, "lo", 0.6), (10, "hi", 0.5), (11, "hi", 0.68), (14, "lo", 0.62)]
CLAVE = [0, 3, 6, 10, 12]
CONGA = [(2, "hi", 0.32), (6, "hi", 0.72), (7, "hi", 0.58), (10, "hi", 0.32), (14, "lo", 0.78), (15, "lo", 0.64)]
CONGA_FILL = [(12, "hi", 0.6), (13, "hi", 0.5), (14, "lo", 0.7), (15, "lo", 0.85)]
OHAT = [2, 6, 10, 14]

# ── bass: (step, degree, length in 16ths) ────────────────────────────────────

BASS_VERSE = [(0, "root", 5.4), (6, "root", 1.6), (8, "oct", 1.6), (10, "fifth", 3.4), (14, "app", 1.6)]
BASS_CHORUS = [(0, "root", 2.6), (3, "root", 2.4), (6, "oct", 1.6), (8, "root", 1.6), (10, "fifth", 2.4), (13, "oct", 0.8), (14, "app", 1.6)]
BASS_LONG = [(0, "root", 15.6)]


def section(bar: int) -> str:
    if bar <= 4:
        return "intro"
    if bar <= 12:
        return "verse"
    if bar <= 20:
        return "chorus"
    if bar <= 24:
        return "break"
    if bar <= 32:
        return "chorus2"
    if bar <= 36:
        return "verse2"
    return "outro"


def ci_of(bar: int) -> int:
    return (bar - 1) % 4


def hook_for(bar: int) -> list[tuple[int, int, float]]:
    sec, ci = section(bar), ci_of(bar)
    if sec in ("intro", "outro"):
        return HOOK_A_ECHO[ci]
    if sec == "verse2":
        return HOOK_A[ci]
    if sec == "verse":
        return (HOOK_A if bar <= 8 else HOOK_A2)[ci]
    if sec == "chorus":
        return (HOOK_B if bar <= 16 else HOOK_B2)[ci]
    if sec == "chorus2":
        return (HOOK_B if bar <= 28 else HOOK_B2)[ci]
    return FRAG[ci]


def echoed(bar: int) -> bool:
    """The marimba's dotted-8th echo: the intro, the breakdown and the outro."""
    return section(bar) in ("intro", "break", "outro")


def glocked(bar: int) -> bool:
    """The choruses double hook B an octave up on a soft glockenspiel."""
    return section(bar) in ("chorus", "chorus2")


def whistle_for(bar: int) -> list[tuple[int, int, float]]:
    if section(bar) == "break" or 29 <= bar <= 32:
        return WHISTLE[ci_of(bar)]
    return []


def stabs_for(bar: int) -> list[tuple[int, float]]:
    return STABS if section(bar) in ("verse", "chorus", "chorus2", "verse2") else []


def guitar_for(bar: int) -> list[tuple[int, int, float]]:
    """(step, MIDI, length in 16ths): the second chorus only."""
    if section(bar) != "chorus2":
        return []
    out = []
    for i, (s, k) in enumerate(GUITAR):
        nxt = GUITAR[i + 1][0] if i + 1 < len(GUITAR) else 16
        voicing = CHORDS[chord_at(bar, s)]["keys"]
        out.append((s, voicing[k % len(voicing)], nxt - s - 0.5))
    return out


def bass_for(bar: int) -> list[tuple[int, int, float]]:
    sec, ci = section(bar), ci_of(bar)
    name = LOOP[ci]
    if sec in ("intro", "break", "outro"):
        pattern = BASS_LONG
    elif sec in ("chorus", "chorus2"):
        pattern = BASS_CHORUS
    else:
        pattern = BASS_VERSE
    out = []
    for s, deg, ln in pattern:
        c = CHORDS[chord_at(bar, s)]
        m = {"root": c["root"], "oct": c["root"] + 12, "fifth": c["fifth"], "app": APPROACH[name]}[deg]
        out.append((s, m, ln))
    if bar == 24:  # the build: the root for half a bar, then air before the drop
        out = [(0, CHORDS[name]["root"], 7.6)]
    return out


# ── the checks: every note in key, on its chord, never a semitone from anything it rings with ──

REL_MEL = 0.09  # the marimba's damp after its length (seconds)
REL_KEYS = 0.07
REL_BASS = 0.04
REL_WHISTLE = 0.08
REL_GLOCK = 0.12
ECHO = 3  # the marimba's echo: a dotted 8th
PERC_RING = 1.2  # how long (in 16ths) a woodblock, clave or conga's pitch is heard


def swung(step: float) -> float:
    return step + SWING if float(step).is_integer() and int(step) % 2 == 1 else step


def _events() -> list[tuple[float, float, int, str]]:
    """Everything pitched as (start, end, MIDI, voice) in 16ths from the top; bar 1 is repeated
    after the last bar so the loop's seam is checked too."""
    ev = []
    for k in range(1, BARS + 2):
        bar = k if k <= BARS else 1
        base = (k - 1) * 16
        # pad: one segment a chord (the D bar in two halves), its release inside the segment
        name = LOOP[ci_of(bar)]
        segs = [(0, 8, "Dsus4"), (8, 16, "D")] if name == "Dsus4" else [(0, 16, name)]
        for a, b, ch in segs:
            for m in CHORDS[ch]["pad"]:
                ev.append((base + a, base + b, m, "pad"))
        for s, _ in stabs_for(bar):
            for m in CHORDS[chord_at(bar, s)]["keys"]:
                ev.append((base + s, base + s + STAB_LEN + REL_KEYS / S16, m, "keys"))
        for s, m, ln in guitar_for(bar):
            st = swung(s)
            ev.append((base + st, base + st + ln, m, "gtr"))
        for s, m, ln in bass_for(bar):
            st = swung(s)
            ev.append((base + st, base + st + ln + REL_BASS / S16, m, "bass"))
        for s, m, ln in hook_for(bar):
            st = swung(s)
            end = st + ln + REL_MEL / S16
            ev.append((base + st, base + end, m, "mar"))
            if glocked(bar):
                ev.append((base + st, base + st + ln + REL_GLOCK / S16, m + 12, "glock"))
            if echoed(bar):
                for tap in (1, 2):
                    ev.append((base + st + tap * ECHO, base + end + tap * ECHO, m, "echo"))
        for s, m, ln in whistle_for(bar):
            st = swung(s)
            ev.append((base + st, base + st + ln + REL_WHISTLE / S16, m, "whistle"))
        # the tonal percussion everywhere it could play
        for s, w, _ in WOOD:
            ev.append((base + swung(s), base + swung(s) + PERC_RING, WOOD_HI if w == "hi" else WOOD_LO, "perc"))
        for s in CLAVE:
            ev.append((base + swung(s), base + swung(s) + PERC_RING, CLAVES, "perc"))
        for s, w, _ in CONGA + CONGA_FILL:
            ev.append((base + swung(s), base + swung(s) + PERC_RING, CONGA_HI if w == "hi" else CONGA_LO, "perc"))
    return ev


def _check():
    for name, c in CHORDS.items():
        assert c["pcs"] <= SCALE, name
        assert all(m % 12 in c["pcs"] for m in c["pad"] + c["keys"]), name
        assert c["root"] % 12 == {"G": 7, "E": 4, "C": 0, "D": 2}[name[0]], name
        assert c["fifth"] % 12 == (c["root"] + 7) % 12, name
    for name, m in APPROACH.items():
        assert m % 12 in CHORDS[APPROACH_CHORD[name]]["pcs"], ("approach", name)
    for m in (WOOD_HI, WOOD_LO, CLAVES, CONGA_HI, CONGA_LO):
        assert m % 12 in SCALE, m
    for bar in range(1, BARS + 1):
        bass = bass_for(bar)
        assert bass[0][0] == 0 and bass[0][1] == CHORDS[LOOP[ci_of(bar)]]["root"], ("bass root", bar)
        for s, m, _ in bass:
            assert m % 12 in CHORDS[chord_at(bar, s)]["pcs"], ("bass tone", bar, s, m)
        for line in (hook_for(bar), whistle_for(bar), guitar_for(bar)):
            for s, m, ln in line:
                assert m % 12 in SCALE, (bar, s, m)
                if s % 4 == 0:
                    assert m % 12 in CHORDS[chord_at(bar, s)]["pcs"], ("strong step", bar, s, m)
                # a note ends before the bar's next chord change (the D bar's beat 3), so nothing
                # from the sus4 rings into the D
                if LOOP[ci_of(bar)] == "Dsus4" and s < 8:
                    assert m % 12 != 7 or swung(s) + ln + REL_MEL / S16 <= 8, ("sus rings", bar, s, m)
    ev = sorted(_events())
    for i, (s1, e1, m1, v1) in enumerate(ev):
        assert m1 % 12 in SCALE, (s1, m1)
        for s2, e2, m2, v2 in ev[i + 1 :]:
            if s2 >= e1:
                break
            if v1 == v2 and v1 in ("bass", "perc"):
                continue  # the bass's own legato; the percussion's two pitches are a whole tone apart
            lo, hi = sorted((m1, m2))
            assert (hi - lo) % 12 != 1, ("clash", round(s1 / 16 + 1, 2), m1, v1, round(s2 / 16 + 1, 2), m2, v2)
            # and no melody note a major seventh over the held pad or bass (a semitone the other way)
            if {v1, v2} & {"pad", "bass"} and not {v1, v2} <= {"pad", "bass", "keys"}:
                assert (hi - lo) % 12 != 11, ("rub", round(s1 / 16 + 1, 2), m1, v1, round(s2 / 16 + 1, 2), m2, v2)


# ── sounds ───────────────────────────────────────────────────────────────────


@functools.lru_cache(maxsize=None)
def marimba(midi: int, dur: float) -> np.ndarray:
    """A bright marimba: a struck bar's fundamental, its two-octave (3.93x) and tenth-ish (9.2x)
    partials decaying faster, the resonator's warmth on the fundamental and a short mallet tick;
    damped after `dur`."""
    f = J.mtof(midi)
    n = int((dur + REL_MEL) * J.SR)
    t = np.arange(n) / J.SR
    d1 = 0.55 * (440 / f) ** 0.5
    y = np.sin(2 * np.pi * f * t) * np.exp(-t / d1)
    y += 0.62 * np.sin(2 * np.pi * f * 3.93 * t + 0.3) * np.exp(-t / (d1 * 0.3))
    y += 0.16 * np.sin(2 * np.pi * f * 9.2 * t + 1.1) * np.exp(-t / (d1 * 0.08))
    y += 0.08 * np.sin(2 * np.pi * f * 2 * t) * np.exp(-t / (d1 * 0.5))
    tick = J.butter(np.random.default_rng(midi).standard_normal(n).astype(np.float32), "bandpass", [1800, 5200])
    y += tick * np.exp(-t / 0.0025) * 0.35
    y *= np.minimum(1, t / 0.0012)
    y = J.saturate(y.astype(np.float32) * 0.8, 1.2)
    return J.fade(y, 0.0005, REL_MEL)


@functools.lru_cache(maxsize=None)
def glock(midi: int, dur: float) -> np.ndarray:
    """A soft glockenspiel: a bright sine with the bar's 2.76x and 5.4x partials ringing briefly."""
    f = J.mtof(midi)
    n = int((dur + REL_GLOCK) * J.SR)
    t = np.arange(n) / J.SR
    y = np.sin(2 * np.pi * f * t) * np.exp(-t / 0.7)
    y += 0.25 * np.sin(2 * np.pi * f * 2.76 * t) * np.exp(-t / 0.12)
    y += 0.08 * np.sin(2 * np.pi * f * 5.4 * t) * np.exp(-t / 0.04)
    y *= np.minimum(1, t / 0.0008)
    return J.fade(y.astype(np.float32), 0.0004, REL_GLOCK)


@functools.lru_cache(maxsize=None)
def ep_note(midi: int, dur: float, vel: float) -> np.ndarray:
    x = J.fm_keys(midi, dur, vel=vel, bright=1.0)
    n = int((dur + REL_KEYS) * J.SR)
    return J.fade(x[:n], 0.001, REL_KEYS)


def ep_chord(voicing: list[int], dur: float, vel: float) -> np.ndarray:
    n = int((dur + REL_KEYS) * J.SR)
    out = np.zeros(n, np.float32)
    for i, m in enumerate(voicing):
        y = ep_note(m, round(dur, 4), round(vel * (1.0 if i == len(voicing) - 1 else 0.82), 3))
        out[: len(y)] += y[:n]
    return out


@functools.lru_cache(maxsize=None)
def pad_chord(name: str, dur: float) -> np.ndarray:
    """jfdsp's pad, quick enough to follow the chords, its release inside the segment."""
    return J.pad(CHORDS[name]["pad"], dur, cutoff=1900, a=0.14, r=0.3, warmth=0.6)


@functools.lru_cache(maxsize=None)
def guitar(midi: int, dur: float) -> np.ndarray:
    """A clean highlife guitar: jfdsp's Karplus-Strong pluck, a little body, palm-muted short."""
    y = J.pluck(midi, dur, bright=0.5, vel=0.8)
    y = J.butter(y, "highpass", 180)
    return J.fade(y, 0.001, min(0.05, dur / 3))


@functools.lru_cache(maxsize=None)
def round_bass(midi: int, dur: float) -> np.ndarray:
    """A round bass: a sine with a little second and third harmonic (so a phone hears it), a soft
    attack, a gentle sag to its sustain, warmed and low-passed."""
    n = int((dur + REL_BASS) * J.SR)
    t = np.arange(n) / J.SR
    ph = 2 * np.pi * J.mtof(midi) * t
    y = np.sin(ph) + 0.28 * np.sin(2 * ph) + 0.08 * np.sin(3 * ph)
    env = np.minimum(1, t / 0.008) * (0.62 + 0.38 * np.exp(-t / 0.3))
    y = J.saturate((y * env * 0.75).astype(np.float32), 1.4)
    y = J.butter(y, "lowpass", 1100)
    return J.fade(y.astype(np.float32), 0.002, REL_BASS)


@functools.lru_cache(maxsize=None)
def whistle(midi: int, dur: float) -> np.ndarray:
    """A soft whistle: a sine with a breath of second harmonic, a gentle vibrato that grows in,
    and a little filtered air on the attack."""
    n = int((dur + REL_WHISTLE) * J.SR)
    t = np.arange(n) / J.SR
    f = J.mtof(midi) * (1 + 0.006 * np.sin(2 * np.pi * 5.2 * t) * np.clip((t - 0.18) / 0.25, 0, 1))
    ph = J.phase_osc(f, n)
    y = np.sin(ph) + 0.12 * np.sin(2 * ph)
    air = J.butter(np.random.default_rng(midi + 7).standard_normal(n).astype(np.float32), "bandpass", [2500, 6500])
    y = y + air * 0.05 * np.exp(-t / 0.08)
    env = J.adsr(n, 0.035, 0.15, 0.82, REL_WHISTLE)
    return (y * env).astype(np.float32)


def tuned_sample(x: np.ndarray, semis: float, length: float) -> np.ndarray:
    """A 44.1 kHz CC0 sample moved to 48 kHz (and `semis` up), cut to `length` seconds."""
    y = J.resample_semis(x, semis)[: int(length * J.SR)]
    return J.fade(y, 0.0003, min(0.06, length / 3))


@functools.lru_cache(maxsize=None)
def conga(midi: int) -> np.ndarray:
    y = J.tom(midi)[: int(0.24 * J.SR)]
    return J.fade(J.butter(y, "highpass", 120), 0.0005, 0.08)


@functools.lru_cache(maxsize=None)
def _lp_sos(fc: int) -> np.ndarray:
    return signal.butter(2, fc, btype="lowpass", fs=J.SR, output="sos")


def auto_lowpass(x: np.ndarray, cutoff_at) -> np.ndarray:
    """A low-pass whose cutoff follows `cutoff_at(seconds)` (block-wise biquads, state carried)."""
    y = x.astype(np.float64)
    out = np.zeros_like(y)
    zi = np.zeros((1, 2, 2))
    block = 512
    for s in range(0, len(y), block):
        fc = min(float(cutoff_at((s + block / 2) / J.SR)), J.SR * 0.45)
        o, zi = signal.sosfilt(_lp_sos(int(round(fc))), y[s : s + block], axis=0, zi=zi)
        out[s : s + block] = o
    return out.astype(np.float32)


# ── the track ────────────────────────────────────────────────────────────────


def render() -> np.ndarray:
    _check()
    T = J.Track(bpm=BPM, bars=BARS, seed=SEED)
    s16 = T.sixteenth

    def at(bar: int, step: float) -> float:
        return T.t(bar) + swung(step) * s16

    # the kick's body tuned to G1, a soft layer under it for warmth
    KICK = J.resample_semis(J.kick("house"), float(12 * np.log2(J.mtof(31) / 50)), src_sr=J.SR)
    KICK_SOFT = J.kick("soft")
    CLAP_S = J.clap(0.12)
    SNAP = J.snare("tight")
    SHAKER = J.shaker(0.04)
    OHAT_S = J.hat(0.07)
    CRASH = J.crash(1.3)
    # the CC0 woodblock (E6) and a whole tone lower (D6); the claves (B6) down to A6
    WB_HI = [tuned_sample(J.INST.woodblock(True, rr), -0.1, 0.22) for rr in (1, 2)]
    WB_LO = [tuned_sample(J.INST.woodblock(True, rr), -2.1, 0.22) for rr in (1, 2)]
    CLV = tuned_sample(J.INST.claves(), -2.2, 0.2)
    CG = {"hi": conga(CONGA_HI), "lo": conga(CONGA_LO)}

    echo_send = np.zeros((T.n, 2), np.float32)

    for bar in range(1, BARS + 1):
        sec, ci = section(bar), ci_of(bar)
        name = LOOP[ci]
        busy = sec in ("chorus", "chorus2")
        groove = sec in ("verse", "verse2", "chorus", "chorus2")

        # ── pad ──
        segs = [(0, 8, "Dsus4"), (8, 16, "D")] if name == "Dsus4" else [(0, 16, name)]
        pad_g = {"intro": 0.9, "verse": 0.7, "chorus": 0.9, "break": 1.15, "chorus2": 0.95, "verse2": 0.7, "outro": 0.9}[sec]
        for a, b, ch in segs:
            T.place("pad", at(bar, a), pad_chord(ch, round((b - a) * s16, 4)), pad_g)

        # ── keys ──
        for s, vel in stabs_for(bar):
            g = 0.8 if sec == "chorus2" else 1.0
            T.place("keys", at(bar, s) + T.human(0.003), ep_chord(CHORDS[chord_at(bar, s)]["keys"], round(STAB_LEN * s16, 4), vel), g, -0.15)

        # ── guitar ──
        for s, m, ln in guitar_for(bar):
            v = 0.95 if s % 4 == 0 else 0.75
            T.place("gtr", at(bar, s) + T.human(0.003), guitar(m, round(ln * s16, 4)), v, 0.35)

        # ── bass ──
        for s, m, ln in bass_for(bar):
            g = {"intro": 0.75, "break": 0.85, "outro": 0.8}.get(sec, 1.0)
            T.place("bass", at(bar, s), round_bass(m, round(ln * s16, 4)), g * (1.0 if s in (0, 8) else 0.85))

        # ── marimba ──
        for s, m, ln in hook_for(bar):
            acc = 1.0 if s % 4 == 0 else 0.84
            when = at(bar, s) + T.human(0.003)
            x = marimba(m, round(ln * s16, 4))
            T.place("marimba", when, x, acc, -0.12)
            if echoed(bar):
                i = int(round(when * J.SR))
                src = x[-i:] if i < 0 else x
                i = max(0, i)
                k = min(len(src), T.n - i)
                echo_send[i : i + k] += J.stereo(src[:k]) * acc

            if glocked(bar):
                T.place("glock", when + 0.004, glock(m + 12, round(ln * s16, 4)), acc, 0.3)

        # ── whistle ──
        for s, m, ln in whistle_for(bar):
            g = 1.0 if sec == "break" else 0.62
            T.place("whistle", at(bar, s), whistle(m, round(ln * s16, 4)), g, 0.18)

        # ── kick ──
        if sec in ("intro", "outro"):
            for s in (0, 8):
                T.place("kick", at(bar, s), KICK, 0.78 if s == 0 else 0.7)
                T.place("kick", at(bar, s), KICK_SOFT, 0.3)
        elif sec in ("verse", "verse2"):
            for s in KICK_V[ci]:
                v = 1.0 if s in (0, 8) else 0.78
                T.place("kick", at(bar, s), KICK, v)
                T.place("kick", at(bar, s), KICK_SOFT, 0.3 * v)
        elif busy:
            for s in KICK_C:
                T.place("kick", at(bar, s), KICK, 1.0 if s in (0, 8) else 0.9)
                T.place("kick", at(bar, s), KICK_SOFT, 0.3)
            if ci in (1, 3):
                T.place("kick", at(bar, 14), KICK, 0.42)
        if bar == 4:  # the intro's pickup into the verse
            T.place("kick", at(bar, 14), KICK, 0.6)

        # ── clap ──
        if groove or (sec == "intro" and bar >= 3) or (sec == "outro" and bar <= 38):
            for s in CLAP:
                v = 0.95 if s == 12 else 0.88
                if sec in ("intro", "outro"):
                    v *= 0.75
                T.place("clap", at(bar, s), CLAP_S, v, 0.04)
                if busy:
                    T.place("clap", at(bar, s), SNAP, 0.22 * v, -0.04)
            if busy and ci == 3:
                T.place("clap", at(bar, 15), CLAP_S, 0.28, 0.12)

        # ── shaker ──
        for s in range(16):
            v = SHAKER_VEL[s % 4] * {"intro": 0.7, "break": 0.55, "outro": 0.75}.get(sec, 1.0)
            T.place("shaker", at(bar, s) + T.human(0.003), SHAKER, v * (0.9 + 0.2 * T.rand.uniform()), 0.3)

        # ── woodblock ──
        if sec != "break":
            for j, (s, w, v) in enumerate(WOOD):
                smp = (WB_HI if w == "hi" else WB_LO)[(bar + j) % 2]
                T.place("wood", at(bar, s) + T.human(0.002), smp, v * (0.8 if sec in ("intro", "outro") else 1.0), -0.38 if w == "hi" else -0.2)

        # ── claves ──
        if busy or sec == "break":
            for s in CLAVE:
                T.place("claves", at(bar, s), CLV, 0.85 if s in (0, 12) else 0.7, 0.42)

        # ── congas ──
        if busy:
            for s, w, v in CONGA:
                if ci == 3 and bar in (20, 32) and s >= 12:
                    continue  # the fill takes these
                T.place("conga", at(bar, s) + T.human(0.003), CG[w], v, 0.2 if w == "hi" else 0.05)
        if bar in (12, 32):
            for s, w, v in CONGA_FILL:
                T.place("conga", at(bar, s), CG[w], v, 0.2 if w == "hi" else 0.05)

        # ── open hats ──
        if busy:
            for s in OHAT:
                T.place("ohat", at(bar, s) + T.human(0.003), OHAT_S, 0.7 if s in (6, 14) else 0.55, -0.25)

        # ── the build into the second chorus: claps in 8ths, then 16ths, rising ──
        if bar == 24:
            for s in range(0, 8, 2):
                T.place("clap", at(bar, s), CLAP_S, 0.25 + 0.04 * s, 0.05)
            for s in range(8, 16):
                T.place("clap", at(bar, s), CLAP_S, 0.4 + 0.05 * (s - 8), 0.05)

    # ── the marimba's echo: a dotted-8th ping-pong ──
    echo = J.delay(echo_send, ECHO * s16, feedback=0.3, mix=0.4, tone=5000)
    T.buses["marimba"] = T.buses["marimba"] + echo

    # ── transitions ──
    for b in (5, 13, 25, 33):
        T.place("fx", T.t(b) - 2 * T.beat, J.reverse_swell(2 * T.beat), 0.55)
    T.place("fx", T.t(1) + T.loop / J.SR - 2 * T.beat, J.reverse_swell(2 * T.beat), 0.4)  # bar 40 into bar 1
    T.place("fx", T.t(12), J.riser(T.bar, top=6500), 0.4)
    T.place("fx", T.t(23), J.riser(2 * T.bar, top=7000), 0.5)
    T.place("fx", T.t(21), J.downlifter(T.bar), 0.45)
    for b in (13, 25):
        T.place("crash", T.t(b), CRASH, 0.8, 0.1)
        T.place("impact", T.t(b), J.impact(False), 0.7)

    # ── filters: the marimba and the pad open in the intro and close in the outro ──
    bar_s = T.bar

    def mar_cut(sec_t: float) -> float:
        b = sec_t / bar_s + 1  # bar position, 1-based
        lo, hi = 700.0, 12000.0
        if b < 5:
            return lo * (hi / lo) ** (((b - 1) / 4) ** 1.6)
        if b < 37:
            return hi
        if b < 41:
            return hi * (lo / hi) ** (((b - 37) / 4) ** 0.8)
        return lo

    def pad_cut(sec_t: float) -> float:
        return max(500.0, min(6000.0, 0.45 * mar_cut(sec_t)))

    # a presence lift on the hook (a high-passed copy added back: about +4 dB above 2 kHz)
    T.buses["marimba"] = T.buses["marimba"] + 0.6 * J.butter(T.buses["marimba"], "highpass", 2000)
    T.buses["keys"] = T.buses["keys"] + 0.5 * J.butter(T.buses["keys"], "highpass", 1600)
    T.buses["marimba"] = auto_lowpass(T.buses["marimba"], mar_cut)
    T.buses["pad"] = auto_lowpass(T.buses["pad"], pad_cut)

    return T.mixdown(
        {
            "kick": -18.5,
            "bass": -19.0,
            "clap": -25.0,
            "shaker": -29.0,
            "wood": -29.5,
            "claves": -33.5,
            "conga": -31.0,
            "ohat": -35.0,
            "pad": -22.5,
            "keys": -25.0,
            "gtr": -32.0,
            "marimba": -19.0,
            "whistle": -27.0,
            "glock": -30.0,
            "fx": -33.0,
            "crash": -37.0,
            "impact": -35.0,
        },
        hall={"pad": 0.3, "marimba": 0.16, "glock": 0.22, "keys": 0.14, "whistle": 0.3, "gtr": 0.12, "clap": 0.12, "fx": 0.25, "impact": 0.2, "conga": 0.08, "wood": 0.08},
        plate={"clap": 0.22, "wood": 0.1, "claves": 0.12},
        duck={"bass": 4.5, "pad": 4.0, "keys": 2.0, "marimba": 1.5, "glock": 1.5, "gtr": 2.0, "whistle": 1.0},
        duck_release=0.15,
        hp={"marimba": 200, "keys": 180, "pad": 110, "gtr": 200, "whistle": 300, "glock": 600, "shaker": 3500, "ohat": 6000, "wood": 600,
            "claves": 900, "conga": 110, "clap": 220, "fx": 250, "crash": 3500, "kick": 28, "bass": 30},
        lp={"bass": 1500, "shaker": 11000, "ohat": 12000, "kick": 6000, "wood": 9000, "claves": 9000},
        glue=("kick", "bass", "clap"),
        master_rms=-16.0,
        ceiling=-1.3,
        hall_rt=1.9,
        master_lp=15500,
    )
