"""Prepare and train the offline experimental encoders. Run from the checkout root."""
# /// script
# requires-python = ">=3.12,<3.13"
# dependencies = ["torch==2.7.1", "transformers==4.53.3", "numpy==2.2.6", "safetensors==0.5.3"]
# ///
import argparse
import hashlib
import json
import os
import tempfile
import urllib.request
from pathlib import Path

import torch
from safetensors.torch import load_file, save_file
from transformers import BertConfig, BertModel, BertTokenizerFast

BASE = Path(".cache/models/prompt-edit-tiny")
REVISION = "30b0a37ccaaa32f332884b96992754e246e48c5f"
FILES = {
    "config.json": "508e1f01aae55d73355cbdd82609be2f43ba5a0d3428837adbe56cf8391f8b39",
    "vocab.txt": "07eced375cec144d27c900241f3e339478dec958f92fddbc551f295c992038a3",
    "model.safetensors": "7fb69ad9f6866d8983183c930e33828f326470bf6ad8bbb2ad4ed957a92e9414",
}
CORPUS = Path("tests/fixtures/prompt-editing.jsonl")
SEED = 42


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def prepare(download):
    BASE.mkdir(parents=True, exist_ok=True)
    for name, expected in FILES.items():
        path = BASE / name
        if path.exists() and digest(path) == expected:
            continue
        if not download:
            raise ValueError("base_artifact_missing_or_invalid")
        url = f"https://huggingface.co/google/bert_uncased_L-2_H-128_A-2/resolve/{REVISION}/{name}"
        with tempfile.NamedTemporaryFile(dir=BASE, delete=False) as staging:
            tmp = Path(staging.name)
        try:
            urllib.request.urlretrieve(url, tmp)
            if digest(tmp) != expected:
                raise ValueError("base_artifact_digest_mismatch")
            os.replace(tmp, path)
        finally:
            tmp.unlink(missing_ok=True)


def unique_range(text, fragment):
    if text.count(fragment) != 1:
        raise ValueError("ambiguous_fixture_annotation")
    start = text.index(fragment)
    return start, start + len(fragment)


def example(row, tokenizer):
    text = row["text"]
    tokens = tokenizer(text, return_offsets_mapping=True, return_tensors="pt")
    offsets = tokens.pop("offset_mapping")[0].tolist()
    words = [unique_range(text, word) for word in row["words"]]
    aside = unique_range(text, row["aside"]) if row["aside"] else (-1, -1)
    word_labels = []
    context_labels = []
    for start, end in offsets:
        word_labels.append(int(any(a <= start < end <= b for a, b in words)))
        if start == end:
            word_labels[-1] = -100
            context_labels.append(-100)
        elif aside[0] <= start < end <= aside[1]:
            context_labels.append(1)
        else:
            context_labels.append(2 if row["capitalize"] and start == aside[1] else 0)
    return tokens, {"word": torch.tensor(word_labels), "context": torch.tensor(context_labels)}


class Editor(torch.nn.Module):
    def __init__(self, tasks):
        super().__init__()
        config = BertConfig.from_json_file(str(BASE / "config.json"))
        self.bert = BertModel(config, add_pooling_layer=False)
        weights = load_file(str(BASE / "model.safetensors"))
        self.bert.load_state_dict({k: weights["bert." + k] for k in self.bert.state_dict()})
        self.heads = torch.nn.ModuleDict({
            task: torch.nn.Linear(config.hidden_size, 2 if task == "word" else 3)
            for task in tasks
        })

    def forward(self, tokens):
        hidden = self.bert(**tokens).last_hidden_state[0]
        return {task: head(hidden) for task, head in self.heads.items()}


def loss(model, item):
    tokens, labels = item
    logits = model(tokens)
    return torch.stack([
        torch.nn.functional.cross_entropy(values, labels[task])
        for task, values in logits.items()
    ]).mean()


def train(output):
    rows = [json.loads(line) for line in CORPUS.read_text().splitlines()]
    families = {(r["family"], r["split"]) for r in rows}
    if len(families) != len({family for family, _ in families}):
        raise ValueError("family_split_leakage")
    tokenizer = BertTokenizerFast(vocab_file=str(BASE / "vocab.txt"), do_lower_case=True)
    partitions = {split: [example(r, tokenizer) for r in rows if r["split"] == split]
                  for split in ["train", "validation"]}
    output.mkdir(parents=True, exist_ok=False)
    manifest = {"base_revision": REVISION, "base_files": FILES,
                "corpus_sha256": digest(CORPUS), "seed": SEED, "artifacts": {}}
    reference = {}
    torch.set_num_threads(1)
    for name, tasks in [("word", ["word"]), ("context", ["context"]), ("shared", ["word", "context"])]:
        torch.manual_seed(SEED)
        model = Editor(tasks)
        optimizer = torch.optim.AdamW(model.parameters(), lr=0.0003)
        best = float("inf")
        path = output / f"{name}.safetensors"
        for epoch in range(10):
            model.train()
            order = torch.randperm(len(partitions["train"]), generator=torch.Generator().manual_seed(SEED+epoch))
            for index in order.tolist():
                optimizer.zero_grad()
                loss(model, partitions["train"][index]).backward()
                optimizer.step()
            model.eval()
            with torch.inference_mode():
                score = sum(loss(model, v).item() for v in partitions["validation"])
            if score < best:
                best = score
                save_file(model.state_dict(), str(path))
                manifest["artifacts"][name] = {"epoch": epoch+1, "sha256": digest(path)}
        model.load_state_dict(load_file(str(path)))
        text = "🙂 Refresh the damn stale cache."
        tokens = tokenizer(text, return_tensors="pt", return_offsets_mapping=True)
        offsets = tokens.pop("offset_mapping")[0].tolist()[1:-1]
        with torch.inference_mode():
            reference[name] = {"text": text, "offsets": [[len(text[:i].encode()), len(text[:j].encode())] for i,j in offsets],
                               "logits": {t:v[1:-1].tolist() for t,v in model(tokens).items()}}
    (output / "manifest.json").write_text(json.dumps(manifest, indent=2)+"\n")
    (output / "reference.json").write_text(json.dumps(reference)+"\n")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("command", choices=["fetch", "train"])
    parser.add_argument("--output", type=Path, default=Path(".cache/prompt-editor-v1"))
    args = parser.parse_args()
    prepare(args.command == "fetch")
    if args.command == "train":
        train(args.output)
