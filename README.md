# 剑侠AI多图编辑工作台

<p>
  <a href="#中文">中文</a>
  ·
  <a href="#english">English</a>
</p>

---

## 中文

剑侠AI多图编辑工作台（ComfyUI-JianxiaAI-MultiImage-Workbench）是一个 ComfyUI 自定义节点插件。它给 Qwen Image 2.1 提供最多 8 张参考图的编辑工作台：上传、忽略单张、用 `@` 引用 `image1` 到 `image8`，并输出正向条件、负向条件、空 latent 和画布宽高。

编码步骤对齐 ComfyUI 官方 `TextEncodeQwenImage21`。参考图槽位号保持 `image1` 到 `image8`。忽略某一张时，其余编号不重排。

本仓库只公开这个插件的源码。完整的剑侠AI全能绘画创作整合包仍以官网为准：

https://jianxiaym.com/post/94.html

源码仓库：

https://github.com/JianxiaJun/ComfyUI-JianxiaAI-MultiImage-Workbench

### 使用范围

源码仅供个人学习、研究与非商业使用，禁止商业用途。本许可不是 MIT 许可。完整条款见 [LICENSE](LICENSE)。

### 节点

- **剑侠AI多图编辑工作台**：多图上传、单张忽略、提示词引用、宽高比、百万像素和边长倍数。接入 CLIP 后输出 `positive`、`negative`、`latent`、宽度、高度。可选接入 VAE，把参考图编码进 `reference_latents`。
- **剑侠AI自动写词工作台**：绑定上面的多图工作台，用一句话写出正向和负向提示词，也可以改宽高比。点写词后只回填提示词，不会自动出图。

### 环境

- 已安装、并且带有 Qwen Image 2.1 文本编码支持的 ComfyUI
- 对应的 Qwen Image 2.1 模型和文本编码器，按你自己的 ComfyUI 环境准备
- 自动写词还需要剑侠君 AI 助手插件。这个助手插件没有开源，请到官网下载：https://jianxiaym.com/post/128.html 。本仓库不包含助手插件，也不保存 DeepSeek 密钥

本仓库不包含模型权重、整合包、API 密钥和用户素材。

### 安装

把整个文件夹放到 ComfyUI 的 `custom_nodes` 目录，文件夹名保持为：

```text
ComfyUI/custom_nodes/ComfyUI-JianxiaAI-MultiImage-Workbench
```

如果要使用自动写词，先从官网下载剑侠君 AI 助手：

https://jianxiaym.com/post/128.html

下载后把助手插件放到同一层：

```text
ComfyUI/custom_nodes/ComfyUI-JianxiaJun-Assistant
```

然后重启 ComfyUI。在节点菜单的 `剑侠AI/千问改图` 里添加这两个节点。

自动写词会读取助手插件里已经保存的云端 DeepSeek 或本地模型设置。密钥只留在本机用户目录，不会写进这个仓库。看图反推需要本机带 mmproj 的视觉模型。云端 DeepSeek 不看图。

### 使用

1. 添加 `剑侠AI多图编辑工作台`，接入 CLIP。需要参考 latent 时再接入 VAE。
2. 在工作台里上传参考图。最多 8 张。某一张暂时不用时，可以忽略，槽位编号保持不变。
3. 在提示词里输入 `@`，选择 `image1` 到 `image8`。
4. 选择宽高比、百万像素和边长倍数，再接到后续采样节点。
5. 如果添加了 `剑侠AI自动写词工作台`，先写需求，再点写词。它会把结果写回多图工作台。

没有参考图时，按文生图编码。参考图只从 ComfyUI 的 input 目录读取，路径不能越出该目录。

### 目录

```text
__init__.py          注册节点和写词接口
nodes.py             多图编码、槽位和写词结果解析
prompt_routes.py     自动写词 HTTP 接口
web/                 工作台和写词界面
test_workbench.py    槽位、模板、画布和写词解析测试
```

### 测试

在已能导入 ComfyUI 的 Python 环境中，进入本插件目录执行：

```powershell
python -m unittest test_workbench.py
```

### 说明

- 请确保你使用的图片和其他素材拥有合法权利。
- 品牌名称、图标与作者信息保留，不因源码公开而授权冒用。
- 软件按现状提供。请自行保留源素材的备份。

---

## English

**剑侠AI多图编辑工作台** (`ComfyUI-JianxiaAI-MultiImage-Workbench`) is a ComfyUI custom-node plugin. It gives Qwen Image 2.1 an editing workbench for up to 8 reference images: upload, ignore a single slot, mention `image1` through `image8` with `@`, and output positive conditioning, negative conditioning, an empty latent, and the canvas size.

The encode path follows the official ComfyUI `TextEncodeQwenImage21` node. Slot numbers stay `image1` through `image8`. Ignoring one image does not renumber the others.

This repository publishes only this plugin. The full 剑侠AI painting pack is still on the official site:

https://jianxiaym.com/post/94.html

Source repository:

https://github.com/JianxiaJun/ComfyUI-JianxiaAI-MultiImage-Workbench

### License

The source is for personal study, research, and non-commercial use only. Commercial use is prohibited. This is not an MIT license. See [LICENSE](LICENSE).

### Nodes

- **剑侠AI多图编辑工作台**: multi-image upload, per-slot ignore, prompt mentions, aspect ratio, megapixels, and size multiple. With CLIP connected, it outputs `positive`, `negative`, `latent`, width, and height. An optional VAE encodes reference images into `reference_latents`.
- **剑侠AI自动写词工作台**: binds to the image workbench and writes a positive and negative prompt from one instruction. It can also change the aspect ratio. Writing a prompt fills the workbench. It does not start a render.

### Requirements

- ComfyUI with Qwen Image 2.1 text-encode support
- The matching Qwen Image 2.1 model and text encoder, prepared in your own ComfyUI environment
- Auto prompt writing also needs the 剑侠君 AI 助手 plugin. That assistant plugin is not open source. Download it from the official page: https://jianxiaym.com/post/128.html . This repository does not include the assistant plugin and does not store a DeepSeek key

This repository does not include model weights, the full pack, API keys, or user media.

### Install

Copy the whole folder into ComfyUI `custom_nodes` and keep this name:

```text
ComfyUI/custom_nodes/ComfyUI-JianxiaAI-MultiImage-Workbench
```

For auto prompt writing, download 剑侠君 AI 助手 from the official page:

https://jianxiaym.com/post/128.html

Then place the assistant plugin beside this one:

```text
ComfyUI/custom_nodes/ComfyUI-JianxiaJun-Assistant
```

Restart ComfyUI. Add the two nodes from `剑侠AI/千问改图`.

Auto prompt writing reads the DeepSeek or local-model settings already saved by the assistant plugin. The key stays in the local user directory and is not stored in this repository. Image captioning needs a local vision model with mmproj. Cloud DeepSeek does not read images.

### Usage

1. Add **剑侠AI多图编辑工作台** and connect CLIP. Connect a VAE if you need reference latents.
2. Upload reference images in the workbench, up to 8. Ignore a slot you do not want to use. The slot number stays the same.
3. Type `@` in the prompt and choose `image1` through `image8`.
4. Set aspect ratio, megapixels, and size multiple, then connect the outputs to the sampler.
5. If you added **剑侠AI自动写词工作台**, write the request and click write. The result is filled back into the image workbench.

With no reference image, the node encodes a text-to-image prompt. Reference files are read only from the ComfyUI input folder, and the path cannot leave that folder.

### Layout

```text
__init__.py          Registers the nodes and prompt routes
nodes.py             Multi-image encode, slots, and prompt parsing
prompt_routes.py     Auto-prompt HTTP routes
web/                 Workbench and prompt-writer UI
test_workbench.py    Slot, template, canvas, and prompt-parse tests
```

### Tests

From this plugin folder, in a Python environment that can import ComfyUI:

```powershell
python -m unittest test_workbench.py
```

### Notes

- Only use images and other media that you have the right to use.
- The brand name, icon, and author identity remain reserved. Publishing the source does not grant permission to reuse them.
- The software is provided as is. Keep backups of your source media.
