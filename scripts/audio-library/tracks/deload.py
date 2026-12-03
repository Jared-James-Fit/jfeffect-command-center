"""Deload: lo-fi hip hop in E flat major at 84 BPM, written for JF Effect.

An original piece (nothing licensed from anyone). The melody is the CC0 upright
piano from VSCO-2-CE (played from the note tables below); everything else is
synthesized in jfdsp or in this file: the FM electric piano chords, the round
sub bass, the dusty boom bap kick, the soft snare, the rim, the swung hats and
shaker (the drums tuned into the key), the vinyl crackle, the noise swells,
the reversed-piano swells (the CC0 piano played backwards) and the tape wobble.

Harmony, one chord a bar, a jazzy I · vi · IV · V loop in E flat:
  Ebmaj9 · Cm9 · Abmaj9 · Bb9sus → Bb13
(the fourth bar a suspended V that resolves to its 13th on beat 3, the sus4's
E flat stepping down to the 13th chord's D). The keys play
rootless voicings (the bass has the roots) that move by step from chord to
chord, so nothing jumps and nothing rubs: no two held notes ever sit a
semitone (or a minor ninth) apart, which `_check` proves for every note in
the track (keys, bass, piano, the piano's echoes and the reversed piano
swells) before anything renders.

The hook is the piano's 4-bar phrase: a dotted G-F into a long D, answered
Bb-D, then the same shape a step lower over the IV (E flat-D into a long C),
and a sus4-to-third sigh over the V.

Form (32 bars, about 91 s, the last bar running straight back into the first):
   1–4   intro: the electric piano chords behind a low-pass that opens like a
         record fading in, vinyl crackle, the sub bass on long roots, soft
         8th hats; a rim and 16th hats from bar 3 and a three-note piano hint
         with a dotted-8th echo; a reversed piano chord swells into
   5–12  the beat: a dusty kick (one, the and of three, and the a of two on
         the even bars), a soft snare laid back on two and four with a rim
         underneath, swung 16th hats, the bass on the kicks (root, root,
         fifth, and a chromatic D into the next E flat), the piano hook twice,
         its second ending turning upward
  13–16  the drift: kick and snare out, the rim on two and four with a shaker,
         the keys dipping behind the filter, held bass roots, and a slower
         piano line of long notes with a ping-pong echo; a snare pickup into
  17–24  the beat again, fuller: open hats, ghost snares and the shaker, the
         hook played twice, the second time doubled an octave higher
  25–28  half-time: the snare moves to beat three, the piano plays the answer
         phrase higher up
  29–32  outro: the drums thin out (the kick's last hit is bar 31's downbeat)
         to the rim and hats, the piano's last phrase with its echo, the
         keys' low-pass closing back down to where the intro starts, so the
         loop has no seam.
"""
from __future__ import annotations

import functools
import os
import sys

import numpy as np
from scipy import signal

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import jfdsp as J  # noqa: E402

BPM = 84
BARS = 32
SEED = 8403

META = {
    "slug": "deload",
    "title": "Deload",
    "artist": "JF Effect",
    "genres": ["lofi", "hip_hop"],
    "moods": ["chill", "calm", "nostalgic"],
    "intensity": 1,
    "bpm": BPM,
    "key": "Eb major",
    "categories": ["rest_day", "recovery", "lifestyle"],
    "description": "Warm lo-fi hip hop in E flat: soft swung drums, mellow electric piano chords, "
    "a short upright piano melody and vinyl crackle. Made for rest days, recovery and slow mornings.",
    # the beat's return, fuller (bar 17)
    "preview_start": round(16 * 4 * 60 / BPM, 2),
    "loop": True,
}

S16 = 60 / BPM / 4
SWING = 0.22  # an odd 16th lands at 61% of its 8th (MPC-style swing), in 16ths

# ── harmony (pitch classes; MIDI 60 = C4) ────────────────────────────────────

SCALE = {3, 5, 7, 8, 10, 0, 2}  # E flat major: Eb F G Ab Bb C D
CHORDS = {
    # pcs: chord tones with their extensions; keys: the rootless voicing; bass: root and fifth
    "Ebmaj9": {"pcs": {3, 7, 10, 2, 5}, "keys": [55, 58, 62, 65], "root": 39, "fifth": 34},  # G3 Bb3 D4 F4
    "Cm9": {"pcs": {0, 3, 7, 10, 2, 5}, "keys": [51, 55, 58, 62], "root": 36, "fifth": 31},  # Eb3 G3 Bb3 D4
    "Abmaj9": {"pcs": {8, 0, 3, 7, 10}, "keys": [55, 58, 60, 63], "root": 32, "fifth": 39},  # G3 Bb3 C4 Eb4
    "Bb9sus": {"pcs": {10, 3, 5, 8, 0}, "keys": [56, 60, 63, 65], "root": 34, "fifth": 41},  # Ab3 C4 Eb4 F4
    "Bb13": {"pcs": {10, 2, 5, 8, 7, 0}, "keys": [56, 62, 67], "root": 34, "fifth": 41},  # Ab3 D4 G4
}
LOOP = ["Ebmaj9", "Cm9", "Abmaj9", "Bb9sus"]  # one a bar; the sus turns into Bb13 on beat 3
APPROACH = 38  # D2, the bass's chromatic step from the V into the next E flat
REVERSE_CHORD = [67, 70, 74, 77]  # G4 Bb4 D5 F5: the Ebmaj9 swelling in reverse into a section


def chord_at(bar: int, step: float) -> str:
    name = LOOP[(bar - 1) % 4]
    if name == "Bb9sus" and step >= 8:
        return "Bb13"
    return name


# ── the piano (step, MIDI, length in 16ths) per bar of the 4-bar loop ────────

# The hook: G-F into a long D, answered Bb-D; F into a long C; the same shape a
# step lower over the IV; the sus4's E flat sighing down to the 13th chord's D.
MEL_A = [
    [(0, 79, 3), (3, 77, 1), (4, 74, 6), (12, 70, 2), (14, 74, 2)],
    [(0, 77, 6), (6, 74, 2), (8, 72, 6)],
    [(0, 75, 3), (3, 74, 1), (4, 72, 6), (12, 70, 2), (14, 72, 2)],
    [(0, 75, 4), (4, 72, 4), (8, 74, 6), (14, 77, 2)],
]
# The second time round: the third bar climbs instead of falling, the last resolves long.
MEL_A2 = [
    MEL_A[0],
    MEL_A[1],
    [(0, 75, 3), (3, 77, 1), (4, 79, 6), (12, 75, 2), (14, 72, 2)],
    [(0, 77, 4), (4, 75, 2), (6, 77, 2), (8, 74, 8)],
]
# The answer phrase (half-time section): up to the B flat, then down by step.
MEL_B = [
    [(2, 79, 2), (4, 82, 6), (12, 77, 4)],
    [(0, 74, 8), (10, 72, 2), (12, 70, 4)],
    [(2, 72, 2), (4, 75, 4), (8, 79, 4), (12, 75, 2), (14, 70, 2)],
    [(0, 72, 4), (4, 75, 2), (8, 74, 6), (14, 77, 2)],
]
# The drift: long notes for the echo to answer.
MEL_C = [
    [(2, 79, 6), (10, 82, 4)],
    [(2, 77, 8), (12, 70, 4)],
    [(2, 75, 8), (12, 72, 4)],
    [(0, 77, 4), (8, 74, 6)],
]
HINT = {3: [(4, 75, 8)], 4: [(0, 72, 4), (8, 74, 6)]}  # the intro's two-note hint
OUTRO = {31: [(0, 75, 8), (10, 72, 4)], 32: [(0, 72, 6), (8, 74, 7)]}

# ── the keys' comping (step, length in 16ths, velocity) per bar of the loop ──

COMP = {
    # a chord on one held through three, a softer stab on the swung "a" of three
    "full": [[(0, 9, 0.85), (11, 4, 0.55)]] * 3 + [[(0, 7, 0.8), (8, 3, 0.7), (11, 4, 0.5)]],
    # whole notes (the sus and the 13th a half bar each)
    "long": [[(0, 15, 0.72)]] * 3 + [[(0, 7, 0.68), (8, 7, 0.62)]],
}

# ── drums (16th steps in a bar) ──────────────────────────────────────────────

KICK = [[0, 10], [0, 7, 10], [0, 10], [0, 7, 10, 14]]  # by bar of the 4-bar loop
KICK_HALF = [[0, 10], [0, 10], [0, 10], [0, 10, 14]]
HAT_VEL = [0.85, 0.28, 0.6, 0.34]  # per 16th inside a beat: the 8ths lead, the swung 16ths whisper


def section(bar: int) -> str:
    if bar <= 4:
        return "intro"
    if bar <= 12:
        return "A"
    if bar <= 16:
        return "drift"
    if bar <= 24:
        return "A2"
    if bar <= 28:
        return "half"
    return "outro"


def melody_for(bar: int) -> list[tuple[int, int, int]]:
    sec = section(bar)
    ci = (bar - 1) % 4
    if sec == "intro":
        return HINT.get(bar, [])
    if sec in ("A", "A2"):
        first = 5 if sec == "A" else 17
        return (MEL_A if bar - first < 4 else MEL_A2)[ci]
    if sec == "drift":
        return MEL_C[ci]
    if sec == "half":
        return MEL_B[ci]
    return OUTRO.get(bar, MEL_A[ci])


def echoed(bar: int) -> bool:
    """The piano's ping-pong echo: the intro hint, the drift and the outro."""
    return section(bar) in ("intro", "drift", "outro")


def doubled(bar: int) -> bool:
    """The hook's last pass is doubled an octave higher."""
    return 21 <= bar <= 24


def comp_for(bar: int) -> list[tuple[int, int, float]]:
    style = "long" if section(bar) in ("intro", "drift", "outro") else "full"
    return COMP[style][(bar - 1) % 4]


def bass_for(bar: int) -> list[tuple[int, int, float]]:
    """(step, MIDI, length in 16ths): on the kicks in the beat, long roots elsewhere."""
    sec = section(bar)
    ci = (bar - 1) % 4
    root = CHORDS[LOOP[ci]]["root"]
    if sec in ("intro", "drift", "outro"):
        return [(0, root, 15.6)]
    steps = (KICK if sec in ("A", "A2") else KICK_HALF)[ci]
    out = []
    for i, s in enumerate(steps):
        nxt = steps[i + 1] if i + 1 < len(steps) else 16
        if s == 0 or s == 7:
            m = root
        elif s == 10:
            m = CHORDS[chord_at(bar, s)]["fifth"]
        else:
            m = APPROACH
        out.append((s, m, nxt - s - 0.35))
    return out


# ── the checks: every note in key, on its chord, and never a semitone from anything it rings with ──

REL_MEL = 0.12  # seconds a piano note rings past its length
REL_KEYS = 0.07  # the keys' release (each chord stops before the next one starts)
REL_BASS = 0.04
ECHO = 3  # the piano's echo: a dotted 8th
REV_SECONDS = 1.35
REV_BARS = (5, 13, 17, 25, 29)


def swung(step: float) -> float:
    return step + SWING if float(step).is_integer() and int(step) % 2 == 1 else step


def _events() -> list[tuple[float, float, int, str]]:
    """Everything pitched, as (start, end, MIDI, voice) in 16ths from the top; bar 1 is repeated
    after the last bar so the loop's seam is checked too."""
    ev = []
    for k in range(1, BARS + 2):
        bar = k if k <= BARS else 1
        base = (k - 1) * 16
        for step, ln, _ in comp_for(bar):
            st = swung(step)
            for m in CHORDS[chord_at(bar, step)]["keys"]:
                ev.append((base + st, base + st + ln + REL_KEYS / S16, m, "keys"))
        for step, m, ln in bass_for(bar):
            st = swung(step)
            ev.append((base + st, base + st + ln + REL_BASS / S16, m, "bass"))
        for step, m, ln in melody_for(bar):
            st = swung(step)
            end = st + ln + REL_MEL / S16
            ev.append((base + st, base + end, m, "mel"))
            if doubled(bar):
                ev.append((base + st, base + end, m + 12, "mel8"))
            if echoed(bar):
                for tap in (1, 2):
                    ev.append((base + st + tap * ECHO, base + end + tap * ECHO, m, "echo"))
        if k in REV_BARS:
            for m in REVERSE_CHORD:
                ev.append((base - REV_SECONDS / S16, base, m, "rev"))
    return ev


def _check():
    for name, c in CHORDS.items():
        assert c["pcs"] <= SCALE, name
        v = c["keys"]
        assert all(m % 12 in c["pcs"] for m in v), name
        assert c["root"] % 12 == (name_root := {"Eb": 3, "Cm": 0, "Ab": 8, "Bb": 10}[name[:2]]), name
        assert c["fifth"] % 12 == (name_root + 7) % 12, name
    for bar in range(1, BARS + 1):
        # the bass follows the roots
        first = bass_for(bar)[0]
        assert first[0] == 0 and first[1] == CHORDS[LOOP[(bar - 1) % 4]]["root"], bar
        for step, m, ln in melody_for(bar):
            pcs = CHORDS[chord_at(bar, step)]["pcs"]
            assert m % 12 in SCALE, (bar, step, m)
            if step % 4 == 0:  # strong 16ths are chord tones (with their extensions)
                assert m % 12 in pcs, (bar, step, m)
    ev = sorted(_events())
    for i, (s1, e1, m1, v1) in enumerate(ev):
        assert m1 % 12 in SCALE, (s1, m1)
        for s2, e2, m2, v2 in ev[i + 1 :]:
            if s2 >= e1:
                break
            if v1 == v2 and v1 in ("mel", "mel8", "bass"):
                continue  # one line's own legato
            lo, hi = sorted((m1, m2))
            # a minor second or minor ninth between any two things sounding at once
            assert (hi - lo) % 12 != 1, ("clash", round(s1 / 16 + 1, 2), m1, v1, round(s2 / 16 + 1, 2), m2, v2)


# ── sounds ───────────────────────────────────────────────────────────────────


@functools.lru_cache(maxsize=None)
def ep_note(midi: int, dur: float, vel: float) -> np.ndarray:
    """jfdsp's FM electric piano, mellow, cut to `dur` plus a short release (the chord stops cleanly)."""
    x = J.fm_keys(midi, dur, vel=vel, bright=0.7)
    n = int((dur + REL_KEYS) * J.SR)
    return J.fade(x[:n], 0.001, REL_KEYS)


def ep_chord(voicing: list[int], dur: float, vel: float) -> np.ndarray:
    """The chord rolled bottom to top, every note ending together."""
    roll = 0.011
    n = int((dur + REL_KEYS) * J.SR)
    out = np.zeros(n, np.float32)
    weights = [0.82, 0.78, 0.82, 1.0][-len(voicing) :]
    for i, m in enumerate(voicing):
        off = int(i * roll * J.SR)
        y = ep_note(m, round(dur - i * roll, 4), round(vel * weights[i], 3))
        k = min(len(y), n - off)
        out[off : off + k] += y[:k]
    return out


@functools.lru_cache(maxsize=None)
def piano(midi: int, seconds: float) -> np.ndarray:
    s = J.pick(J.INST.piano, midi, 2)
    return J.fade(J.pitched(s.path, midi - s.midi, seconds + REL_MEL), 0.002, REL_MEL)


@functools.lru_cache(maxsize=None)
def round_bass(midi: int, dur: float) -> np.ndarray:
    """A round sub: a sine with a little second and third harmonic (so a phone hears it), a soft
    attack, a gentle sag to its sustain, warmed and low-passed."""
    n = int((dur + REL_BASS) * J.SR)
    t = np.arange(n) / J.SR
    ph = 2 * np.pi * J.mtof(midi) * t
    y = np.sin(ph) + 0.2 * np.sin(2 * ph) + 0.05 * np.sin(3 * ph)
    env = np.minimum(1, t / 0.012) * (0.64 + 0.36 * np.exp(-t / 0.4))
    y = J.saturate((y * env * 0.75).astype(np.float32), 1.3)
    y = J.butter(y, "lowpass", 900)
    return J.fade(y.astype(np.float32), 0.002, REL_BASS)


@functools.lru_cache(maxsize=None)
def reverse_piano() -> np.ndarray:
    """The Ebmaj9's top notes on the piano, reversed: a swell whose peak is the downbeat."""
    n = int(REV_SECONDS * J.SR)
    x = np.zeros((n, 2), np.float32)
    for i, m in enumerate(REVERSE_CHORD):
        y = piano(m, REV_SECONDS)[:n]
        x[: len(y)] += y * (0.9 if i < 3 else 1.0)
    x = x[::-1].copy()
    return J.fade(x, 0.25, 0.004)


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


def tape(x: np.ndarray, loop_s: float, wow_ms: float, pan_depth: float, phase: float, beat_cycles: int) -> np.ndarray:
    """Tape wow and flutter (a slowly wandering delay) and a Rhodes-style stereo tremolo. Every LFO
    runs a whole number of cycles over the loop, so the loop point never jumps."""
    n = len(x)
    t = np.arange(n) / J.SR
    w = lambda cycles: 2 * np.pi * cycles / loop_s * t  # noqa: E731
    d = (
        0.006
        + wow_ms / 1000 * np.sin(w(41) + phase)
        + 2.4 / 1000 * np.sin(w(8) + 1.3 * phase)
        + 0.035 / 1000 * np.sin(w(475) + 0.7 * phase)
    ) * J.SR
    idx = np.arange(n) - d
    base = np.arange(n)
    y = np.stack([np.interp(idx, base, x[:, c], left=0.0) for c in range(2)], axis=1)
    if pan_depth:
        lfo = pan_depth * np.sin(w(beat_cycles) + phase)
        y[:, 0] *= 1 + lfo
        y[:, 1] *= 1 - lfo
    return y.astype(np.float32)


# ── the track ────────────────────────────────────────────────────────────────


def render() -> np.ndarray:
    _check()
    T = J.Track(bpm=BPM, bars=BARS, seed=SEED)
    s16 = T.sixteenth
    loop_s = T.loop / J.SR

    def at(bar: int, step: float) -> float:
        return T.t(bar) + swung(step) * s16

    # the drums tuned into the key: both kicks' bodies to B flat 1 (the dominant), the snare's
    # tone to G3, the side-stick's ring to A flat 6
    def tuned(x: np.ndarray, hz: float, to_midi: int) -> np.ndarray:
        return J.resample_semis(x, float(12 * np.log2(J.mtof(to_midi) / hz)), src_sr=J.SR)

    KICK_S = tuned(J.kick("boombap"), 55, 34)
    KICK_SOFT = tuned(J.kick("soft"), 52, 34)
    SNARE = tuned(J.snare("fat"), 190, 55)
    RIM = J.butter(tuned(J.rim(), 1700, 92), "lowpass", 4500)  # a side-stick, not a click
    # hats pitched down (as if sampled slow), so they sit under the dark master instead of vanishing
    HAT = J.resample_semis(J.hat(0.03), -4, src_sr=J.SR)
    HAT_SOFT = J.resample_semis(J.hat(0.021), -4, src_sr=J.SR)
    OHAT = J.resample_semis(J.hat(0.12), -4, src_sr=J.SR)
    SHAKER = J.shaker(0.045)
    LAZY = 0.014  # the snare sits a touch behind the beat

    echo_send = np.zeros((T.n, 2), np.float32)

    for bar in range(1, BARS + 1):
        sec = section(bar)
        ci = (bar - 1) % 4
        t0 = T.t(bar)

        # ── keys ──
        for step, ln, vel in comp_for(bar):
            voicing = CHORDS[chord_at(bar, step)]["keys"]
            T.place("keys", at(bar, step) + T.human(0.003), ep_chord(voicing, ln * s16, vel), 1.0, -0.08)

        # ── bass ──
        for step, m, ln in bass_for(bar):
            g = 0.75 if sec == "intro" else 1.0
            T.place("bass", at(bar, step), round_bass(m, round(ln * s16, 4)), g if step in (0, 10) else 0.8 * g)

        # ── piano ──
        for step, m, ln in melody_for(bar):
            acc = 1.0 if step % 4 == 0 else 0.86
            if sec == "intro":
                acc *= 0.8
            when = at(bar, step) + T.human(0.004)
            x = piano(m, round(ln * s16, 4))
            T.place("piano", when, x, acc, 0.1)
            if doubled(bar):
                T.place("piano", when + 0.006, piano(m + 12, round(ln * s16, 4)), 0.32 * acc, 0.22)
            if echoed(bar):
                i = int(round(when * J.SR))
                k = min(len(x), T.n - i)
                echo_send[i : i + k] += x[:k] * acc

        # ── drums ──
        if sec in ("A", "A2", "half"):
            kicks = (KICK if sec != "half" else KICK_HALF)[ci]
            for s in kicks:
                v = 1.0 if s == 0 else 0.78
                T.place("kick", at(bar, s), KICK_S, v)
                T.place("kick", at(bar, s), KICK_SOFT, 0.45 * v)
        elif sec == "outro" and bar <= 30:
            for s in (0, 10):
                T.place("kick", at(bar, s), KICK_S, 0.85 if s == 0 else 0.65)
        elif sec == "outro" and bar == 31:
            T.place("kick", at(bar, 0), KICK_S, 0.7)
        if bar == 4:  # the intro's pickup into the beat
            T.place("kick", at(bar, 14), KICK_S, 0.6)
        if bar == 16:  # the drift's way out
            T.place("kick", at(bar, 14), KICK_S, 0.7)

        if sec in ("A", "A2"):
            for s in (4, 12):
                T.place("snare", at(bar, s) + LAZY, SNARE, 0.9 if s == 12 else 0.85)
                T.place("rim", at(bar, s) + LAZY, RIM, 0.35 if sec == "A" else 0.45, -0.1)
            if sec == "A2" and ci in (1, 3):  # ghost snares
                T.place("snare", at(bar, 7) + LAZY, SNARE, 0.16)
                T.place("snare", at(bar, 15) + LAZY, SNARE, 0.2)
        elif sec == "half":
            T.place("snare", at(bar, 8) + LAZY, SNARE, 0.95)
            T.place("rim", at(bar, 8) + LAZY, RIM, 0.4, -0.1)
            T.place("rim", at(bar, 14), RIM, 0.22, 0.15)
            if ci == 1:
                T.place("rim", at(bar, 3), RIM, 0.18, 0.15)
        elif sec == "drift" or (sec == "intro" and bar >= 3) or sec == "outro":
            for s in (4, 12):
                T.place("rim", at(bar, s) + LAZY, RIM, 0.45 if sec == "drift" else 0.38, -0.1)

        # fills into the next section
        if bar == 12:
            for s, v in ((14, 0.22), (15, 0.32)):
                T.place("snare", at(bar, s) + LAZY, SNARE, v)
        if bar == 16:
            for s, v in ((12, 0.55), (13, 0.3), (14, 0.42), (15, 0.6)):
                T.place("snare", at(bar, s) + LAZY, SNARE, v)
        if bar == 24:
            for s, v in ((13, 0.3), (15, 0.45)):
                T.place("rim", at(bar, s), RIM, v, 0.12)
        if bar == 28:
            for s, v in ((14, 0.25), (15, 0.35)):
                T.place("snare", at(bar, s) + LAZY, SNARE, v)

        # hats: swung 16ths in the beat, 8ths when it's quiet
        if sec in ("A", "A2", "half") or (sec == "intro" and bar >= 3) or (sec == "outro" and bar <= 30):
            soft = sec in ("intro", "outro")
            for s in range(16):
                if sec == "A" and ci == 3 and s == 15:
                    continue
                if sec == "half" and s % 2 == 1 and s not in (3, 7, 11, 15):
                    continue
                v = HAT_VEL[s % 4] * (0.6 if soft else 1.0)
                pan = 0.25 if s % 2 == 0 else 0.15
                T.place("hats", at(bar, s) + T.human(0.005), HAT if v > 0.5 else HAT_SOFT, v * (0.9 + 0.2 * T.rand.uniform()), pan)
        else:
            for s in range(0, 16, 2):
                v = (0.55 if s % 4 == 0 else 0.4) * (0.7 if sec == "intro" else 1.0)
                T.place("hats", at(bar, s) + T.human(0.005), HAT_SOFT, v, 0.25)
        if sec == "A2" and ci in (1, 3):
            T.place("ohat", at(bar, 14), OHAT, 0.55, -0.2)
        if sec in ("drift", "A2", "half"):
            for s in range(16):
                v = 0.55 if s % 4 == 2 else (0.3 if s % 2 == 0 else 0.2)
                T.place("shaker", at(bar, s) + T.human(0.004), SHAKER, v, -0.3)

    # ── the piano's echo: a dotted-8th ping-pong, dark ──
    echo = J.delay(echo_send, ECHO * s16, feedback=0.33, mix=0.42, tone=3200)
    T.buses["piano"] = T.buses["piano"] + echo

    # ── transitions: reversed piano swells and soft noise swells into the sections ──
    for b in REV_BARS:
        rp = reverse_piano()
        T.place("rev", T.t(b) - len(rp) / J.SR, rp, 1.0, 0.05)
    T.place("fx", T.t(4, 2), J.reverse_swell(2 * T.beat), 0.5)
    T.place("fx", T.t(16, 2), J.reverse_swell(2 * T.beat), 0.6)
    T.place("fx", T.t(15), J.riser(2 * T.bar, top=4500), 0.35)
    T.place("fx", T.t(28, 2), J.reverse_swell(2 * T.beat), 0.4)

    # the record: crackle and hiss under everything (exactly the loop's length, so it never doubles)
    vin = J.vinyl(loop_s, crackle=0.7)
    r = float(np.sqrt((vin**2).mean()))
    T.place("vinyl", 0.0, np.tanh(vin / (6 * r)) * 6 * r, 1.0)  # the pops rounded off: crackle, not clicks

    # ── the keys' filter: opening in the intro, dipping in the drift, closing in the outro ──
    bar_s = T.bar

    def keys_cut(sec_t: float) -> float:
        b = sec_t / bar_s + 1  # bar position, 1-based
        if b < 5:
            return 380 * (4200 / 380) ** (((b - 1) / 4) ** 1.5)
        if b < 13:
            return 4200
        if b < 17:
            if b < 13.5:
                return 4200 * (1900 / 4200) ** ((b - 13) / 0.5)
            if b < 16.5:
                return 1900
            return 1900 * (4600 / 1900) ** ((b - 16.5) / 0.5)
        if b < 25:
            return 4600
        if b < 29:
            return 3400
        if b < 33:
            p = (b - 29) / 4
            return 4200 * (380 / 4200) ** (p**1.4)
        return 380

    T.buses["keys"] = auto_lowpass(T.buses["keys"], keys_cut)
    T.buses["piano"] = auto_lowpass(T.buses["piano"], lambda s: max(900.0, min(7000.0, 1.9 * keys_cut(s))))

    # ── tape: wow, flutter and the keys' tremolo ──
    T.buses["keys"] = tape(T.buses["keys"], loop_s, wow_ms=1.6, pan_depth=0.22, phase=0.0, beat_cycles=BARS * 2)
    T.buses["piano"] = tape(T.buses["piano"], loop_s, wow_ms=1.1, pan_depth=0.0, phase=1.9, beat_cycles=0)
    T.buses["rev"] = tape(T.buses["rev"], loop_s, wow_ms=1.1, pan_depth=0.0, phase=1.9, beat_cycles=0)

    return T.mixdown(
        {
            "keys": -18.5,
            "piano": -19.5,
            "bass": -19.5,
            "kick": -21.0,
            "snare": -24.5,
            "rim": -30.0,
            "hats": -29.5,
            "ohat": -40.0,
            "shaker": -35.0,
            "rev": -31.0,
            "fx": -36.0,
            "vinyl": -32.0,
        },
        hall={"keys": 0.22, "piano": 0.38, "rev": 0.3, "snare": 0.1, "rim": 0.18, "fx": 0.3},
        plate={"snare": 0.15, "rim": 0.1},
        duck={"bass": 2.5, "keys": 2.0, "piano": 1.0, "vinyl": 1.5},
        hp={"keys": 110, "piano": 160, "rev": 200, "hats": 4500, "ohat": 4000, "shaker": 3000, "snare": 150, "rim": 300, "fx": 300, "vinyl": 700, "kick": 30, "bass": 28},
        lp={"snare": 7000, "rim": 6000, "hats": 9500, "vinyl": 7000, "bass": 1000, "kick": 4000},
        glue=("kick", "bass", "snare"),
        master_rms=-16.5,
        ceiling=-1.5,
        hall_rt=2.0,
        master_lp=9500,
        lofi=0.5,
    )
