"""Red Line: dark warehouse techno in F minor at 132 BPM, written for JF Effect.

An original piece (nothing licensed from anyone). It is built only from what
jfdsp synthesizes and the CC0 recordings it ships with: the long techno kick
and the rumble made from it (the kick sent through a dark synthetic room,
low-passed, driven and pumped by the kick itself, the way a warehouse track's
low end is made), the detuned-saw reese riff and its octave double, the
reese drone held on F under the breakdown, the analog pad, the short driven
supersaw stab with its ping-pong echo, the clap, a tight snare roll, closed and open hats, rims,
toms, a crash, risers, a swept noise wash, a downlifter, reverse swells and
the impact (the CC0 concert bass drum with a sub drop under it).

Harmony is an F minor pedal, as the genre does it: the riff only ever plays
F2 and A-flat2, the rumble sits on the kick's own pitch (about 44 Hz, F1),
and the reese drone under the breakdown and the build holds F2 too, so the
low end is one clean F series (F1, F2, F3) all the way through. Only the pad
moves, Fm · Fm · Db/F · Eb/F (i · i · VI · VII over the F pedal), and the
riff stays on F with the drone.
The scale, the chords, every voicing and every drum and riff step are data
below; `_check()` collects every pitched note the track plays and refuses to
render one outside F natural minor, two notes sounding together a semitone
(or a major seventh / minor ninth) apart, or any sustained notes under C3
stacked at anything but a unison, octave, fourth or fifth.

The hook is the riff: a hypnotic two-bar figure of 16th-note stabs that
dodges the kick (steps 2-3, 7, 10-11, 14), one note in the intro and the
drop-outs, two notes (the A-flat answering on step 7 and closing every
second bar) in the grooves and the peak. It never changes its notes much;
it changes its filter, which opens and closes section by section through a
resonant low-pass.

Form (48 bars, about 87 s, the last bar running straight back into the first):
   1-4   intro: kick and rumble, closed hats on the off-beats, the riff
         dark (a low-pass at 400 Hz) starting to open
   5-8   intro 2: quiet 16th hats join, the riff opens further, a one-bar
         riser into
   9-16  groove A: a crash, the clap on two and four, open hats on the
         off-beats over driving 16th hats, the riff opening to 1.7 kHz;
         a tom fill and a riser out of bar 16
  17-24  groove B: the riff turns two-note and drops its filter to open it
         again with more resonance, syncopated rims join; a
         reverse swell into
  25-28  breakdown: the kick stops, a crash and a two-bar downlifter, the
         pad moves Fm · Fm · Db/F · Eb/F over one long reese drone on F,
         the riff alone and resonant, only soft hats
  29-32  build: the kick comes back, a four-bar riser and a swept noise wash,
         the pad goes round again over the drone (a little lower now),
         claps in 8ths then a soft 16th clap-and-snare roll, the kick
         drops out for the last two beats; the build stays under the drop
  33-40  peak: a crash and the impact, everything in, the riff two-note with
         its octave double and fully open, a short Fm stab with a dotted
         echo answering it, a quiet Fm pad behind; the riff's filter closes
         a little in the second half; a tom fill out of bar 40 (the stab's
         second hit steps aside for it)
  41-44  outro: a downlifter, the stab and pad gone, the riff back to one
         note and its filter closing
  45-48  outro 2: claps and open hats out, the hats thinning, the riff
         closing to 400 Hz, a tom fill and a reverse swell lead round into
         bar 1 (the mixdown wraps the tail onto the start, so the loop has
         no seam).
"""
from __future__ import annotations

import functools
import os
import sys

import numpy as np

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import jfdsp as J  # noqa: E402

BPM = 132
BARS = 48
SEED = 13248
SR = J.SR

META = {
    "slug": "red-line",
    "title": "Red Line",
    "artist": "JF Effect",
    "genres": ["techno"],
    "moods": ["dark", "focused", "aggressive"],
    "intensity": 4,
    "bpm": BPM,
    "key": "F minor",
    "categories": ["heavy_day", "volume", "cardio"],
    "description": (
        "Dark warehouse techno with a long rumbling kick, claps on two and four and a hypnotic riff "
        "that slowly opens up. Made for heavy days, high-volume sessions and conditioning work."
    ),
    # the drop (bar 33): impact, full riff with its octave double and the stab
    "preview_start": round(32 * 4 * 60 / BPM, 2),
    "loop": True,
}

# ── harmony (MIDI 60 = C4) ───────────────────────────────────────────────────

SCALE = {5, 7, 8, 10, 0, 1, 3}  # F natural minor: F G Ab Bb C Db Eb
F2, AB2, DB2, EB2, C3 = 41, 44, 37, 39, 48

CHORDS = {
    "Fm": {5, 8, 0},
    "Db": {1, 5, 8},
    "Eb": {3, 7, 10},
}
PAD_VOICING = {  # close voice-leading around A-flat 3
    "Fm": [53, 56, 60],  # F3 Ab3 C4
    "Db": [53, 56, 61],  # F3 Ab3 Db4 (Db over F)
    "Eb": [55, 58, 63],  # G3 Bb3 Eb4 (Eb over F)
}
# the drone is an F pedal under every chord: a moving root an octave under the
# riff's F2 clustered whole tones and thirds below 90 Hz
DRONE_ROOT = {"Fm": F2, "Db": F2, "Eb": F2}
DRONE_GAIN = ((25, 1.0), (29, 0.7))  # (from bar, gain): lower once the kick is back
BREAK_CHORDS = ["Fm", "Fm", "Db", "Eb"]  # bars 25-28, and again 29-32
STAB = [53, 56, 60]  # the peak's Fm stab

# ── drums (16th steps in a bar) ──────────────────────────────────────────────

KICK_FOUR = [0, 4, 8, 12]  # four on the floor
KICK_GAP = [0, 4]  # bar 32: the kick stops for the roll
CLAP_STEPS = [4, 12]  # two and four
CLAP_8THS = [0, 2, 4, 6, 8, 10, 12, 14]
OFFBEATS = [2, 6, 10, 14]  # the off-beat hats
HAT16_VEL = [0.42, 0.26, 0.72, 0.32]  # closed 16ths, by position inside a beat
RIM_STEPS = [(3, 0.8), (6, 0.6), (13, 0.75)]  # a syncopated rim figure that dodges the kick
TOM_FILL = [(13, C3), (14, AB2), (15, F2)]  # C3 Ab2 F2, a falling fill
STAB_STEPS = ([6], [6, 14])  # a two-bar call on the off-beats
STAB_FILL_BAR = 40  # the tom fill's bar: the stab's step-14 answer drops out so the fill speaks

# ── the riff: (16th step, 16ths long, midi) ──────────────────────────────────

RIFF_ONE = [(2, 1, F2), (3, 1, F2), (7, 2, F2), (10, 1, F2), (11, 1, F2), (14, 2, F2)]
RIFF_TWO = (
    [(2, 1, F2), (3, 1, F2), (7, 2, AB2), (10, 1, F2), (11, 1, F2), (14, 2, F2)],
    [(2, 1, F2), (3, 1, F2), (7, 2, AB2), (10, 1, F2), (11, 1, F2), (14, 2, AB2)],
)
# (first bar, last bar, pattern, cutoff from, cutoff to, resonance, curve, octave double)
RIFF_PLAN = [
    (1, 8, "one", 400, 800, 1.4, 1.0, False),
    (9, 16, "one", 800, 1700, 1.6, 1.0, False),
    (17, 24, "two", 900, 2800, 2.2, 1.0, False),
    (25, 28, "one", 500, 1400, 3.0, 1.0, False),
    (29, 32, "one", 600, 3500, 2.4, 1.6, False),
    (33, 36, "two", 3500, 6000, 1.8, 1.0, True),
    (37, 40, "two", 6000, 2000, 1.8, 1.0, True),
    (41, 48, "one", 2000, 400, 1.4, 1.0, False),
]
# the riff's level across a row, (start, end), where its filter is closed: a dark riff is
# a quiet one, and in the intro it's the only melodic thing on a phone speaker, so it is
# lifted as the filter closes (the outro) and eased back as it opens (the intro); both ends
# meet at the loop seam at the same level and cutoff
RIFF_GAIN = {1: (1.3, 1.0), 41: (1.0, 1.3)}


def section(bar: int) -> str:
    if bar <= 4:
        return "intro1"
    if bar <= 8:
        return "intro2"
    if bar <= 16:
        return "A"
    if bar <= 24:
        return "B"
    if bar <= 28:
        return "break"
    if bar <= 32:
        return "build"
    if bar <= 40:
        return "peak"
    if bar <= 44:
        return "out1"
    return "out2"


def riff_pattern(kind: str, bar: int) -> list[tuple[int, int, int]]:
    return RIFF_ONE if kind == "one" else RIFF_TWO[(bar - 1) % 2]


def break_chord(bar: int) -> str:
    return BREAK_CHORDS[(bar - 25) % 4]


def stab_steps(bar: int) -> list[int]:
    steps = STAB_STEPS[(bar - 1) % 2]
    return [s for s in steps if s < 13] if bar == STAB_FILL_BAR else steps


# ── the pitched-note check ───────────────────────────────────────────────────


def _dist(a: int, b: int) -> int:
    d = (a - b) % 12
    return min(d, 12 - d)


def _events(beat: float) -> list[tuple[float, float, int, str]]:
    """Every pitched note: (start s, end s, midi, part), from the same data render() plays."""
    bar_s = 4 * beat
    six = beat / 4
    ev: list[tuple[float, float, int, str]] = []
    for first, last, kind, _f0, _f1, _q, _c, octave in RIFF_PLAN:
        for bar in range(first, last + 1):
            b0 = (bar - 1) * bar_s
            for step, ln, m in riff_pattern(kind, bar):
                s = b0 + step * six
                e = s + ln * six * 0.92
                ev.append((s, e, m, "riff"))
                if octave:
                    ev.append((s, e, m + 12, "riff_hi"))
    for bar in range(25, 33):
        ch = break_chord(bar)
        b0 = (bar - 1) * bar_s
        for m in PAD_VOICING[ch]:
            ev.append((b0, b0 + bar_s, m, "pad"))
    # the drone: one note held across bars 25-32
    ev.append((24 * bar_s, 32 * bar_s, DRONE_ROOT["Fm"], "drone"))
    p0 = 32 * bar_s
    for m in PAD_VOICING["Fm"]:
        ev.append((p0, p0 + 8 * bar_s, m, "pad_peak"))
    for bar in range(33, 41):
        b0 = (bar - 1) * bar_s
        for step in stab_steps(bar):
            for m in STAB:
                ev.append((b0 + step * six, b0 + step * six + 0.16, m, "stab"))
    for bar in (16, 40, 48):
        b0 = (bar - 1) * bar_s
        for step, m in TOM_FILL:
            ev.append((b0 + step * six, b0 + step * six + 0.5, m, "tom"))
    return ev


def _check():
    for name, pcs in CHORDS.items():
        assert pcs <= SCALE, name
        assert all(m % 12 in pcs for m in PAD_VOICING[name]), name
        assert DRONE_ROOT[name] == F2, name  # the pedal: F under every chord
    assert all(m % 12 in CHORDS["Fm"] for m in STAB)
    ev = _events(60 / BPM)
    for s, _e, m, part in ev:
        assert m % 12 in SCALE, (part, round(s, 3), m)
    ev.sort()
    for i, a in enumerate(ev):
        for b in ev[i + 1 :]:
            if b[0] >= a[1] - 0.004:
                break
            assert _dist(a[2], b[2]) != 1, ("semitone clash", a, b)
            # under C3 the sustained parts may only stack unisons, octaves and fifths
            # (a second or a third down there is mud, not harmony); the toms are hits
            if max(a[2], b[2]) < C3 and "tom" not in (a[3], b[3]):
                assert (a[2] - b[2]) % 12 in (0, 5, 7), ("low cluster", a, b)
    # over the breakdown's Eb chord the riff stays on F (A-flat would rub against G)
    for first, last, kind, *_ in RIFF_PLAN:
        if first >= 25 and last <= 32:
            assert kind == "one"


# ── sounds ───────────────────────────────────────────────────────────────────


@functools.lru_cache(maxsize=None)
def kick_hit() -> np.ndarray:
    """The long techno kick, trimmed so its tail never runs under the next one."""
    k = J.kick("techno")
    return J.fade(k[: int(0.43 * SR)], 0.0005, 0.035)


@functools.lru_cache(maxsize=None)
def reese_note(midi: int, sixteenths: int, sixteenth: float) -> np.ndarray:
    return J.reese(midi, sixteenths * sixteenth * 0.92, cutoff=6500)


@functools.lru_cache(maxsize=None)
def clap_hit() -> np.ndarray:
    return J.clap(tail=0.14)


@functools.lru_cache(maxsize=None)
def open_hat() -> np.ndarray:
    """An open hat choked a little under a quarter note later."""
    return J.fade(J.hat(0.16)[: int(0.2 * SR)], 0.0003, 0.05)


@functools.lru_cache(maxsize=None)
def stab_hit() -> np.ndarray:
    # a 6 ms attack and a little drive: the raw supersaw's spiky peaks (12.5 dB crest) put a transient
    # on the off-beat that the master limiter pumped on; driven, it's a warehouse stab with a 8.5 dB crest
    x = J.supersaw(STAB, 0.16, voices=5, detune=0.13, cutoff=3200, a=0.006, r=0.07, s=0.35)
    return J.butter(J.saturate(J.normalize(x, 1.0), 1.8), "lowpass", 4500, 2)


def _add(buf: np.ndarray, at: float, x: np.ndarray, gain: float = 1.0):
    x = J.stereo(x)
    i = int(round(at * SR))
    k = min(len(x), len(buf) - i)
    if k > 0:
        buf[i : i + k] += x[:k] * gain


# ── the arrangement ──────────────────────────────────────────────────────────


def drums(T: J.Track):
    six = T.sixteenth
    for bar in range(1, BARS + 1):
        sec = section(bar)
        b0 = T.t(bar)

        # kick: four on the floor everywhere but the breakdown
        if sec != "break":
            steps = KICK_GAP if bar == 32 else KICK_FOUR
            for s in steps:
                T.place("kick", b0 + s * six, kick_hit(), gain=1.0)

        # clap: two and four in the grooves, the peak and the first outro
        if sec in ("A", "B", "peak", "out1") or bar in (29, 30):
            for s in CLAP_STEPS:
                T.place("clap", b0 + s * six, clap_hit(), gain=1.0)
            if bar in (16, 24, 40):  # a flam pickup into the next section
                T.place("clap", b0 + 15 * six, clap_hit(), gain=0.45)
        if bar == 31:  # the build: 8ths, rising
            for i, s in enumerate(CLAP_8THS):
                T.place("clap", b0 + s * six, clap_hit(), gain=0.4 + 0.06 * i)
        if bar == 32:  # 8ths for the first half, then a 16th roll with the snare
            for s in range(0, 8, 2):
                T.place("clap", b0 + s * six, clap_hit(), gain=0.7)
            for i, s in enumerate(range(8, 16)):
                g = 0.3 + 0.04 * i
                T.place("clap", b0 + s * six, clap_hit(), gain=g)
            for i, s in enumerate(range(16)):
                T.place("snare", b0 + s * six, J.snare("tight"), gain=0.25 + 0.05 * i)

        # hats
        full = sec in ("A", "B", "peak", "out1") or bar in (31, 32)
        if sec == "intro1":
            for s in OFFBEATS:
                T.place("hats", b0 + s * six, J.hat(0.028), gain=0.6, pan=0.12)
        elif sec in ("intro2", "out2") or bar in (27, 28, 29, 30):
            fadeout = 1.0
            if sec == "out2":
                fadeout = 1.0 - 0.1 * (bar - 45)  # 1.0 → 0.7 across bars 45-48
            for s in range(16):
                if s in OFFBEATS:
                    T.place("hats", b0 + s * six, J.hat(0.03), gain=0.62, pan=0.12)
                else:
                    v = HAT16_VEL[s % 4] * 0.6 * fadeout
                    T.place("hats", b0 + s * six, J.hat(0.018), gain=v, pan=-0.2)
        elif sec == "break":  # bars 25-26: the off-beats only, soft
            for s in OFFBEATS:
                T.place("hats", b0 + s * six, J.hat(0.024), gain=0.42, pan=0.12)
        if full:
            for s in range(16):
                if s in OFFBEATS:
                    T.place("ohat", b0 + s * six, open_hat(), gain=0.9, pan=0.08)
                else:
                    v = HAT16_VEL[s % 4] * (1.0 if sec == "peak" else 0.85)
                    T.place("hats", b0 + s * six + T.human(0.0015), J.hat(0.021), gain=v, pan=-0.22)

        # rims: the syncopated figure in groove B, the peak and the first outro
        if sec in ("B", "peak", "out1"):
            for s, g in RIM_STEPS:
                T.place("perc", b0 + s * six, J.rim(), gain=g, pan=0.35 if s != 6 else -0.3)

        # tom fills out of bars 16, 40 and 48
        if bar in (16, 40, 48):
            for s, m in TOM_FILL:
                T.place("tom", b0 + s * six, J.tom(m), gain=0.85, pan={C3: 0.3, AB2: 0.0, F2: -0.3}[m])

    # cymbals and hits
    for bar, g in ((9, 0.8), (17, 0.85), (25, 1.0), (33, 1.0), (41, 0.6)):
        T.place("crash", T.t(bar), J.crash(1.6), gain=g)
    T.place("impact", T.t(33), J.impact(True), gain=1.0)


def rumble(T: J.Track):
    """The kick through a dark room, low-passed and driven: the warehouse rumble under everything."""
    kick_bus = T.buses["kick"]
    ir = J.hall_ir(2.4, 1.7, 30, 450, 0.018, seed=SEED % 97)
    wet = J.convolve(kick_bus, ir)
    wet = J.butter(wet, "lowpass", 170, 4)
    wet = J.normalize(wet, 0.9)
    wet = J.saturate(wet, 2.6)
    wet = J.butter(wet, "highpass", 32, 2)
    T.place("rumble", 0.0, wet)


def riff(T: J.Track):
    six = T.sixteenth
    for first, last, kind, f0, f1, q, curve, octave in RIFF_PLAN:
        nb = last - first + 1
        buf = np.zeros((int((nb * T.bar + 0.4) * SR), 2), np.float32)
        for k in range(nb):
            bar = first + k
            for step, ln, m in riff_pattern(kind, bar):
                at = k * T.bar + step * six
                _add(buf, at, reese_note(m, ln, six), 1.0)
                if octave:
                    _add(buf, at, reese_note(m + 12, ln, six), 0.32)
        # grit first, then the resonant low-pass, so a closed filter is a dark thud and an open one bites
        buf = J.saturate(buf * 1.6, 1.8)
        buf = J.sweep_lowpass(buf, f0, f1, q=q, curve=curve)
        # the resonant filter rings past the driven saws' level on every note's edge (peaks near
        # 2.8 against a body near 1); a soft knee at 2 rounds those spikes off, so the master
        # limiter isn't pumping the pad and drone on the riff's own transients
        buf = 2.0 * np.tanh(buf / 2.0)
        if first in RIFF_GAIN:
            g0, g1 = RIFF_GAIN[first]
            span = nb * T.bar * SR
            ramp = g0 + (g1 - g0) * np.clip(np.arange(len(buf)) / span, 0.0, 1.0)
            buf = buf * ramp[:, None].astype(np.float32)
        T.place("riff", T.t(first), buf)


def breakdown(T: J.Track):
    """Bars 25-32: the pad moves Fm · Fm · Db/F · Eb/F, twice, over one long reese drone on F."""
    runs = []  # (first bar, bars, chord)
    bar = 25
    while bar <= 32:
        ch = break_chord(bar)
        n = 1
        while bar + n <= 32 and break_chord(bar + n) == ch and n < 2:
            n += 1
        runs.append((bar, n, ch))
        bar += n
    # short edges inside each chord: the hall send carries the pad across the change,
    # and no chord's tail ever sounds under the next one
    for first, n, ch in runs:
        x = J.pad(PAD_VOICING[ch], n * T.bar, cutoff=1500 if first < 29 else 2400, a=0.08, r=0.08, warmth=0.6)
        T.place("pad", T.t(first), x, gain=1.0 if first < 29 else 0.85)
    # the drone: one continuous note for all eight bars (a note per bar cut out on every
    # downbeat), its level stepping down over 40 ms when the kick comes back
    x = J.reese(DRONE_ROOT["Fm"], 8 * T.bar, cutoff=320)
    t = np.arange(len(x)) / SR
    env = np.ones(len(x), np.float32)
    for bar, g in DRONE_GAIN[1:]:
        at = (bar - 25) * T.bar
        env = np.where(t < at, env, g + (env - g) * np.exp(-np.maximum(t - at, 0) / 0.04)).astype(np.float32)
    T.place("drone", T.t(25), x * env * DRONE_GAIN[0][1])


def peak(T: J.Track):
    six = T.sixteenth
    # a quiet Fm pad behind the drop
    T.place("pad", T.t(33), J.pad(PAD_VOICING["Fm"], 8 * T.bar, cutoff=1300, a=1.2, r=1.2, warmth=0.6), gain=0.55)
    # the stab and its dotted-8th ping-pong echo
    buf = np.zeros((int((8 * T.bar + 2.5) * SR), 2), np.float32)
    for k in range(8):
        bar = 33 + k
        for s in stab_steps(bar):
            _add(buf, k * T.bar + s * six, stab_hit(), 1.0)
    buf = buf + J.delay(buf, 3 * six, feedback=0.38, mix=0.4, pingpong=True, tone=3000)
    T.place("stab", T.t(33), buf)


def fx(T: J.Track):
    beat = T.beat
    # one-bar risers into the grooves
    T.place("fx", T.t(8), J.riser(T.bar), gain=0.45)
    T.place("fx", T.t(15), J.riser(2 * T.bar), gain=0.55)
    # into the breakdown: a reverse swell, then a downlifter
    T.place("fx", T.t(24, 2), J.reverse_swell(2 * beat), gain=0.5)
    T.place("fx", T.t(25), J.downlifter(2 * T.bar), gain=0.6)
    # the build: a four-bar riser and a swept noise wash
    T.place("fx", T.t(28, 3), J.reverse_swell(beat), gain=0.45)
    T.place("fx", T.t(29), J.riser(4 * T.bar, top=9000), gain=0.35)
    n = 4 * T.bar
    nz = T.rand.noise(n)
    nz = J.sweep_lowpass(nz, 300, 10000, q=1.1, curve=1.5)
    nz = nz * np.linspace(0, 1, len(nz)) ** 1.8
    T.place("noise", T.t(29), J.widen(J.normalize(nz, 0.8), 9))
    T.place("fx", T.t(32, 3), J.reverse_swell(beat), gain=0.45)
    # after the peak, a quiet downlifter; a reverse swell back into bar 1
    T.place("fx", T.t(41), J.downlifter(2 * T.bar), gain=0.35)
    T.place("fx", T.t(48, 2), J.reverse_swell(2 * beat), gain=0.35)


def render() -> np.ndarray:
    _check()
    T = J.Track(bpm=BPM, bars=BARS, seed=SEED)
    drums(T)
    rumble(T)
    riff(T)
    breakdown(T)
    peak(T)
    fx(T)
    return T.mixdown(
        {
            "kick": -15.0,
            "rumble": -19.5,
            "riff": -17.5,
            "drone": -29.0,
            "clap": -23.5,
            "snare": -41.0,
            "hats": -28.0,
            "ohat": -29.5,
            "perc": -33.5,
            "tom": -35.0,
            "pad": -27.0,
            "stab": -29.5,
            "crash": -33.0,
            "fx": -33.3,  # the build riser came down 7.7 dB; this keeps the other fx where they were
            "noise": -40.5,
            "impact": -33.0,
        },
        hall={"clap": 0.12, "pad": 0.35, "stab": 0.25, "perc": 0.2, "tom": 0.2, "fx": 0.25, "riff": 0.05, "impact": 0.2},
        plate={"clap": 0.3, "snare": 0.2, "perc": 0.15},
        duck={"rumble": 11.0, "riff": 5.0, "drone": 4.0, "pad": 5.0, "stab": 2.5, "fx": 2.0, "noise": 2.0},
        duck_release=0.17,
        hp={
            "kick": 28, "rumble": 28, "riff": 110, "drone": 30, "clap": 250, "snare": 200, "hats": 7000,
            "ohat": 6000, "perc": 300, "tom": 70, "pad": 150, "stab": 200, "crash": 3500, "fx": 150,
            "noise": 200, "impact": 45,
        },
        lp={"hats": 12500, "ohat": 11500, "pad": 4500, "drone": 600, "crash": 11000, "noise": 9000},
        glue=("kick", "rumble", "clap", "snare"),
        master_rms=-14.8,
        ceiling=-1.2,
        hall_rt=2.0,
    )
