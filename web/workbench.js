import { app } from "../../scripts/app.js";
import { api } from "../../scripts/api.js";

const NODE_CLASS = "JianxiaAIMultiImageWorkbench";
const HIDDEN = new Set(["prompt", "negative_prompt", "aspect_ratio", "megapixels", "multiple", "images_json"]);
const ASPECTS = [
    "1:1 (Square)",
    "2:3 (Portrait Photo)",
    "3:2 (Photo)",
    "3:4 (Portrait Standard)",
    "4:3 (Standard)",
    "9:16 (Portrait Widescreen)",
    "16:9 (Widescreen)",
    "21:9 (Ultrawide)",
];
const SLOT_COUNT = 8;

function ensureCss() {
    if (document.getElementById("jx-wb-css")) return;
    const link = document.createElement("link");
    link.id = "jx-wb-css";
    link.rel = "stylesheet";
    link.href = new URL("./workbench.css", import.meta.url).href;
    document.head.appendChild(link);
}

function emptySlots() {
    return Array.from({ length: SLOT_COUNT }, (_, i) => ({
        slot: i + 1,
        name: "",
        subfolder: "",
        type: "input",
        ignored: false,
    }));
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

function readSlots(node) {
    const widget = widgetOf(node, "images_json");
    const slots = emptySlots();
    if (!widget?.value) return slots;
    try {
        const data = JSON.parse(widget.value);
        const raw = Array.isArray(data?.slots) ? data.slots : [];
        for (const item of raw) {
            const slot = Number(item?.slot);
            if (!Number.isInteger(slot) || slot < 1 || slot > SLOT_COUNT) continue;
            const target = slots[slot - 1];
            target.name = String(item.name || "").trim();
            target.subfolder = String(item.subfolder || "");
            target.type = "input";
            target.ignored = Boolean(item.ignored) && !!target.name;
        }
    } catch (_) {
        return emptySlots();
    }
    return slots;
}

function writeSlots(node, slots) {
    const widget = widgetOf(node, "images_json");
    if (!widget) return;
    widget.value = JSON.stringify({ slots });
    widget.callback?.(widget.value);
    node.graph?.change?.();
}

function viewUrl(slot) {
    const params = new URLSearchParams({
        filename: slot.name,
        type: "input",
        subfolder: slot.subfolder || "",
    });
    return api.apiURL(`/view?${params.toString()}`);
}

function lowestEmpty(slots) {
    return slots.find((slot) => !slot.name) || null;
}

function mentionItems(slots) {
    return slots.filter((slot) => slot.name && !slot.ignored);
}

function clampMegapixels(value) {
    const number = Math.round(Number(value) * 10) / 10;
    if (!Number.isFinite(number)) return 1;
    return Math.max(0.1, Math.min(16, number));
}

function clampMultiple(value) {
    const number = Math.round(Number(value) / 4) * 4;
    if (!Number.isFinite(number)) return 32;
    return Math.max(8, Math.min(128, number));
}

function migrateLegacyResolution(resolution) {
    const value = Number(resolution);
    if (!Number.isFinite(value) || value <= 0) return { aspect_ratio: ASPECTS[0], megapixels: 1, multiple: 32 };
    const megapixels = clampMegapixels((value / 1024) ** 2);
    return { aspect_ratio: ASPECTS[0], megapixels, multiple: 32 };
}

async function uploadFile(file) {
    const body = new FormData();
    body.append("image", file);
    body.append("type", "input");
    body.append("overwrite", "false");
    const response = await api.fetchApi("/upload/image", { method: "POST", body });
    if (!response.ok) throw new Error(`${response.status} ${response.statusText}`);
    const data = await response.json();
    return {
        name: data.name,
        subfolder: data.subfolder || "",
        type: data.type || "input",
    };
}

function imageFiles(list) {
    return [...(list || [])].filter((file) => file && String(file.type || "").startsWith("image/"));
}

function installUi(node) {
    if (node._jxWb || typeof node.addDOMWidget !== "function") return;
    ensureCss();
    hideWidgets(node);

    const root = document.createElement("div");
    root.className = "jx-wb";
    const grid = document.createElement("div");
    grid.className = "jx-wb-grid";
    const status = document.createElement("div");
    status.className = "jx-wb-status";
    const actions = document.createElement("div");
    actions.className = "jx-wb-actions";
    const addBtn = document.createElement("button");
    addBtn.type = "button";
    addBtn.textContent = "添加图片";
    const ignoreAll = document.createElement("button");
    ignoreAll.type = "button";
    ignoreAll.textContent = "全部忽略";
    const useAll = document.createElement("button");
    useAll.type = "button";
    useAll.textContent = "全部使用";
    actions.append(addBtn, ignoreAll, useAll);

    const positive = makeField("正向提示词", "prompt");
    const negative = makeField("负向提示词", "negative_prompt");
    const size = makeSizeControls(node);

    const fileInput = document.createElement("input");
    fileInput.type = "file";
    fileInput.accept = "image/*";
    fileInput.multiple = true;
    fileInput.hidden = true;

    root.append(grid, status, actions, positive.wrap, negative.wrap, size.wrap, fileInput);

    const menu = document.createElement("div");
    menu.className = "jx-wb-menu";
    menu.hidden = true;
    document.body.appendChild(menu);

    const state = {
        targetSlot: null,
        mention: null,
        statusTimer: 0,
    };
    node._jxWb = { root, grid, status, menu, state, positive, negative, size };

    const widget = node.addDOMWidget("jx_workbench", "jx_workbench", root, {
        serialize: false,
        hideOnZoom: false,
    });
    widget.serialize = false;
    widget.computeLayoutSize = () => ({
        minWidth: 420,
        minHeight: 640,
        maxWidth: 1000000,
        maxHeight: 1000000,
    });
    node._jxWbWidget = widget;
    if (!node.size || node.size[0] < 420 || node.size[1] < 680) {
        node.setSize?.([440, 760]);
    }

    function showStatus(text) {
        status.textContent = text || "";
        clearTimeout(state.statusTimer);
        if (text) state.statusTimer = setTimeout(() => { status.textContent = ""; }, 2500);
    }

    function render() {
        hideWidgets(node);
        const slots = readSlots(node);
        grid.replaceChildren();
        for (const slot of slots) {
            grid.appendChild(renderSlot(slot, slots));
        }
        if (document.activeElement !== positive.input) positive.input.value = widgetOf(node, "prompt")?.value || "";
        if (document.activeElement !== negative.input) negative.input.value = widgetOf(node, "negative_prompt")?.value || "";
        if (document.activeElement !== size.aspect) {
            size.aspect.value = widgetOf(node, "aspect_ratio")?.value || ASPECTS[0];
        }
        if (document.activeElement !== size.megapixels) {
            size.megapixels.value = Number(widgetOf(node, "megapixels")?.value ?? 1).toFixed(1);
        }
        if (document.activeElement !== size.multiple) {
            size.multiple.value = String(widgetOf(node, "multiple")?.value ?? 32);
        }
    }

    function renderSlot(slot, slots) {
        const el = document.createElement("div");
        el.className = "jx-wb-slot" + (slot.name ? " occupied" : "") + (slot.ignored ? " ignored" : "");
        el.dataset.slot = String(slot.slot);
        if (slot.name) {
            const img = document.createElement("img");
            img.alt = `image${slot.slot}`;
            img.src = viewUrl(slot);
            const label = document.createElement("div");
            label.className = "jx-wb-label";
            label.textContent = `image${slot.slot}`;
            const tools = document.createElement("div");
            tools.className = "jx-wb-tools";
            const ignore = document.createElement("button");
            ignore.type = "button";
            ignore.textContent = "忽略";
            ignore.className = slot.ignored ? "active" : "";
            ignore.title = slot.ignored ? "取消忽略" : "忽略这张图";
            ignore.addEventListener("click", (event) => {
                event.preventDefault();
                event.stopPropagation();
                const next = readSlots(node);
                next[slot.slot - 1].ignored = !next[slot.slot - 1].ignored;
                writeSlots(node, next);
                render();
            });
            const remove = document.createElement("button");
            remove.type = "button";
            remove.textContent = "×";
            remove.title = "删除";
            remove.addEventListener("click", (event) => {
                event.preventDefault();
                event.stopPropagation();
                const next = readSlots(node);
                next[slot.slot - 1] = { slot: slot.slot, name: "", subfolder: "", type: "input", ignored: false };
                writeSlots(node, next);
                render();
            });
            tools.append(ignore, remove);
            el.append(img, label, tools);
        } else {
            const empty = document.createElement("div");
            empty.className = "jx-wb-empty";
            empty.textContent = `image${slot.slot}\n上传`;
            el.appendChild(empty);
            el.addEventListener("click", () => pick(slot.slot));
        }
        el.addEventListener("dragover", (event) => {
            if (!hasFiles(event)) return;
            event.preventDefault();
            event.stopPropagation();
            el.classList.add("drop");
        });
        el.addEventListener("dragleave", () => el.classList.remove("drop"));
        el.addEventListener("drop", async (event) => {
            el.classList.remove("drop");
            const files = imageFiles(event.dataTransfer?.files);
            if (!files.length) return;
            event.preventDefault();
            event.stopPropagation();
            try {
                await placeFiles(files, slot.slot);
            } catch (error) {
                console.error("[剑侠AI多图编辑工作台]", error);
                showStatus("上传失败");
            }
        });
        return el;
    }

    function pick(slotNumber) {
        state.targetSlot = slotNumber;
        fileInput.multiple = slotNumber == null;
        fileInput.value = "";
        fileInput.click();
    }

    async function placeFiles(files, preferredSlot) {
        const slots = readSlots(node);
        let cursor = preferredSlot;
        let skipped = 0;
        for (const file of files) {
            let target = null;
            if (cursor != null) {
                target = slots[cursor - 1];
                cursor = null;
            } else {
                target = lowestEmpty(slots);
            }
            if (!target) {
                skipped += 1;
                continue;
            }
            const uploaded = await uploadFile(file);
            target.name = uploaded.name;
            target.subfolder = uploaded.subfolder;
            target.type = "input";
            target.ignored = false;
        }
        writeSlots(node, slots);
        render();
        if (skipped) showStatus("已满 8 张");
    }

    fileInput.addEventListener("change", async () => {
        const files = imageFiles(fileInput.files);
        const preferred = state.targetSlot;
        state.targetSlot = null;
        if (!files.length) return;
        try {
            await placeFiles(files, preferred);
        } catch (error) {
            console.error("[剑侠AI多图编辑工作台]", error);
            showStatus("上传失败");
        }
    });

    addBtn.addEventListener("click", () => pick(null));
    ignoreAll.addEventListener("click", () => {
        const slots = readSlots(node);
        for (const slot of slots) if (slot.name) slot.ignored = true;
        writeSlots(node, slots);
        render();
    });
    useAll.addEventListener("click", () => {
        const slots = readSlots(node);
        for (const slot of slots) if (slot.name) slot.ignored = false;
        writeSlots(node, slots);
        render();
    });

    grid.addEventListener("dragover", (event) => {
        if (!hasFiles(event)) return;
        event.preventDefault();
    });
    grid.addEventListener("drop", async (event) => {
        if (event.target !== grid) return;
        const files = imageFiles(event.dataTransfer?.files);
        if (!files.length) return;
        event.preventDefault();
        try {
            await placeFiles(files, null);
        } catch (error) {
            console.error("[剑侠AI多图编辑工作台]", error);
            showStatus("上传失败");
        }
    });

    bindPrompt(positive.input, "prompt");
    bindPrompt(negative.input, "negative_prompt");
    bindSize();
    render();

    function bindPrompt(textarea, name) {
        textarea.addEventListener("input", (event) => {
            const widget = widgetOf(node, name);
            if (widget) {
                widget.value = textarea.value;
                widget.callback?.(widget.value);
            }
            if (event.inputType === "insertText" && event.data === "@") openMenu(textarea);
            else if (state.mention && event.inputType !== "insertCompositionText") closeMenu();
        });
        textarea.addEventListener("keydown", (event) => {
            if (!state.mention || state.mention.textarea !== textarea) return;
            const items = state.mention.items;
            if (event.key === "Escape") {
                event.preventDefault();
                closeMenu();
                return;
            }
            if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                event.preventDefault();
                const step = event.key === "ArrowDown" ? 1 : -1;
                state.mention.selected = (state.mention.selected + step + items.length) % items.length;
                paintMenu();
                return;
            }
            if (event.key === "Enter") {
                event.preventDefault();
                insertMention(items[state.mention.selected]);
            }
        });
        textarea.addEventListener("blur", () => {
            setTimeout(() => {
                if (!menu.contains(document.activeElement)) closeMenu();
            }, 120);
        });
    }

    function openMenu(textarea) {
        const items = mentionItems(readSlots(node));
        if (!items.length) return;
        const atIndex = textarea.selectionStart - 1;
        if (atIndex < 0 || textarea.value[atIndex] !== "@") return;
        state.mention = { textarea, atIndex, items, selected: 0 };
        paintMenu();
        const rect = textarea.getBoundingClientRect();
        menu.style.left = `${rect.left}px`;
        menu.style.top = `${Math.min(rect.bottom + 4, window.innerHeight - 180)}px`;
        menu.hidden = false;
    }

    function paintMenu() {
        menu.replaceChildren();
        const mention = state.mention;
        if (!mention) return;
        mention.items.forEach((slot, index) => {
            const button = document.createElement("button");
            button.type = "button";
            if (index === mention.selected) button.className = "active";
            const img = document.createElement("img");
            img.alt = "";
            img.src = viewUrl(slot);
            const text = document.createElement("span");
            text.textContent = `image${slot.slot}`;
            button.append(img, text);
            button.addEventListener("mousedown", (event) => {
                event.preventDefault();
                insertMention(slot);
            });
            menu.appendChild(button);
        });
    }

    function insertMention(slot) {
        const mention = state.mention;
        if (!mention) return;
        const textarea = mention.textarea;
        const token = `<image${slot.slot}>`;
        const value = textarea.value;
        const at = mention.atIndex;
        textarea.value = value.slice(0, at) + token + value.slice(at + 1);
        const pos = at + token.length;
        textarea.setSelectionRange(pos, pos);
        textarea.dispatchEvent(new Event("input", { bubbles: true }));
        closeMenu();
        textarea.focus();
    }

    function closeMenu() {
        state.mention = null;
        menu.hidden = true;
        menu.replaceChildren();
    }

    function setWidget(name, value) {
        const widget = widgetOf(node, name);
        if (!widget) return;
        widget.value = value;
        widget.callback?.(value);
    }

    function bindSize() {
        size.aspectPrev.addEventListener("click", () => {
            const index = Math.max(0, ASPECTS.indexOf(size.aspect.value));
            setWidget("aspect_ratio", ASPECTS[(index + ASPECTS.length - 1) % ASPECTS.length]);
            render();
            node.graph?.change?.();
        });
        size.aspectNext.addEventListener("click", () => {
            const index = Math.max(0, ASPECTS.indexOf(size.aspect.value));
            setWidget("aspect_ratio", ASPECTS[(index + 1) % ASPECTS.length]);
            render();
            node.graph?.change?.();
        });
        size.mpMinus.addEventListener("click", () => {
            setWidget("megapixels", clampMegapixels(Number(size.megapixels.value) - 0.1));
            render();
            node.graph?.change?.();
        });
        size.mpPlus.addEventListener("click", () => {
            setWidget("megapixels", clampMegapixels(Number(size.megapixels.value) + 0.1));
            render();
            node.graph?.change?.();
        });
        size.multMinus.addEventListener("click", () => {
            setWidget("multiple", clampMultiple(Number(size.multiple.value) - 4));
            render();
            node.graph?.change?.();
        });
        size.multPlus.addEventListener("click", () => {
            setWidget("multiple", clampMultiple(Number(size.multiple.value) + 4));
            render();
            node.graph?.change?.();
        });
    }

    node._jxWbApply = (patch) => {
        if (!patch) return;
        if (patch.prompt != null) setWidget("prompt", String(patch.prompt));
        if (patch.negative_prompt != null) setWidget("negative_prompt", String(patch.negative_prompt));
        if (patch.aspect_ratio && ASPECTS.includes(patch.aspect_ratio)) setWidget("aspect_ratio", patch.aspect_ratio);
        if (patch.megapixels != null) setWidget("megapixels", clampMegapixels(patch.megapixels));
        if (patch.multiple != null) setWidget("multiple", clampMultiple(patch.multiple));
        positive.input.value = widgetOf(node, "prompt")?.value || "";
        negative.input.value = widgetOf(node, "negative_prompt")?.value || "";
        render();
        node.graph?.change?.();
    };

    node._jxWbRender = render;
}

function makeField(label, name) {
    const wrap = document.createElement("label");
    wrap.className = "jx-wb-field";
    const span = document.createElement("span");
    span.textContent = label;
    const input = document.createElement("textarea");
    input.dataset.field = name;
    input.spellcheck = false;
    wrap.append(span, input);
    return { wrap, input };
}

function makeArrowRow(labelText) {
    const row = document.createElement("div");
    row.className = "jx-wb-res";
    const prev = document.createElement("button");
    prev.type = "button";
    prev.textContent = "◀";
    const label = document.createElement("span");
    label.textContent = labelText;
    const value = document.createElement("input");
    value.readOnly = true;
    const next = document.createElement("button");
    next.type = "button";
    next.textContent = "▶";
    row.append(prev, label, value, next);
    return { row, prev, next, value };
}

function makeSizeControls(node) {
    const wrap = document.createElement("div");
    wrap.className = "jx-wb-size";
    const aspect = makeArrowRow("宽高比");
    const megapixels = makeArrowRow("百万像素");
    const multiple = makeArrowRow("倍数");
    aspect.value.value = widgetOf(node, "aspect_ratio")?.value || ASPECTS[0];
    megapixels.value.value = Number(widgetOf(node, "megapixels")?.value ?? 1).toFixed(1);
    multiple.value.value = String(widgetOf(node, "multiple")?.value ?? 32);
    wrap.append(aspect.row, megapixels.row, multiple.row);
    return {
        wrap,
        aspect: aspect.value,
        aspectPrev: aspect.prev,
        aspectNext: aspect.next,
        megapixels: megapixels.value,
        mpMinus: megapixels.prev,
        mpPlus: megapixels.next,
        multiple: multiple.value,
        multMinus: multiple.prev,
        multPlus: multiple.next,
    };
}

function hasFiles(event) {
    return [...(event.dataTransfer?.types || [])].includes("Files");
}

function nodeClass(node) {
    return node?.comfyClass || node?.type || "";
}

app.registerExtension({
    name: "JianxiaAI.MultiImageWorkbench",
    async nodeCreated(node) {
        if (nodeClass(node) !== NODE_CLASS) return;
        installUi(node);
    },
    async beforeRegisterNodeDef(nodeType, nodeData) {
        if (nodeData.name !== NODE_CLASS) return;
        const onCreated = nodeType.prototype.onNodeCreated;
        nodeType.prototype.onNodeCreated = function () {
            const result = onCreated?.apply(this, arguments);
            installUi(this);
            return result;
        };
        const onConfigure = nodeType.prototype.onConfigure;
        nodeType.prototype.onConfigure = function (info) {
            const result = onConfigure?.apply(this, arguments);
            const named = info?.widgets_values_named;
            if (named && named.aspect_ratio == null && named.resolution != null) {
                const migrated = migrateLegacyResolution(named.resolution);
                const aspect = widgetOf(this, "aspect_ratio");
                const megapixels = widgetOf(this, "megapixels");
                const multiple = widgetOf(this, "multiple");
                if (aspect) aspect.value = migrated.aspect_ratio;
                if (megapixels) megapixels.value = migrated.megapixels;
                if (multiple) multiple.value = migrated.multiple;
            }
            setTimeout(() => this._jxWbRender?.(), 0);
            return result;
        };
    },
});
