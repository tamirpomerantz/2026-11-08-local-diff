# Klein Local

A local image studio for **FLUX.2 Klein 4B** on macOS, built around a pan-and-zoom canvas.

- **Generate** runs on your Mac through [Draw Things](https://drawthings.ai) (`draw-things-cli`).
- **Prompt rewrites** (revise, shuffle, close up, twin) run locally with **Qwen2.5-1.5B-Instruct** through llama.cpp.
- **Describe** (optional) turns a dropped picture into a subject or style prompt using a vision model on [fal.ai](https://fal.ai).

Your images stay in the project's `generated/` folder. The only thing that leaves your machine is a describe request: a small, downscaled JPEG of the picture you dropped, sent to fal.

## Requirements

| | |
| --- | --- |
| Mac | Apple silicon, macOS 13 or later. Tested on an 8 GB machine. |
| Disk | About 10 GB free: Klein and its text encoder (~8.7 GB) plus the local text model (~1 GB). |
| [Homebrew](https://brew.sh) | To install `draw-things-cli` and Node. |
| Node.js | 20 or later. |
| Xcode Command Line Tools | Provides `python3` for the live preview. |
| fal.ai key | Optional. Only needed for describe. |

## Install

### 1. Command Line Tools and Homebrew

```bash
xcode-select --install
```

If you don't have Homebrew yet, install it from [brew.sh](https://brew.sh).

### 2. Node.js

```bash
brew install node
```

Check that `node -v` prints `v20` or later.

### 3. Draw Things CLI

```bash
brew tap drawthingsai/draw-things
```

```bash
brew install drawthingsai/draw-things/draw-things-cli
```

This installs the **stable** release. Avoid the `--HEAD` build: recent HEAD builds crash while drawing the live preview (see [Troubleshooting](#troubleshooting)). The Draw Things app is not required; the CLI works on its own.

### 4. Download the Klein model

```bash
draw-things-cli models ensure --model flux_2_klein_4b_q8p.ckpt
```

This downloads about 8.7 GB (the checkpoint, its Qwen 3 text encoder and the VAE) into Draw Things' models folder. Check it with:

```bash
draw-things-cli models list --downloaded-only
```

### 5. Get the project

```bash
git clone https://github.com/tamirpomerantz/2026-11-08-local-diff.git klein-local
```

```bash
cd klein-local
```

```bash
npm install
```

Newer npm versions may warn that `node-llama-cpp`'s install script was skipped. That's fine: the prebuilt Metal binary is installed anyway and the local model runs without it.

### 6. Download the local text model (optional now, ~1 GB)

```bash
npm run pull-text-model
```

It goes into `models/`. If you skip this, the studio downloads it the first time you use a text action.

### 7. Configure (optional)

```bash
cp .env.example .env
```

Open `.env` and set `FALKEY` to your [fal.ai API key](https://fal.ai/dashboard/keys) if you want describe. Everything else has a working default. `.env` is gitignored; never commit it.

### 8. Sharper enlarge (optional)

Enlarge resizes the source with macOS `sips` by default. For a Lanczos resize, install Pillow into a project venv:

```bash
python3 -m venv .venv
```

```bash
.venv/bin/pip install -r requirements.txt
```

### 9. Start

```bash
npm start
```

Open [http://127.0.0.1:3456](http://127.0.0.1:3456). The status pill at the top left turns green when Draw Things and the Klein model are found.

## Using it

The panel on the right is always open. The rest of the window is the canvas: scroll to pan, pinch to zoom, drag a box to select.

**Prompt.** Type into **Subject** (who or what, and how they're posed) and **Style** (medium, palette, light, mood). Or drop or paste an image onto either box to have fal describe it. Images made in the studio reuse the prompt that created them instead of calling fal again. `{random}` and `{random_color}` in a prompt are replaced with a random token or color name for each job.

**Generate.** Pick an image ratio, a sampler (or **Random**) and 2 or 4 steps (the pencil icons), then press play. Each press queues another job. A placeholder appears on the canvas, shows a live preview and a progress bar while Klein samples, and becomes the image when it's done. Images are rendered small (128 px short side) for speed; use Enlarge on the ones you like.

**Image actions.** Select an image to open the action bar at the bottom:

- **Enlarge**: resizes the long side to 1024 px and runs Klein image-to-image with a texture-reconstruction prompt written by the local model.
- **Close up**, **Twin image**, **Shuffle**: rewrite the image's stored prompt locally and generate a new image from it.
- **Prompt**: type a change ("make it red") and generate the revised prompt.
- **Add action**: save your own style, subject or prompt edit as a reusable action. Its icon is generated with Klein.

**Canvas.** Drop or paste images onto the canvas to import them. Right-click an image to copy, download or enlarge it. Right-click a selection to arrange it in a grid or delete it. Delete removes the file from `generated/`.

The text model unloads before Klein runs so the two don't compete for memory.

## Troubleshooting

**Generation fails with exit code 251, or there's no live preview.** Some `draw-things-cli` HEAD builds crash while drawing the terminal preview. The studio notices the crash, finishes the job with `--output` instead, and skips the preview for the rest of the session. To fix it properly, install the stable build (step 3). If you have several builds installed, point the studio at one in `.env`:

```
DRAWTHINGS_CLI=/opt/homebrew/Cellar/draw-things-cli/<version>/bin/draw-things-cli
```

Or turn the live preview off with `KLEIN_LIVE_PREVIEW=0`.

**"flux_2_klein_4b_q8p.ckpt is not downloaded."** Run step 4, then restart the studio.

**Describe says "Missing FALKEY".** Add your key to `.env` (step 7) and restart.

**Port 3456 is in use.** Start on another port:

```bash
PORT=3457 npm start
```

**Generation is slow.** On an 8 GB Mac a 4-step image takes roughly 25–60 seconds, mostly loading the model. Close other memory-heavy apps.

## Environment

All optional; see `.env.example`.

| Variable | Default | Purpose |
| --- | --- | --- |
| `FALKEY` | none | fal.ai key for describe (`FAL_KEY` also works) |
| `DRAWTHINGS_CLI` | `draw-things-cli` | Path to a specific CLI build. `--local` is passed only if that build supports it |
| `DRAWTHINGS_MODEL` | `flux_2_klein_4b_q8p.ckpt` | Draw Things checkpoint |
| `KLEIN_LIVE_PREVIEW` | on | Set to `0` to always render with `--output` and skip the live preview |
| `PORT` | `3456` | Studio port |
| `HOST` | `127.0.0.1` | Interface to listen on. Keep it on loopback unless you want your network to reach the studio |
| `FAL_DESCRIBE_MODEL` | `openai/gpt-5-mini` | Vision model on fal |
| `LOCAL_TEXT_MODEL` | `hf:Qwen/Qwen2.5-1.5B-Instruct-GGUF/qwen2.5-1.5b-instruct-q4_k_m.gguf` | Local GGUF for text actions |

## Project layout

| Path | Role |
| --- | --- |
| `server.js` | Express app: job queue, Draw Things generate and enlarge, local rewrites, fal describe |
| `src/jobQueue.js` | Runs prompt rewrites and generations one at a time |
| `src/localLlm.js` | Qwen2.5-1.5B-Instruct via node-llama-cpp |
| `src/canvas/` | React Flow canvas, bundled to `public/canvas.js` on start |
| `public/` | Studio UI |
| `my-icons/` | Built-in action icons |
| `models/` | Downloaded GGUF (gitignored) |
| `generated/` | Your library: images, `manifest.json` (prompts) and `canvas.json` (layout). Gitignored |

## License

[MIT](LICENSE). Klein Local calls `draw-things-cli` as a separate program; Draw Things, FLUX.2 Klein and Qwen have their own licenses.
