"""剑侠AI多图编辑工作台。

编码步骤对齐 ComfyUI 官方 TextEncodeQwenImage21
（comfy_extras/nodes_qwen.py）和 Qwen Image 2.1 的 llama 模板
（comfy/text_encoders/qwen_image21.py）。参考图槽位号保持 image1..image8，
忽略的槽不进入视觉块，也不重排其余编号。
"""

from __future__ import annotations

import hashlib
import json
import math
import re
from pathlib import Path

import comfy.model_management
import comfy.utils
import folder_paths
import node_helpers
import numpy as np
import torch
from PIL import Image, ImageOps

SLOT_COUNT = 8
VISION_BLOCK = "<|vision_start|><|image_pad|><|vision_end|>"
SYSTEM_PROMPT = "<|im_start|>system\nComprehend and analyze the provided prompt.<|im_end|>\n"
T2I_TEMPLATE = SYSTEM_PROMPT + "<|im_start|>user\n{}<|im_end|>\n<|im_start|>assistant\n"


def empty_slots():
    return [
        {"slot": i, "name": "", "subfolder": "", "type": "input", "ignored": False}
        for i in range(1, SLOT_COUNT + 1)
    ]


def default_images_json():
    return json.dumps({"slots": empty_slots()}, ensure_ascii=False)


def parse_slots(images_json):
    slots = empty_slots()
    if not images_json:
        return slots
    try:
        data = json.loads(images_json)
    except (TypeError, json.JSONDecodeError):
        return slots
    raw = data.get("slots") if isinstance(data, dict) else None
    if not isinstance(raw, list):
        return slots
    by_slot = {}
    for item in raw:
        if not isinstance(item, dict):
            continue
        try:
            slot = int(item.get("slot"))
        except (TypeError, ValueError):
            continue
        if slot < 1 or slot > SLOT_COUNT or slot in by_slot:
            continue
        name = str(item.get("name") or "").strip()
        by_slot[slot] = {
            "slot": slot,
            "name": name,
            "subfolder": str(item.get("subfolder") or "").strip().strip("/\\"),
            "type": "input",
            "ignored": bool(item.get("ignored")) if name else False,
        }
    for slot in slots:
        if slot["slot"] in by_slot:
            slot.update(by_slot[slot["slot"]])
    return slots


def occupied_slots(slots):
    return [slot for slot in slots if slot["name"]]


def active_slots(slots):
    return [slot for slot in occupied_slots(slots) if not slot["ignored"]]


def build_llama_template(slot_numbers):
    refs = " ".join(f"<image{number}>{VISION_BLOCK}" for number in slot_numbers)
    return T2I_TEMPLATE.replace("{}", refs + "{}", 1)


ASPECT_RATIOS = {
    "1:1 (Square)": (1, 1),
    "2:3 (Portrait Photo)": (2, 3),
    "3:2 (Photo)": (3, 2),
    "3:4 (Portrait Standard)": (3, 4),
    "4:3 (Standard)": (4, 3),
    "9:16 (Portrait Widescreen)": (9, 16),
    "16:9 (Widescreen)": (16, 9),
    "21:9 (Ultrawide)": (21, 9),
}
DEFAULT_ASPECT = "1:1 (Square)"


def canvas_size(aspect_ratio, megapixels, multiple):
    w_ratio, h_ratio = ASPECT_RATIOS.get(aspect_ratio) or ASPECT_RATIOS[DEFAULT_ASPECT]
    total_pixels = float(megapixels) * 1024 * 1024
    scale = math.sqrt(total_pixels / (w_ratio * h_ratio))
    step = int(multiple)
    width = round(w_ratio * scale / step) * step
    height = round(h_ratio * scale / step) * step
    return int(width), int(height)


def scaled_size(src_w, src_h, megapixels):
    src_w = max(1, int(src_w))
    src_h = max(1, int(src_h))
    area = max(0.1, float(megapixels)) * 1024 * 1024
    ratio = src_w / src_h
    width = round(math.sqrt(area * ratio) / 32) * 32
    height = round(math.sqrt(area / ratio) / 32) * 32
    return max(32, width), max(32, height)


def migrate_legacy_resolution(resolution):
    resolution = int(resolution or 0)
    if resolution <= 0:
        megapixels = 1.0
    else:
        megapixels = (resolution / 1024) ** 2
    megapixels = min(16.0, max(0.1, round(megapixels, 1)))
    return DEFAULT_ASPECT, megapixels, 32


def round_writer_multiple(value):
    step = min(128.0, max(8.0, float(value)))
    step = int(math.floor(step / 4.0 + 0.5)) * 4
    return min(128, max(8, step))


def canonical_aspect(value):
    text = str(value or "").strip()
    if text in ASPECT_RATIOS:
        return text
    folded = (
        text.replace("：", ":")
        .replace("／", "/")
        .replace("×", ":")
        .replace("X", ":")
        .replace("x", ":")
    )
    folded = re.sub(r"\s+", " ", folded).strip().lower()
    for name in ASPECT_RATIOS:
        ratio = name.split(" ", 1)[0].lower()
        dotted = ratio.replace(":", ".")
        if folded in (ratio, dotted) or folded.startswith(ratio + " ") or folded.startswith(ratio + "("):
            return name
        if folded.startswith(dotted + " ") or folded.startswith(dotted + "("):
            return name
    return None


def _strip_thinking(text):
    text = re.sub(r"<think>.*?</think>", "", text, flags=re.DOTALL | re.IGNORECASE)
    text = re.sub(r"<think>.*", "", text, flags=re.DOTALL | re.IGNORECASE)
    return text.strip()


def _json_objects(text):
    found = []
    index = 0
    while True:
        start = text.find("{", index)
        if start < 0:
            break
        depth = 0
        in_string = False
        escaped = False
        closed = False
        for pos in range(start, len(text)):
            char = text[pos]
            if in_string:
                if escaped:
                    escaped = False
                elif char == "\\":
                    escaped = True
                elif char == '"':
                    in_string = False
                continue
            if char == '"':
                in_string = True
            elif char == "{":
                depth += 1
            elif char == "}":
                depth -= 1
                if depth == 0:
                    try:
                        data = json.loads(text[start : pos + 1])
                    except json.JSONDecodeError:
                        data = None
                    if isinstance(data, dict):
                        found.append(data)
                    index = pos + 1
                    closed = True
                    break
        if not closed:
            break
    return found


def parse_writer_response(text):
    raw = _strip_thinking(text or "")
    objects = _json_objects(raw)
    data = None
    for item in reversed(objects):
        if "prompt" in item and "negative_prompt" in item:
            data = item
            break
    if data is None:
        fenced = re.search(r"```(?:json)?\s*(\{.*\})\s*```", raw, re.DOTALL | re.IGNORECASE)
        candidate = fenced.group(1).strip() if fenced else ""
        if candidate:
            try:
                parsed = json.loads(candidate)
            except json.JSONDecodeError:
                parsed = None
            if isinstance(parsed, dict):
                data = parsed
    if not isinstance(data, dict) or "prompt" not in data or "negative_prompt" not in data:
        raise ValueError("写词结果不是 JSON")
    if data["prompt"] is None or data["negative_prompt"] is None:
        raise ValueError("写词结果缺少正向或负向提示词")
    result = {
        "prompt": str(data["prompt"]),
        "negative_prompt": str(data["negative_prompt"]),
    }
    if "aspect_ratio" in data and data["aspect_ratio"] not in (None, ""):
        aspect = canonical_aspect(data["aspect_ratio"])
        if aspect is None:
            raise ValueError(f"无法识别的宽高比: {data['aspect_ratio']}")
        result["aspect_ratio"] = aspect
    if "megapixels" in data and data["megapixels"] not in (None, ""):
        megapixels = min(16.0, max(0.1, float(data["megapixels"])))
        result["megapixels"] = math.floor(megapixels * 10 + 0.5) / 10
    if "multiple" in data and data["multiple"] not in (None, ""):
        result["multiple"] = round_writer_multiple(data["multiple"])
    return result


def slot_path(slot):
    base = Path(folder_paths.get_input_directory()).resolve()
    path = base
    subfolder = slot.get("subfolder") or ""
    if subfolder:
        path = path / subfolder
    resolved = (path / slot["name"]).resolve()
    try:
        resolved.relative_to(base)
    except ValueError as exc:
        raise ValueError(f"剑侠AI多图编辑工作台: image{slot['slot']} 路径越界") from exc
    return resolved


def _load_image(path):
    img = node_helpers.pillow(Image.open, path)
    img = node_helpers.pillow(ImageOps.exif_transpose, img)
    if getattr(img, "n_frames", 1) > 1:
        img.seek(0)
    if img.mode == "I":
        img = img.point(lambda i: i * (1 / 255))
    if "A" in img.getbands():
        img = img.convert("RGBA")
    else:
        img = img.convert("RGB")
    arr = np.asarray(img).astype(np.float32) / 255.0
    return torch.from_numpy(arr)[None,]


def _prepare_image(image, megapixels):
    samples = image[:1].movedim(-1, 1)
    width, height = scaled_size(samples.shape[3], samples.shape[2], megapixels)
    if (width, height) == (samples.shape[3], samples.shape[2]):
        scaled = image[:1]
    else:
        scaled = comfy.utils.common_upscale(samples, width, height, "lanczos", "disabled").movedim(1, -1)
    rgb = scaled[:, :, :, :3]
    if scaled.shape[-1] > 3:
        rgb = rgb * scaled[:, :, :, 3:] + (1.0 - scaled[:, :, :, 3:])
    return scaled, rgb, width, height


def _fingerprint(prompt, negative_prompt, aspect_ratio, megapixels, multiple, images_json):
    digest = hashlib.sha256()
    digest.update(str(prompt).encode("utf-8"))
    digest.update(b"\0")
    digest.update(str(negative_prompt).encode("utf-8"))
    digest.update(b"\0")
    digest.update(f"{aspect_ratio}:{megapixels}:{multiple}".encode("utf-8"))
    for slot in parse_slots(images_json):
        digest.update(f"{slot['slot']}:{int(slot['ignored'])}:{slot['subfolder']}:{slot['name']}".encode("utf-8"))
        if not slot["name"]:
            continue
        path = slot_path(slot)
        if path.is_file():
            stat = path.stat()
            digest.update(f":{stat.st_size}:{stat.st_mtime_ns}".encode("utf-8"))
        else:
            digest.update(b":missing")
    return digest.hexdigest()


class JianxiaAIMultiImageWorkbench:
    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {
                "clip": ("CLIP",),
                "prompt": ("STRING", {"multiline": True, "dynamicPrompts": True, "default": ""}),
                "negative_prompt": ("STRING", {"multiline": True, "dynamicPrompts": True, "default": ""}),
                "aspect_ratio": (list(ASPECT_RATIOS), {"default": DEFAULT_ASPECT}),
                "megapixels": ("FLOAT", {"default": 1.0, "min": 0.1, "max": 16.0, "step": 0.1}),
                "multiple": ("INT", {"default": 32, "min": 8, "max": 128, "step": 4}),
                "images_json": ("STRING", {"default": default_images_json(), "multiline": False}),
            },
            "optional": {
                "vae": ("VAE",),
            },
        }

    RETURN_TYPES = ("CONDITIONING", "CONDITIONING", "LATENT", "INT", "INT")
    RETURN_NAMES = ("positive", "negative", "latent", "宽度", "高度")
    FUNCTION = "encode"
    CATEGORY = "剑侠AI/千问改图"
    DESCRIPTION = "多图上传、单张忽略、@ 引用 image1..image8，输出与 Text Encode Qwen Image 2.1 相同。"

    @classmethod
    def IS_CHANGED(
        cls,
        clip=None,
        prompt="",
        negative_prompt="",
        aspect_ratio=DEFAULT_ASPECT,
        megapixels=1.0,
        multiple=32,
        images_json="",
        vae=None,
    ):
        return _fingerprint(prompt, negative_prompt, aspect_ratio, megapixels, multiple, images_json)

    def encode(
        self,
        clip,
        prompt,
        negative_prompt,
        aspect_ratio,
        megapixels,
        multiple,
        images_json="",
        vae=None,
    ):
        slots = active_slots(parse_slots(images_json))
        images_vl = []
        ref_latents = []
        slot_numbers = []
        latent_w, latent_h = canvas_size(aspect_ratio, megapixels, multiple)

        for slot in slots:
            path = slot_path(slot)
            if not path.is_file():
                raise FileNotFoundError(
                    f"剑侠AI多图编辑工作台: image{slot['slot']} 文件不存在: {path.name}"
                )
            scaled, rgb, _width, _height = _prepare_image(_load_image(path), megapixels)
            images_vl.append(rgb)
            slot_numbers.append(slot["slot"])
            if vae is not None:
                ref_latents.append(vae.encode(scaled))

        keep_vision = len(ref_latents) == 0
        tokenize_kwargs = {
            "images": images_vl,
            "keep_vision": keep_vision,
            "prevent_empty_text": True,
        }
        if slot_numbers:
            tokenize_kwargs["llama_template"] = build_llama_template(slot_numbers)

        positive = clip.encode_from_tokens_scheduled(clip.tokenize(prompt, **tokenize_kwargs))
        negative = clip.encode_from_tokens_scheduled(clip.tokenize(negative_prompt, **tokenize_kwargs))
        if ref_latents:
            positive = node_helpers.conditioning_set_values(
                positive, {"reference_latents": ref_latents}, append=True
            )
            negative = node_helpers.conditioning_set_values(
                negative, {"reference_latents": ref_latents}, append=True
            )
        latent = torch.zeros(
            [1, 64, latent_h // 16, latent_w // 16],
            device=comfy.model_management.intermediate_device(),
        )
        return (positive, negative, {"samples": latent}, latent_w, latent_h)


class JianxiaAIAutoPromptWorkbench:
    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {
                "instruction": ("STRING", {"multiline": True, "default": ""}),
                "provider": (["云端 DeepSeek", "本地模型"], {"default": "云端 DeepSeek"}),
                "target_id": ("STRING", {"default": ""}),
                "local_model_id": ("STRING", {"default": ""}),
                "unload_vram": ("BOOLEAN", {"default": True}),
            }
        }

    RETURN_TYPES = ()
    FUNCTION = "idle"
    CATEGORY = "剑侠AI/千问改图"
    DESCRIPTION = "绑定多图编辑工作台，用一句话写正向和负向提示词，可改宽高比。点写词，不自动出图。"

    def idle(self, instruction="", provider="云端 DeepSeek", target_id="", local_model_id="", unload_vram=True):
        return ()


NODE_CLASS_MAPPINGS = {
    "JianxiaAIMultiImageWorkbench": JianxiaAIMultiImageWorkbench,
    "JianxiaAIAutoPromptWorkbench": JianxiaAIAutoPromptWorkbench,
}

NODE_DISPLAY_NAME_MAPPINGS = {
    "JianxiaAIMultiImageWorkbench": "剑侠AI多图编辑工作台",
    "JianxiaAIAutoPromptWorkbench": "剑侠AI自动写词工作台",
}
