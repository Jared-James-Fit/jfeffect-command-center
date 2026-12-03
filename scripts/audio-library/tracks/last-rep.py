"""Last Rep: hard trap in D minor at 144 BPM (a half-time feel, 72), 44 bars, about 73 s.

An original piece written for JF Effect. Nothing in it is licensed from anyone:
the bells, 808s, kick, clap, snare, hats, pad, risers and sub drops are
synthesized in jfdsp, and the only recorded sounds are CC0 (VSCO-2-CE: violin
section, cello section, F horn, timpani, concert bass drum).

Harmony: i - VI - iv - V in D minor (Dm, Bb, Gm, A), two bars a chord, the A
major's C# pulling home to D. Every pitched note is derived from the chord
table below, and `_check_harmony` refuses to render if a note leaves its chord
or two held notes sit a semitone apart.

Low end: the 808 owns the sub. The kick is cut to its punch (~50 ms), so it never beats
against the 808 under it; the impacts' sub drop lands an octave under the 808's D2 instead of
sweeping through it, the concert bass drum is low-passed to its D1 thump (its 140 Hz mode is a
C#3), and the timpani's near-semitone second mode is notched out. The 808 carries a quiet layer of
chord tones from ~150 to ~600 Hz so the sliding line is heard on a phone speaker.

The hook is a 2-bar FM bell motif (3-3-2 rhythm, up to the high third, then
falling back), sung on each chord's own tones; the last chord of each 8-bar
cycle gets a turnaround that climbs to the leading tone.

Form:
   1-8   intro: the bell hook and a pad whose low-pass opens bar by bar; quiet
         hats and a rim from bar 5, a riser and a triplet hat roll, then a stop
  9-24   drop: impact, trap kick and gliding 808 on the chord roots, clap on
         beat 3, 8th hats with triplet and 32nd rolls; from bar 17 the bells
         are doubled an octave up and the kick/808 pattern gets busier
 25-28   breakdown: drums out, one chord a bar, the hook's first bar over each,
         long 808s; a timpani roll on the A chord's own E and A, a snare roll and a
         riser into a half-beat stop (the preview starts there, into the drop)
 29-44   final drop: everything, plus violins and cellos holding the chords,
         808 octave jumps and slides, horns playing a falling line from bar 37;
         bar 44 stops on the clap and the 808 dives, a reverse swell leads back
         into bar 1 (the mixdown wraps the tail, so the loop has no seam)
"""
from __future__ import annotations

import functools
import math

import numpy as np
from scipy import signal

import jfdsp as d

BPM = 144
BARS = 44
SEED = 4417

META = {
    "slug": "last-rep",
    "title": "Last Rep",
    "artist": "JF Effect",
    "genres": ["trap"],
    "moods": ["aggressive", "confident", "dark"],
    "intensity": 4,
    "bpm": BPM,
    "key": "D minor",
    "categories": ["pr_attempt", "heavy_day", "volume"],
    "description": (
        "Hard trap in D minor: a dark bell hook over sliding 808s and rolling hats, "
        "with a short breakdown before the last drop. Made for a top set or the last rep of a hard day."
    ),
    # the half-beat stop at bar 28 beat 3.5 (46.458 s), so the clip opens straight into the final drop's impact
    "preview_start": 46.46,
    "loop": True,
}

# ── harmony as data ─────────────────────────────────────────────────────────

# D natural minor, plus C# (the harmonic minor's leading tone, only inside the A major chord)
SCALE_PCS = {2, 4, 5, 7, 9, 10, 0, 1}
CHORD_PCS = {
    "Dm": (2, 5, 9),  # D F A
    "Bb": (10, 2, 5),  # Bb D F
    "Gm": (7, 10, 2),  # G Bb D
    "A": (9, 1, 4),  # A C# E
}
PROG = ["Dm", "Bb", "Gm", "A"]


def tones_in(pcs, lo: int, hi: int) -> list[int]:
    """Every chord tone between lo and hi (MIDI, inclusive), ascending."""
    return [m for m in range(lo, hi + 1) if m % 12 in pcs]


def lowest(pc: int, lo: int) -> int:
    m = lo
    while m % 12 != pc:
        m += 1
    return m


def build_chords() -> dict:
    out = {}
    for name, pcs in CHORD_PCS.items():
        root_pc = pcs[0]
        out[name] = {
            "pcs": set(pcs),
            "root808": lowest(root_pc, 31),  # D2, Bb1, G1, A1
            "pad": tones_in(pcs, 49, 62),  # close voicing in the third octave
            "ladder": tones_in(pcs, 61, 82),  # the bells' ladder: six chord tones from ~D4 to ~Bb5
            "vln": tones_in(pcs, 73, 79)[:2],  # violins high on two chord tones
            "cello": lowest(root_pc, 43),  # D3, Bb2, G2, A2
        }
    return out


CHORDS = build_chords()
# the horns' falling line in the last 8 bars: A3 F3 D3 C#3 (the C# resolving up to the D of bar 1)
HORN_LINE = {"Dm": 57, "Bb": 53, "Gm": 50, "A": 49}
# 808 note offsets used in the patterns below (root, fifth, octave): all chord tones of a triad
BASS_OFFSETS = (0, 7, 12)
# the 808's phone layer, (semitones above the note, gain): over a root its 3rd, 4th, 6th and 8th
# harmonics (the fifth and the root, consonant over any triad on that root); over the fifth the root
# and fifth above it instead (the fifth's own 3rd and 6th harmonics are the chord's 9th, a semitone
# off the minor third in Dm and off the Bb in Gm)
OVERTONES_808 = {
    "root": ((19, 0.30), (24, 0.25), (31, 0.20), (36, 0.15)),
    "fifth": ((17, 0.30), (24, 0.25), (29, 0.20), (36, 0.15)),
}
OVERTONE_KIND = {0: "root", 7: "fifth", 12: "root"}

# ── the hook ────────────────────────────────────────────────────────────────

# (16th step in 2 bars, ladder index, length in 16ths, velocity): D5 A4 D5 F5 D5 A4 | D5 A4 F4 A4 F4 over Dm
MOTIF = [
    (0, 3, 3, 1.0), (3, 2, 3, 0.8), (6, 3, 2, 0.88), (8, 4, 4, 1.0), (12, 3, 2, 0.72), (14, 2, 2, 0.66),
    (16, 3, 3, 0.95), (19, 2, 3, 0.8), (22, 1, 2, 0.84), (24, 2, 6, 0.9), (30, 1, 2, 0.6),
]
# the turnaround on the last chord of an 8-bar cycle (A): C#5 A4 E4 A4 C#5 E5 C#5, climbing back to D
MOTIF_TURN = MOTIF[:6] + [
    (16, 3, 3, 0.95), (19, 2, 3, 0.8), (22, 1, 2, 0.8), (24, 2, 2, 0.8), (26, 3, 2, 0.86), (28, 4, 2, 0.92), (30, 3, 2, 0.82),
]

# ── drums as data ───────────────────────────────────────────────────────────

# Kick and 808 over a 2-bar chord (32 16ths): (step, 808 offset from the root, glide)
# glide: None, "next" (slide into the next chord's root at the end), an offset to slide to mid-note, or "dive"
BASS_PATTERNS = {
    "P1": [(0, 0, None), (10, 0, None), (16, 0, None), (23, 0, None), (26, 0, "next")],
    "P2": [(0, 0, None), (7, 0, None), (10, 0, None), (16, 0, None), (26, 0, None), (29, 7, "next")],
    "P3": [(0, 0, None), (3, 0, None), (10, 0, 12), (16, 0, None), (19, 12, None), (23, 0, None), (26, 0, None), (30, 7, "next")],
    "END": [(0, 0, None), (10, 0, None), (16, 0, None), (23, 0, "dive")],
}

# hats, one code per beat (quarter note at 144): where in the beat the hits fall
HAT_DIV = {
    "q": [0.0],
    "8": [0.0, 0.5],
    "16": [0.0, 0.25, 0.5, 0.75],
    "t": [0.0, 1 / 3, 2 / 3],  # 8th triplets
    "t16": [k / 6 for k in range(6)],  # 16th triplets (the triplet roll)
    "32": [k / 8 for k in range(8)],  # 32nds (the roll into a downbeat)
    "o8": [0.0],  # closed on the beat, an open hat on the "and"
    "-": [],
}
HAT_BARS = {
    "q": ["q", "q", "q", "q"],
    "a": ["8", "8", "8", "8"],
    "b": ["8", "8", "8", "t"],
    "c": ["8", "16", "8", "o8"],
    "d": ["8", "8", "t16", "8"],
    "e": ["8", "8", "8", "32"],
    "f": ["16", "8", "t", "16"],
    "g": ["8", "t", "8", "32"],
    "h": ["8", "8", "t16", "-"],  # into a drop: a triplet roll, then a stop
    "s": ["8", "8", "-", "-"],  # the last bar: stops on the clap
}
# 4-bar hat phrases, by the bar each phrase starts on
HAT_PHRASES = {
    5: ["q", "a", "a", "h"],
    9: ["a", "b", "a", "e"],
    13: ["a", "c", "b", "g"],
    17: ["a", "b", "c", "e"],
    21: ["a", "c", "d", "e"],
    29: ["c", "b", "f", "e"],
    33: ["a", "d", "c", "g"],
    37: ["c", "b", "f", "e"],
    41: ["c", "d", "f", "s"],
}
# which kick/808 pattern each 2-bar chord of the drops plays, by its first bar
BASS_PLAN = {
    9: "P1", 11: "P1", 13: "P1", 15: "P1",
    17: "P1", 19: "P2", 21: "P1", 23: "P2",
    29: "P2", 31: "P3", 33: "P2", 35: "P3",
    37: "P3", 39: "P3", 41: "P2", 43: "END",
}


def section(bar: int) -> str:
    if bar <= 8:
        return "intro"
    if bar <= 24:
        return "drop1"
    if bar <= 28:
        return "break"
    return "drop2"


def segments() -> list[tuple[int, int, str]]:
    """(first bar, bars, chord): two bars a chord, one a chord in the breakdown."""
    out = []
    bar = 1
    for i in range(12):  # intro and the first drop
        out.append((bar, 2, PROG[i % 4]))
        bar += 2
    for i in range(4):  # the breakdown
        out.append((bar, 1, PROG[i]))
        bar += 1
    for i in range(8):  # the final drop
        out.append((bar, 2, PROG[i % 4]))
        bar += 2
    assert bar == BARS + 1
    return out


def _check_harmony():
    """Every pitched note is a tone of its chord and inside the key; no two held notes a semitone apart."""
    for name, ch in CHORDS.items():
        pcs = ch["pcs"]
        assert pcs <= SCALE_PCS, name
        held = list(ch["pad"]) + list(ch["vln"]) + [ch["cello"], HORN_LINE[name], ch["root808"]]
        for m in held + list(ch["ladder"]):
            assert m % 12 in pcs, (name, m)
        for off in BASS_OFFSETS:
            assert (ch["root808"] + off) % 12 in pcs, (name, off)
            assert (ch["root808"] + off + 12) % 12 in pcs, (name, "octave", off)
            for semis, _ in OVERTONES_808[OVERTONE_KIND[off]]:
                assert (ch["root808"] + off + semis) % 12 in pcs, (name, "overtone", off, semis)
        for a in held:
            for b in held:
                assert (a - b) % 12 not in (1, 11), (name, a, b)
        for motif in (MOTIF, MOTIF_TURN):
            for _, idx, _, _ in motif:
                assert idx < len(ch["ladder"]), (name, idx)
        assert len(ch["vln"]) == 2 and len(ch["pad"]) >= 3, name
    # a root's layer slides with the 808 into the next chord, so it is only roots and fifths
    assert all(semis % 12 in (0, 7) for semis, _ in OVERTONES_808["root"])
    for m, semis in ROLL_NOTES:
        assert m % 12 in CHORD_PCS["A"], m
        assert abs(89.6 * 2 ** (semis / 12) - d.mtof(m)) < 0.5, m
    for pat in BASS_PATTERNS.values():
        for _, off, gl in pat:
            assert off in BASS_OFFSETS and (gl is None or gl in ("next", "dive") or gl in BASS_OFFSETS)


# ── instruments made here ───────────────────────────────────────────────────


@functools.lru_cache(maxsize=None)
def bell_note(midi: int, dur: float, vel: float) -> np.ndarray:
    """The hook's bell: jfdsp's dark FM bell (3.5:1, its inharmonic shimmer) over a mallet body.

    The FM bell's strongest attack partial sits ~2.5x up (a major tenth), which on its own reads
    as a major third over a minor chord; the body (the note itself, its octave and twelfth, and a
    quiet sine an octave down) keeps the pitch on the chord tone while the shimmer stays."""
    n = int(dur * d.SR)
    fm = d.bell(midi, max(dur, 1.2), vel)[:n]
    t = np.arange(n) / d.SR
    f = d.mtof(midi)
    body = (
        np.sin(2 * np.pi * f * t) * np.exp(-t / 0.85)
        + 0.3 * np.sin(2 * np.pi * 2 * f * t) * np.exp(-t / 0.22)
        + 0.14 * np.sin(2 * np.pi * 3 * f * t) * np.exp(-t / 0.12)
        + 0.22 * np.sin(2 * np.pi * f / 2 * t) * np.exp(-t / 0.5)
    ) * np.minimum(1, t / 0.003) * vel
    y = 0.62 * fm + 0.72 * body
    return d.fade(y.astype(np.float32), 0.001, min(0.2, dur * 0.3))


def overtones(midi: int, dur: float, glide, decay: float, layers) -> np.ndarray:
    """The 808's phone layer: sines on chord tones above the note, sharing its pitch punch and glide
    (so they slide with it), each fading faster the higher it sits, lightly glued."""
    rel = 0.06
    n = int((dur + rel) * d.SR)
    t = np.arange(n) / d.SR
    f = np.full(n, d.mtof(midi))
    f *= 1 + 0.9 * np.exp(-t / 0.01)
    if glide:
        at, semis = glide
        f *= 2 ** (semis * np.clip((t - at) / 0.07, 0, 1) / 12)
    y = np.zeros(n)
    for semis, g in layers:
        r = 2 ** (semis / 12)
        y += g * np.sin(d.phase_osc(f * r, n)) * np.exp(-t / (decay * 0.7 / math.sqrt(r)))
    return d.fade((np.tanh(1.2 * y) / 1.2).astype(np.float32), 0.002, rel)


def b808x(midi: int, dur: float, glide=None, decay: float = 1.9, kind: str = "root") -> np.ndarray:
    """The 808: jfdsp's b808 driven lightly (its 5th harmonic, a major third over a minor root, sits
    ~31 dB under the note at drive 1.8 against ~26 dB at 2.6), an octave layer gliding with it,
    and the phone layer (`OVERTONES_808`): chord tones from ~150 Hz to ~600 Hz, where a phone
    speaker starts to play, so the sliding line is heard on one. Over a root the layer is the root's
    own consonant harmonics and slides wherever the 808 slides; over the fifth it follows only an
    octave move, and on a slide to another note it stops where the slide starts, so it never lands
    on a note outside the next chord."""
    lo = d.b808(midi, dur, glide, drive=1.8, decay=decay, distort=0.0)
    hi = d.b808(midi + 12, dur, glide, drive=1.6, decay=decay * 0.8, distort=0.0)
    out = lo + 0.45 * hi
    if kind == "root" or not glide or glide[1] % 12 == 0:
        top = overtones(midi, dur, glide, decay, OVERTONES_808[kind])
    else:
        top = overtones(midi, max(0.05, glide[0] + 0.02), None, decay, OVERTONES_808[kind])
    k = min(len(top), len(out))
    out[:k] += top[:k]
    return out


def sampled(samples, midi: int, vel: int, dur: float, release: float, attack: float = 0.004, rr=None) -> np.ndarray:
    s = d.pick(samples, midi, vel, rr)
    return d.fade(d.pitched(s.path, midi - s.midi, dur + release), attack, release)


def semis_to(src_hz: float, dst_midi: int) -> float:
    return 12 * math.log2(d.mtof(dst_midi) / src_hz)


KICK_TAIL = 0.05  # seconds: the kick's tail after its first 15 ms

# (the synthesized drum's own frequency, the G it's tuned to)
DRUM_TUNING = {
    "kick": semis_to(46.0, 31),  # G1
    "snare": semis_to(230.0, 55),  # G3
    "clap": semis_to(185.0, 55),  # G3
    "rim": semis_to(1700.0, 91),  # G6
}
assert all(abs(v) < 3 for v in DRUM_TUNING.values())


def tune(x: np.ndarray, semis: float) -> np.ndarray:
    """A synthesized one-shot (48 kHz) shifted by `semis` (FFT resampling, ends faded)."""
    return d.fade(d.resample_semis(x, semis, src_sr=d.SR), 0.0005, 0.01)


TIMP_D = -3.45  # the timpani's low drum (~89.6 Hz) down to D2
TIMP_A = 3.55  # and up to A2
TIMP_E = 12 * math.log2(82.41 / 89.6)  # and down to E2 (-1.45)
# the breakdown's last bar (A major): the roll alternates its own tones, E2 then A2, so the A lands
# last and the impact's D at bar 29 resolves it (V to i); never a D against the chord's C#
ROLL_NOTES = ((40, TIMP_E), (45, TIMP_A))  # (MIDI, semitones from the sample)


@functools.lru_cache(maxsize=None)
def timpani(semis: float, rr: int = 1) -> np.ndarray:
    """The CC0 timpani, cleaned of the partial that would rub: besides its principal (89.7 Hz in the
    recording) it rings a second mode at 95.05 Hz, a near-semitone above it (a D#2 under the 808's
    D2 at the drop impacts, beating at ~4 Hz; a Bb2 against the A2 in the roll), notched out here;
    and its "fifth" (138.5 Hz, ~55 cents sharp of a true fifth) is taken down ~6 dB."""
    x = d.INST.timpani(rr)[: int(4 * 44100)].astype(np.float64)
    b, a = signal.iirnotch(95.05, 25, fs=44100)
    x = signal.filtfilt(b, a, x, axis=0)
    b, a = signal.iirpeak(138.5, 12, fs=44100)
    x = x - 0.5 * signal.filtfilt(b, a, x, axis=0)
    return d.fade(d.resample_semis(x.astype(np.float32), semis), 0.001, 1.0)


def tuned_drop(midi: int, seconds: float = 1.6) -> np.ndarray:
    """A sub drop locked to the chord: it falls from an octave up onto `midi` in ~0.15 s and rings
    there. jfdsp's sub_drop glides 82 Hz down to 30 Hz across a second, which under a held D2 808
    (73 Hz) beats at 4 to 20 Hz the whole way, the drop's low end wobbling; this one lands an exact
    octave under the 808 and stays put."""
    n = int(seconds * d.SR)
    t = np.arange(n) / d.SR
    f = d.mtof(midi) * (1 + np.exp(-t / 0.05))
    y = np.sin(d.phase_osc(f, n)) * np.exp(-t / 0.55)
    return d.fade(np.tanh(1.5 * y).astype(np.float32), 0.003, 0.2)


@functools.lru_cache(maxsize=None)
def boom(big: bool) -> np.ndarray:
    # the concert bass drum's low mode (~35.5 Hz) up a semitone sits on D1; its next membrane mode
    # (~140 Hz, a C#3) would rub against the D3 in the pad and the 808 on the drop's Dm downbeat, so
    # the drum is only its thump (the timpani's D, the crash and the sub drop carry the attack)
    x = d.INST.bass_drum(big)[: int(4 * 44100)]
    x = d.resample_semis(x, 1.0)
    for _ in range(2):  # 8th order: the D1 mode untouched, the 130-160 Hz hump ~45 dB down
        x = d.butter(x, "lowpass", 70, 4)
    return d.fade(x, 0.001, 1.3)


# ── the piece ───────────────────────────────────────────────────────────────


def render() -> np.ndarray:
    _check_harmony()
    T = d.Track(bpm=BPM, bars=BARS, seed=SEED)
    six = T.sixteenth
    segs = segments()

    # the drums' pitched parts tuned to G, the one note a whole tone or more from every chord tone
    # in Dm, Bb, Gm and A (the kick's ~46 Hz body to G1, the snare's 230 Hz and the clap's 185 Hz
    # bodies to G3, the rim's 1.7 kHz to G6)
    K = tune(d.kick("trap"), DRUM_TUNING["kick"])
    # every kick lands with an 808, so the kick is only the punch: its saturated G1 tail is cut to
    # ~50 ms, or it beats against the 808 (A1, Bb1, D2) at 6 to 24 Hz and the drop's low end wobbles
    kt = np.arange(len(K)) / d.SR
    K = (K * np.where(kt < 0.015, 1.0, np.exp(-(kt - 0.015) / KICK_TAIL))).astype(np.float32)
    CL, CL_BIG = tune(d.clap(0.14), DRUM_TUNING["clap"]), tune(d.clap(0.22), DRUM_TUNING["clap"])
    SN = tune(d.snare("tight"), DRUM_TUNING["snare"])
    RIM = tune(d.rim(), DRUM_TUNING["rim"])
    SUB = d.sub_drop(1.6)  # only where no 808 sounds (the loop's way back into the intro)
    SUB_D = tuned_drop(26)  # where the 808 lands on D2: a D1 under it
    CRASH = d.crash(1.6)

    def impact(at: float, big: bool):
        T.place("perc", at, boom(big), 0.95 if big else 0.6)
        T.place("perc", at, timpani(TIMP_D, 1), 0.6 if big else 0.4)
        T.place("bass", at, SUB_D if big else SUB, 0.5 if big else 0.32)
        T.place("cym", at, CRASH, 0.9 if big else 0.5, 0.15)

    # ── bells: rendered a chord at a time so their delay never rings into the next chord ──
    for si, (bar0, nbars, name) in enumerate(segs):
        ch = CHORDS[name]
        sec = section(bar0)
        seg_len = nbars * T.bar
        buf = np.zeros((int((seg_len + 1.6) * d.SR), 2), np.float32)
        cycle_last = name == "A" and nbars == 2
        motif = MOTIF_TURN if cycle_last else MOTIF
        double = (sec == "drop1" and bar0 >= 17) or (sec == "drop2" and bar0 >= 37)
        for step, idx, length, vel in motif:
            if step >= nbars * 16:
                continue
            at = step * six
            dur = min(max(length * six * 2.2, 0.8), seg_len - at)
            m = ch["ladder"][idx]
            x = bell_note(m, round(dur, 4), vel)
            i = int(round((at + T.rand.uniform(-0.0015, 0.0015)) * d.SR)) if step else 0
            k = min(len(x), len(buf) - i)
            buf[i : i + k] += d.stereo(x[:k]) * d.pan_gain(-0.12)
            if double:
                y = bell_note(m + 12, round(min(dur, 0.9), 4), vel * 0.8)
                k2 = min(len(y), len(buf) - i)
                buf[i : i + k2] += d.stereo(y[:k2]) * d.pan_gain(0.35) * 0.3
        wet = d.delay(buf, 3 * six, feedback=0.3, mix=0.26, tone=3200)
        seg = buf + wet
        # keep the segment, then a short fade at the chord change
        end = int(seg_len * d.SR)
        fl = int(0.12 * d.SR)
        seg[end : end + fl] *= np.linspace(1, 0, fl)[:, None]
        seg[end + fl :] = 0
        if sec == "intro":
            # the intro's bells start dark and brighten into the drop
            seg = d.butter(seg, "lowpass", 1700 if bar0 <= 4 else 3600)
        gain = {"intro": 0.85, "drop1": 1.0, "break": 1.05, "drop2": 1.05}[sec]
        T.place("bells", T.t(bar0), seg, gain)

    # ── pad: the chord, close; its low-pass opens across the intro ──
    for si, (bar0, nbars, name) in enumerate(segs):
        ch = CHORDS[name]
        sec = section(bar0)
        dur = nbars * T.bar
        if sec == "intro":
            p = d.pad(ch["pad"], dur, cutoff=6000, a=0.5, r=0.35, warmth=0.6)
            k = si  # 0..3
            f0 = 300 * (2800 / 300) ** (k / 4)
            f1 = 300 * (2800 / 300) ** ((k + 1) / 4)
            p = d.sweep_lowpass(p, f0, f1, q=0.9)
            T.place("pad", T.t(bar0), p, 1.4)
        elif sec == "break":
            p = d.pad(ch["pad"], dur, cutoff=1500, a=0.25, r=0.3, warmth=0.7)
            T.place("pad", T.t(bar0), p, 1.3)
        else:
            p = d.pad(ch["pad"], dur, cutoff=1900, a=0.35, r=0.35, warmth=0.6)
            T.place("pad", T.t(bar0), p, 0.85)

    # ── strings in the final drop: violins high, cellos on the root ──
    for bar0, nbars, name in segs:
        if section(bar0) != "drop2":
            continue
        ch = CHORDS[name]
        dur = nbars * T.bar
        rel = 0.45
        for j, m in enumerate(ch["vln"]):
            x = sampled(d.INST.violin, m, 2, dur - rel, rel, attack=0.3)
            T.place("strings", T.t(bar0), x, 0.6, 0.3 if j else -0.3)
        x = sampled(d.INST.cello, ch["cello"], 1, dur - rel, rel, attack=0.2)
        T.place("strings", T.t(bar0), x, 0.55, -0.1)
        if bar0 >= 37:
            hm = HORN_LINE[name]
            T.place("brass", T.t(bar0), sampled(d.INST.horn, hm, 2, dur - rel, rel, attack=0.08), 0.8, -0.15)
            T.place("brass", T.t(bar0), sampled(d.INST.horn, hm + 12, 1, dur - rel, rel, attack=0.12), 0.3, 0.2)

    # ── kick and 808 ──
    def next_root(si: int) -> int:
        return CHORDS[segs[(si + 1) % len(segs)][2]]["root808"]

    for si, (bar0, nbars, name) in enumerate(segs):
        sec = section(bar0)
        root = CHORDS[name]["root808"]
        if sec == "break":
            last = bar0 == 28
            dur = (2.5 * T.beat if last else T.bar) - 0.03
            gl = None if last else (dur - 0.14, next_root(si) - root)
            T.place("bass", T.t(bar0), b808x(root, dur, gl, decay=2.0), 0.8)
            continue
        if sec not in ("drop1", "drop2"):
            continue
        pat = BASS_PATTERNS[BASS_PLAN[bar0]]
        t0 = T.t(bar0)
        for j, (step, off, gl) in enumerate(pat):
            end = pat[j + 1][0] if j + 1 < len(pat) else 32
            dur = (end - step) * six - 0.02
            note = root + off
            glide = None
            decay = 1.9
            if gl == "next":
                glide = (max(0.05, dur - 0.13), next_root(si) - note)
            elif gl == "dive":
                dur = 9 * six
                glide = (0.32, -12)
                decay = 0.55
            elif gl is not None:
                glide = (dur * 0.45, gl - off)
            v = 1.0 if step % 16 == 0 else 0.92
            T.place("bass", t0 + step * six, b808x(note, dur, glide, decay=decay, kind=OVERTONE_KIND[off]), v)
            kv = 1.0 if step % 16 == 0 else 0.85
            T.place("kick", t0 + step * six, K, kv * (0.96 + 0.04 * T.rand.uniform()))

    # ── clap on beat 3, snare under it; ghosts and fills ──
    for bar in range(1, BARS + 1):
        sec = section(bar)
        t0 = T.t(bar)
        if sec in ("drop1", "drop2"):
            T.place("clap", t0 + 8 * six, CL_BIG if sec == "drop2" or bar == 44 else CL, 1.0)
            T.place("snare", t0 + 8 * six, SN, 0.55)
            pos = (bar - 1) % 4 + 1
            if pos == 4 and bar not in (24, 44):
                T.place("snare", t0 + 14 * six, SN, 0.22)
            if sec == "drop2" and bar in (36, 40):
                for k, s in enumerate((12, 13, 14, 15)):
                    T.place("snare", t0 + s * six, SN, 0.25 + 0.15 * k)
            if bar in (12, 20, 32):
                T.place("clap", t0 + 15 * six, CL, 0.3)
        elif sec == "intro" and bar >= 5:
            T.place("rim", t0 + 8 * six, RIM, 0.8)
            if bar == 8:
                T.place("rim", t0 + 11 * six, RIM, 0.45)
        # the breakdown's last bar: a snare roll into a stop
        if bar == 28:
            hits = [k * 2 for k in range(4)] + [8 + k for k in range(4)] + [12 + k * 0.5 for k in range(4)]
            for k, s in enumerate(hits):
                T.place("snare", t0 + s * six, SN, 0.15 + 0.6 * (k / len(hits)) ** 1.3)

    # ── hats ──
    H, H_ROLL, H_OPEN = d.hat(0.026), d.hat(0.017), d.hat(0.17)
    for start, phrase in HAT_PHRASES.items():
        for i, code in enumerate(phrase):
            bar = start + i
            t0 = T.t(bar)
            intro = section(bar) == "intro"
            for beat, div in enumerate(HAT_BARS[code]):
                hits = HAT_DIV[div]
                roll = div in ("t16", "32", "t")
                for h, frac in enumerate(hits):
                    at = t0 + (beat + frac) * T.beat
                    if roll:
                        v = 0.38 + 0.45 * h / max(1, len(hits) - 1)
                        x = H_ROLL
                    else:
                        v = 0.92 if frac == 0 and beat % 2 == 0 else 0.7 if frac == 0 else 0.55
                        x = H
                    if intro:
                        v *= 0.6
                    pan = 0.2 + (0.12 if h % 2 else -0.06)
                    T.place("hats", at + T.human(0.003), x, v * (0.92 + 0.12 * T.rand.uniform()), pan)
                if div == "o8":
                    T.place("hats", t0 + (beat + 0.5) * T.beat, H_OPEN, 0.5, 0.3)

    # ── impacts, rolls and transitions ──
    impact(T.t(1), big=False)  # the loop comes back round to the intro
    impact(T.t(9), big=True)
    T.place("cym", T.t(17), CRASH, 0.55, -0.15)
    T.place("bass", T.t(25), SUB_D, 0.3)
    T.place("timp", T.t(25), timpani(TIMP_D, 2), 0.7, -0.2)
    impact(T.t(29), big=True)
    T.place("cym", T.t(37), CRASH, 0.6, -0.15)
    # timpani roll E-A through the breakdown's last bar
    for j in range(12):
        at = T.t(28) + j * (3.5 * T.beat / 12)
        T.place("timp", at, timpani(ROLL_NOTES[j % 2][1], 1 + j % 2), 0.25 + 0.6 * j / 11, -0.25 if j % 2 else 0.25)

    T.place("fx", T.t(7), d.riser(2 * T.bar), 0.55)
    T.place("fx", T.t(8, 2), d.reverse_swell(2 * T.beat), 0.5)
    T.place("fx", T.t(24, 3), d.reverse_swell(T.beat), 0.35)
    T.place("fx", T.t(25), d.downlifter(2 * T.bar), 0.4)
    T.place("fx", T.t(27), d.fade(d.riser(2 * T.bar - 0.5 * T.beat), 0.0, 0.012), 0.6)
    T.place("fx", T.t(28, 2), d.fade(d.reverse_swell(1.5 * T.beat), 0.0, 0.012), 0.45)
    T.place("fx", T.t(32, 3), d.reverse_swell(T.beat), 0.3)
    T.place("fx", T.t(40, 3), d.reverse_swell(T.beat), 0.3)
    T.place("fx", T.t(44, 2), d.reverse_swell(2 * T.beat), 0.5)  # back round into bar 1

    # The balance, with the 808 (which owns the sub) 2.8 dB up on the rest. The glue saturates the
    # kick, 808, snare and clap at their absolute level, so the lift is made by taking everything
    # else down (the master brings it back up): the 808 hits the glue as hard as it always did and
    # never gains the odd harmonics (a major third over its root) that pushing it harder would add.
    # The kick, now only its punch, sits ~2.5 dB over where its attack was, so it still cuts
    # through the louder 808. The perc bus (the bass drum's thump and the timpani's D) has ~14 dB
    # less energy since the drum lost its 130-160 Hz hump, so its target came down by that: the
    # thump and the timpani stay where they were instead of being pulled up 14 dB.
    balance = {
        "kick": -22.0, "bass": -14.0, "clap": -23.0, "snare": -29.0, "rim": -38.0, "timp": -36.0, "hats": -28.5,
        "bells": -19.2, "pad": -25.5, "strings": -30.0, "brass": -33.0, "perc": -40.4, "cym": -36.0, "fx": -31.0,
    }
    return T.mixdown(
        {bus: db - 2.8 for bus, db in balance.items()},
        hall={"bells": 0.2, "pad": 0.3, "strings": 0.4, "brass": 0.35, "perc": 0.3, "timp": 0.35, "fx": 0.2, "clap": 0.06, "rim": 0.3},
        plate={"clap": 0.3, "snare": 0.25, "rim": 0.2},
        duck={"bass": 4.5, "pad": 3.0, "strings": 2.0, "brass": 2.0, "bells": 1.5},
        hp={"pad": 110, "bells": 170, "strings": 120, "brass": 90, "hats": 5500, "clap": 250, "snare": 200, "rim": 400, "fx": 120, "cym": 3000},
        lp={"bells": 3600, "strings": 7500, "brass": 6000, "perc": 9000, "pad": 5000, "cym": 11000},
        master_rms=-14.8,
        ceiling=-1.2,
        hall_rt=2.2,
    )
