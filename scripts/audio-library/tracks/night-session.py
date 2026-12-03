"""Night Session: synthwave / retrowave in E minor at 104 BPM, written for JF Effect.

An original piece (nothing licensed from anyone), built only from synthesis in
jfdsp and this file and one CC0 recording. Synthesized: the 16th-note saw
arpeggio, the wide supersaw chords and the warm analog pad under them, the
8th-note analog bass and its sub, the singing saw lead with vibrato (and its
square double an octave down in the last chorus), the punchy kick, the big
gated-room snare (its room built and chopped short in this file), the clap,
the gated 80s toms, closed and open hats, the crash, the risers, the reverse
swells, the downlifter and the sub drops. Recorded: the concert bass drum
inside jfdsp's impact on bar 1 (VSCO-2-CE, public domain, CC0 1.0).

Harmony, one chord a bar, round and round: Em · C · G · D (i · VI · III · VII),
the D major stepping up a tone home to E minor. The chords, the scale and every
voicing are data below; `_check()` builds every pitched note of the track
(pads, warm pad, bass, sub, arpeggio, lead, lead double, toms) and refuses to
render one that leaves the scale, a held or chord-part note that leaves its
chord, or two notes sounding together a semitone (or a minor ninth / major
seventh) apart, toms included for as long as they ring. The sub never goes
under E1 (41 Hz), so phones and earbuds still carry it.

The hook is the lead's 8-bar phrase: a dotted rise through the chord (E-G-B
over Em, E-G-C over C, D-G-B over G) landing on a long note with a delayed
vibrato, then a fall A-F#-D over the D; the answer climbs to the high D over G
before falling home the same way. In the last chorus it climbs to a high E.

Form (36 bars, about 83 s, the last bar handing straight back to the first):
   1-4   intro: an impact and a soft held E in the bass land the loop (and
         open the track), then the supersaw chords and the warm pad behind a
         resonant low-pass that opens, the arpeggio already running with its
         filter opening too; the bass in 8ths from bar 3 with soft hats, a
         riser and a gated tom fill into
   5-8   drive A: a crash, kick on one and three, the gated snare on two and
         four, 8th hats, straight 8th roots in the bass, the arpeggio bright
         with a dotted-8th ping-pong echo
   9-12  drive B: four-on-the-floor, 16th hats, the bass stepping down from F#
         into each Em, the chords a little brighter
  13-16  build: open hats join, the chords and the arpeggio open wide over a
         two-bar riser; the lead teases the hook behind a low-pass that opens
         (its long notes, then the hook's own fall A-F#-D, which steps up into
         the chorus's first E); a snare roll and a reverse swell into
  17-24  chorus: a crash and a sub drop, the saw lead with the hook, the
         arpeggio an octave down (high-passed and kept bright, so its 16ths
         cut under the lead without churning the low mids), the bass pumping
         octaves over a sub, open hats on the off-beats, the clap doubling
         the snare; a tom fill out of bar 24
  25-28  breakdown: kick out, a downlifter, the warm pad up front, the lead's
         long notes alone with their echo, the bass held, the arpeggio's
         filter dipping; the snare comes back in bar 27, a riser and a 16th
         snare roll lift into
  29-35  last chorus: the biggest hit, the lead with its octave double and a
         higher answer, a second supersaw layer an octave up; from bar 35 the
         arpeggio climbs back to the intro's register and it and the chords
         close their filters to exactly where bar 1 starts
     36  outro bar: the lead's fall is over by beat 2.5, the clap, the sub and
         the open hats stop at the half, the bass holds its D then walks down
         through F#, a tom fill falls D-chord tones onto that F# and a reverse
         swell rises into bar 1, where the impact, the held E and a soft crash
         land it (the mixdown wraps the tail onto the start, so the loop has no
         seam).

The echoes (a dotted-8th ping-pong on the arpeggio and the lead) are rendered a
bar at a time and let go over an 8th after each bar line, and the chords'
releases are short where they come in fast, so nothing rings on over the next
chord a semitone away (a held B into the C chord).
"""
from __future__ import annotations

import functools
import os
import sys

import numpy as np

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import jfdsp as J  # noqa: E402

BPM = 104
BARS = 36
SEED = 10436
S16 = 60 / BPM / 4  # a 16th note, in seconds

META = {
    "slug": "night-session",
    "title": "Night Session",
    "artist": "JF Effect",
    "genres": ["synthwave"],
    "moods": ["nostalgic", "confident", "uplifting"],
    "intensity": 3,
    "bpm": BPM,
    "key": "E minor",
    "categories": ["lifestyle", "cardio", "cinematic_edit", "transformation"],
    "description": (
        "Retro synthwave with a driving arpeggio, a big gated snare and a singing saw lead that comes in "
        "for the second half. Made for late sessions, cardio, cinematic edits and before and after reveals."
    ),
    # the first chorus, where the lead comes in (bar 17)
    "preview_start": round(16 * 4 * 60 / BPM, 2),
    "loop": True,
}

# ── harmony (pitch classes; MIDI 60 = C4) ────────────────────────────────────

SCALE = {4, 6, 7, 9, 11, 0, 2}  # E natural minor: E F# G A B C D
CHORDS = [  # one a bar, round and round
    ("Em", {4, 7, 11}),
    ("C", {0, 4, 7}),
    ("G", {7, 11, 2}),
    ("D", {2, 6, 9}),
]
# the supersaw chords, close voice-leading around G4 (common tones held)
VOICING = [
    [64, 67, 71],  # E4 G4 B4
    [64, 67, 72],  # E4 G4 C5
    [62, 67, 71],  # D4 G4 B4
    [62, 66, 69],  # D4 F#4 A4
]
# the warm pad underneath: open root-fifth-octave shapes, no thirds down low
WARM = [
    [52, 59, 64],  # E3 B3 E4
    [48, 55, 60],  # C3 G3 C4
    [50, 55, 62],  # D3 G3 D4
    [50, 57, 62],  # D3 A3 D4
]
ROOT = [40, 36, 43, 38]  # the bass: E2 · C2 · G2 · D2
# the sub under the choruses: an octave under the bass only where that stays at E1 (41 Hz) or above
SUB = [r - 12 if r - 12 >= 28 else r for r in ROOT]  # E1 · C2 · G1 · D2
WALK = 42  # F#2: the D bar's last 8th, stepping down into the next E

# The arpeggio walks the voicing and its octave (6 chord tones) in 16ths.
ARP_IDX = [0, 1, 2, 3, 4, 3, 2, 1, 0, 1, 2, 3, 5, 4, 3, 2]

# The lead: (bar in the 8-bar phrase, beat, beats long, MIDI). Held notes are chord tones,
# the 8th-note passing tones (A5 over Em and G) are scale tones a step from a chord tone.
HOOK = [
    # Em
    (0, 0.0, 0.75, 76), (0, 0.75, 0.75, 79), (0, 1.5, 2.5, 83),
    # C
    (1, 0.0, 0.75, 76), (1, 0.75, 0.75, 79), (1, 1.5, 2.5, 84),
    # G
    (2, 0.0, 0.75, 74), (2, 0.75, 0.75, 79), (2, 1.5, 2.5, 83),
    # D
    (3, 0.0, 1.5, 81), (3, 1.5, 1.0, 78), (3, 2.5, 1.5, 74),
]
ANSWER_1 = [
    (4, 0.0, 0.75, 76), (4, 0.75, 0.75, 79), (4, 1.5, 1.5, 83), (4, 3.0, 0.5, 81), (4, 3.5, 0.5, 79),
    (5, 0.0, 2.0, 76), (5, 2.0, 1.0, 79), (5, 3.0, 1.0, 84),
    (6, 0.0, 2.0, 83), (6, 2.0, 1.0, 86), (6, 3.0, 0.5, 83), (6, 3.5, 0.5, 81),
    (7, 0.0, 1.5, 81), (7, 1.5, 1.0, 78), (7, 2.5, 1.5, 74),
]
# the last chorus's answer climbs higher, to E6 over Em and C, D6 over G, and its fall is
# quicker (over by beat 2.5), so the outro bar thins out before the loop comes round
ANSWER_2 = [
    (4, 0.0, 0.75, 79), (4, 0.75, 0.75, 83), (4, 1.5, 2.5, 88),
    (5, 0.0, 2.0, 84), (5, 2.0, 1.0, 88), (5, 3.0, 1.0, 84),
    (6, 0.0, 2.0, 86), (6, 2.0, 1.0, 83), (6, 3.0, 1.0, 79),
    (7, 0.0, 1.0, 81), (7, 1.0, 0.5, 78), (7, 1.5, 1.0, 74),
]
# the build's tease: the hook's long notes, then its own fall A-F#-D, which ends on the D a tone
# under the chorus's first E (the lead glides up into it)
TEASE = [
    (0, 1.5, 2.5, 83),
    (1, 1.5, 2.5, 84),
    (2, 1.5, 2.5, 83),
    (3, 0.0, 1.5, 81), (3, 1.5, 1.0, 78), (3, 2.5, 1.5, 74),
]
# the breakdown: only the hook's long notes, echoed
DRIFT = [
    (0, 1.5, 2.5, 83),
    (1, 1.5, 2.5, 84),
    (2, 1.5, 2.5, 83),
    (3, 0.0, 2.0, 81), (3, 2.0, 2.0, 78),
]
# Tom fills, (16th step, MIDI): every hit a D-chord tone or B (no semitone against the D chord,
# the bass or the lead). The out fill falls A3 F#3 D3 B2 A2 onto F#2, the bass's walk note.
TOM_FILL = [(8, 57), (10, 54), (12, 50), (13, 47), (14, 45), (15, 42)]
TOM_INTRO = [(8, 57), (10, 54), (12, 50), (14, 45)]  # A3 F#3 D3 A2
TOM_GATE, TOM_TC = 0.16, 0.02  # the gate holds 0.16 s, then closes with a 20 ms time constant
TOM_GATE_LAST, TOM_TC_LAST = 0.1, 0.012  # a fill's last hit is cut before the bar line


def tom_ring(step: int) -> float:
    """How long a tom on this 16th step rings, in 16ths (gate + three time constants)."""
    gate, tc = (TOM_GATE_LAST, TOM_TC_LAST) if step == 15 else (TOM_GATE, TOM_TC)
    return (gate + 3 * tc) / S16


# ── drums (16th steps in a bar) ──────────────────────────────────────────────

KICK_STEPS = {
    "A": [0, 8],
    "A_end": [0, 8, 14],
    "four": [0, 4, 8, 12],
    "fill": [0, 4, 8],  # a tom fill takes the last beat
    "half": [0, 8],
}
SNARE_STEPS = [4, 12]  # two and four
HAT_VEL = [1.0, 0.45, 0.72, 0.5]  # per 16th inside a beat
OPEN_HATS = [2, 6, 10, 14]  # the off-beat 8ths


def section(bar: int) -> str:
    if bar <= 4:
        return "intro"
    if bar <= 8:
        return "A"
    if bar <= 12:
        return "B"
    if bar <= 16:
        return "build"
    if bar <= 24:
        return "chorus"
    if bar <= 28:
        return "break"
    return "chorus2"


def chord_index(bar: int) -> int:
    return (bar - 1) % 4


def lead_lines() -> list[tuple[str, int, float, float, float]]:
    """Every lead note: (part, first bar of its phrase + bar, beat, beats, midi)."""
    out = []
    for b, beat, dur, m in TEASE:
        out.append(("lead", 13 + b, beat, dur, m))
    for b, beat, dur, m in HOOK + ANSWER_1:
        out.append(("lead", 17 + b, beat, dur, m))
    for b, beat, dur, m in DRIFT:
        out.append(("lead", 25 + b, beat, dur, m))
    for b, beat, dur, m in HOOK + ANSWER_2:
        out.append(("lead", 29 + b, beat, dur, m))
        out.append(("lead_low", 29 + b, beat, dur, m - 12))
    return out


def arp_octave(bar: int) -> int:
    """High in the first half and the breakdown; an octave down under the lead, back up for the
    last two bars as the filter closes, so bar 36 hands bar 1 the arpeggio in its own register."""
    if bar >= BARS - 1:
        return 0
    return -12 if section(bar) in ("chorus", "chorus2") else 0


def arp_tones(bar: int) -> list[int]:
    v = VOICING[chord_index(bar)]
    tones = v + [m + 12 for m in v]
    return [m + arp_octave(bar) for m in tones]


def bass_line(bar: int) -> list[tuple[int, float, int, float]]:
    """(16th step, 16ths long, midi, gain) for the bar's bass."""
    sec = section(bar)
    ci = chord_index(bar)
    r = ROOT[ci]
    if bar == 1:
        return [(0, 15.6, r, 0.5)]  # where the loop lands: a soft held E under the impact
    if sec == "intro" and bar < 3:
        return []
    if sec == "break" and bar <= 26:
        return [(0, 15.6, r, 0.85)]  # held
    if bar == BARS:
        # the outro bar: the octave pump for two beats, the D held, then the walk down into bar 1's E
        return [(0, 1.8, r, 1.0), (2, 1.8, r + 12, 0.82), (4, 1.8, r, 1.0), (6, 1.8, r + 12, 0.82), (8, 5.6, r, 0.85), (14, 1.8, WALK, 0.8)]
    notes = []
    for k in range(8):
        step = 2 * k
        m = r
        g = 1.0 if k % 2 == 0 else 0.82
        if sec in ("chorus", "chorus2") and k % 2 == 1:
            m = r + 12  # the octave pump on the off-beats
        if ci == 3 and k == 7 and sec in ("B", "build", "chorus", "chorus2"):
            m = WALK  # step down into the E
        notes.append((step, 1.8, m, g))
    return notes


def sub_len(bar: int) -> int:
    """The chorus sub's length in 16ths (it stops at the half in the outro bar)."""
    return 8 if bar == BARS else 16


def _dist(a: int, b: int) -> int:
    d = (a - b) % 12
    return min(d, 12 - d)


def _events() -> list[tuple[str, float, float, int, bool]]:
    """Every pitched note in the track: (part, start in 16ths from bar 1, 16ths long, midi, held)."""
    ev = []
    for bar in range(1, BARS + 1):
        ci = chord_index(bar)
        s0 = (bar - 1) * 16
        for m in VOICING[ci]:
            ev.append(("pad", s0, 16, m, True))
        if section(bar) == "chorus2" and bar < 35:
            for m in VOICING[ci]:
                ev.append(("pad_hi", s0, 16, m + 12, True))
        for m in WARM[ci]:
            ev.append(("warm", s0, 16, m, True))
        for step, dur, m, _ in bass_line(bar):
            ev.append(("bass", s0 + step, dur, m, True))
        if section(bar) in ("chorus", "chorus2"):
            ev.append(("sub", s0, sub_len(bar), SUB[ci], True))
        tones = arp_tones(bar)
        for step in range(16):
            ev.append(("arp", s0 + step, 1, tones[ARP_IDX[step]], False))
    for part, bar, beat, dur, m in lead_lines():
        ev.append((part, (bar - 1) * 16 + beat * 4, dur * 4, m, dur >= 1.0))
    for bar, fill in ((4, TOM_INTRO), (24, TOM_FILL), (36, TOM_FILL)):
        for step, m in fill:
            ev.append(("tom", (bar - 1) * 16 + step, tom_ring(step), m, False))
    return ev


def _check():
    for name, pcs in CHORDS:
        assert pcs <= SCALE, name
    for ci, (name, pcs) in enumerate(CHORDS):
        for v in (VOICING[ci], WARM[ci]):
            assert all(m % 12 in pcs for m in v), name
    assert [r % 12 for r in ROOT] == [4, 0, 7, 2]  # each chord's root
    assert [s % 12 for s in SUB] == [4, 0, 7, 2] and all(J.mtof(s) >= 40 for s in SUB)
    assert WALK % 12 in CHORDS[3][1]
    ev = _events()
    for part, start, dur, m, held in ev:
        pc = m % 12
        assert pc in SCALE, (part, start, m)
        bar = int(start // 16) + 1
        name, pcs = CHORDS[chord_index(bar)]
        if part in ("pad", "pad_hi", "warm", "bass", "sub", "arp") or held:
            # chord parts and every held lead note sit in the chord of each bar they sound in
            last = int((start + dur - 1e-6) // 16) + 1
            for b in range(bar, last + 1):
                assert pc in CHORDS[chord_index(b)][1], (part, start, m, CHORDS[chord_index(b)][0])
        elif part.startswith("lead") and pc not in pcs:
            # a short passing tone: an 8th or less, off the downbeat, a step from a chord tone
            assert dur <= 2 and start % 16 != 0, (part, start, m)
            assert any(_dist(pc, c) in (1, 2) for c in pcs), (part, start, m)
        if part == "tom":
            # a tom rings out inside its own bar (the next bar's chord can't catch it)
            assert start + dur <= bar * 16, (part, start, m)
    # nothing that sounds on (held notes and ringing toms) sits a semitone (or a major 7th /
    # minor 9th) from anything sounding with it
    sounding = [e for e in ev if e[4] or e[0] == "tom"]
    sounding.sort(key=lambda e: e[1])
    for i, a in enumerate(sounding):
        for b in sounding[i + 1 :]:
            if b[1] >= a[1] + a[2]:
                break
            assert _dist(a[3], b[3]) != 1, (a, b)


# ── sounds ───────────────────────────────────────────────────────────────────


@functools.lru_cache(maxsize=None)
def supersaw(midis: tuple[int, ...], dur: float, a: float, r: float) -> np.ndarray:
    return J.supersaw(list(midis), dur, voices=7, detune=0.16, cutoff=12000, a=a, r=r, s=0.8)


@functools.lru_cache(maxsize=None)
def warm_pad(midis: tuple[int, ...], dur: float, cutoff: float) -> np.ndarray:
    """jfdsp's soft pad, made wide by two copies 12 cents apart panned left and right instead of its
    Haas delay (a delayed copy comb-filters the low mids when a phone sums it to mono; two copies a
    few cents apart only drift against each other, the way a chorus does)."""
    out = np.zeros((int(dur * J.SR), 2), np.float32)
    for det, pan in ((-0.06, -0.4), (0.06, 0.4)):
        y = J.pad([m + det for m in midis], dur, cutoff=cutoff, a=0.08, r=0.18, warmth=0.6)[:, 0]
        out += J.stereo(y) * J.pan_gain(pan)
    return (out * 0.5**0.5).astype(np.float32)


@functools.lru_cache(maxsize=None)
def arp(midi: int, cutoff: int, dur: float) -> np.ndarray:
    return J.arp_note(midi, dur, cutoff=float(cutoff))


@functools.lru_cache(maxsize=None)
def bass_note(midi: int, dur: float, cutoff: int) -> np.ndarray:
    """The analog 8th bass: jfdsp's filter-enveloped saw with a sine on the root for body."""
    x = J.pluck_bass(midi, dur, cutoff=float(cutoff))
    n = len(x)
    body = J.sine(J.mtof(midi), n) * J.adsr(n, 0.004, 0.2, 0.7, 0.03) * 0.55
    return (x + body).astype(np.float32)


@functools.lru_cache(maxsize=None)
def lead_note(midi: float, dur: float, glide_from: float | None, cutoff: int, kind: str) -> np.ndarray:
    return J.lead(midi, dur, kind=kind, glide_from=glide_from, vib=0.011, cutoff=float(cutoff))


@functools.lru_cache(maxsize=None)
def tom80(midi: int, last: bool = False) -> np.ndarray:
    """jfdsp's tom, gated like an 80s tom: a big body cut off after a fraction of a beat
    (a fill's last hit sooner, so it never rings over the next bar's chord)."""
    gate, tc = (TOM_GATE_LAST, TOM_TC_LAST) if last else (TOM_GATE, TOM_TC)
    x = J.tom(midi)
    n = len(x)
    t = np.arange(n) / J.SR
    g = np.where(t < gate, 1.0, np.exp(-(t - gate) / tc))
    return (x * g).astype(np.float32)


def gated_snare(seed: int) -> np.ndarray:
    """The 80s gated-reverb snare: jfdsp's snare in a small bright room, the room held at full size
    for 0.3 s and then chopped short (the gate closes with a 12 ms time constant), so it is huge and
    then gone. The room lives in the sample, so the snare needs no hall and only a touch of plate."""
    dry = J.stereo(J.snare("gated"))
    pad = np.zeros((int(0.25 * J.SR), 2), np.float32)  # room to ring past the dry hit before the gate
    dry = np.concatenate([dry, pad])
    room = J.convolve(dry, J.hall_ir(0.8, 2.0, 200, 8000, 0.006, seed=seed))
    t = np.arange(len(room)) / J.SR
    # the room pushed up as it decays (the compressor in front of the gate), so it holds a plateau
    # a few dB under the crack, then gated
    lift = np.minimum(1.0 + t / 0.1, 2.2)[:, None]
    g = np.where(t < 0.3, 1.0, np.exp(-(t - 0.3) / 0.012))[:, None]
    y = (dry + 0.3 * room * lift) * g
    y = y[: int(0.42 * J.SR)]
    return J.fade(J.normalize(y, 0.95), 0.0005, 0.01)


KICK = J.kick("house")
KICK_LOW = J.kick("soft")
SNARE_G = [gated_snare(21 + k) for k in range(3)]
SNARE_T = J.snare("tight")
CLAP = J.clap(0.12)
CRASH = J.crash(1.6)


class Lane:
    """A stretch of bars rendered on its own (so it can be filtered or echoed as a whole) and then placed."""

    def __init__(self, T: J.Track, first: int, last: int, tail: float = 1.5):
        self.T = T
        self.first = first
        self.at = T.t(first)
        self.bars_len = int(round((last - first + 1) * T.bar * J.SR))  # samples up to the last bar line
        self.x = np.zeros((int(((last - first + 1) * T.bar + tail) * J.SR), 2), np.float32)

    def put(self, at: float, y: np.ndarray, gain: float = 1.0, pan: float = 0.0):
        y = J.stereo(np.asarray(y, np.float32))
        i = int(round((at - self.at) * J.SR))
        k = min(len(y), len(self.x) - i)
        if k > 0:
            self.x[i : i + k] += y[:k] * J.pan_gain(pan) * gain

    def sweep(self, f_start: float, f_line: float, q: float = 1.0, curve: float = 1.2) -> np.ndarray:
        """A low-pass sweep whose cutoff is f_start at the lane's start and exactly f_line at its last
        bar line (jfdsp's sweep runs over the whole lane, tail included, so the far end is aimed
        past f_line to put f_line on the bar line; the tail then carries on the same way)."""
        if f_start == f_line:
            return J.butter(self.x, "lowpass", f_start)
        p = (self.bars_len / (len(self.x) - 1)) ** curve
        f_end = f_start * (f_line / f_start) ** (1 / p)
        return J.sweep_lowpass(self.x, f_start, f_end, q=q, curve=curve)


def bar_echo(x: np.ndarray, T: J.Track, feedback: float, mix: float, tone: float) -> np.ndarray:
    """A dotted-8th ping-pong echo of one bar's notes that lets go over an 8th after the bar line,
    so no echo rings on into the next chord (a held B over the C chord would rub a semitone)."""
    e = J.delay(x, 3 * T.sixteenth, feedback=feedback, mix=mix, tone=tone)
    n = len(e)
    i = int(round(T.bar * J.SR))
    k = int(round(2 * T.sixteenth * J.SR))
    env = np.zeros(n, np.float32)
    env[:i] = 1.0
    env[i : i + k] = np.cos(np.linspace(0, np.pi / 2, k)) ** 2
    return e * env[:, None]


# Pads, section by section: (first, last, low-pass at the start, low-pass at the last bar line,
# attack, gain, warm-pad cutoff, warm gain). The last lane closes to 650 Hz on the bar line, where
# bar 1's opens from.
PAD_PLAN = [
    (1, 4, 650, 3400, 0.35, 1.0, 1400, 1.0),
    (5, 8, 3200, 3200, 0.03, 0.85, 1300, 0.7),
    (9, 12, 3800, 3800, 0.03, 0.9, 1400, 0.7),
    (13, 16, 3000, 7500, 0.03, 1.0, 1700, 0.8),
    (17, 24, 6500, 6500, 0.02, 1.0, 1800, 0.85),
    (25, 28, 2200, 3600, 0.3, 0.8, 2000, 1.25),
    (29, 34, 7000, 7000, 0.02, 1.05, 1900, 0.9),
    (35, 36, 7000, 650, 0.02, 1.0, 1700, 0.85),
]
ARP_OPEN = 4200  # the arpeggio's filter at the top of the build, kept in the choruses
ARP_UNDER_LEAD = 1.4  # the octave-down arpeggio's gain (+3 dB, giving back what the high-pass takes)


def arp_cutoff(bar: int, step: int) -> float:
    """The arpeggio's filter: opening through the intro and the build, open in the choruses, dipping
    in the breakdown, closing over bars 35-36 to where bar 1 starts."""
    p = lambda first, n: ((bar - first) * 16 + step) / (n * 16)  # noqa: E731
    if bar <= 4:
        return 650 * (2700 / 650) ** p(1, 4)
    if bar <= 8:
        return 2700
    if bar <= 12:
        return 3100
    if bar <= 16:
        return 3100 * (ARP_OPEN / 3100) ** p(13, 4)
    if bar <= 24:
        return ARP_OPEN
    if bar <= 26:
        return 1500
    if bar <= 28:
        return 1500 * (3200 / 1500) ** p(27, 2)
    if bar <= 34:
        return ARP_OPEN
    return ARP_OPEN * (650 / ARP_OPEN) ** p(35, 2)


# ── the track ────────────────────────────────────────────────────────────────


def render() -> np.ndarray:
    _check()
    T = J.Track(bpm=BPM, bars=BARS, seed=SEED)
    s16 = T.sixteenth

    # ── pads: each section rendered as a lane, then filtered as a whole ──
    for first, last, f0, f1, a, g, wcut, wg in PAD_PLAN:
        lane = Lane(T, first, last)
        warm = Lane(T, first, last)
        hi = Lane(T, first, last)
        # the old chord lets go as the new one comes in: a short release under a fast attack, a
        # longer crossfade where the chords swell in slowly (intro, breakdown)
        r = 0.3 if a >= 0.2 else 0.14
        for bar in range(first, last + 1):
            ci = chord_index(bar)
            t0 = T.t(bar)
            lane.put(t0, supersaw(tuple(VOICING[ci]), round(T.bar + r - 0.02, 4), a, r))
            warm.put(t0, warm_pad(tuple(WARM[ci]), round(T.bar + 0.16, 4), float(wcut)))
            if section(bar) == "chorus2" and bar < 35:
                hi.put(t0, supersaw(tuple(m + 12 for m in VOICING[ci]), round(T.bar + r - 0.02, 4), a, r))
        T.place("pad", lane.at, lane.sweep(f0, f1), g)
        T.place("warm", warm.at, warm.x, wg)
        if np.abs(hi.x).max() > 0:
            T.place("pad", hi.at, J.butter(hi.x, "lowpass", 6000), 0.32)

    # ── arpeggio: 16ths on the chord tones, with a dotted-8th ping-pong echo ──
    for bar in range(1, BARS + 1):
        lane = Lane(T, bar, bar, tail=2.0)
        tones = arp_tones(bar)
        t0 = T.t(bar)
        for step in range(16):
            m = tones[ARP_IDX[step]]
            cut = int(round(arp_cutoff(bar, step) / 25) * 25)
            g = 1.0 if step % 4 == 0 else (0.8 if step % 2 == 0 else 0.66)
            pan = -0.22 if step % 2 else 0.22
            lane.put(t0 + step * s16, arp(m, cut, round(s16 * 0.92, 4)), g, pan)
        x = lane.x + bar_echo(lane.x, T, feedback=0.33, mix=0.42, tone=3200)
        if arp_octave(bar) < 0:
            # an octave down under the lead: high-passed clear of the bass's octaves and the warm
            # pad's roots, so what's left is the 16ths' bite
            x = J.butter(x, "highpass", 300) * ARP_UNDER_LEAD
        T.place("arp", t0, x)

    # ── bass: 8th notes on the roots (octave pump in the choruses) and a sub under the choruses ──
    for bar in range(1, BARS + 1):
        sec = section(bar)
        ci = chord_index(bar)
        t0 = T.t(bar)
        cut = {"intro": 520, "A": 850, "B": 1000, "build": 1200, "chorus": 1500, "break": 700, "chorus2": 1600}[sec]
        if sec == "break" and bar >= 27:
            cut = 700 + (bar - 26) * 350
        for step, dur, m, g in bass_line(bar):
            y = bass_note(m, round(dur * s16, 4), cut)
            if bar == 1:
                y = J.fade(y, 0.0, 1.4)  # the landing note dies away under the intro
            T.place("bass", t0 + step * s16, y, g * (0.7 if sec == "intro" and bar > 1 else 1.0))
        if sec in ("chorus", "chorus2"):
            T.place("sub", t0, J.sub(SUB[ci], sub_len(bar) * s16 - 0.01, drive=1.3), 1.0)

    # ── lead: legato notes glide from the one before; a slight detuned double for width ──
    lead_lanes = {bar: Lane(T, bar, bar, tail=2.0) for bar in range(13, BARS + 1)}
    prev: dict[str, tuple[float, float]] = {}
    for part, bar, beat, dur, m in lead_lines():
        at = T.t(bar, beat)
        sec = section(bar)
        glide = None
        if part in prev and abs(prev[part][1] - at) < 1e-6 and prev[part][0] != m:
            glide = prev[part][0]
        prev[part] = (m, at + dur * T.beat)
        secs = round(dur * T.beat - 0.01, 4)
        lead_lane = lead_lanes[bar]
        if part == "lead":
            cut = {"build": 3000, "break": 2400, "chorus": 3400}.get(sec, 3900)
            g = 0.75 if sec == "break" else 1.0
            for det, pan in ((-0.06, -0.28), (0.06, 0.28)):
                lead_lane.put(at, lead_note(m + det, secs, None if glide is None else glide + det, cut, "saw"), g, pan)
        else:
            lead_lane.put(at, lead_note(float(m), secs, None if glide is None else float(glide), 1800, "square"), 0.42)
    tease = Lane(T, 13, 16, tail=2.0)
    for bar, lane in lead_lanes.items():
        if np.abs(lane.x).max() == 0:
            continue
        # the tease and the breakdown's long notes get a deeper echo
        deep = section(bar) in ("break", "build")
        e = bar_echo(lane.x, T, feedback=0.45 if deep else 0.36, mix=0.5 if deep else 0.3, tone=3000)
        if section(bar) == "build":
            tease.put(lane.at, lane.x + e)
        else:
            T.place("lead", lane.at, lane.x + e)
    # the tease sits behind a low-pass that opens 900 → 2400 Hz across the build
    T.place("lead", tease.at, tease.sweep(900, 2400, q=0.8, curve=1.0), 0.55)

    # ── drums ──
    for bar in range(1, BARS + 1):
        sec = section(bar)
        t0 = T.t(bar)

        # kick
        if sec == "intro" or (sec == "break" and bar <= 26):
            kicks = []
        elif sec == "A":
            kicks = KICK_STEPS["A_end" if bar == 8 else "A"]
        elif bar in (24, 36):
            kicks = KICK_STEPS["fill"]
        elif bar == 27:
            kicks = KICK_STEPS["half"]
        else:
            kicks = KICK_STEPS["four"]
        for k in kicks:
            v = 1.0 if k in (0, 8) else 0.9
            T.place("kick", t0 + k * s16, KICK, v)
            T.place("kick", t0 + k * s16, KICK_LOW, 0.35 * v)

        # the gated snare on two and four
        drums_on = sec not in ("intro",) and not (sec == "break" and bar <= 26)
        if drums_on:
            for j, s in enumerate(SNARE_STEPS):
                if s == 12 and bar in (16, 24, 36):
                    continue  # the roll / tom fill takes beat four
                T.place("snare", t0 + s * s16, SNARE_G[(bar + j) % 3], 1.0)
                if sec in ("chorus", "chorus2") and bar != BARS:
                    T.place("clap", t0 + s * s16 + 0.003, CLAP, 0.8)
        if bar in (16, 28):
            # a 16th snare roll climbing into the chorus
            start = 8
            for j, step in enumerate(range(start, 16)):
                T.place("snare", t0 + step * s16, SNARE_T, 0.35 + 0.08 * j)
        if bar == 26:
            T.place("snare", t0 + 12 * s16, SNARE_G[0], 0.7)  # the snare comes back on the bar before

        # toms
        fill = TOM_INTRO if bar == 4 else (TOM_FILL if bar in (24, 36) else [])
        for j, (step, m) in enumerate(fill):
            T.place("toms", t0 + step * s16, tom80(m, step == 15), 0.75 + 0.05 * j, 0.35 - 0.12 * j)

        # hats
        if sec == "intro":
            hat_steps = list(range(0, 16, 2)) if bar >= 3 else []
        elif sec == "A":
            hat_steps = list(range(0, 16, 2))
        elif sec == "break":
            hat_steps = [] if bar <= 26 else (list(range(0, 16, 2)) if bar == 27 else list(range(16)))
        else:
            hat_steps = list(range(16))
        if bar in (4, 24, 36):
            hat_steps = [s for s in hat_steps if s < 8]
        for s in hat_steps:
            v = HAT_VEL[s % 4]
            g = v * (0.85 + 0.25 * T.rand.uniform()) * (0.55 if sec == "intro" else 1.0)
            T.place("hats", t0 + s * s16 + T.human(0.003), J.hat(0.024 if v < 0.6 else 0.032), g, 0.2 if s % 2 else 0.1)
        if sec in ("chorus", "chorus2") or (sec == "build" and bar >= 15):
            for s in OPEN_HATS:
                if bar in (24, 36) and s >= 8:
                    continue
                T.place("ohat", t0 + s * s16, J.hat(0.12), 0.75 if s in (6, 14) else 0.6, -0.25)

        if bar in (1, 5, 9, 13, 17, 21, 25, 29, 33):
            # bar 1's lands bar 36's tom fill as the loop comes round
            T.place("crash", t0, CRASH, 1.0 if bar in (17, 29) else (0.6 if bar == 1 else 0.75), 0.15)

    # ── transitions ──
    T.place("boom", T.t(1), J.impact(False), 0.45)  # where the loop lands (and the track opens)
    T.place("fx", T.t(4), J.riser(T.bar), 0.55)
    T.place("fx", T.t(4, 2.5), J.reverse_swell(1.5 * T.beat), 0.35)
    T.place("fx", T.t(15), J.riser(2 * T.bar), 0.7)
    T.place("fx", T.t(16, 2), J.reverse_swell(2 * T.beat), 0.45)
    T.place("boom", T.t(17), J.sub_drop(1.6), 0.9)
    T.place("fx", T.t(25), J.downlifter(2 * T.bar), 0.45)
    T.place("fx", T.t(27), J.riser(2 * T.bar), 0.75)
    T.place("fx", T.t(28, 2), J.reverse_swell(2 * T.beat), 0.5)
    T.place("boom", T.t(29), J.sub_drop(1.8), 1.0)
    T.place("fx", T.t(36, 2.5), J.reverse_swell(1.5 * T.beat), 0.4)  # round the loop into bar 1

    return T.mixdown(
        {
            "kick": -19.5,
            "snare": -20.0,
            "clap": -28.0,
            "toms": -31.0,
            "hats": -29.5,
            "ohat": -34.0,
            "crash": -33.5,
            "bass": -19.5,
            "sub": -25.0,
            "pad": -19.5,
            "warm": -23.0,
            "arp": -20.5,
            "lead": -21.0,
            "fx": -31.0,
            "boom": -31.0,
        },
        hall={"pad": 0.14, "warm": 0.22, "arp": 0.12, "lead": 0.26, "toms": 0.12, "fx": 0.3, "crash": 0.1},
        plate={"snare": 0.15, "clap": 0.3, "toms": 0.4},
        duck={"bass": 4.0, "sub": 5.0, "pad": 2.5, "warm": 2.5, "arp": 1.5, "lead": 0.8},
        duck_release=0.18,
        hp={"pad": 170, "warm": 90, "arp": 220, "lead": 220, "hats": 6000, "ohat": 5000, "snare": 120, "clap": 300, "toms": 60, "crash": 2800, "fx": 160, "kick": 30, "bass": 30, "sub": 25},
        lp={"hats": 12000, "ohat": 12000, "sub": 180, "kick": 6500, "bass": 3200},
        glue=("kick", "bass", "snare", "clap", "toms"),
        master_rms=-14.5,
        ceiling=-1.2,
        hall_rt=2.6,
        master_lp=15500,
    )
