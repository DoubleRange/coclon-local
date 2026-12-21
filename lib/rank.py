"""Offline GTE worker. Only length-bounded pairs cross this private stdio pipe."""
import hashlib
import json
import os
import sys
from pathlib import Path

os.environ["TOKENIZERS_PARALLELISM"] = "false"
import numpy as np
import onnxruntime as ort
from tokenizers import Tokenizer

base = Path(sys.argv[1])
for name, digest in [
    ("model_int8.onnx", "ccf51dba7f8aa9205753761cfaa68c55f741792501463a3bf25d7e5bcdac7c35"),
    ("tokenizer.json", "3ffb37461c391f096759f4a9bbbc329da0f36952f88bab061fcf84940c022e98"),
]:
    with (base / name).open("rb") as f:
        if hashlib.file_digest(f, "sha256").hexdigest() != digest:
            raise ValueError("Ranker file mismatch")

tokenizer = Tokenizer.from_file(str(base / "tokenizer.json"))
tokenizer.no_padding()
tokenizer.enable_truncation(max_length=192)
opts = ort.SessionOptions()
opts.intra_op_num_threads = min(4, os.cpu_count() or 2)
opts.add_session_config_entry("session.intra_op.allow_spinning", "0")
session = ort.InferenceSession(str(base / "model_int8.onnx"), sess_options=opts,
                               providers=["CPUExecutionProvider"])


def score(batch):
    encs = tokenizer.encode_batch(batch)
    n = max(len(e.ids) for e in encs)

    def pad(attr, fill=0):
        return np.array([seq + [fill] * (n - len(seq))
                         for seq in (getattr(e, attr) for e in encs)], dtype=np.int64)
    inp = {"input_ids": pad("ids", 1), "attention_mask": pad("attention_mask"),
           "token_type_ids": pad("type_ids")}
    return session.run(None, inp)[0].reshape(-1).tolist()


for line in sys.stdin.buffer:
    if len(line) > 262144:
        break
    pairs = json.loads(line)
    if not 1 <= len(pairs) <= 48 or not all(len(p) == 2 and all(
            isinstance(s, str) and len(s) <= 1400 for s in p) for p in pairs):
        break
    values = []
    for i in range(0, len(pairs), 8):
        values.extend(score(pairs[i:i + 8]))
    print(json.dumps(values, allow_nan=False), flush=True)
    del line, pairs, values
