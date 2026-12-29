import { app } from "../../scripts/app.js";
import { api } from "../../scripts/api.js";

const NODE_CLASS = "JianxiaAIAutoPromptWorkbench";
const TARGET_CLASS = "JianxiaAIMultiImageWorkbench";
const HIDDEN = new Set(["instruction", "provider", "target_id", "local_model_id", "unload_vram"]);
const PROVIDERS = ["云端 DeepSeek", "本地模型"];

function ensureCss() {
    if (document.getElementById("jx-pw-css")) return;
    const link = document.createElement("link");
    link.id = "jx-pw-css";
    link.rel = "stylesheet";
    link.href = new URL("./prompt_writer.css", import.meta.url).href;
    document.head.appendChild(link);
}

function widgetOf(node, name) {
    return (node.widgets || []).find((widget) => widget.name === name);
}

function hideWidgets(node) {
    for (const widget of node.widgets || []) {
        if (!HIDDEN.has(widget.name)) continue;
        widget.options = widget.options || {};
        widget.options.hidden = true;
        widget.options.collapsed = true;
        widget.type = "converted-widget";
        widget.hidden = true;
        widget.serialize = true;
        widget.computeSize = () => [0, -4];
        widget.draw = () => {};
    }
}

function nodeClass(node) {
    return node?.comfyClass || node?.type || "";
}

function workbenches() {
    return (app.graph?._nodes || []).filter((node) => nodeClass(node) === TARGET_CLASS);
}

function readSlots(node) {
    const widget = widgetOf(node, "images_json");
    if (!widget?.value) return [];
    try {
        const data = JSON.parse(widget.value);
        const raw = Array.isArray(data?.slots) ? data.slots : [];
        return raw
            .filter((item) => item && String(item.name || "").trim() && !item.ignored)
            .map((item) => ({
                slot: Number(item.slot),
                name: String(item.name).trim(),
                subfolder: String(item.subfolder || ""),
            }))
            .filter((item) => Number.isInteger(item.slot) && item.slot >= 1 && item.slot <= 8)
            .sort((a, b) => a.slot - b.slot);
    } catch (_) {
        return [];
    }
}

async function slotDataUrl(slot) {
    const params = new URLSearchParams({
        filename: slot.name,
        type: "input",
        subfolder: slot.subfolder || "",
    });
    const response = await fetch(api.apiURL(`/view?${params.toString()}`));
    if (!response.ok) throw new Error(`image${slot.slot} 读取失败`);
    const blob = await response.blob();
    const bitmap = await createImageBitmap(blob);
    const maxEdge = 768;
    const scale = Math.min(1, maxEdge / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    canvas.getContext("2d").drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close?.();
    let quality = 0.85;
    let url = canvas.toDataURL("image/jpeg", quality);
    while (url.length > 3_500_000 && quality > 0.4) {
        quality -= 0.15;
        url = canvas.toDataURL("image/jpeg", quality);
    }
    if (url.length > 4_000_000) throw new Error(`image${slot.slot} 太大，请换一张小一点的。`);
    return url;
}

function applyResult(target, result) {
    if (typeof target._jxWbApply === "function") {
        target._jxWbApply(result);
        return;
    }
    const fields = ["prompt", "negative_prompt", "aspect_ratio", "megapixels", "multiple"];
    for (const name of fields) {
        if (result[name] == null) continue;
        const widget = widgetOf(target, name);
        if (!widget) continue;
        widget.value = result[name];
        widget.callback?.(result[name]);
    }
    target.graph?.change?.();
}

function installUi(node) {
    if (node._jxPw || typeof node.addDOMWidget !== "function") return;
    ensureCss();
    hideWidgets(node);

    const root = document.createElement("div");
    root.className = "jx-pw";

    const bindLabel = document.createElement("label");
    bindLabel.textContent = "绑定";
    const bind = document.createElement("select");
    bindLabel.append(bind);

    const sourceLabel = document.createElement("label");
    sourceLabel.textContent = "来源";
    const source = document.createElement("select");
    for (const name of PROVIDERS) {
        const option = document.createElement("option");
        option.value = name;
        option.textContent = name;
        source.append(option);
    }
    source.value = widgetOf(node, "provider")?.value || PROVIDERS[0];
    sourceLabel.append(source);

    const modelLabel = document.createElement("label");
    modelLabel.className = "jx-pw-model";
    modelLabel.textContent = "本地模型";
    const model = document.createElement("select");
    modelLabel.append(model);

    const unloadRow = document.createElement("div");
    unloadRow.className = "jx-pw-row";
    const unloadText = document.createElement("span");
    unloadText.textContent = "卸载显存";
    const unload = document.createElement("button");
    unload.type = "button";
    unload.className = "jx-pw-toggle";
    unloadRow.append(unloadText, unload);

    const needLabel = document.createElement("label");
    needLabel.textContent = "需求";
    const need = document.createElement("textarea");
    need.placeholder = "例如：把人物衣服换成 JK 制服";
    need.value = widgetOf(node, "instruction")?.value || "";
    needLabel.append(need);

    const button = document.createElement("button");
    button.type = "button";
    button.textContent = "写词";

    const result = document.createElement("div");
    result.className = "jx-pw-result";

    root.append(bindLabel, sourceLabel, modelLabel, unloadRow, needLabel, button, result);
    const widget = node.addDOMWidget("jx_prompt_writer", "jx_prompt_writer", root, {
        serialize: false,
        hideOnZoom: false,
    });
    widget.serialize = false;
    widget.computeLayoutSize = () => ({
        minWidth: 360,
        minHeight: 420,
        maxWidth: 1000000,
        maxHeight: 1000000,
    });
    if (!node.size || node.size[0] < 360 || node.size[1] < 460) {
        node.setSize?.([400, 520]);
    }
    node._jxPw = { bind, source, model, modelLabel, unload, need, button, result };

    function setWidget(name, value) {
        const field = widgetOf(node, name);
        if (!field) return;
        field.value = value;
        field.callback?.(value);
    }

    function refreshTargets() {
        const nodes = workbenches();
        const current = String(widgetOf(node, "target_id")?.value || "");
        bind.replaceChildren();
        if (!nodes.length) {
            const option = document.createElement("option");
            option.value = "";
            option.textContent = "图上还没有多图编辑工作台";
            bind.append(option);
            return;
        }
        for (const target of nodes) {
            const option = document.createElement("option");
            option.value = String(target.id);
            option.textContent = `#${target.id} 剑侠AI多图编辑工作台`;
            bind.append(option);
        }
        const chosen = nodes.some((target) => String(target.id) === current) ? current : String(nodes[0].id);
        bind.value = chosen;
        if (chosen !== current) setWidget("target_id", chosen);
    }

    bind.addEventListener("pointerdown", refreshTargets);
    bind.addEventListener("change", () => {
        setWidget("target_id", bind.value);
        node.graph?.change?.();
    });
    function syncSource() {
        const local = source.value === "本地模型";
        modelLabel.hidden = !local;
        if (local) refreshModels();
    }

    function paintUnload() {
        const on = widgetOf(node, "unload_vram")?.value !== false;
        unload.textContent = on ? "开" : "关";
        unload.classList.toggle("on", on);
    }

    async function refreshModels() {
        const current = String(widgetOf(node, "local_model_id")?.value || "");
        model.replaceChildren();
        let models = [];
        try {
            const response = await api.fetchApi("/jx_auto_prompt/models");
            const data = await response.json();
            models = Array.isArray(data.models) ? data.models : [];
        } catch (_) {
            models = [];
        }
        if (!models.length) {
            const option = document.createElement("option");
            option.value = "";
            option.textContent = "LLM 目录里还没有本地模型";
            model.append(option);
            return;
        }
        for (const item of models) {
            const option = document.createElement("option");
            option.value = item.id;
            option.textContent = item.vision ? `${item.label} · 可看图` : item.label;
            model.append(option);
        }
        const known = models.some((item) => item.id === current);
        if (!known && node._jxPwFresh && !current) {
            model.value = models[0].id;
            return;
        }
        const chosen = known ? current : models[0].id;
        model.value = chosen;
        if (chosen !== current) setWidget("local_model_id", chosen);
    }

    source.addEventListener("change", () => {
        setWidget("provider", source.value);
        syncSource();
        node.graph?.change?.();
    });
    model.addEventListener("pointerdown", refreshModels);
    model.addEventListener("change", () => {
        setWidget("local_model_id", model.value);
        node.graph?.change?.();
    });
    unload.addEventListener("click", () => {
        const on = widgetOf(node, "unload_vram")?.value !== false;
        setWidget("unload_vram", !on);
        paintUnload();
        node.graph?.change?.();
    });
    need.addEventListener("input", () => setWidget("instruction", need.value));
    need.addEventListener("change", () => node.graph?.change?.());

    button.addEventListener("click", async () => {
        refreshTargets();
        const target = workbenches().find((item) => String(item.id) === bind.value);
        if (!target) {
            result.textContent = "请先在图上放一个剑侠AI多图编辑工作台。";
            return;
        }
        const instruction = need.value.trim();
        if (!instruction) {
            result.textContent = "请先写下需求。";
            return;
        }
        button.disabled = true;
        button.textContent = "写词中…";
        result.textContent = "";
        try {
            const slots = readSlots(target);
            const images = [];
            for (const slot of slots) {
                images.push({ slot: slot.slot, data_url: await slotDataUrl(slot) });
            }
            const response = await api.fetchApi("/jx_auto_prompt/write", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                    provider: source.value,
                    local_model_id: widgetOf(node, "local_model_id")?.value || "",
                    unload_vram: widgetOf(node, "unload_vram")?.value !== false,
                    instruction,
                    prompt: widgetOf(target, "prompt")?.value || "",
                    negative_prompt: widgetOf(target, "negative_prompt")?.value || "",
                    aspect_ratio: widgetOf(target, "aspect_ratio")?.value || "",
                    megapixels: widgetOf(target, "megapixels")?.value ?? 1,
                    multiple: widgetOf(target, "multiple")?.value ?? 32,
                    images,
                }),
            });
            const data = await response.json();
            if (!response.ok || !data.ok) {
                result.textContent = data.raw ? `${data.error || "写词失败"}\n\n${data.raw}` : (data.error || "写词失败");
                return;
            }
            applyResult(target, data.result);
            const lines = [`正向：${data.result.prompt}`, `负向：${data.result.negative_prompt}`];
            if (data.result.aspect_ratio) lines.push(`宽高比：${data.result.aspect_ratio}`);
            if (data.result.megapixels != null) lines.push(`百万像素：${data.result.megapixels}`);
            if (data.result.multiple != null) lines.push(`倍数：${data.result.multiple}`);
            result.textContent = lines.join("\n");
        } catch (error) {
            result.textContent = error?.message || String(error);
        } finally {
            button.disabled = false;
            button.textContent = "写词";
        }
    });

    const originalOnRemoved = node.onRemoved;
    node.onRemoved = function () {
        node._jxPwFresh = false;
        return originalOnRemoved?.apply(this, arguments);
    };

    paintUnload();
    syncSource();
    refreshTargets();
    node._jxPwRefresh = refreshTargets;
    node._jxPwSync = syncSource;
}

async function applyDefaultProvider(node) {
    if (!node._jxPwFresh) return;
    try {
        const response = await api.fetchApi("/jx_auto_prompt/config");
        const data = await response.json();
        if (!node._jxPwFresh || !PROVIDERS.includes(data.provider)) return;
        const field = widgetOf(node, "provider");
        if (field) field.value = data.provider;
        const modelField = widgetOf(node, "local_model_id");
        if (modelField && !modelField.value && data.local_model_id) modelField.value = data.local_model_id;
        if (node._jxPw) {
            node._jxPw.source.value = data.provider;
            node._jxPwSync?.();
        }
    } catch (_) {
        /* 助手未加载时保留节点默认来源 */
    }
}

app.registerExtension({
    name: "JianxiaAI.AutoPromptWorkbench",
    async nodeCreated(node) {
        if (nodeClass(node) !== NODE_CLASS) return;
        node._jxPwFresh = true;
        installUi(node);
        applyDefaultProvider(node);
    },
    async beforeRegisterNodeDef(nodeType, nodeData) {
        if (nodeData.name !== NODE_CLASS) return;
        const onCreated = nodeType.prototype.onNodeCreated;
        nodeType.prototype.onNodeCreated = function () {
            const result = onCreated?.apply(this, arguments);
            this._jxPwFresh = true;
            installUi(this);
            applyDefaultProvider(this);
            return result;
        };
        const onConfigure = nodeType.prototype.onConfigure;
        nodeType.prototype.onConfigure = function () {
            this._jxPwFresh = false;
            const result = onConfigure?.apply(this, arguments);
            setTimeout(() => this._jxPwRefresh?.(), 0);
            return result;
        };
    },
});
