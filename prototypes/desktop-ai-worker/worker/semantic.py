"""Offline SigLIP encoder. Inputs are host-verified, oriented 224px RGB pixels."""
import base64
from functools import lru_cache
import gc
import hashlib
import os
from pathlib import Path
import runpy
from time import perf_counter_ns

MODEL = "google/siglip-base-patch16-224"
REVISION = "7fd15f0689c79d79e38b1c2e2e2370a7bf2761ed"
SPACE = MODEL + "@" + REVISION + "/rgb224-bicubic-v1"
HASHES = {
    "model.safetensors": "2c63cb7d1f2e95ba501893cbb8faeb4ea9a3af295498d35097126228659c2af8",
    "config.json": "cd85b3d28829722820bcb89a2cfbb4160e55fd359249a3044da724166a8d9688",
    "preprocessor_config.json": "d11ccb80f15d358a11bdb070e92e2d889005874b7db15823d5f10d9b2533b14a",
    "tokenizer.json": "c6e405cb7c670d56636a9402c81023a55bc6c3c53d89cf02b92f5c5005bfe920",
}

def model_dir():
    override = os.environ.get("FRAYO_MODEL_DIR")
    if override:
        return Path(override)
    return Path(os.environ["LOCALAPPDATA"]) / "FRAYO/AI/models/siglip-base-patch16-224" / REVISION


def check_revision(path):
    marker = path / "REVISION"
    if marker.exists() and marker.read_bytes().strip() != REVISION.encode():
        raise RuntimeError("model_revision_mismatch")
    if len(path.name) == 40 and all(c in "0123456789abcdef" for c in path.name.lower()):
        if path.name != REVISION:
            raise RuntimeError("model_revision_mismatch")
    if not path.exists() and path.parent.is_dir() and any(
        d.is_dir() and len(d.name) == 40 for d in path.parent.iterdir()
    ):
        raise RuntimeError("model_revision_mismatch")


def model_availability():
    """Check file presence only. Loading performs the existing digest checks."""
    try:
        path = model_dir()
        check_revision(path)
        if all((path / name).is_file() for name in HASHES):
            return "files_present"
        return "model_missing"
    except RuntimeError as error:
        return str(error)
    except (OSError, KeyError):
        return "model_missing"


def verify_model(path):
    check_revision(path)
    for name, expected in HASHES.items():
        if not (path / name).is_file():
            raise RuntimeError("model_missing")
        with (path / name).open("rb") as stream:
            if hashlib.file_digest(stream, "sha256").hexdigest() != expected:
                raise RuntimeError("model_hash_mismatch")


# Explicit local vocabulary for an English-trained encoder. Preserve unknown words.
WORDS = {"适合做壁纸的风景":"scenic landscape wallpaper", "有夕阳的建筑":"buildings at sunset",
         "城市街景":"city street scene", "山脉和湖泊":"mountains and a lake",
         "红色花朵":"red flowers", "红色":"red", "花朵":"flowers", "风景":"landscape",
         "山脉":"mountains", "湖泊":"lake", "日落":"sunset", "夕阳":"sunset", "建筑":"architecture",
         "向日葵":"sunflowers", "玫瑰":"roses", "郁金香":"tulips", "雏菊":"daisies", "蒲公英":"dandelions"}

def query_text(text):
    for term in sorted(WORDS, key=len, reverse=True):
        text = text.replace(term, " " + WORDS[term] + " ")
    return " ".join(text.lower().split())

@lru_cache(maxsize=1)
def translation_module():
    # The installed Worker starts with Python -I. Load only the bundled sibling.
    return runpy.run_path(str(Path(__file__).with_name("translate_query.py")))


def translation_available():
    try:
        module = translation_module()
        path = module["model_dir"]()
        return all((path / name).is_file() for name in module["HASHES"])
    except (OSError, KeyError):
        return False


class Encoder:
    space = SPACE

    def __init__(self, backend):
        self.backend = backend
        self.model = self.processor = self.tokenizer = None
        self.translator = None

    def load(self):
        if self.model is not None:
            return
        from transformers import SiglipModel, SiglipImageProcessor, PreTrainedTokenizerFast
        path = model_dir()
        verify_model(path)
        torch = self.backend.torch
        self.dtype = torch.float16 if self.backend.name == "cuda" else torch.float32
        self.processor = SiglipImageProcessor.from_pretrained(path, local_files_only=True)
        self.tokenizer = PreTrainedTokenizerFast(tokenizer_file=str(path/"tokenizer.json"),
            eos_token="</s>", pad_token="</s>", unk_token="<unk>", model_input_names=["input_ids"])
        self.model = SiglipModel.from_pretrained(path, local_files_only=True, use_safetensors=True,
            dtype=self.dtype).eval().to(self.backend.device)

    def unload(self):
        self.translator = None
        self.model = self.tokenizer = self.processor = None
        gc.collect()
        if self.backend.name == "cuda":
            self.backend.torch.cuda.empty_cache()

    def text_features(self, text, enhanced, info):
        original = query_text(text)
        info["encoded_text"] = original
        info["query_mode"] = "original"
        if enhanced:
            try:
                translation = translation_module()
                if translation["HAN"].search(text):
                    self.translator = self.translator or translation["Translator"](self.backend)
                    rewritten, protected = self.translator.rewrite(text)
                    if not rewritten or len(self.tokenizer(rewritten).input_ids) > 64:
                        raise ValueError("translation_incomplete")
                    # Keep the original active for terms the translator may miss.
                    # Protected expressions can also change the local word order.
                    encoded = self.encode_queries([rewritten, original], original_weight=0.2 if protected else 0.1)
                    if not encoded.isfinite().all():
                        raise ValueError("invalid_embedding")
                    info.update(encoded_text=rewritten, query_mode="protected" if protected else "translated")
                    return encoded
            except Exception:
                # Query and error details stay out of logs. Release optional
                # allocations before retrying the established ranking path.
                self.translator = None
                info.update(encoded_text=original, query_mode="fallback")
            if info["query_mode"] == "fallback" and self.backend.name == "cuda":
                self.backend.torch.cuda.empty_cache()
        elif self.translator is not None:
            self.translator = None
            if self.backend.name == "cuda":
                self.backend.torch.cuda.empty_cache()
        return self.encode_queries([original])

    def encode_queries(self, prompts, original_weight=0):
        tokens = self.tokenizer(prompts, padding="max_length", max_length=64,
            truncation=True, return_tensors="pt").to(self.backend.device)
        result = self.model.get_text_features(**tokens)
        if len(prompts) == 2:
            normalized = self.backend.torch.nn.functional.normalize(result.float(), dim=-1)
            result = (1 - original_weight) * normalized[:1] + original_weight * normalized[1:]
        return result

    def execute(self, action, request):
        if self.backend.name == "mock":
            raise RuntimeError("semantic_requires_real_device")
        info = {"space": SPACE, "backend": self.backend.name, "device": str(self.backend.device)}
        if action == "unload":
            self.unload()
        else:
            self.load()
            torch = self.backend.torch
            with torch.inference_mode():
                if action == "images":
                    self.translator = None
                    from PIL import Image
                    profile = request.get("profile") is True
                    started = perf_counter_ns()
                    batch = request["images"]
                    if not 1 <= len(batch) <= 8:
                        raise ValueError
                    images = []
                    for item in batch:
                        rgb = base64.b64decode(item, validate=True)
                        if len(rgb) != 224*224*3:
                            raise ValueError
                        images.append(Image.frombytes("RGB",(224,224),rgb))
                    # The verified host input and frozen processor both use 224×224 RGB.
                    pixels = self.processor(images=images, do_resize=False, return_tensors="pt").pixel_values
                    prepared = perf_counter_ns()
                    events = None
                    if profile and self.backend.name == "cuda":
                        events = [torch.cuda.Event(enable_timing=True) for _ in range(3)]
                        events[0].record()
                    pixels = pixels.to(self.backend.device, self.dtype)
                    transferred = perf_counter_ns()
                    if events is not None:
                        events[1].record()
                    result = self.model.get_image_features(pixel_values=pixels)
                    if events is not None:
                        events[2].record()
                    if profile:
                        info["timings"] = {
                            "tensorUs": (prepared - started) // 1000,
                            "deviceStagingUs": (transferred - prepared) // 1000,
                            "inferenceUs": (perf_counter_ns() - transferred) // 1000,
                        }
                elif action == "text":
                    text = request["text"]
                    if not isinstance(text,str) or not 1 <= len(text.strip()) <= 512:
                        raise ValueError
                    result = self.text_features(text, request.get("translate") is True, info)
                elif action != "load":
                    raise ValueError
                if action in ("images","text"):
                    if result.device != self.backend.device or result.shape[-1] != 768 or not result.isfinite().all():
                        raise RuntimeError("invalid_embedding")
                    norm = torch.nn.functional.normalize(result.float(),dim=-1).cpu().numpy().astype("<f4")
                    info["vectors"] = [base64.b64encode(row.tobytes()).decode("ascii") for row in norm]
                    if action == "images" and events is not None:
                        # The vector copy above already synchronized the CUDA stream.
                        info["timings"]["cudaTransferUs"] = round(events[0].elapsed_time(events[1]) * 1000)
                        info["timings"]["cudaInferenceUs"] = round(events[1].elapsed_time(events[2]) * 1000)
        info.update(precision=str(self.dtype) if self.model is not None else None, loaded=self.model is not None, memory=self.backend.memory())
        return info
