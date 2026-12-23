"""Local optional OPUS-MT zh-en inference for the existing SigLIP query space."""

import hashlib
import os
from pathlib import Path
import re

MODEL = "Helsinki-NLP/opus-mt-zh-en"
REVISION = "cf109095479db38d6df799875e34039d4938aaa6"
HASHES = {
    "config.json": "d84104da12fa90da59acf5f0ed30428e43cc92574ad4b9dfa88f29eeeb2b0eb0",
    "generation_config.json": "81f06422302b9f4666f20c6f20f43b904e38ccce9326a208f82ff97c2c9699e5",
    "pytorch_model.bin": "9d8ceb91d103ef89400c9d9d62328b4858743cf8924878aee3b8afc594242ce0",
    "source.spm": "e27a3a1b539f4959ec72ea60e453f49156289f95d4e6000b29332efc45616203",
    "target.spm": "6a881f4717cd7265f53fea54fd3dc689c767c05338fac7a4590f3088cb2d7855",
    "tokenizer_config.json": "53cc7a6f05224f287476af4798d96b1b85da2edae60257e58633f092c7b5b823",
    "vocab.json": "c0f79ee4c413ccb24cd808a0c727eec85b2130f23c82802cc1caeb07b5f0d458",
}

TERMS = {
    "逆光": "backlit", "低饱和": "muted colors", "暗调": "low-key lighting",
    "高调": "high-key lighting", "浅景深": "shallow depth of field",
    "焦外": "out of focus", "虚化": "blurred", "长曝光": "long exposure",
    "胶片感": "film photography look", "黑白摄影": "black and white photography",
    "建筑": "architecture", "街拍": "street photography",
    "模型摄影": "scale model photography", "玩具摄影": "toy photography",
    "高达": "Gundam", "机甲": "mecha", "扎古": "Zaku",
    "人像": "portrait", "暖色调": "warm tones",
    "索尼": "Sony", "佳能": "Canon", "尼康": "Nikon", "富士": "Fujifilm",
    "徕卡": "Leica", "松下": "Panasonic", "宾得": "Pentax", "奥林巴斯": "Olympus",
}

HAN = re.compile(r"[\u3400-\u9fff]")
PROTECTED = re.compile(
    "(" + "|".join(sorted(TERMS, key=len, reverse=True))
    + r'|「[^」]+」|“[^”]+”|"[^"]+"|[A-Za-z0-9][A-Za-z0-9./_-]*)'
)


def model_dir():
    override = os.environ.get("FRAYO_TRANSLATION_MODEL_DIR")
    return Path(override) if override else Path(os.environ["LOCALAPPDATA"]) / "FRAYO/AI/models/opus-mt-zh-en" / REVISION


def verify_model(path):
    for filename, expected in HASHES.items():
        with (path / filename).open("rb") as stream:
            if hashlib.file_digest(stream, "sha256").hexdigest() != expected:
                raise ValueError("translation_model_hash_mismatch")


def rewrite(text, translate):
    # Protected segments never pass through the decoder. Unknown quoted names
    # and mixed-script model identifiers keep their literal spelling.
    parts = PROTECTED.split(text)
    if len(parts) > 17:
        raise ValueError("translation_query_too_complex")
    indexes = [i for i in range(0, len(parts), 2) if HAN.search(parts[i])]
    if indexes:
        parts_translated = translate([parts[i] for i in indexes])
        for index, translated in zip(indexes, parts_translated, strict=True):
            if not translated.strip() or "<unk>" in translated:
                raise ValueError("translation_incomplete")
            parts[index] = translated.strip()
    for i in range(1, len(parts), 2):
        parts[i] = TERMS.get(parts[i], parts[i])
    return " ".join(part.strip() for part in parts if part.strip()), len(parts) > 1


class Translator:
    def __init__(self, backend):
        self.backend = backend
        self.model = self.tokenizer = None

    def load(self):
        if self.model is not None:
            return
        from transformers import MarianMTModel, MarianTokenizer

        path = model_dir()
        verify_model(path)
        tokenizer = MarianTokenizer.from_pretrained(path, local_files_only=True)
        dtype = self.backend.torch.float16 if self.backend.name == "cuda" else self.backend.torch.float32
        model = MarianMTModel.from_pretrained(
            path, local_files_only=True, weights_only=True, use_safetensors=False, dtype=dtype,
        )
        self.model = model.eval().to(self.backend.device)
        self.tokenizer = tokenizer

    def translate(self, texts):
        self.load()
        tokens = self.tokenizer(texts, padding=True, return_tensors="pt").to(self.backend.device)
        if tokens.input_ids.shape[-1] > 128 or self.tokenizer.unk_token_id in tokens.input_ids:
            raise ValueError("translation_input_unsupported")
        with self.backend.torch.inference_mode():
            result = self.model.generate(**tokens, max_new_tokens=64)
        return self.tokenizer.batch_decode(result, skip_special_tokens=True)

    def rewrite(self, text):
        return rewrite(text, self.translate)

    def unload(self):
        self.model = self.tokenizer = None


def prepare_model():
    """Explicit setup only. The running Worker never downloads model files."""
    import shutil
    import tempfile
    from urllib.request import urlopen

    destination = model_dir()
    if destination.exists():
        verify_model(destination)
        return
    destination.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=destination.parent) as temporary:
        stage = Path(temporary) / REVISION
        stage.mkdir()
        for filename in HASHES:
            url = f"https://huggingface.co/{MODEL}/resolve/{REVISION}/{filename}"
            with urlopen(url, timeout=60) as source, (stage / filename).open("wb") as stream:
                shutil.copyfileobj(source, stream)
        verify_model(stage)
        stage.rename(destination)


if __name__ == "__main__":
    prepare_model()
