"""Regression: a flushed dip must not move subsequent words. Pass 3+ 16 kHz s16le clips."""
import sys

import numpy as np
import torch
from listen import Ear, step


@torch.inference_mode()
def check(files):
    plain, paused = Ear(), Ear()
    for i, file in enumerate(files):
        # Include real samples in every dip, not an empty end-of-stream flush.
        x = np.fromfile(file, np.int16).astype(np.float32) / 32768
        x = np.pad(x, (0, 1600 + i * 512))
        for offset in range(0, len(x), step):
            part = x[offset:offset + step]
            plain.push(part, False)
            paused.push(part, offset + step >= len(x))
    tail = np.zeros(512, np.float32)
    expected, actual = plain.push(tail, True), paused.push(tail, True)
    assert expected["words"] and expected == actual
    print(f"{len(files)} dips, {len(actual['words'])} identical words and start times")


if __name__ == "__main__":
    if len(sys.argv) < 4:
        raise SystemExit(__doc__)
    check(sys.argv[1:])
