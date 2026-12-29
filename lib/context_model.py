"""Offline sentence-transformers/paraphrase-multilingual-MiniLM-L12-v2.
CPU only. A single request carries the query and authorized snippets.
No text or vector is persisted or kept between requests.
"""
import hashlib
import json
import os
from pathlib import Path
import sys

os.environ["TOKENIZERS_PARALLELISM"] = "false"
import numpy as np
import onnxruntime as ort
from tokenizers import Tokenizer


base = Path(sys.argv[1])
for name, digest in [
    ("model_quint8_avx2.onnx", "98a01d88b7de996cdea58c32ca71208c09968d143798814b2ea09d3439dc334f"),
    ("tokenizer.json", "2c3387be76557bd40970cec13153b3bbf80407865484b209e655e5e4729076b8"),
]:
    with (base / name).open("rb") as f:
        if hashlib.file_digest(f, "sha256").hexdigest() != digest:
            raise ValueError("Context model file mismatch")

tokenizer = Tokenizer.from_file(str(base / "tokenizer.json"))
tokenizer.enable_truncation(max_length=128)
tokenizer.enable_padding(pad_id=1, pad_token="<pad>")
opts = ort.SessionOptions()
opts.intra_op_num_threads = min(4, os.cpu_count() or 2)
opts.add_session_config_entry("session.intra_op.allow_spinning", "0")
session = ort.InferenceSession(str(base / "model_quint8_avx2.onnx"),
                               sess_options=opts, providers=["CPUExecutionProvider"])


def embed(texts):
    records = tokenizer.encode_batch(texts)
    inputs = {name: np.array([getattr(item, field) for item in records], dtype=np.int64)
              for name, field in (("input_ids", "ids"), ("attention_mask", "attention_mask"),
                                  ("token_type_ids", "type_ids"))}
    hidden = session.run(["last_hidden_state"], inputs)[0]
    mask = inputs["attention_mask"].astype(np.float32)[..., None]
    # Mean pooling excluding padding, followed by unit-vector normalization.
    vectors = (hidden * mask).sum(axis=1) / np.maximum(mask.sum(axis=1), 1)
    return vectors / np.maximum(np.linalg.norm(vectors, axis=1, keepdims=True), 1e-9)


def score(lines):
    vectors = np.concatenate([embed(lines[i:i+8]) for i in range(0, len(lines), 8)])
    return np.clip(vectors[1:] @ vectors[0], -1, 1).tolist()


while True:
    line = sys.stdin.buffer.readline(262145)
    if not line or len(line) > 262144:
        break
    inputs = json.loads(line)
    if not isinstance(inputs, list) or not 2 <= len(inputs) <= 65 or not all(
            isinstance(text, str) and 0 < len(text) <= 512 for text in inputs):
        break
    print(json.dumps(score(inputs), allow_nan=False), flush=True)
    del inputs, line
