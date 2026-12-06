"""Blend a sparse and a full transcription of the same song to a chosen note density.

Keeps every note of the sparse transcription (e.g. Transkun on Demucs' piano stem) and
adds notes from the full one (e.g. Transkun on everything but vocals/drums), strongest
first: loud notes, the melody (top voice above middle C) before very low bass, skipping
notes the sparse part already has and very short blips. Then splits the hands again.

    python server/blend.py piano_raw.mid mix_raw.mid out_dir [3.5 4.5 5.5]

writes out_dir/blend_<notes per second>.mid for each target density.
"""
import bisect
import sys
from pathlib import Path

import pretty_midi

from hands import split_hands

SAME_ONSET = 0.06    # s: a full-mix note this close to a sparse note of the same pitch is a duplicate
MIN_LENGTH = 0.08    # s: drop shorter blips from the full mix
CHORD_WINDOW = 0.03  # s: notes sounding this soon after an onset count as simultaneous


def notes_of(path):
    return [n for i in pretty_midi.PrettyMIDI(str(path)).instruments for n in i.notes]


def candidates(sparse, full):
    """Full-mix notes not in the sparse part, best first."""
    by_pitch = {}
    for n in sparse:
        by_pitch.setdefault(n.pitch, []).append(n.start)
    for starts in by_pitch.values():
        starts.sort()

    def duplicate(n):
        s = by_pitch.get(n.pitch, [])
        i = bisect.bisect_left(s, n.start - SAME_ONSET)
        return i < len(s) and s[i] <= n.start + SAME_ONSET

    ordered = sorted(full, key=lambda n: n.start)
    starts = [n.start for n in ordered]

    def top_voice(n):
        t = n.start + CHORD_WINDOW
        for m in ordered[:bisect.bisect_right(starts, t)]:
            if m is not n and m.end > t and m.pitch > n.pitch:
                return False
        return True

    def score(n):
        return n.velocity + (25 if n.pitch >= 60 and top_voice(n) else 0) - (20 if n.pitch < 40 else 0)

    pool = [n for n in full if not duplicate(n) and n.end - n.start >= MIN_LENGTH]
    return sorted(pool, key=score, reverse=True)


def blend(sparse, full, density, tempo=120.0):
    """-> PrettyMIDI with Right Hand / Left Hand tracks at about `density` notes per second."""
    length = max(n.end for n in sparse + full)
    extra = candidates(sparse, full)[:max(0, int(density * length) - len(sparse))]
    notes = [pretty_midi.Note(n.velocity, n.pitch, n.start, n.end) for n in sparse + extra]
    right, left = split_hands(notes)
    out = pretty_midi.PrettyMIDI(initial_tempo=tempo)
    for name, part in (("Right Hand", right), ("Left Hand", left)):
        track = pretty_midi.Instrument(0, name=name)
        track.notes = sorted(part, key=lambda n: n.start)
        out.instruments.append(track)
    return out


def main(argv):
    if len(argv) < 4:
        raise SystemExit(__doc__)
    sparse_path, full_path, out_dir = argv[1:4]
    targets = [float(x) for x in argv[4:]] or [3.5, 4.5, 5.5]
    sparse, full = notes_of(sparse_path), notes_of(full_path)
    tempo = pretty_midi.PrettyMIDI(sparse_path).get_tempo_changes()[1][0]
    Path(out_dir).mkdir(parents=True, exist_ok=True)
    for density in targets:
        midi = blend(sparse, full, density, tempo)
        path = Path(out_dir) / f"blend_{density:g}.mid"
        midi.write(str(path))
        r, l = (len(i.notes) for i in midi.instruments)
        print(f"{path}  right {r}  left {l}  {(r + l) / midi.get_end_time():.1f} notes/s")


if __name__ == "__main__":
    main(sys.argv)
