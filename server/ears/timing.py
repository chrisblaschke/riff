"""Snap RNN-T emission times to speech onsets when there's a clear acoustic boundary."""
import numpy as np


class Clock:
    def __init__(self):
        self.levels = self.rest = np.empty(0, np.float32)

    def push(self, x):
        audio = np.concatenate([self.rest, x])
        n = len(audio) // 160 * 160
        rms = np.sqrt(np.mean(audio[:n].reshape(-1, 160)**2, axis=1))
        self.levels = np.concatenate([self.levels, rms])
        self.rest = audio[n:].copy()

    def start(self, frame, previous):
        # One frame every 80 ms. An emission is typically 330–420 ms late.
        ms = max(0, frame * 80 - 360)
        if previous is None:
            # Especially in babble the first word may lag even further.
            # Estimate the noise from Mic's pre-roll, not the whole command.
            head = self.levels[:64]
            if len(head):
                rise = np.flatnonzero(head > max(.1 * head.max(), 3 * np.percentile(head[:20], 20)))
                if len(rise):
                    return int(rise[0]) * 10
            return ms

        # "Move … this one" — after a pause, trust the rise out of silence
        # over the token clock. Inside continuous speech leave it alone.
        left = max(previous // 10, ms // 10 - 38)  # silence before the last word says nothing about this one
        region = self.levels[left:ms // 10 + 11]
        if len(region):
            floor, quiet = .03 * region.max(), 0
            for i, level in enumerate(region):
                if level <= floor:
                    quiet += 1
                    continue
                at = (left + i) * 10
                if quiet >= 8 and abs(at - ms) <= 240:
                    return max(previous, at)
                quiet = 0
        return max(previous, ms)
