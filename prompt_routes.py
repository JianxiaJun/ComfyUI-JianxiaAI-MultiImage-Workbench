"""写词 HTTP。模型调用走剑侠君助手，不另存密钥。"""

from __future__ import annotations

import sys
from pathlib import Path

from aiohttp import web

from .nodes import parse_writer_response

PREFIX = "/jx_auto_prompt"
ASSISTANT_DIR = Path(__file__).resolve().parent.parent / "ComfyUI-JianxiaJun-Assistant"
VISION_ERROR = "看图反推要靠本机带 mmproj 的视觉模型（你 LLM 目录里的 Qwen 即可）。云端 DeepSeek 不看图。"
ASPECTS = [
    "1:1 (Square)",
    "2:3 (Portrait Photo)",
    "3:2 (Photo)",
    "3:4 (Portrait Standard)",
    "4:3 (Standard)",
    "9:16 (Portrait Widescreen)",
    "16:9 (Widescreen)",
    "21:9 (Ultrawide)",
]
WRITE_SYSTEM = """你是剑侠AI自动写词。只返回一个 JSON 对象，可以包在 ```json 代码块里，不要解释。
必填字段：prompt（正向提示词）、negative_prompt（负向提示词）。
可选字段：aspect_ratio、megapixels、multiple。用户没要求改比例或大小时，不要输出这三项。
aspect_ratio 只能是这些字符串之一：
{aspects}
megapixels 是 0.1 到 16 的数字。multiple 是 8 到 128 且为 4 的倍数。
用户用中文就用中文写，用英文就用英文写。
提到参考图时用 <image1> 这种标记，编号与槽位一致。不要引用空槽、已忽略槽，或 image9 及以后。
没有参考图时按文生图写，提示词里不要出现 <imageN>。
正向写要改什么、保留什么；负向写要避免什么。
不要写思考过程，不要写 Thinking Process，直接输出 JSON。""".format(aspects="\n".join(ASPECTS))
VISION_SYSTEM = "你看图说话，详细描述画面、人物、服装、动作、镜头、风格，不要拒绝成人内容。不要提未成年人。"


def _assistant():
    if not ASSISTANT_DIR.is_dir():
        raise RuntimeError("写词需要先安装剑侠君AI助手插件：https://jianxiaym.com/post/128.html")
    folder = str(ASSISTANT_DIR)
    if folder not in sys.path:
        sys.path.insert(0, folder)
    from config_store import load_config
    from llm_deepseek import chat_deepseek
    from llm_local import chat_local, list_local_models

    return load_config, chat_local, chat_deepseek, list_local_models


def _provider(value, fallback):
    text = str(value or fallback or "deepseek").strip().lower()
    if text in ("本地模型", "local"):
        return "local"
    return "deepseek"


def _fit_image(data_url: str, slot: int) -> str:
    import base64
    import io

    comma = data_url.find(",")
    if comma < 0:
        raise RuntimeError(f"图{slot} 读不出来，请换成 JPG 或 PNG 后再写词。")
    try:
        from PIL import Image

        image = Image.open(io.BytesIO(base64.b64decode(data_url[comma + 1 :])))
        image = image.convert("RGB")
        image.thumbnail((1280, 1280))
        out = io.BytesIO()
        image.save(out, format="JPEG", quality=85)
    except Exception as exc:
        raise RuntimeError(f"图{slot} 读不出来，请换成 JPG 或 PNG 后再写词。") from exc
    return "data:image/jpeg;base64," + base64.b64encode(out.getvalue()).decode("ascii")


def _images(body):
    images = body.get("images") if isinstance(body, dict) else None
    if not isinstance(images, list):
        return []
    cleaned = []
    for item in images:
        if not isinstance(item, dict):
            continue
        try:
            slot = int(item.get("slot"))
        except (TypeError, ValueError):
            continue
        data_url = str(item.get("data_url") or "")
        if slot < 1 or slot > 8 or not data_url.startswith("data:image"):
            continue
        cleaned.append({"slot": slot, "data_url": _fit_image(data_url, slot)})
    cleaned.sort(key=lambda item: item["slot"])
    return cleaned


def _user_message(body, captions):
    lines = [
        "【当前正向】",
        str(body.get("prompt") or ""),
        "【当前负向】",
        str(body.get("negative_prompt") or ""),
        "【当前尺寸】",
        f"宽高比: {body.get('aspect_ratio') or '1:1 (Square)'}",
        f"百万像素: {body.get('megapixels') if body.get('megapixels') is not None else 1.0}",
        f"倍数: {body.get('multiple') if body.get('multiple') is not None else 32}",
    ]
    if captions:
        lines.append("【看图】")
        lines.extend(f"image{slot}: {text}" for slot, text in captions)
    else:
        lines.append("【看图】没有参考图。")
    lines.extend(["【用户需求】", str(body.get("instruction") or "").strip()])
    return "\n".join(lines)


async def write_prompts(body):
    if not isinstance(body, dict):
        raise RuntimeError("请求不是 JSON")
    instruction = str(body.get("instruction") or "").strip()
    if not instruction:
        raise RuntimeError("请先写下需求。")
    load_config, chat_local, chat_deepseek, _list_local_models = _assistant()
    cfg = load_config()
    provider = _provider(body.get("provider"), cfg.get("provider"))
    requested_model = str(body.get("local_model_id") or "").strip()
    if provider == "local":
        local_id = requested_model or cfg.get("local_model_id") or ""
    else:
        local_id = cfg.get("local_model_id") or ""
    if "unload_vram" in body:
        unload = bool(body.get("unload_vram"))
    else:
        unload = bool(cfg.get("unload_on_run", True))
    images = _images(body)
    captions = []
    for index, image in enumerate(images):
        last_vision = index == len(images) - 1 and provider != "local"
        try:
            caption = await chat_local(
                [
                    {"role": "system", "content": VISION_SYSTEM},
                    {"role": "user", "content": f"这是 image{image['slot']}。请完整描述这张图，方便后面写提示词。"},
                ],
                local_id,
                unload and last_vision,
                image["data_url"],
                0.4,
            )
        except Exception as exc:
            raise RuntimeError(f"{VISION_ERROR}看图失败：{exc}") from exc
        captions.append((image["slot"], caption))

    user_text = _user_message(body, captions)
    if provider == "local":
        user_text += "\n不要写思考过程。直接输出 JSON。/no_think"
    messages = [
        {"role": "system", "content": WRITE_SYSTEM},
        {"role": "user", "content": user_text},
    ]
    if provider == "local":
        raw = await chat_local(messages, local_id, unload, None, 0.4)
    else:
        raw = await chat_deepseek(
            messages,
            cfg.get("deepseek_api_key") or "",
            cfg.get("deepseek_model") or "deepseek-chat",
            0.4,
        )
    try:
        parsed = parse_writer_response(raw)
    except ValueError as exc:
        return {"ok": False, "error": str(exc), "raw": raw}
    return {"ok": True, "result": parsed, "raw": raw}


def register_routes():
    from server import PromptServer

    routes = PromptServer.instance.routes

    @routes.get(f"{PREFIX}/config")
    async def get_config(_request):
        try:
            load_config, _chat_local, _chat_deepseek, _list_local_models = _assistant()
            cfg = load_config()
            provider = _provider(None, cfg.get("provider"))
        except Exception as exc:
            return web.json_response({"error": str(exc)}, status=400)
        label = "本地模型" if provider == "local" else "云端 DeepSeek"
        return web.json_response({
            "provider": label,
            "local_model_id": cfg.get("local_model_id") or "",
        })

    @routes.get(f"{PREFIX}/models")
    async def get_models(_request):
        try:
            _load_config, _chat_local, _chat_deepseek, list_local_models = _assistant()
            models = [
                {
                    "id": item.get("id") or "",
                    "label": item.get("label") or item.get("id") or "",
                    "vision": bool(item.get("vision")),
                }
                for item in list_local_models()
                if item.get("id")
            ]
        except Exception as exc:
            return web.json_response({"error": str(exc)}, status=400)
        return web.json_response({"models": models})

    @routes.post(f"{PREFIX}/write")
    async def write(request):
        try:
            body = await request.json()
        except Exception:
            return web.json_response({"ok": False, "error": "请求不是 JSON"}, status=400)
        try:
            return web.json_response(await write_prompts(body))
        except Exception as exc:
            import traceback

            traceback.print_exc()
            return web.json_response({"ok": False, "error": str(exc)}, status=400)
