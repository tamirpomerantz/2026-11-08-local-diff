import express from "express";
import * as esbuild from "esbuild";
import { spawn, execFile } from "child_process";
import { existsSync, watch } from "node:fs";
import { randomBytes, randomUUID } from "node:crypto";
import { promisify } from "node:util";
import os from "node:os";
import fs from "fs/promises";
import path from "path";
import { fileURLToPath } from "url";
import { textLlm, TEXT_MODEL_ID } from "./src/localLlm.js";
import { createJobQueue } from "./src/jobQueue.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const GENERATED_DIR = path.join(__dirname, "generated");
const PREVIEW_DIR = path.join(GENERATED_DIR, ".preview");
const MANIFEST_PATH = path.join(GENERATED_DIR, "manifest.json");
const CANVAS_PATH = path.join(GENERATED_DIR, "canvas.json");
const CUSTOM_ACTIONS_PATH = path.join(GENERATED_DIR, "custom-actions.json");
const ACTION_ICONS_DIR = path.join(GENERATED_DIR, "action-icons");
const MY_ICONS_DIR = path.join(__dirname, "my-icons");
const CUSTOM_ACTION_ICON_BASE = path.join(MY_ICONS_DIR, "person-base.png");
const DEBUG_LOG_PATH = path.join(__dirname, "klein-debug.log");
const PUBLIC_DIR = path.join(__dirname, "public");
// Python is optional: with Pillow it gives a Lanczos resize before enlarge,
// otherwise macOS sips is used. Prefer the project venv if one exists.
const VENV_PYTHON = path.join(__dirname, ".venv", "bin", "python3");
const PYTHON = existsSync(VENV_PYTHON) ? VENV_PYTHON : "python3";

const MODEL = process.env.DRAWTHINGS_MODEL ?? "flux_2_klein_4b_q8p.ckpt";
const FAL_VISION_URL = "https://fal.run/fal-ai/any-llm/vision";
const FAL_DESCRIBE_MODEL = process.env.FAL_DESCRIBE_MODEL ?? "openai/gpt-5-mini";
const REVISE_SYSTEM_PROMPT =
  "You rewrite text-to-image prompts. Apply the user's change to the original subject and style. " +
  "Keep everything that is not changed. Subject is who or what is depicted and how they are posed. " +
  "Style is medium, palette, light, and mood only. " +
  'Reply with JSON only: {"subject":"...","style":"..."}';
const SHUFFLE_SYSTEM_PROMPT =
  "You shuffle a text-to-image prompt. Keep the same main subject identity. " +
  "Rewrite the original subject and style so they include the requested change, and nothing else. " +
  "Do not replace the subject with a different person, animal, or object. " +
  "Do not add unrelated props. Do not explain. " +
  "Subject is who or what is depicted and how they are posed. Style is medium, palette, light, and mood only. " +
  'Reply with JSON only: {"subject":"...","style":"..."}';
const SHUFFLE_CHANGES = [
  "make the subject unusually tall and skinny",
  "make the subject squat, wide, and heavy",
  "make the subject tiny in a large empty space",
  "make the subject huge, filling the frame",
  "show two of the same subject side by side",
  "show a small group of the same subject",
  "show the subject in strict profile",
  "show the subject from behind",
  "tight crop so the subject fills the frame and edges are cut off",
  "wide shot with lots of empty space around the subject",
  "shift the palette to cold blue-gray",
  "shift the palette to saturated warm reds",
  "light it with a single harsh side light and deep shadow",
  "light it with flat overcast daylight",
  "change the medium to a charcoal drawing",
  "change the medium to a glossy 3D render",
];
const CLOSEUP_SYSTEM_PROMPT =
  "You rewrite text-to-image prompts as a close-up of the original scene. " +
  "Move in much closer on the main subject so it fills the frame. Describe the crop: what is now visible, what is cut off, scale, and how the subject sits in the shot. " +
  "Keep identity and style. Do not pull back to a wide shot. Do not merely prepend close-up of. Do not mention camera bodies or focal lengths. " +
  "Subject is who or what is depicted and how they are posed. Style is medium, palette, light, and mood only. " +
  'Reply with JSON only: {"subject":"...","style":"..."}';
const TWIN_SYSTEM_PROMPT =
  "You rewrite text-to-image prompts using different words for the same scene. " +
  "Keep the subject, pose, setting, and style. Swap phrasing, synonyms, and sentence shape so it is not a copy. " +
  "Do not add new objects, remove things, or change colors, scale, or camera distance. " +
  "Subject is who or what is depicted and how they are posed. Style is medium, palette, light, and mood only. " +
  'Reply with JSON only: {"subject":"...","style":"..."}';
const DESCRIBE_SUBJECT_PROMPT =
  "Write a dense text-to-image prompt for ONLY the subject and positioning, at least 25 words. " +
  "Include who or what is depicted, pose, gesture, scale, placement in the frame, and spatial arrangement. " +
  "Do not mention style, lighting, materials, colors, camera, medium, or mood. " +
  "Do not mention that it is a photo, screenshot, or image. Output only the prompt.";
const DESCRIBE_STYLE_PROMPT =
  "You are writing the ONLY style instructions another image model will receive. " +
  "In 1 or 2 short sentences (about 20 to 40 words), tell it the medium and how it should feel, not what is in the picture. " +
  "Start by naming the medium in plain words: photograph, oil painting, watercolor, ink drawing, 3D render, digital illustration, analog snapshot, or whatever it actually is. " +
  "Then name the genre or treatment (cinematic, editorial, studio still life, documentary, painterly, etc.). " +
  "Describe the ambience and atmosphere. Name 3 to 5 specific colors. Mention lighting quality in a few words. " +
  "Write it as a brief to the model, in prose, not a keyword list and not labeled fields. " +
  "Do not mention camera bodies, focal length, aperture, film stock names, or technique catalogs. " +
  "Do not name or describe the subject, people, objects, or poses. " +
  "Do not call it a screenshot or an image. Output only the style brief.";
const COMBINE_MAX_IMAGES = 4;
const COMBINE_SUBJECT_PROMPT =
  "These pictures are references for ONE new image. Write a dense text-to-image prompt for ONLY the combined subject and positioning, at least 25 words. " +
  "Fuse who or what appears in ALL of them into a single original scene — one arrangement, not a catalog. " +
  "Invent a unique combination of the topics, people, objects, and poses rather than listing each picture. " +
  "Include pose, gesture, scale, placement in the frame, and spatial arrangement of the fused scene. " +
  "Do not mention style, lighting, materials, colors, camera, medium, or mood. " +
  "Do not mention that these are photos, screenshots, or multiple images. Do not say combined or number the pictures. " +
  "Output only the prompt.";
const COMBINE_STYLE_PROMPT =
  "These pictures are references for the LOOK of ONE new image. You are writing the ONLY style instructions another image model will receive. " +
  "Invent one original hybrid style by mixing the medium, treatment, palette, light, and mood from ALL of them. Do not list each picture's look separately. " +
  "In 1 or 2 short sentences (about 20 to 40 words), tell it the medium and how it should feel, not what is in the picture. " +
  "Start by naming the fused medium in plain words: photograph, oil painting, watercolor, ink drawing, 3D render, digital illustration, analog snapshot, or whatever the mix becomes. " +
  "Then name the genre or treatment (cinematic, editorial, studio still life, documentary, painterly, etc.). " +
  "Describe the ambience and atmosphere. Name 3 to 5 specific colors drawn from the mix. Mention lighting quality in a few words. " +
  "Write it as a brief to the model, in prose, not a keyword list and not labeled fields. " +
  "Do not mention camera bodies, focal length, aperture, film stock names, or technique catalogs. " +
  "Do not name or describe the subject, people, objects, or poses. " +
  "Do not call it a screenshot or an image. Do not mention that there were several pictures. " +
  "Output only the style brief.";
const COMBINE_TEXT_SYSTEM_PROMPT =
  "You fuse several text-to-image prompts into ONE new prompt. " +
  "Mix the subjects into a single original scene and mix the styles into one hybrid look. " +
  "Do not list the inputs separately. Do not mention that there were several prompts. " +
  "Subject is who or what is depicted and how they are posed. Style is medium, palette, light, and mood only. " +
  'Reply with JSON only: {"subject":"...","style":"..."}';
const SHORT_SIDE = 128;
const ENLARGE_LONG_SIDE = 1024;
const ENLARGE_STRENGTH = 1;
const ENLARGE_STEPS = 4;
const ENLARGE_PROMPT =
  "Upscale to crisp photorealistic high resolution, sharp focus, clean edges, deblurred, textured. Strictly preserve the exact original color palette, hue, saturation, contrast, lighting, and surface finish without adding new textures or altering style.";
const ENLARGE_SYSTEM_PROMPT =
  "You write custom upscale prompts for an image diffusion model.\n" +
  "Your task: Read the image description, identify what concrete objects and surfaces are in the scene, and specify the realistic textures and materials of ONLY those objects.\n\n" +
  "STRICT CONSTRAINTS:\n" +
  "- ONLY name materials and textures that belong to the objects present in this image (such as the coat of an animal, skin/hair of a person, metal/glass of a machine or accessory, etc.).\n" +
  "- ABSOLUTELY NEVER mention materials not found in the scene. If there is no animal, do not mention fur. If there is no person, do not mention human skin. If there is no plant, do not mention foliage. If there is no water, do not mention water. Do not list generic materials unless they explicitly appear in the scene.\n" +
  "- Template:\n" +
  "\"Upscale to crisp photorealistic high resolution, sharp focus, clean edges, deblurred. Reconstruct fine natural surface details and realistic micro-textures for [the concrete objects and their materials from this image]. Strictly preserve the exact original color palette, hue, saturation, contrast, lighting, and surface finish without adding new textures or altering style.\"\n" +
  "- Output ONLY the prompt text. No quotes, no explanations, no preamble.";
const execFileAsync = promisify(execFile);
const PORT = Number(process.env.PORT ?? 3456);
const HOST = process.env.HOST ?? "127.0.0.1";
const IMAGE_EXTS = new Set([".png", ".jpg", ".jpeg", ".webp"]);
const MIN_SLOTS = 1;
const MAX_SLOTS = 1;

const RATIOS = [
  { id: "1:1", w: 1, h: 1 },
  { id: "5:4", w: 5, h: 4 },
  { id: "4:3", w: 4, h: 3 },
  { id: "3:2", w: 3, h: 2 },
  { id: "16:9", w: 16, h: 9 },
  { id: "4:5", w: 4, h: 5 },
  { id: "3:4", w: 3, h: 4 },
  { id: "2:3", w: 2, h: 3 },
  { id: "9:16", w: 9, h: 16 },
];

const SAMPLERS = [
  { id: 5, name: "UniPC", hint: "Consistent detail at low steps" },
  { id: 0, name: "DPM++ 2M Karras", hint: "Balanced quality and speed" },
  { id: 1, name: "Euler Ancestral", hint: "Fast, varied exploration" },
  { id: 4, name: "DPM++ SDE Karras", hint: "Richer texture, slower" },
  { id: 3, name: "PLMS", hint: "Simple, older DDIM-style fallback" },
  { id: 2, name: "DDIM", hint: "Fast and reproducible" },
  { id: 6, name: "LCM", hint: "Few-step; needs an LCM model" },
  { id: 7, name: "Euler A Substep", hint: "Ancestral sampling with extra detail" },
  { id: 8, name: "DPM++ SDE Substep", hint: "Stochastic sampling, extra refinement" },
  { id: 9, name: "TCD", hint: "Few-step; needs a TCD model" },
  { id: 19, name: "TCD Trailing", hint: "Few-step trailing for distilled/flow" },
  { id: 15, name: "DPM++ 2M Trailing", hint: "Clean multi-step Flux/flow" },
  { id: 10, name: "Euler A Trailing", hint: "Creative Flux/flow sampling" },
  { id: 11, name: "DPM++ SDE Trailing", hint: "Stochastic Flux texture" },
  { id: 16, name: "DDIM Trailing", hint: "Fast, stable Flux default" },
  { id: 17, name: "UniPC Trailing", hint: "Consistent Flux details" },
  { id: 12, name: "DPM++ 2M AYS", hint: "Faster convergence at low steps" },
  { id: 13, name: "Euler A AYS", hint: "Creative, adaptive step schedule" },
  { id: 14, name: "DPM++ SDE AYS", hint: "Varied texture, adaptive steps" },
  { id: 18, name: "UniPC AYS", hint: "Versatile quality at 2–4 steps" },
];
const DEFAULT_SAMPLER = 16;
const CUSTOM_ACTION_ICON_STRENGTH = 0.9;
const CUSTOM_ACTION_TYPES = new Set(["change-style", "change-subject", "custom-prompt"]);
const BUILTIN_IMAGE_ACTIONS = [
  { id: "enlarge", label: "Enlarge", icon: "enlarge.png" },
  { id: "closeup", label: "Close up", icon: "closeup.png" },
  { id: "prompt", label: "Prompt", icon: "edit.png" },
  { id: "twin", label: "Twin image", icon: "twin.png" },
  { id: "shuffle", label: "Shuffle", icon: "blender.png" },
];

function findSampler(id) {
  if (id === "random") {
    return SAMPLERS[Math.floor(Math.random() * SAMPLERS.length)] ?? null;
  }
  const value = Number(id);
  return SAMPLERS.find((sampler) => sampler.id === value) ?? null;
}

await loadEnvFile(path.join(__dirname, ".env"));
// Point DRAWTHINGS_CLI at a specific build (e.g. the stable Homebrew keg) in .env.
const DRAWTHINGS_CLI = process.env.DRAWTHINGS_CLI || "draw-things-cli";

// Newer builds may route jobs to Draw Things cloud compute unless --local is
// passed; older stable builds have no cloud mode and reject the flag.
let localFlagPromise = null;
function localFlag() {
  localFlagPromise ??= runCommand(DRAWTHINGS_CLI, ["generate", "--help"])
    .then(({ stdout, stderr }) => (/^\s+--local\b/m.test(`${stdout}\n${stderr}`) ? ["--local"] : []))
    .catch(() => []);
  return localFlagPromise;
}

const app = express();
app.use(express.json({ limit: "20mb" }));
app.use("/generated", express.static(GENERATED_DIR));
app.use("/action-icons", express.static(ACTION_ICONS_DIR));
app.use("/my-icons", express.static(MY_ICONS_DIR));
app.use(
  "/preview",
  express.static(PREVIEW_DIR, {
    etag: false,
    maxAge: 0,
    setHeaders(res) {
      res.setHeader("Cache-Control", "no-store");
    },
  }),
);
app.get("/vendor/lucide.min.js", (_req, res) => {
  res.sendFile(path.join(__dirname, "node_modules/lucide/dist/umd/lucide.min.js"));
});
app.use(express.static(PUBLIC_DIR));

let busy = false;
const watchClients = new Set();
const modelClients = new Set();
const ignoredWatchFiles = new Set(["manifest.json", "canvas.json", ".DS_Store"]);
const modelState = {
  klein: {
    key: "klein",
    id: MODEL,
    title: "FLUX.2 Klein 4B",
    loaded: false,
    action: "idle",
    percent: 0,
    message: "",
  },
  memoryGb: 0,
};

function publicModelState() {
  return {
    klein: { ...modelState.klein },
    memoryGb: modelState.memoryGb,
  };
}

function resetModelState() {
  modelState.memoryGb = 0;
}

function setKleinState({ loaded, action = "idle", percent = 0, message = "" }) {
  modelState.klein.loaded = Boolean(loaded);
  modelState.klein.action = action;
  modelState.klein.percent = percent;
  modelState.klein.message = message;
  broadcastModels();
}

function broadcastModels() {
  const payload = `data: ${JSON.stringify({ type: "models", ...publicModelState() })}\n\n`;
  for (const client of modelClients) client.write(payload);
}

function snap64(value, min = SHORT_SIDE) {
  return Math.max(min, Math.round(value / 64) * 64);
}

function sizeForLongSide(width, height, longSide = ENLARGE_LONG_SIDE) {
  const w = Math.max(1, Number(width) || 1);
  const h = Math.max(1, Number(height) || 1);
  const scale = longSide / Math.max(w, h);
  return {
    width: snap64(w * scale, 64),
    height: snap64(h * scale, 64),
  };
}

async function lanczosResize(src, dest, width, height) {
  try {
    await execFileAsync(PYTHON, [
      "-c",
      [
        "from PIL import Image",
        `src = ${JSON.stringify(src)}`,
        `dest = ${JSON.stringify(dest)}`,
        `size = (${Number(width)}, ${Number(height)})`,
        "im = Image.open(src).convert('RGB')",
        "im = im.resize(size, Image.Resampling.LANCZOS)",
        "im.save(dest, 'PNG')",
      ].join("\n"),
    ]);
  } catch {
    await execFileAsync("sips", ["-z", String(height), String(width), src, "--out", dest]);
  }
}

// Draw Things only accepts multiples of 64, so at a 128px short side 5:4, 4:3
// and 3:2 all render as 192x128. Bigger exact sizes are several times slower
// on an 8 GB Mac, so render on the 64 grid and center-crop to the true ratio.
function generateSizeForRatio(ratio) {
  if (ratio.w === ratio.h) return { width: SHORT_SIDE, height: SHORT_SIDE };
  if (ratio.w > ratio.h) {
    return { width: snap64((SHORT_SIDE * ratio.w) / ratio.h), height: SHORT_SIDE };
  }
  return { width: SHORT_SIDE, height: snap64((SHORT_SIDE * ratio.h) / ratio.w) };
}

function sizeForRatio(ratio) {
  const generate = generateSizeForRatio(ratio);
  const target = ratio.w / ratio.h;
  let width = generate.width;
  let height = generate.height;
  if (width / height > target) width = Math.round(height * target);
  else height = Math.round(width / target);
  return { width, height, generateWidth: generate.width, generateHeight: generate.height };
}

async function cropToSize(filePath, width, height) {
  const current = await imageSize(filePath);
  if (current.width === width && current.height === height) return current;
  // sips -c crops around the center.
  await runCommand("sips", ["-c", String(height), String(width), filePath]);
  return imageSize(filePath);
}

function ratiosWithSizes() {
  return RATIOS.map((ratio) => {
    const { width, height } = sizeForRatio(ratio);
    return { id: ratio.id, width, height };
  });
}

function findRatio(id) {
  return RATIOS.find((ratio) => ratio.id === id) ?? null;
}

async function loadEnvFile(filePath) {
  try {
    const text = await fs.readFile(filePath, "utf8");
    for (const line of text.split("\n")) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;
      const eq = trimmed.indexOf("=");
      if (eq <= 0) continue;
      const key = trimmed.slice(0, eq).trim();
      let value = trimmed.slice(eq + 1).trim();
      if (
        (value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'"))
      ) {
        value = value.slice(1, -1);
      }
      if (process.env[key] === undefined) process.env[key] = value;
    }
  } catch {
    // .env is optional.
  }
}

function publicError(error) {
  const key = process.env.FALKEY || process.env.FAL_KEY || "";
  let message = String(error?.message || error);
  if (key) message = message.split(key).join("[redacted]");
  return message;
}

function falKey() {
  return String(process.env.FALKEY || process.env.FAL_KEY || "").trim();
}

function mimeForPath(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  if (ext === ".jpg" || ext === ".jpeg") return "image/jpeg";
  if (ext === ".webp") return "image/webp";
  return "image/png";
}

function falErrorMessage(payload, status) {
  const detail = payload?.detail ?? payload?.error ?? payload?.message;
  if (typeof detail === "string" && detail.trim()) return detail.trim();
  if (Array.isArray(detail)) {
    return detail
      .map((item) => (typeof item === "string" ? item : item?.msg || JSON.stringify(item)))
      .filter(Boolean)
      .join("; ");
  }
  if (detail && typeof detail === "object") return JSON.stringify(detail);
  return `fal describe failed (${status})`;
}

function cleanDescribeText(text) {
  let value = String(text ?? "").trim();
  if (value.startsWith("```")) {
    value = value.replace(/^```(?:\w+)?\s*/, "").replace(/\s*```$/, "").trim();
  }
  if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
    value = value.slice(1, -1).trim();
  }
  return value;
}

const DESCRIBE_MAX_EDGE = 256;
const DESCRIBE_JPEG_QUALITY = "35";
const DESCRIBE_DATA_URL_MAX_BYTES = 5 * 1024 * 1024;

function parseImageDataUrl(value) {
  const text = String(value ?? "").trim();
  const comma = text.indexOf(",");
  if (!text.startsWith("data:image/") || comma < 0) return null;
  const header = text.slice(5, comma).toLowerCase();
  const mime = header.split(";")[0];
  const kind = mime.replace("image/", "") === "jpg" ? "jpeg" : mime.replace("image/", "");
  if (!["jpeg", "png", "webp"].includes(kind)) return null;
  const buf = Buffer.from(text.slice(comma + 1).replace(/\s+/g, ""), "base64");
  if (!buf.length || buf.length > DESCRIBE_DATA_URL_MAX_BYTES) return null;
  return { buf, ext: kind === "jpeg" ? ".jpg" : `.${kind}` };
}

async function bufferToFalJpegDataUrl(buf, ext = ".png") {
  const src = path.join(os.tmpdir(), `klein-describe-src-${randomUUID()}${ext}`);
  const tmp = path.join(os.tmpdir(), `klein-describe-${randomUUID()}.jpg`);
  try {
    await fs.writeFile(src, buf);
    await execFileAsync("sips", [
      "-s",
      "format",
      "jpeg",
      "-s",
      "formatOptions",
      DESCRIBE_JPEG_QUALITY,
      "-Z",
      String(DESCRIBE_MAX_EDGE),
      src,
      "--out",
      tmp,
    ]);
    const out = await fs.readFile(tmp);
    return `data:image/jpeg;base64,${out.toString("base64")}`;
  } catch {
    return `data:${mimeForPath(`file${ext}`)};base64,${buf.toString("base64")}`;
  } finally {
    await fs.unlink(src).catch(() => {});
    await fs.unlink(tmp).catch(() => {});
  }
}

async function imageToFalDataUrl(filePath) {
  const buf = await fs.readFile(filePath);
  return bufferToFalJpegDataUrl(buf, path.extname(filePath).toLowerCase() || ".png");
}

function logModelCall(source, model, action) {
  const line = `[model] ${source} ${model} · ${action}`;
  console.log(source === "local" ? line : `\x1b[31m${line}\x1b[0m`);
}

const REWRITE_ACTIONS = {
  revise: {
    systemPrompt: REVISE_SYSTEM_PROMPT,
    temperature: 0.4,
    instruction: (job) => `Change:\n${job.rewrite?.change || ""}`,
  },
  shuffle: {
    systemPrompt: SHUFFLE_SYSTEM_PROMPT,
    temperature: 0.6,
    instruction: () => {
      const change = SHUFFLE_CHANGES[Math.floor(Math.random() * SHUFFLE_CHANGES.length)];
      return `Requested change: ${change}. Keep the same subject.`;
    },
  },
  closeup: {
    systemPrompt: CLOSEUP_SYSTEM_PROMPT,
    temperature: 0.5,
    instruction: () => "Rewrite as a close-up shot of this scene.",
  },
  twin: {
    systemPrompt: TWIN_SYSTEM_PROMPT,
    temperature: 0.7,
    instruction: () => "Rewrite with different words. Keep the same scene.",
  },
};

async function localText(prompt, systemPrompt = REVISE_SYSTEM_PROMPT, { temperature = 0.4, action = "text" } = {}) {
  logModelCall("local", TEXT_MODEL_ID, action);
  const text = cleanDescribeText(
    await textLlm.complete({
      systemPrompt,
      userPrompt: prompt,
      temperature,
    }),
  );
  if (!text) throw new Error("The local text model returned an empty prompt.");
  return text;
}

async function localFreeText(prompt, systemPrompt, { temperature = 0.2, maxTokens = 320, action = "text" } = {}) {
  logModelCall("local", TEXT_MODEL_ID, action);
  const text = cleanDescribeText(
    await textLlm.completeText({
      systemPrompt,
      userPrompt: prompt,
      temperature,
      maxTokens,
    }),
  );
  if (!text) throw new Error("The local text model returned empty text.");
  return text;
}

function formatEnlargeDescriptionPrompt(subject, style) {
  const parts = [];
  if (subject) parts.push(`Subject: ${subject}`);
  if (style) parts.push(`Style: ${style}`);
  return [
    "Image description:",
    ...parts,
    "",
    "Rewrite the upscale prompt specifically tailored to the materials and textures in this image:",
  ].join("\n");
}

async function generateEnlargePrompt({ subject, style } = {}) {
  const cleanSubject = String(subject ?? "").trim();
  const cleanStyle = String(style ?? "").trim();
  if (!cleanSubject && !cleanStyle) {
    return ENLARGE_PROMPT;
  }
  const promptInput = formatEnlargeDescriptionPrompt(cleanSubject, cleanStyle);
  try {
    const customPrompt = await localFreeText(promptInput, ENLARGE_SYSTEM_PROMPT, {
      temperature: 0.1,
      maxTokens: 320,
      action: "enlarge-prompt",
    });
    return customPrompt || (cleanStyle ? `${ENLARGE_PROMPT} ${cleanStyle}` : ENLARGE_PROMPT);
  } catch (error) {
    console.warn(`[klein enlarge] Failed to generate custom prompt: ${error?.message || error}`);
    return cleanStyle ? `${ENLARGE_PROMPT} ${cleanStyle}` : ENLARGE_PROMPT;
  }
}

async function resolveEnlargeDescription(job) {
  const sourceBase = path.basename(job.initPath);
  const suppliedSubject = String(job.subject ?? "").trim();
  const suppliedStyle = String(job.style ?? "").trim();
  const stored = await rememberedDescription(sourceBase);
  const subject = suppliedSubject || stored.subject;
  const style = suppliedStyle || stored.style;
  if (subject && style) return { subject, style };

  job.send?.({ type: "status", message: `Describing image with fal (${FAL_DESCRIBE_MODEL})…` });
  return ensureImageDescription(sourceBase, job.initPath, subject, style);
}

async function rewriteQueuedJob(job) {
  const spec = REWRITE_ACTIONS[job.rewrite?.action];
  if (!spec) throw new Error(`Unknown rewrite action: ${job.rewrite?.action || "none"}`);
  const stored = await originalPromptForRevise(
    job.rewrite.filename,
    job.rewrite.subject,
    job.rewrite.style,
  );
  const original = expandPromptParts(stored.subject, stored.style);
  const output = await localText(
    [
      "Original subject:",
      original.subject || "(none)",
      "",
      "Original style:",
      original.style || "(none)",
      "",
      spec.instruction(job),
    ].join("\n"),
    spec.systemPrompt,
    { temperature: spec.temperature, action: job.rewrite.action },
  );
  const parsed = parseRevisedPrompt(output);
  const revised = expandPromptParts(parsed.subject, parsed.style);
  if (!combinePrompt(revised.subject, revised.style)) {
    throw new Error("The revised prompt was empty.");
  }
  return revised;
}

function parseRevisedPrompt(text) {
  const cleaned = cleanDescribeText(text);
  const tagged = cleaned.search(/\{[\s\n]*"(?:subject|style|prompt)"/);
  const start = tagged >= 0 ? tagged : cleaned.indexOf("{");
  const end = cleaned.lastIndexOf("}");
  if (start >= 0 && end > start) {
    try {
      const parsed = JSON.parse(cleaned.slice(start, end + 1));
      const subject = String(parsed.subject ?? parsed.prompt ?? "").trim();
      const style = String(parsed.style ?? "").trim();
      if (subject || style) return { subject, style };
    } catch {
      // Fall through to plain text.
    }
  }
  if (cleaned) return { subject: cleaned, style: "" };
  throw new Error("The model returned an empty prompt.");
}

async function originalPromptForRevise(filename, subject, style) {
  let nextSubject = String(subject ?? "").trim();
  let nextStyle = String(style ?? "").trim();
  if (filename) {
    if (!nextSubject) nextSubject = await rememberedPart(filename, "subject");
    if (!nextStyle) nextStyle = await rememberedPart(filename, "style");
  }
  if (!nextSubject && !nextStyle) {
    throw new Error("This image has no stored prompt. Describe it first, then try again.");
  }
  return { subject: nextSubject, style: nextStyle };
}

async function falVision(imageUrls, prompt, { temperature = 0.3, action = "describe" } = {}) {
  const key = falKey();
  if (!key) throw new Error("Missing FALKEY. Add it to .env to describe images.");
  logModelCall("fal", FAL_DESCRIBE_MODEL, action);
  const urls = (Array.isArray(imageUrls) ? imageUrls : [imageUrls]).filter(Boolean);
  if (!urls.length) throw new Error("Drop an image onto the prompt to describe it.");
  const response = await fetch(FAL_VISION_URL, {
    method: "POST",
    headers: {
      Authorization: `Key ${key}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      prompt,
      system_prompt: "Output only the image prompt. No preface, quotes, or markdown.",
      image_urls: urls,
      model: FAL_DESCRIBE_MODEL,
      reasoning: true,
      priority: "latency",
      temperature,
    }),
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(falErrorMessage(payload, response.status));
  const data = payload?.data ?? payload;
  const text = cleanDescribeText(data?.output);
  if (!text) throw new Error("fal returned an empty description.");
  return text;
}

async function falImageUrlFromSource({ filePath, dataUrl }) {
  if (dataUrl) {
    const parsed = parseImageDataUrl(dataUrl);
    if (!parsed) throw new Error("Could not read dropped image.");
    return bufferToFalJpegDataUrl(parsed.buf, parsed.ext);
  }
  if (filePath) return imageToFalDataUrl(filePath);
  throw new Error("Drop an image onto the prompt to describe it.");
}

async function storedPromptFor(filename) {
  const base = path.basename(String(filename ?? ""));
  if (!base) return null;
  const subject = await rememberedPart(base, "subject");
  const style = await rememberedPart(base, "style");
  if (!subject || !style) return null;
  return { filename: base, subject, style };
}

async function combinePromptsLocal(entries) {
  const blocks = entries.flatMap((entry, index) => [
    `Prompt ${index + 1} subject:`,
    entry.subject,
    "",
    `Prompt ${index + 1} style:`,
    entry.style,
    "",
  ]);
  const output = await jobQueue.runText(async () => {
    await textLlm.load();
    return localText(
      [...blocks, "Fuse these into one new subject and one new style."].join("\n"),
      COMBINE_TEXT_SYSTEM_PROMPT,
      { temperature: 0.55, action: "combine" },
    );
  });
  const parsed = parseRevisedPrompt(output);
  const fused = expandPromptParts(parsed.subject, parsed.style);
  if (!combinePrompt(fused.subject, fused.style)) {
    throw new Error("The combined prompt was empty.");
  }
  return fused;
}

async function describeWithFal({ filePath, dataUrl, images, part }) {
  const task = part === "style" ? "style" : "subject";
  const sources =
    Array.isArray(images) && images.length ? images.slice(0, COMBINE_MAX_IMAGES) : [{ filePath, dataUrl }];
  const imageUrls = [];
  for (const source of sources) {
    imageUrls.push(await falImageUrlFromSource(source));
  }
  const combine = imageUrls.length > 1;
  const text = await falVision(
    imageUrls,
    combine
      ? task === "style"
        ? COMBINE_STYLE_PROMPT
        : COMBINE_SUBJECT_PROMPT
      : task === "style"
        ? DESCRIBE_STYLE_PROMPT
        : DESCRIBE_SUBJECT_PROMPT,
    {
      temperature: combine ? 0.55 : 0.3,
      action: combine ? `describe-combine-${task}` : `describe-${task}`,
    },
  );
  return { [task]: text };
}

function safeBasename(name) {
  return path.basename(String(name ?? "")).replace(/[^a-zA-Z0-9._-]/g, "");
}

async function ensureDirs() {
  await fs.mkdir(GENERATED_DIR, { recursive: true });
  await fs.mkdir(PREVIEW_DIR, { recursive: true });
  await fs.mkdir(ACTION_ICONS_DIR, { recursive: true });
}

function imageMetadata(entry) {
  return {
    filename: entry.filename,
    subject: String(entry.subject ?? entry.description ?? ""),
    style: String(entry.style ?? ""),
    seed: entry.seed ?? null,
    steps: entry.steps ?? null,
    sampler: entry.sampler ?? null,
    aspect: entry.aspect ?? null,
    createdAt: entry.createdAt ?? null,
    width: entry.width ?? null,
    height: entry.height ?? null,
    scale: Number(entry.scale) >= 2 ? 2 : 1,
    strength: entry.strength ?? null,
    model: entry.model ?? null,
    source: entry.source ?? null,
  };
}

function imageResponse(entry) {
  return { ...imageMetadata(entry), url: `/generated/${encodeURIComponent(entry.filename)}` };
}

async function readManifest() {
  try {
    const raw = await fs.readFile(MANIFEST_PATH, "utf8");
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) throw new Error("Image manifest must be an array.");
    return parsed.map(imageMetadata);
  } catch (error) {
    if (error.code === "ENOENT") return [];
    throw error;
  }
}

async function writeManifest(entries) {
  const temporary = path.join(GENERATED_DIR, `.manifest-${randomUUID()}.tmp`);
  try {
    await fs.writeFile(temporary, JSON.stringify(entries.map(imageMetadata), null, 2) + "\n");
    await fs.rename(temporary, MANIFEST_PATH);
  } finally {
    await fs.unlink(temporary).catch(() => {});
  }
}

let manifestWrite = Promise.resolve();
function enqueueManifest(task) {
  const run = manifestWrite.then(task, task);
  manifestWrite = run.then(() => undefined, () => undefined);
  return run;
}

function saveImageMetadata(entry) {
  return enqueueManifest(async () => {
    const manifest = await readManifest();
    const index = manifest.findIndex((item) => item.filename === entry.filename);
    if (index < 0) manifest.push(entry);
    else manifest[index] = entry;
    await writeManifest(manifest);
  });
}

function descriptionParts(entry) {
  const subject = String(entry?.subject ?? "").trim();
  const style = String(entry?.style ?? "").trim();
  return { subject, style, ready: Boolean(subject && style) };
}

function combinePrompt(subject, style) {
  return [subject, style].map((part) => String(part ?? "").trim()).filter(Boolean).join("\n\n");
}

const RANDOM_ALPHABET = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
const HTML_COLOR_NAMES = [
  "alice blue",
  "antique white",
  "aqua",
  "aquamarine",
  "azure",
  "beige",
  "bisque",
  "black",
  "blanched almond",
  "blue",
  "blue violet",
  "brown",
  "burlywood",
  "cadet blue",
  "chartreuse",
  "chocolate",
  "coral",
  "cornflower blue",
  "cornsilk",
  "crimson",
  "cyan",
  "dark blue",
  "dark cyan",
  "dark goldenrod",
  "dark gray",
  "dark green",
  "dark khaki",
  "dark magenta",
  "dark olive green",
  "dark orange",
  "dark orchid",
  "dark red",
  "dark salmon",
  "dark sea green",
  "dark slate blue",
  "dark slate gray",
  "dark turquoise",
  "dark violet",
  "deep pink",
  "deep sky blue",
  "dim gray",
  "dodger blue",
  "firebrick",
  "floral white",
  "forest green",
  "fuchsia",
  "gainsboro",
  "ghost white",
  "gold",
  "goldenrod",
  "gray",
  "green",
  "green yellow",
  "honeydew",
  "hot pink",
  "indian red",
  "indigo",
  "ivory",
  "khaki",
  "lavender",
  "lavender blush",
  "lawn green",
  "lemon chiffon",
  "light blue",
  "light coral",
  "light cyan",
  "light goldenrod yellow",
  "light gray",
  "light green",
  "light pink",
  "light salmon",
  "light sea green",
  "light sky blue",
  "light slate gray",
  "light steel blue",
  "light yellow",
  "lime",
  "lime green",
  "linen",
  "magenta",
  "maroon",
  "medium aquamarine",
  "medium blue",
  "medium orchid",
  "medium purple",
  "medium sea green",
  "medium slate blue",
  "medium spring green",
  "medium turquoise",
  "medium violet red",
  "midnight blue",
  "mint cream",
  "misty rose",
  "moccasin",
  "navajo white",
  "navy",
  "old lace",
  "olive",
  "olive drab",
  "orange",
  "orange red",
  "orchid",
  "pale goldenrod",
  "pale green",
  "pale turquoise",
  "pale violet red",
  "papaya whip",
  "peach puff",
  "peru",
  "pink",
  "plum",
  "powder blue",
  "purple",
  "rebecca purple",
  "red",
  "rosy brown",
  "royal blue",
  "saddle brown",
  "salmon",
  "sandy brown",
  "sea green",
  "seashell",
  "sienna",
  "silver",
  "sky blue",
  "slate blue",
  "slate gray",
  "snow",
  "spring green",
  "steel blue",
  "tan",
  "teal",
  "thistle",
  "tomato",
  "turquoise",
  "violet",
  "wheat",
  "white",
  "white smoke",
  "yellow",
  "yellow green",
];

function randomTokenValue(length = 5) {
  const bytes = randomBytes(length);
  let out = "";
  for (const byte of bytes) out += RANDOM_ALPHABET[byte % RANDOM_ALPHABET.length];
  return out;
}

function randomHtmlColorName() {
  const index = randomBytes(2).readUInt16BE(0) % HTML_COLOR_NAMES.length;
  return HTML_COLOR_NAMES[index];
}

function expandRandomTokens(text) {
  return String(text ?? "").replace(/\{random_color\}|\{random\}/gi, (token) =>
    token.toLowerCase() === "{random_color}" ? randomHtmlColorName() : randomTokenValue(),
  );
}

function expandPromptParts(subject, style) {
  return {
    subject: expandRandomTokens(subject),
    style: expandRandomTokens(style),
  };
}

function inheritedDescription(filename, byFile) {
  let current = path.basename(String(filename ?? ""));
  const visited = new Set();
  let subject = "";
  let style = "";
  while (current && !visited.has(current) && (!subject || !style)) {
    visited.add(current);
    const item = byFile.get(current);
    if (!item) break;
    const parts = descriptionParts(item);
    subject ||= parts.subject;
    style ||= parts.style;
    current = item.source ? path.basename(item.source) : "";
  }
  return { subject, style };
}

async function rememberedDescription(filename) {
  const manifest = await readManifest();
  return inheritedDescription(filename, new Map(manifest.map((entry) => [entry.filename, entry])));
}

async function rememberedPart(filename, part) {
  const description = await rememberedDescription(filename);
  return description[part === "style" ? "style" : "subject"];
}

async function rememberImageDescription(filename, { subject, style }) {
  const base = path.basename(String(filename ?? ""));
  const nextSubject = String(subject ?? "").trim();
  const nextStyle = String(style ?? "").trim();
  if (!base || (!nextSubject && !nextStyle)) return;
  await enqueueManifest(async () => {
    const manifest = await readManifest();
    const index = manifest.findIndex((item) => item.filename === base);
    let current = index >= 0 ? manifest[index] : { filename: base, createdAt: new Date().toISOString() };
    if (!current.width || !current.height) {
      try {
        const size = await imageSize(path.join(GENERATED_DIR, base));
        current = { ...current, width: size.width, height: size.height };
      } catch {}
    }
    const merged = {
      ...current,
      ...(nextSubject ? { subject: nextSubject } : {}),
      ...(nextStyle ? { style: nextStyle } : {}),
    };
    if (index >= 0) manifest[index] = merged;
    else manifest.push(merged);
    await writeManifest(manifest);
  });
  broadcastLibrary();
}

async function ensureImageDescription(filename, filePath, existingSubject = "", existingStyle = "") {
  let subject = String(existingSubject ?? "").trim();
  let style = String(existingStyle ?? "").trim();
  const base = path.basename(String(filename || filePath || ""));

  if (base) {
    const stored = await rememberedDescription(base);
    subject ||= stored.subject;
    style ||= stored.style;
  }

  if (subject && style) {
    return { subject, style };
  }

  if (filePath) {
    logModelCall("fal", FAL_DESCRIBE_MODEL, "describe-enlarge-missing");
    const tasks = [];
    if (!subject) {
      tasks.push(
        describeWithFal({ filePath, part: "subject" })
          .then((res) => {
            if (res?.subject) subject = String(res.subject).trim();
          })
          .catch((err) => {
            console.warn(`[klein enlarge] fal describe subject failed: ${err.message || err}`);
          }),
      );
    }
    if (!style) {
      tasks.push(
        describeWithFal({ filePath, part: "style" })
          .then((res) => {
            if (res?.style) style = String(res.style).trim();
          })
          .catch((err) => {
            console.warn(`[klein enlarge] fal describe style failed: ${err.message || err}`);
          }),
      );
    }
    await Promise.all(tasks);

    if (base && (subject || style)) {
      await rememberImageDescription(base, { subject, style });
      console.log(`[klein enlarge] Documented description in manifest.json for ${base} → subject: ${subject ? `"${subject.slice(0, 50)}…"` : "(none)"}, style: ${style ? `"${style.slice(0, 50)}…"` : "(none)"}`);
    }
  }

  return { subject, style };
}

const DEFAULT_CANVAS = { viewport: { x: 0, y: 0, zoom: 1 }, positions: {} };

async function readCanvas() {
  let raw;
  try {
    raw = await fs.readFile(CANVAS_PATH, "utf8");
  } catch (error) {
    if (error.code !== "ENOENT") console.warn(`[canvas] read failed: ${error.message}`);
    return { viewport: { ...DEFAULT_CANVAS.viewport }, positions: {} };
  }
  try {
    const parsed = JSON.parse(raw);
    return {
      viewport: parsed?.viewport && typeof parsed.viewport === "object"
        ? parsed.viewport
        : DEFAULT_CANVAS.viewport,
      positions:
        parsed?.positions && typeof parsed.positions === "object" ? parsed.positions : {},
    };
  } catch (error) {
    // Keep the unreadable file so a layout is never silently replaced by an empty one.
    const backup = path.join(GENERATED_DIR, `canvas.corrupt-${Date.now()}.json`);
    await fs.copyFile(CANVAS_PATH, backup).catch(() => {});
    console.warn(`[canvas] canvas.json was unreadable (${error.message}); copied it to ${path.basename(backup)}`);
    return { viewport: { ...DEFAULT_CANVAS.viewport }, positions: {} };
  }
}

async function writeCanvas(data) {
  const temporary = path.join(GENERATED_DIR, `.canvas-${randomUUID()}.tmp`);
  try {
    await fs.writeFile(temporary, JSON.stringify(data, null, 2));
    await fs.rename(temporary, CANVAS_PATH);
  } finally {
    await fs.unlink(temporary).catch(() => {});
  }
}

let canvasWrite = Promise.resolve();
function enqueueCanvas(task) {
  const run = canvasWrite.then(task, task);
  canvasWrite = run.then(() => undefined, () => undefined);
  return run;
}

function customActionResponse(action) {
  return {
    id: String(action.id),
    label: String(action.label),
    type: String(action.type),
    prompt: String(action.prompt),
    icon: `/action-icons/${encodeURIComponent(String(action.id))}.png`,
    custom: true,
    createdAt: action.createdAt || null,
  };
}

async function readCustomActions() {
  try {
    const parsed = JSON.parse(await fs.readFile(CUSTOM_ACTIONS_PATH, "utf8"));
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((action) => action?.id && action?.label && CUSTOM_ACTION_TYPES.has(action?.type))
      .map(customActionResponse);
  } catch (error) {
    if (error.code === "ENOENT") return [];
    throw error;
  }
}

async function writeCustomActions(actions) {
  const temporary = path.join(GENERATED_DIR, `.custom-actions-${randomUUID()}.tmp`);
  try {
    const stored = actions.map(({ id, label, type, prompt, createdAt }) => ({
      id,
      label,
      type,
      prompt,
      createdAt,
    }));
    await fs.writeFile(temporary, JSON.stringify(stored, null, 2) + "\n");
    await fs.rename(temporary, CUSTOM_ACTIONS_PATH);
  } finally {
    await fs.unlink(temporary).catch(() => {});
  }
}

function timestamp() {
  const now = new Date();
  const pad = (n) => String(n).padStart(2, "0");
  return [
    now.getFullYear(),
    pad(now.getMonth() + 1),
    pad(now.getDate()),
    "-",
    pad(now.getHours()),
    pad(now.getMinutes()),
    pad(now.getSeconds()),
  ].join("");
}

function cancelledError() {
  return Object.assign(new Error("Generation cancelled."), { cancelled: true });
}

const liveChildren = new Set();

function trackChild(child) {
  liveChildren.add(child);
  const done = () => liveChildren.delete(child);
  child.once("close", done);
  child.once("exit", done);
  return child;
}

function killChild(child) {
  if (!child || child.killed || child.exitCode != null) return;
  try {
    child.kill("SIGTERM");
  } catch {
    // Process may already be gone.
  }
  const timer = setTimeout(() => {
    if (child.killed || child.exitCode != null) return;
    try {
      child.kill("SIGKILL");
    } catch {
      // Process may already be gone.
    }
  }, 1200);
  timer.unref();
}

function killAllChildren() {
  for (const child of liveChildren) {
    try {
      child.kill("SIGKILL");
    } catch {
      // Process may already be gone.
    }
  }
  liveChildren.clear();
}

function runCommand(command, args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = trackChild(spawn(command, args, {
      cwd: options.cwd ?? __dirname,
      env: process.env,
    }));
    let stdout = "";
    let stderr = "";
    const onAbort = () => {
      killChild(child);
      reject(cancelledError());
    };
    if (options.signal?.aborted) {
      onAbort();
      return;
    }
    options.signal?.addEventListener("abort", onAbort, { once: true });
    child.stdout.on("data", (chunk) => {
      stdout += chunk.toString();
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk.toString();
    });
    child.on("error", reject);
    child.on("close", (code) => {
      options.signal?.removeEventListener("abort", onAbort);
      if (options.signal?.aborted) {
        reject(cancelledError());
        return;
      }
      if (code === 0) resolve({ stdout, stderr });
      else {
        const error = new Error((stderr || stdout).trim() || `${command} exited ${code}`);
        error.stdout = stdout;
        error.stderr = stderr;
        reject(error);
      }
    });
  });
}

function parseSamplingProgress(text) {
  const match = /Sampling\.\.\.\s+(\d+)\s*\/\s*(\d+)/.exec(text);
  if (!match) return null;
  return { step: Number(match[1]), total: Number(match[2]) };
}

async function drawThingsModelPresent() {
  try {
    const { stdout, stderr } = await runCommand(DRAWTHINGS_CLI, ["models", "list", "--downloaded-only"]);
    const text = `${stdout}\n${stderr}`;
    return text.includes(MODEL);
  } catch {
    return false;
  }
}

async function refreshKleinAvailability() {
  const present = await drawThingsModelPresent();
  setKleinState({
    loaded: present,
    action: "idle",
    percent: present ? 100 : 0,
    message: present ? "Draw Things" : "Missing",
  });
  return present;
}

async function releaseLocalModelsForGenerate() {
  await textLlm.unload().catch((error) => {
    console.warn(`[text-llm] unload: ${error.message || error}`);
  });
}

const PTY_WRAPPER = `
import os, sys, pty
os.environ.setdefault("TERM", "xterm-256color")
os.environ.setdefault("TERM_PROGRAM", "iTerm.app")
os.environ.setdefault("COLUMNS", "80")
os.environ.setdefault("LINES", "24")
status = pty.spawn(sys.argv[1:])
code = os.waitstatus_to_exitcode(status) if hasattr(os, "waitstatus_to_exitcode") else os.WEXITSTATUS(status)
raise SystemExit(code)
`;

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function consumeITermImages(state, chunk, onPng) {
  const marker = "\u001b]1337;";
  const emit = (encoded) => {
    const png = Buffer.from(encoded, "base64");
    if (png.length > 32 && png.subarray(0, 8).equals(PNG_SIGNATURE)) onPng(png);
  };
  state.buf += chunk.toString("latin1");
  while (true) {
    const start = state.buf.indexOf(marker);
    if (start < 0) {
      state.buf = state.buf.slice(-(marker.length - 1));
      return;
    }
    state.buf = state.buf.slice(start);
    const terminator = /\u0007|\u001b\\/.exec(state.buf);
    if (!terminator) return;
    const message = state.buf.slice(marker.length, terminator.index);
    state.buf = state.buf.slice(terminator.index + terminator[0].length);
    if (message.startsWith("File=")) {
      const colon = message.indexOf(":");
      if (colon >= 0) emit(message.slice(colon + 1));
    } else if (message.startsWith("MultipartFile=")) {
      state.parts = [];
    } else if (message.startsWith("FilePart=") && state.parts) {
      state.parts.push(message.slice("FilePart=".length));
    } else if (message === "FileEnd" && state.parts) {
      emit(state.parts.join(""));
      state.parts = null;
    }
  }
}

function pngSize(buf) {
  if (!buf || buf.length < 24 || !buf.subarray(0, 8).equals(PNG_SIGNATURE)) return null;
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}

// Terminal output carries every preview as base64. Strip it (and other escape
// codes) so an error message is the CLI's actual text, not megabytes of image data.
function readableCliOutput(text, max = 4000) {
  const cleaned = String(text ?? "")
    .replace(/\u001b\]1337;[^\u0007\u001b]*(?:\u0007|\u001b\\)?/g, "")
    .replace(/[A-Za-z0-9+/=]{200,}/g, "")
    .replace(/\u001b\[[0-9;?]*[A-Za-z]/g, "")
    .replace(/\r/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return cleaned.length > max ? `…${cleaned.slice(-max)}` : cleaned;
}

// Some draw-things-cli builds crash while drawing the terminal preview. After the
// first such crash, skip the preview path so every job doesn't render twice.
// KLEIN_LIVE_PREVIEW=0 turns it off from the start.
let livePreviewDisabled = process.env.KLEIN_LIVE_PREVIEW === "0";

function ptyFailure(message) {
  return Object.assign(new Error(message), { ptyFailed: true });
}

function generateWithLivePreview({ args, outputPath, previewPath, width, height, onPreview, onProgress, signal, logDetails }) {
  const previewArgs = [
    ...args,
    // Draw Things disables live terminal previews when an output file is requested.
    "--terminal-image",
    "--terminal-image-protocol",
    "iterm2",
    "--no-download-missing",
  ];
  const fallbackArgs = [...args, "--output", outputPath, "--disable-preview", "--no-download-missing"];
  if (signal?.aborted) return Promise.reject(cancelledError());

  console.log(`[draw-things-cli] spawn: draw-things-cli ${previewArgs.map((a) => (a.includes(" ") ? `"${a}"` : a)).join(" ")}`);
  if (logDetails) {
    console.log(`[draw-things-cli] parameters:`, JSON.stringify(logDetails, null, 2));
  }

  const runWithPty = () =>
    new Promise((resolve, reject) => {
      const child = trackChild(spawn("python3", ["-u", "-c", PTY_WRAPPER, DRAWTHINGS_CLI, ...previewArgs], {
        cwd: __dirname,
        env: {
          ...process.env,
          TERM: "xterm-256color",
          TERM_PROGRAM: "iTerm.app",
          COLUMNS: "80",
          LINES: "24",
          PYTHONUNBUFFERED: "1",
        },
      }));
      const iterm = { buf: "" };
      let stdout = "";
      let stderr = "";
      let frames = 0;
      let lastFrame;
      let lastReportedStep = -1;
      let writing = Promise.resolve();
      const pendingPreviewPath = `${previewPath}.tmp`;
      const onAbort = () => killChild(child);
      if (signal?.aborted) onAbort();
      else signal?.addEventListener("abort", onAbort, { once: true });
      const handleBytes = (chunk) => {
        const text = chunk.toString("utf8");
        stdout += text;
        const progress = parseSamplingProgress(text.replace(/\r/g, "\n"));
        if (progress) {
          if (progress.step !== lastReportedStep) {
            lastReportedStep = progress.step;
            const pct = Math.max(4, Math.round((progress.step / progress.total) * 100));
            console.log(`[draw-things-cli] sampling progress: step ${progress.step}/${progress.total} (${pct}%)`);
          }
          onProgress?.(progress);
        }
        consumeITermImages(iterm, chunk, (png) => {
          lastFrame = png;
          frames += 1;
          writing = writing.then(async () => {
            await fs.writeFile(pendingPreviewPath, png);
            await fs.rename(pendingPreviewPath, previewPath);
            onPreview?.();
          }).catch((error) => {
            console.warn(`[draw-things-cli] preview write failed: ${error.message}`);
          });
        });
      };
      child.stdout.on("data", handleBytes);
      child.stderr.on("data", (chunk) => {
        stderr += chunk.toString();
        handleBytes(chunk);
      });
      child.on("error", (error) => reject(ptyFailure(`PTY wrapper could not start: ${error.message}`)));
      child.on("close", async (code) => {
        signal?.removeEventListener("abort", onAbort);
        await writing;
        await fs.unlink(pendingPreviewPath).catch(() => {});
        if (signal?.aborted) {
          reject(cancelledError());
          return;
        }
        if (code === 0 && !lastFrame) {
          reject(ptyFailure("draw-things-cli finished without a terminal image."));
          return;
        }
        if (code === 0 && lastFrame) {
          const size = pngSize(lastFrame);
          if (width && height && (!size || size.width !== width || size.height !== height)) {
            reject(
              ptyFailure(
                `Terminal image is ${size ? `${size.width}x${size.height}` : "unreadable"}, expected ${width}x${height}.`,
              ),
            );
            return;
          }
          try {
            await fs.writeFile(outputPath, lastFrame);
            console.log(`[draw-things-cli] saved final terminal image to ${outputPath}`);
            resolve({ stdout, stderr, frames });
          } catch (error) {
            reject(error);
          }
          return;
        }
        console.error(`[draw-things-cli] exited with code ${code}`);
        const output = readableCliOutput(stderr || stdout);
        // No frames at all means the preview path broke (PTY wrapper traceback, or
        // the CLI crashing while drawing its first preview), not necessarily the model.
        if (!frames) {
          livePreviewDisabled = true;
          console.warn("[draw-things-cli] live preview crashed; using --output for the rest of this session");
          reject(ptyFailure(output || `draw-things-cli exited ${code}`));
          return;
        }
        reject(new Error(output || `draw-things-cli exited ${code}`));
      });
    });

  const runWithOutput = async () => {
    try {
      await runCommand(DRAWTHINGS_CLI, fallbackArgs, { signal });
    } catch (fallbackError) {
      if (fallbackError.cancelled) throw fallbackError;
      throw new Error(readableCliOutput(fallbackError.message) || "draw-things-cli failed.");
    }
    return { frames: 0, fallback: true };
  };
  if (livePreviewDisabled) return runWithOutput();

  return runWithPty().catch(async (error) => {
    if (error.cancelled || signal?.aborted) throw error.cancelled ? error : cancelledError();
    // Only rerun when the live-preview path itself failed. A real draw-things-cli
    // error would fail again and double the wait.
    if (!error.ptyFailed) throw error;
    console.warn(`[draw-things-cli] live preview unavailable (${readableCliOutput(error.message, 300)}); rerunning with --output`);
    return runWithOutput();
  });
}


async function imageSize(filePath) {
  const { stdout } = await runCommand("sips", ["-g", "pixelWidth", "-g", "pixelHeight", filePath]);
  const width = Number(/pixelWidth:\s+(\d+)/.exec(stdout)?.[1]);
  const height = Number(/pixelHeight:\s+(\d+)/.exec(stdout)?.[1]);
  if (!width || !height) throw new Error("Could not read image size.");
  return { width, height };
}

async function listImages() {
  const manifest = await readManifest();
  const byFile = new Map(manifest.map((entry) => [entry.filename, entry]));
  let names = [];
  try {
    names = (await fs.readdir(GENERATED_DIR)).filter(
      (name) =>
        !name.startsWith(".") && IMAGE_EXTS.has(path.extname(name).toLowerCase()),
    );
  } catch {
    names = [];
  }

  const images = await Promise.all(
    names.map(async (filename) => {
      const filePath = path.join(GENERATED_DIR, filename);
      const stats = await fs.stat(filePath);
      const meta = byFile.get(filename) ?? {};
      let width = meta.width;
      let height = meta.height;
      if (!width || !height) {
        try {
          const size = await imageSize(filePath);
          width = size.width;
          height = size.height;
        } catch {
          width = SHORT_SIDE;
          height = SHORT_SIDE;
        }
      }
      return imageResponse({
        ...meta,
        filename,
        createdAt: meta.createdAt ?? stats.mtime.toISOString(),
        width,
        height,
      });
    }),
  );

  images.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
  return images;
}

function resolveExistingFile(filename) {
  const base = path.basename(String(filename ?? ""));
  if (!base || base !== filename) return null;
  if (base.includes("\0") || base === "." || base === "..") return null;
  if (!IMAGE_EXTS.has(path.extname(base).toLowerCase())) return null;
  return path.join(GENERATED_DIR, base);
}

function openSse(res) {
  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache, no-transform");
  res.setHeader("Connection", "keep-alive");
  res.setHeader("X-Accel-Buffering", "no");
  res.flushHeaders?.();
  const abort = new AbortController();
  res.on("close", () => {
    if (!res.writableEnded) abort.abort();
  });
  const send = (event) => {
    if (res.writableEnded) return;
    res.write(`data: ${JSON.stringify(event)}\n\n`);
  };
  return { send, abort };
}

async function runKleinGenerate(job) {
  const {
    subject,
    style,
    steps,
    sampler,
    aspect,
    width,
    height,
    cropWidth,
    cropHeight,
    seed,
    filename,
    outputPath,
    previewName,
    previewPath,
    promptPath,
    initPath,
    initResizedPath,
    strength,
    source,
    abort,
    send,
  } = job;
  const expanded = expandPromptParts(subject, style);
  let enlargeStyle = "";
  let enlargeSubject = "";
  if (initPath) {
    const description = job.enlargeDescription ?? await resolveEnlargeDescription(job);
    enlargeSubject = description.subject;
    enlargeStyle = description.style;
  } else {
    enlargeSubject = expanded.subject ? expanded.subject.trim() : "";
    enlargeStyle = expanded.style ? expanded.style.trim() : "";
  }
  let prompt;
  if (initPath) {
    if (job.enlargePrompt) {
      prompt = job.enlargePrompt;
    } else {
      prompt = await generateEnlargePrompt({ subject: enlargeSubject, style: enlargeStyle });
    }
  } else {
    prompt = combinePrompt(expanded.subject, expanded.style);
  }
  if (!prompt) throw Object.assign(new Error("Add a subject or style first."), { permanent: true });
  if (initPath) {
    console.log(`[klein enlarge] style brief → ${enlargeStyle || "(none)"}`);
    console.log(`[klein enlarge] prompt → ${prompt}`);
  } else if (expanded.subject !== (subject ?? "") || expanded.style !== (style ?? "")) {
    console.log(`[klein generate] tokens → ${prompt}`);
  }
  if (!(await refreshKleinAvailability())) {
    throw Object.assign(new Error(`${MODEL} is not downloaded.`), { permanent: true });
  }
  send({ type: "status", message: initPath ? "Enlarging with Draw Things" : "Generating with Draw Things" });
  await releaseLocalModelsForGenerate();
  busy = true;
  setKleinState({ loaded: true, action: "load", percent: 4, message: "Draw Things" });
  await fs.writeFile(promptPath, prompt);
  let previewRevision = 0;
  const sendPreview = () => send({ type: "preview", url: `/preview/${previewName}?frame=${++previewRevision}` });
  if (initPath) {
    await lanczosResize(initPath, initResizedPath, width, height);
    await fs.copyFile(initResizedPath, previewPath);
    sendPreview();
    send({ type: "progress", step: 0, total: steps });
  }
  try {
    await generateWithLivePreview({
      args: [
        "generate",
        "--model",
        MODEL,
        "--prompt-file",
        promptPath,
        "--width",
        String(width),
        "--height",
        String(height),
        ...(await localFlag()),
        ...(initPath ? ["--image", initResizedPath, "--strength", String(strength)] : []),
        "--steps",
        String(initPath ? ENLARGE_STEPS : steps),
        "--seed",
        String(seed),
        "--config-json",
        JSON.stringify({ sampler: sampler.id }),
      ],
      outputPath,
      previewPath,
      width,
      height,
      logDetails: {
        mode: initPath ? "enlarge" : "generate",
        model: MODEL,
        width,
        height,
        prompt,
        style: initPath ? enlargeStyle : expanded.style,
        subject: initPath ? enlargeSubject : expanded.subject,
        strength: initPath ? strength : null,
        imageInput: initPath ? initResizedPath : null,
        steps: initPath ? ENLARGE_STEPS : steps,
        sampler: sampler.id,
        seed,
        output: outputPath,
      },
      onPreview: sendPreview,
      onProgress: ({ step, total }) => {
        const percent = Math.max(4, Math.round((step / total) * 100));
        setKleinState({ loaded: true, action: "load", percent, message: "Draw Things" });
        send({ type: "progress", step, total });
        send({
          type: "model",
          model: "klein",
          action: "load",
          percent,
          message: "Draw Things",
          kleinLoaded: true,
        });
      },
      signal: abort.signal,
    });
    if (abort.signal.aborted || job.cancelled) throw cancelledError();
    if (cropWidth && cropHeight) await cropToSize(outputPath, cropWidth, cropHeight);
    const actualSize = await imageSize(outputPath).catch(() => ({
      width: cropWidth || width,
      height: cropHeight || height,
    }));
    const entry = {
      filename,
      subject: initPath ? enlargeSubject : (expanded.subject || ""),
      style: initPath ? enlargeStyle : (expanded.style || ""),
      seed,
      steps: initPath ? ENLARGE_STEPS : steps,
      sampler: sampler.id,
      aspect,
      createdAt: new Date().toISOString(),
      width: actualSize.width || width,
      height: actualSize.height || height,
      scale: initPath ? 2 : 1,
      strength: strength ?? null,
      model: MODEL,
      source: initPath ? path.basename(initPath) : source ? path.basename(String(source)) : null,
    };
    await saveImageMetadata(entry);
    broadcastLibrary();
    setKleinState({ loaded: true, action: "idle", percent: 100, message: "Draw Things" });
    console.log(`[klein generate] wrote ${filename} ${width}x${height}`);
    // If this is a normal generate (non-enlarge) with no description, describe it in the background.
    if (!initPath && (!entry.subject || !entry.style)) {
      ensureImageDescription(filename, outputPath, entry.subject, entry.style).catch((err) => {
        console.warn(`[klein generate] background describe failed for ${filename}: ${err.message || err}`);
      });
    }
    send({
      type: "done",
      image: imageResponse(entry),
    });
    job.res.end();
  } finally {
    await fs.unlink(promptPath).catch(() => {});
    await fs.unlink(previewPath).catch(() => {});
    if (initResizedPath) await fs.unlink(initResizedPath).catch(() => {});
    await refreshKleinAvailability();
  }
}

const jobQueue = createJobQueue({
  log: (message) => console.log(message),
  async unloadText() {
    await releaseLocalModelsForGenerate();
  },
  async onIdle() {
    busy = jobQueue.isBusy();
    await releaseLocalModelsForGenerate();
    await refreshKleinAvailability().catch(() => {});
  },
  async rewriteJobs(jobs) {
    busy = true;
    await textLlm.load();
    for (const job of jobs) {
      if (job.cancelled) continue;
      try {
        if (job.rewrite) {
          job.send({ type: "status", message: `Rewriting with ${TEXT_MODEL_ID}` });
          const revised = await rewriteQueuedJob(job);
          if (job.cancelled) continue;
          job.subject = revised.subject;
          job.style = revised.style;
        }
        if (job.initPath) {
          job.send({ type: "status", message: `Customizing upscale prompt with ${TEXT_MODEL_ID}…` });
          const desc = await resolveEnlargeDescription(job);
          job.enlargeDescription = desc;
          job.enlargePrompt = await generateEnlargePrompt(desc);
          if (job.cancelled) continue;
        }
        job.stage = "generate";
        job.send({
          type: "status",
          message: job.initPath ? "Prompt ready. Waiting for Draw Things…" : "Prompt ready. Waiting for Klein…",
        });
      } catch (error) {
        job.stage = "done";
        job.send({
          type: "error",
          error: job.cancelled ? "Generation cancelled." : publicError(error),
        });
        job.res.end();
      }
    }
    await textLlm.unload();
  },
  async generateJob(job) {
    if (job.cancelled) throw cancelledError();
    busy = true;
    try {
      await runKleinGenerate(job);
    } catch (error) {
      await fs.unlink(job.outputPath).catch(() => {});
      throw error;
    }
  },
});

function actionIconPrompt(action) {
  const idea = String(action.prompt || action.label).trim();
  const manipulation = action.type === "change-style"
    ? `Change only the figure's visual style to: ${idea}`
    : action.type === "change-subject"
      ? `Change only the figure itself according to: ${idea}`
      : `Apply this edit to the figure: ${idea}`;
  return [
    manipulation,
    "Use the supplied person image as the edit target.",
    "Keep the same single person, pose, silhouette, scale, centered composition, gray background, lighting direction, and soft floor shadow unless the requested edit explicitly requires changing one of them.",
    "The result is a square 128-pixel toolbar thumbnail, so make the requested manipulation bold and immediately readable.",
    "No text, letters, labels, watermark, border, extra people, or unrelated objects.",
  ].join(" ");
}

const actionIconTasks = new Map();

async function generateActionIcon(action, { replace = false } = {}) {
  await ensureDirs();
  const id = safeBasename(action.id).replace(/\.[^.]+$/, "");
  if (!id) throw new Error("Action icon needs an id.");
  const outputPath = path.join(ACTION_ICONS_DIR, `${id}.png`);
  if (!replace) {
    try {
      await fs.access(outputPath);
      return `/action-icons/${encodeURIComponent(id)}.png`;
    } catch {
      // Generate the missing icon.
    }
  }
  if (actionIconTasks.has(id)) return actionIconTasks.get(id);
  const task = jobQueue.runGenerate(async () => {
    if (!(await refreshKleinAvailability())) throw new Error(`${MODEL} is not downloaded.`);
    await releaseLocalModelsForGenerate();
    const token = randomUUID();
    const promptPath = path.join(PREVIEW_DIR, `action-${token}.txt`);
    const temporary = path.join(ACTION_ICONS_DIR, `.${id}-${token}.png`);
    await fs.writeFile(promptPath, actionIconPrompt(action));
    setKleinState({ loaded: true, action: "load", percent: 4, message: "Action thumbnail" });
    try {
      await runCommand(DRAWTHINGS_CLI, [
        "generate",
        "--model",
        MODEL,
        "--prompt-file",
        promptPath,
        "--image",
        CUSTOM_ACTION_ICON_BASE,
        "--strength",
        String(CUSTOM_ACTION_ICON_STRENGTH),
        "--width",
        "128",
        "--height",
        "128",
        ...(await localFlag()),
        "--output",
        temporary,
        "--disable-preview",
        "--no-download-missing",
      ]);
      await fs.rename(temporary, outputPath);
      setKleinState({ loaded: true, action: "idle", percent: 100, message: "Draw Things" });
      return `/action-icons/${encodeURIComponent(id)}.png`;
    } finally {
      await fs.unlink(promptPath).catch(() => {});
      await fs.unlink(temporary).catch(() => {});
    }
  });
  actionIconTasks.set(id, task);
  try {
    return await task;
  } finally {
    actionIconTasks.delete(id);
  }
}

async function refreshStaleCustomActionIcons(actions) {
  const baseStat = await fs.stat(CUSTOM_ACTION_ICON_BASE);
  const stale = [];
  for (const action of actions) {
    try {
      const iconStat = await fs.stat(path.join(ACTION_ICONS_DIR, `${safeBasename(action.id)}.png`));
      if (iconStat.mtimeMs < baseStat.mtimeMs) stale.push(action);
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
      stale.push(action);
    }
  }
  if (!stale.length) return;
  const results = await Promise.allSettled(
    stale.map((action) => generateActionIcon(action, { replace: true })),
  );
  const failed = results.filter((result) => result.status === "rejected");
  if (failed.length) {
    console.warn(`[action-icons] ${failed.length} custom icon edit(s) could not be generated`);
  }
}

async function imageActions() {
  const custom = await readCustomActions();
  const builtins = BUILTIN_IMAGE_ACTIONS.map((action) => ({
    id: action.id,
    label: action.label,
    icon: `/my-icons/${encodeURIComponent(action.icon)}`,
    iconReady: true,
    custom: false,
  }));
  return { builtins, custom };
}

async function enqueueStudioJob(req, res, options = {}) {
  try {
    await enqueueStudioJobUnsafe(req, res, options);
  } catch (error) {
    console.error(`[klein] could not queue job: ${publicError(error)}`);
    if (!res.headersSent) {
      res.status(500).json({ error: publicError(error) });
    } else if (!res.writableEnded) {
      res.write(`data: ${JSON.stringify({ type: "error", error: publicError(error) })}\n\n`);
      res.end();
    }
  }
}

const ASPECT_PATTERN = /^\d{1,5}[:x]\d{1,5}$/;

async function enqueueStudioJobUnsafe(req, res, { rewrite = null, action = "generate" } = {}) {
  req.setTimeout(0);
  const rewriteAction = rewrite?.action ? String(rewrite.action) : "";
  if (rewriteAction && !REWRITE_ACTIONS[rewriteAction]) {
    res.status(400).json({ error: "Unknown rewrite action." });
    return;
  }
  const subject = String(req.body?.subject ?? rewrite?.subject ?? "").trim();
  const style = String(req.body?.style ?? rewrite?.style ?? "").trim();
  const mode = String(req.body?.mode ?? "");
  const initPath = mode === "enlarge" ? resolveExistingFile(req.body?.image) : null;
  let aspect = String(req.body?.aspect ?? "1:1");
  if (initPath && (!req.body?.aspect || req.body.aspect === "1:1")) {
    const manifest = await readManifest();
    const sourceMeta = manifest.find((item) => item.filename === path.basename(initPath));
    if (sourceMeta?.aspect) aspect = sourceMeta.aspect;
  }
  if (!ASPECT_PATTERN.test(aspect)) {
    res.status(400).json({ error: "Unknown aspect ratio." });
    return;
  }
  const enlargePrompt = initPath ? req.body?.enlargePrompt : undefined;
  if (enlargePrompt !== undefined && (typeof enlargePrompt !== "string" || !enlargePrompt.trim())) {
    res.status(400).json({ error: "Enter an enlargement prompt." });
    return;
  }
  const ratio = findRatio(aspect);
  if (mode === "enlarge" && !initPath) {
    res.status(400).json({ error: "Enlarge needs a source image." });
    return;
  }
  if (!initPath && !ratio) {
    res.status(400).json({ error: "Unknown aspect ratio." });
    return;
  }
  if (!rewriteAction && !combinePrompt(subject, style) && !initPath) {
    res.status(400).json({ error: "Add a subject or style first." });
    return;
  }
  const steps = Number(req.body?.steps ?? 4);
  if (steps !== 2 && steps !== 4) {
    res.status(400).json({ error: "Steps must be 2 or 4." });
    return;
  }
  const sampler = findSampler(req.body?.sampler) ?? findSampler(DEFAULT_SAMPLER);
  const strength = initPath
    ? Math.min(1, Math.max(0.05, Number(req.body?.strength ?? ENLARGE_STRENGTH) || ENLARGE_STRENGTH))
    : null;
  let width;
  let height;
  let cropWidth = null;
  let cropHeight = null;
  if (initPath) {
    const original = await imageSize(initPath);
    const sized = sizeForLongSide(original.width, original.height, ENLARGE_LONG_SIDE);
    width = sized.width;
    height = sized.height;
  } else {
    const sized = sizeForRatio(ratio);
    width = sized.generateWidth;
    height = sized.generateHeight;
    if (sized.width !== width || sized.height !== height) {
      cropWidth = sized.width;
      cropHeight = sized.height;
    }
  }
  const seed = Math.floor(Math.random() * 2 ** 31);
  const filename = `${timestamp()}-${aspect.replace(":", "x")}-${seed}.png`;
  const outputPath = path.join(GENERATED_DIR, filename);
  const previewName = `${seed}.png`;
  const previewPath = path.join(PREVIEW_DIR, previewName);
  const promptPath = path.join(PREVIEW_DIR, `${seed}.txt`);
  const initResizedPath = initPath ? path.join(PREVIEW_DIR, `${seed}-init.png`) : "";
  await ensureDirs();
  const { send, abort } = openSse(res);
  const job = {
    id: String(req.body?.id || randomUUID()),
    clientId: String(req.body?.id || ""),
    action: rewriteAction || (initPath ? "enlarge" : action),
    stage: rewriteAction || (initPath && !enlargePrompt) ? "rewrite" : "generate",
    enlargePrompt,
    rewrite: rewriteAction
      ? {
          action: rewriteAction,
          filename: String(rewrite.filename || req.body?.filename || ""),
          subject,
          style,
          change: String(rewrite.change || req.body?.change || "").trim(),
        }
      : null,
    subject,
    style,
    steps,
    sampler,
    aspect,
    width,
    height,
    cropWidth,
    cropHeight,
    seed,
    filename,
    outputPath,
    previewName,
    previewPath,
    promptPath,
    initPath,
    initResizedPath,
    strength,
    source: req.body?.source || rewrite?.filename || "",
    abort,
    send,
    res,
    cancelled: false,
  };
  abort.signal.addEventListener(
    "abort",
    () => {
      job.cancelled = true;
      jobQueue.cancel(job.id);
    },
    { once: true },
  );
  send({ type: "start", previewUrl: `/preview/${previewName}` });
  send({
    type: "status",
    message: job.stage === "rewrite" ? "Queued for prompt rewrite" : "Queued for Klein",
  });
  busy = true;
  jobQueue.enqueue(job);
}

app.get("/api/image-actions", async (_req, res) => {
  try {
    await ensureDirs();
    await refreshStaleCustomActionIcons(await readCustomActions());
    const actions = await imageActions();
    res.json(actions);
  } catch (error) {
    res.status(500).json({ error: publicError(error) });
  }
});

app.post("/api/image-actions", async (req, res) => {
  const label = String(req.body?.label ?? "").trim().slice(0, 32);
  const type = String(req.body?.type ?? "").trim();
  const prompt = String(req.body?.prompt ?? "").trim().slice(0, 1000);
  if (!label) {
    res.status(400).json({ error: "Give the custom action a name." });
    return;
  }
  if (!CUSTOM_ACTION_TYPES.has(type)) {
    res.status(400).json({ error: "Choose a valid custom action type." });
    return;
  }
  if (!prompt) {
    res.status(400).json({ error: "Add the prompt this action should apply." });
    return;
  }
  try {
    const current = await readCustomActions();
    if (current.length >= 24) {
      res.status(400).json({ error: "You can save up to 24 custom actions." });
      return;
    }
    const action = customActionResponse({
      id: `custom-${randomUUID()}`,
      label,
      type,
      prompt,
      createdAt: new Date().toISOString(),
    });
    await generateActionIcon(action);
    await writeCustomActions([...current, action]);
    res.status(201).json({ action });
  } catch (error) {
    res.status(500).json({ error: publicError(error) });
  }
});

app.get("/api/config", (_req, res) => {
  res.json({
    model: MODEL,
    describeModel: FAL_DESCRIBE_MODEL,
    textModel: TEXT_MODEL_ID,
    shortSide: SHORT_SIDE,
    minSlots: MIN_SLOTS,
    maxSlots: MAX_SLOTS,
    steps: [2, 4],
    samplers: SAMPLERS,
    defaultSampler: DEFAULT_SAMPLER,
    ratios: ratiosWithSizes(),
    mlx: false,
    drawThings: true,
    busy: jobQueue.isBusy(),
    queue: jobQueue.snapshot(),
  });
});

app.get("/api/health", async (_req, res) => {
  const present = await refreshKleinAvailability();
  if (!present) {
    res.status(503).json({
      ok: false,
      drawThings: false,
      mlx: false,
      model: MODEL,
      describeModel: FAL_DESCRIBE_MODEL,
      textModel: TEXT_MODEL_ID,
      error: `${MODEL} is not downloaded. Run draw-things-cli models ensure --model ${MODEL}`,
      models: publicModelState(),
    });
    return;
  }
  res.json({
    ok: true,
    drawThings: true,
    mlx: false,
    model: MODEL,
    describeModel: FAL_DESCRIBE_MODEL,
    textModel: TEXT_MODEL_ID,
    textLoaded: textLlm.loaded,
    kleinLoaded: modelState.klein.loaded,
    busy: jobQueue.isBusy(),
    queue: jobQueue.snapshot(),
    models: publicModelState(),
  });
});

app.get("/api/images", async (_req, res) => {
  try {
    await ensureDirs();
    res.json({ images: await listImages(), busy });
  } catch (error) {
    res.status(500).json({ error: publicError(error) });
  }
});

app.get("/api/canvas", async (_req, res) => {
  try {
    await ensureDirs();
    res.json(await readCanvas());
  } catch (error) {
    res.status(500).json({ error: publicError(error) });
  }
});

app.post("/api/debug-log", async (req, res) => {
  const entry = {
    t: new Date().toISOString(),
    source: String(req.body?.source ?? ""),
    message: String(req.body?.message ?? ""),
    data: req.body?.data ?? null,
  };
  if (entry.source === "canvas" && entry.message === "sync") {
    res.json({ ok: true });
    return;
  }
  const line = `${JSON.stringify(entry)}\n`;
  // await fs.appendFile(DEBUG_LOG_PATH, line).catch(() => {});
  console.log(`[klein ${entry.source}] ${entry.message}${entry.data != null ? ` ${JSON.stringify(entry.data)}` : ""}`);
  res.json({ ok: true });
});

app.put("/api/canvas", async (req, res) => {
  try {
    await ensureDirs();
    const next = await enqueueCanvas(async () => {
      const current = await readCanvas();
      const viewport = req.body?.viewport && typeof req.body.viewport === "object"
        ? req.body.viewport
        : current.viewport;
      const positions =
        req.body?.positions && typeof req.body.positions === "object"
          ? req.body.positions
          : current.positions;
      const updated = { viewport, positions };
      await writeCanvas(updated);
      return updated;
    });
    res.json(next);
  } catch (error) {
    res.status(500).json({ error: publicError(error) });
  }
});

app.delete("/api/images/:filename", async (req, res) => {
  const filePath = resolveExistingFile(req.params.filename);
  if (!filePath) {
    res.status(400).json({ error: "Unknown image." });
    return;
  }
  try {
    await fs.unlink(filePath);
  } catch (error) {
    if (error.code !== "ENOENT") {
      res.status(500).json({ error: publicError(error) });
      return;
    }
  }
  try {
    const filename = path.basename(filePath);
    await enqueueManifest(async () => {
      const manifest = (await readManifest()).filter((entry) => entry.filename !== filename);
      await writeManifest(manifest);
    });
    await enqueueCanvas(async () => {
      const canvas = await readCanvas();
      if (canvas.positions[filename]) {
        delete canvas.positions[filename];
        await writeCanvas(canvas);
      }
    });
    broadcastLibrary();
    res.json({ ok: true, filename });
  } catch (error) {
    res.status(500).json({ error: publicError(error) });
  }
});

app.get("/api/models", (_req, res) => {
  res.json(publicModelState());
});

app.get("/api/models/watch", (req, res) => {
  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache, no-transform");
  res.setHeader("Connection", "keep-alive");
  res.flushHeaders?.();
  res.write(`data: ${JSON.stringify({ type: "models", ...publicModelState() })}\n\n`);
  modelClients.add(res);
  req.on("close", () => {
    modelClients.delete(res);
  });
});

app.post("/api/models/unload", async (req, res) => {
  const which = String(req.body?.model ?? "all");
  if (!["klein", "all"].includes(which)) {
    res.status(400).json({ error: "Unload klein or all." });
    return;
  }
  if (jobQueue.isBusy()) {
    res.status(409).json({ error: "Cannot unload while generating." });
    return;
  }
  try {
    if (which === "all") await textLlm.unload();
    resetModelState();
    broadcastModels();
    await refreshKleinAvailability();
    res.json(publicModelState());
  } catch (error) {
    res.status(500).json({ error: publicError(error) });
  }
});

app.get("/api/watch", (req, res) => {
  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache, no-transform");
  res.setHeader("Connection", "keep-alive");
  res.flushHeaders?.();
  res.write(`data: ${JSON.stringify({ type: "hello" })}\n\n`);
  watchClients.add(res);
  req.on("close", () => {
    watchClients.delete(res);
  });
});

app.post("/api/import", async (req, res) => {
  const filename = safeBasename(req.body?.filename);
  const data = String(req.body?.data ?? "");
  if (!filename || !IMAGE_EXTS.has(path.extname(filename).toLowerCase())) {
    res.status(400).json({ error: "Import a png, jpg, or webp file." });
    return;
  }
  const comma = data.indexOf(",");
  const base64 = data.startsWith("data:") ? data.slice(comma + 1) : data;
  if (!base64) {
    res.status(400).json({ error: "Missing image data." });
    return;
  }
  try {
    await ensureDirs();
    const unique = `${timestamp()}-${filename}`;
    const filePath = path.join(GENERATED_DIR, unique);
    await fs.writeFile(filePath, Buffer.from(base64, "base64"));
    const size = await imageSize(filePath);
    const entry = { filename: unique, createdAt: new Date().toISOString(), ...size };
    await saveImageMetadata(entry);
    broadcastLibrary();
    res.json({ image: imageResponse(entry) });
    ensureImageDescription(unique, filePath).catch((err) => {
      console.warn(`[klein import] background describe failed for ${unique}: ${err.message || err}`);
    });
  } catch (error) {
    res.status(500).json({ error: publicError(error) });
  }
});

function falDataUrlFromParsed(parsed) {
  return `data:image/${parsed.ext === ".jpg" ? "jpeg" : parsed.ext.slice(1)};base64,${parsed.buf.toString("base64")}`;
}

function describeItemFromBody(item) {
  const dataUrl = String(item?.image ?? item?.dataUrl ?? "").trim();
  const parsed = dataUrl ? parseImageDataUrl(dataUrl) : null;
  const filePath = resolveExistingFile(item?.filename);
  const filename = filePath ? path.basename(filePath) : safeBasename(item?.filename);
  if (!parsed && !filePath && !filename) return null;
  return {
    filename,
    filePath,
    parsed,
  };
}

function describeItemsFromBody(body) {
  const raw = Array.isArray(body?.images) ? body.images.slice(0, COMBINE_MAX_IMAGES) : [body];
  return raw.map(describeItemFromBody).filter(Boolean);
}

app.post("/api/describe", async (req, res) => {
  const items = describeItemsFromBody(req.body);
  if (!items.length) {
    res.status(400).json({ error: "Drop an image onto the prompt to describe it." });
    return;
  }
  const part = req.body?.part === "style" ? "style" : "subject";
  const combine = items.length > 1;
  try {
    if (!combine) {
      const item = items[0];
      const stored = item.filename ? await rememberedPart(item.filename, part) : "";
      if (stored) {
        console.log(`[model] cache stored-${part} · describe-${part}`);
        res.json({ [part]: stored, model: FAL_DESCRIBE_MODEL, cached: true });
        return;
      }
      if (item.filePath) await fs.access(item.filePath);
      const described = await describeWithFal({
        ...(item.parsed ? { dataUrl: falDataUrlFromParsed(item.parsed) } : { filePath: item.filePath }),
        part,
      });
      if (item.filename) await rememberImageDescription(item.filename, described);
      res.json({ ...described, model: FAL_DESCRIBE_MODEL });
      return;
    }
    const stored = [];
    for (const item of items) {
      const prompt = await storedPromptFor(item.filename);
      if (!prompt) {
        stored.length = 0;
        break;
      }
      stored.push(prompt);
    }
    if (stored.length === items.length) {
      const fused = await combinePromptsLocal(stored);
      res.json({ ...fused, model: TEXT_MODEL_ID, combined: items.length, local: true });
      return;
    }
    if (items.some((item) => !item.parsed && !item.filePath)) {
      res.status(400).json({ error: "Drop an image onto the prompt to describe it." });
      return;
    }
    const described = await describeWithFal({
      images: items.map((item) =>
        item.parsed ? { dataUrl: falDataUrlFromParsed(item.parsed) } : { filePath: item.filePath },
      ),
      part,
    });
    res.json({ ...described, model: FAL_DESCRIBE_MODEL, combined: items.length });
  } catch (error) {
    console.error(`[model] describe failed: ${publicError(error)}`);
    res.status(500).json({ error: publicError(error) });
  }
});

app.post("/api/revise", async (req, res) => {
  const change = String(req.body?.change ?? "").trim();
  if (!change) {
    res.status(400).json({ error: "Add a change, like “make it red”." });
    return;
  }
  await enqueueStudioJob(req, res, {
    action: "revise",
    rewrite: {
      action: "revise",
      filename: req.body?.filename,
      subject: req.body?.subject,
      style: req.body?.style,
      change,
    },
  });
});

function promptRewriteRoute(action) {
  return async (req, res) => {
    await enqueueStudioJob(req, res, {
      action,
      rewrite: {
        action,
        filename: req.body?.filename,
        subject: req.body?.subject,
        style: req.body?.style,
      },
    });
  };
}

app.post("/api/shuffle", promptRewriteRoute("shuffle"));
app.post("/api/closeup", promptRewriteRoute("closeup"));
app.post("/api/twin", promptRewriteRoute("twin"));

app.post("/api/generate", async (req, res) => {
  const rewriteAction = String(req.body?.rewrite?.action ?? req.body?.rewriteAction ?? "").trim();
  await enqueueStudioJob(req, res, {
    action: rewriteAction || String(req.body?.mode ?? "generate"),
    rewrite: rewriteAction
      ? {
          action: rewriteAction,
          filename: req.body?.rewrite?.filename ?? req.body?.filename,
          subject: req.body?.subject,
          style: req.body?.style,
          change: req.body?.rewrite?.change ?? req.body?.change,
        }
      : null,
  });
});

function broadcastLibrary() {
  const payload = `data: ${JSON.stringify({ type: "library" })}\n\n`;
  for (const client of watchClients) {
    client.write(payload);
  }
}

function isWatchedImage(filename) {
  if (!filename || filename.startsWith(".") || ignoredWatchFiles.has(filename)) return false;
  return IMAGE_EXTS.has(path.extname(filename).toLowerCase());
}

async function waitUntilStable(filePath) {
  let previous = -1;
  for (let i = 0; i < 10; i += 1) {
    try {
      const stats = await fs.stat(filePath);
      if (stats.size > 0 && stats.size === previous) return true;
      previous = stats.size;
    } catch {
      return false;
    }
    await new Promise((resolve) => setTimeout(resolve, 80));
  }
  return previous > 0;
}

let watchTimer = null;
function queueLibraryRefresh(filename) {
  // manifest.json / canvas.json writes used to slip through here, so every pan
  // or drag made every tab refetch the whole library.
  if (filename && !isWatchedImage(filename)) return;
  clearTimeout(watchTimer);
  watchTimer = setTimeout(async () => {
    if (isWatchedImage(filename)) {
      await waitUntilStable(path.join(GENERATED_DIR, filename));
    }
    broadcastLibrary();
  }, 150);
}

async function migrateImageManifest() {
  await enqueueManifest(async () => {
    const manifest = new Map((await readManifest()).map((entry) => [entry.filename, entry]));
    for (const image of await listImages()) manifest.set(image.filename, image);
    const entries = [...manifest.values()].map((entry) => ({
      ...entry,
      ...inheritedDescription(entry.filename, manifest),
    }));
    await writeManifest(entries);
  });
}

await ensureDirs();
await migrateImageManifest();
const generatedWatch = watch(GENERATED_DIR, (eventType, filename) => {
  queueLibraryRefresh(filename);
});

const canvasBuild = await esbuild.context({
  absWorkingDir: __dirname,
  entryPoints: ["src/canvas/main.jsx"],
  outfile: "public/canvas.js",
  bundle: true,
  format: "esm",
  jsx: "automatic",
  sourcemap: true,
  logLevel: "silent",
});
await canvasBuild.rebuild();
await canvasBuild.watch();

const server = app.listen(PORT, HOST, () => {
  console.log(`Klein local studio: http://${HOST}:${PORT}`);
  console.log(`Draw Things generate: ${MODEL} via ${DRAWTHINGS_CLI}`);
  console.log(`Local text actions: ${TEXT_MODEL_ID}`);
  console.log(`fal describe: ${FAL_DESCRIBE_MODEL}`);
  console.log(`Watching ${GENERATED_DIR}`);
  refreshKleinAvailability().catch(() => {});
});

function endSseClients(clients) {
  for (const res of clients) {
    try {
      res.end();
    } catch {
      // Already closed.
    }
  }
  clients.clear();
}

let shuttingDown = false;
function shutdown(signal = "signal") {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`[klein] shutting down (${signal})`);
  jobQueue.cancelAll();
  killAllChildren();
  endSseClients(watchClients);
  endSseClients(modelClients);
  clearTimeout(watchTimer);
  try {
    generatedWatch.close();
  } catch {
    // Watcher may already be closed.
  }
  textLlm.unload().catch(() => {});
  canvasBuild.dispose().catch(() => {});
  try {
    server.closeAllConnections();
  } catch {
    // Older Node without closeAllConnections.
  }
  server.close(() => {});
  setTimeout(() => process.exit(0), 300).unref();
}

process.on("unhandledRejection", (reason) => {
  // Log instead of letting Node exit the whole studio on one bad request.
  console.error(`[klein] unhandled rejection: ${publicError(reason)}`);
  if (reason?.stack) console.error(reason.stack);
});
process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));
