"""Private stdin/stdout worker for Riff. 16 kHz mono, s16le. Models must already be local."""
import base64
import copy
import json
import os
import sys

import numpy as np
import torch
from timing import Clock
from turn import Turn, step
from transformers import AutoModelForRNNT, AutoProcessor
from transformers.models.nemotron_asr_streaming.generation_nemotron_asr_streaming import (
    NemotronAsrStreamingRNNTDecoderCache,
)

checkpoint = "nvidia/nemotron-speech-streaming-en-0.6b"
options = dict(revision="ebe59e5a817142986528bbbee5dba8db7b38ed50", local_files_only=True)
processor = AutoProcessor.from_pretrained(checkpoint, **options)
processor.set_num_lookahead_tokens(1)

# Other work shares the GPU and can fill it. Eight cores keep up too: about 60 ms for each piece rather than 25.
gpu = torch.cuda.is_available()
device = "cuda" if gpu else "cpu"
torch.set_num_threads(1 if gpu else 8)


def no_room(e):
    """Start over without the GPU, which also gives back whatever was taken before it ran out."""
    if not gpu:
        raise e
    print(f"ears: on the CPU, as the GPU has no room ({type(e).__name__})", file=sys.stderr, flush=True)
    os.closerange(3, 4096)  # the driver keeps the memory for as long as its files are open
    os.execve(sys.executable, sys.orig_argv, {**os.environ, "CUDA_VISIBLE_DEVICES": ""})


try:
    if gpu:
        torch.cuda.set_per_process_memory_fraction(2 * 1024**3 / torch.cuda.get_device_properties(0).total_memory)
    model = AutoModelForRNNT.from_pretrained(checkpoint, device_map=device, dtype=torch.float16 if gpu else torch.bfloat16, use_kernels=False, **options)
except RuntimeError as e:
    no_room(e)
blank = model.config.blank_token_id
pieces = processor.tokenizer.convert_ids_to_tokens(list(range(blank)))


class Ear:
    def __init__(self):
        self.audio = np.empty(0, np.float32)
        self.clock = Clock()
        self.turn = Turn()
        self.cache = self.padding = None
        self.decoder = NemotronAsrStreamingRNNTDecoderCache(model.config)
        self.prediction = model.decoder(torch.tensor([[blank]], device=device), cache=self.decoder)
        self.frame = 0
        self.words = []

    def decode(self, features):
        out = model.get_audio_features(features.to(device=device, dtype=model.dtype),
                                       cache=self.cache, padding_cache=self.padding,
                                       num_lookahead_tokens=1, use_cache=True, output_attention_mask=False)
        self.cache, self.padding = out.cache, out.padding_cache
        for frame in out.pooler_output[0]:
            for _ in range(model.max_symbols_per_step):
                token = model.joint(self.prediction, frame).argmax().item()
                if token == blank:
                    break
                piece = pieces[token]
                if piece.startswith("▁") or not self.words:
                    previous = self.words[-1]["ms"] if self.words else None
                    self.words.append(dict(text="", ms=self.clock.start(self.frame, previous)))
                self.words[-1]["text"] += piece.lstrip("▁")
                self.prediction = model.decoder(torch.tensor([[token]], device=device), cache=self.decoder)
            self.frame += 1

    def push(self, x, dip):
        ended = self.turn.push(x, dip)
        self.clock.push(x)
        # Keep every real sample, even the tail sent with a dip. Flush a
        # fork: neither dropping that tail nor inserting synthetic silence
        # into the live stream is safe if he goes on to say "this".
        self.audio = np.concatenate([self.audio, x])
        if dip:
            self = copy.deepcopy(self)
            self.audio = np.pad(self.audio, (0, step * 4))
        audio = self.audio
        first = not self.frame
        needed = processor.num_samples_first_audio_chunk if first else processor.num_samples_per_audio_chunk
        if len(audio) < needed:
            return
        # Combine consecutive chunks (pre-roll or flush) in one GPU pass.
        # Chunked attention still limits lookahead to one 80 ms frame.
        extra = (len(audio) - needed) // step
        n = processor.num_mel_frames_first_audio_chunk if first else processor.num_mel_frames_per_audio_chunk
        n += extra * processor.num_mel_frames_per_audio_chunk
        features = processor.feature_extractor(audio[:needed + extra * step], center=first,
                                              sampling_rate=16000, return_tensors="pt").input_features
        self.decode(features[:, :n])
        self.audio = audio[n * 160 - (256 if first else 0):]
        words = [w for w in self.words if w["text"]]
        result = dict(words=words, text=" ".join(w["text"] for w in words), final=dip)
        if dip:
            result["ended"] = ended
        return result


@torch.inference_mode()
def main():
    try:
        warm = Ear()
        warm.push(np.zeros(3 * step, np.float32), False)
        warm.push(np.zeros(step, np.float32), True)
        del warm
    except RuntimeError as e:
        no_room(e)
    print("ready", flush=True)
    streams = {}
    for line in sys.stdin:
        key, op, data = json.loads(line)
        if op == "close":
            streams.pop(key, None)
            continue
        if key not in streams:
            streams[key] = Ear()
        x = np.frombuffer(base64.b64decode(data), "<i2").astype(np.float32) / 32768
        result = streams[key].push(x, op == "dip")
        if result:
            print(json.dumps(dict(id=key, **result), allow_nan=False), flush=True)


if __name__ == "__main__":
    main()
