"""Turn-1-mini: how likely is he to have finished if the dip holds?"""
import numpy as np
import onnxruntime as ort
from huggingface_hub import hf_hub_download

path = hf_hub_download("p99lab/turn-1-mini", "onnx/turn-1-mini.step.int8.onnx",
                       revision="d548240397d5449901559eb09f87cdfcad70420e", local_files_only=True)
settings = ort.SessionOptions()
settings.intra_op_num_threads = settings.inter_op_num_threads = 1
turn = ort.InferenceSession(path, settings, providers=["CPUExecutionProvider"])
initial = {i.name: np.zeros(i.shape, np.float32) for i in turn.get_inputs() if i.name != "audio"}
outputs = ["probs"] + ["new_" + name for name in initial]
step = 2560  # 160 ms


class Turn:
    def __init__(self):
        self.tail = np.empty(0, np.float32)
        self.state = initial

    def push(self, x, dip):
        # At a dip project a little silence. Don't commit the projection:
        # if he resumes, the next judgement uses only real samples.
        self.tail = np.concatenate([self.tail, x])
        while len(self.tail) >= step:
            _, *state = turn.run(outputs, {"audio": self.tail[:step][None], **self.state})
            self.state = dict(zip(initial, state))
            self.tail = self.tail[step:]
        if dip:
            tail = np.pad(self.tail, (0, step * 2 - len(self.tail)))
            _, *state = turn.run(outputs, {"audio": tail[:step][None], **self.state})
            probs, = turn.run(["probs"], {"audio": tail[step:][None], **dict(zip(initial, state))})
            return float(probs[len(self.tail) // 320])
