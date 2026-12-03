const subjectEl = document.querySelector("#prompt-subject");
const styleEl = document.querySelector("#prompt-style");
const promptEls = [subjectEl, styleEl];
const PROMPT_TOKENS = [
  { id: "random_color", label: "random_color" },
  { id: "random", label: "random" },
];
const TOKEN_BY_ID = Object.fromEntries(PROMPT_TOKENS.map((token) => [token.id, token]));
const TOKEN_FIND_RE = /\{random_color\}|\{random\}|\brandom_color\b|\brandom\b/gi;
const TOKEN_BRACE_RE = /\{random_color\}|\{random\}/gi;

function tokenIdFromLexeme(lexeme) {
  const inner = String(lexeme).startsWith("{") ? String(lexeme).slice(1, -1) : String(lexeme);
  const id = inner.toLowerCase();
  return TOKEN_BY_ID[id] ? id : "";
}

function createPromptChip(id) {
  const token = TOKEN_BY_ID[id] ?? TOKEN_BY_ID.random;
  const chip = document.createElement("span");
  chip.className = "prompt-chip";
  chip.dataset.token = token.id;
  chip.contentEditable = "false";
  chip.spellcheck = false;
  chip.setAttribute("aria-label", token.label);
  chip.textContent = token.label;
  return chip;
}

function serializePrompt(el) {
  const chunks = [];
  const walk = (node) => {
    if (node.nodeType === Node.TEXT_NODE) {
      chunks.push((node.nodeValue ?? "").replace(/\u00a0/g, " "));
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    if (node.dataset?.token && TOKEN_BY_ID[node.dataset.token]) {
      chunks.push(`{${node.dataset.token}}`);
      return;
    }
    if (node.tagName === "BR") {
      chunks.push("\n");
      return;
    }
    const block = /^(DIV|P|LI)$/.test(node.tagName);
    if (block && chunks.length && !chunks[chunks.length - 1].endsWith("\n")) chunks.push("\n");
    for (const child of node.childNodes) walk(child);
  };
  for (const child of el.childNodes) walk(child);
  return chunks.join("").replace(/\n+$/g, "").trim();
}

function appendPromptLine(parent, line) {
  const text = String(line);
  const re = new RegExp(TOKEN_BRACE_RE.source, "gi");
  let last = 0;
  let match;
  while ((match = re.exec(text))) {
    if (match.index > last) parent.append(document.createTextNode(text.slice(last, match.index)));
    const token = tokenIdFromLexeme(match[0]);
    parent.append(token ? createPromptChip(token) : document.createTextNode(match[0]));
    last = match.index + match[0].length;
  }
  if (last < text.length) parent.append(document.createTextNode(text.slice(last)));
}

function placeCaretInText(node, offset) {
  const range = document.createRange();
  const max = node.nodeValue?.length ?? 0;
  range.setStart(node, Math.max(0, Math.min(offset, max)));
  range.collapse(true);
  const sel = window.getSelection();
  sel.removeAllRanges();
  sel.addRange(range);
}

function placeCaretAfter(node) {
  const range = document.createRange();
  range.setStartAfter(node);
  range.collapse(true);
  const sel = window.getSelection();
  sel.removeAllRanges();
  sel.addRange(range);
}

function followingChar(node) {
  let sib = node.nextSibling;
  while (sib) {
    if (sib.nodeType === Node.TEXT_NODE) {
      if (!sib.nodeValue) {
        sib = sib.nextSibling;
        continue;
      }
      return sib.nodeValue[0] ?? "";
    }
    if (sib.nodeType === Node.ELEMENT_NODE) return " ";
    sib = sib.nextSibling;
  }
  return "";
}

function tokenMatchesInText(text, { includeTrailing = false, followedBy = "" } = {}) {
  const matches = [];
  const re = new RegExp(TOKEN_FIND_RE.source, "gi");
  let match;
  while ((match = re.exec(text))) {
    const start = match.index;
    const end = start + match[0].length;
    const id = tokenIdFromLexeme(match[0]);
    if (!id) continue;
    if (match[0].startsWith("{")) {
      matches.push({ start, end, id });
      continue;
    }
    const next = text[end] ?? followedBy;
    const delimited = /[\s.,;:!?)\]"'/]/.test(next);
    if (delimited || includeTrailing) matches.push({ start, end, id });
  }
  return matches;
}

function replaceTokenMatches(node, matches, caretOffset) {
  const text = node.nodeValue ?? "";
  const parent = node.parentNode;
  if (!parent || !matches.length) return;
  const caretHere = caretOffset >= 0;
  let caretNode = null;
  let caretAt = 0;
  let caretAfterNode = null;
  const frag = document.createDocumentFragment();
  let cursor = 0;
  const pushText = (value, force = false) => {
    if (!value && !force) return null;
    const next = document.createTextNode(value);
    frag.append(next);
    return next;
  };
  for (const match of matches) {
    const before = pushText(text.slice(cursor, match.start));
    if (caretHere && caretOffset <= match.start && !caretNode && !caretAfterNode) {
      caretNode = before;
      caretAt = caretOffset - cursor;
    }
    const chip = createPromptChip(match.id);
    frag.append(chip);
    if (caretHere && caretOffset > match.start && caretOffset <= match.end) {
      caretAfterNode = chip;
    }
    cursor = match.end;
  }
  const rest = text.slice(cursor);
  const after = rest
    ? pushText(rest)
    : caretHere && !caretNode && !caretAfterNode
      ? pushText("", true)
      : null;
  if (caretHere && !caretNode && !caretAfterNode) {
    caretNode = after;
    caretAt = Math.max(0, caretOffset - cursor);
  }
  parent.replaceChild(frag, node);
  if (!caretHere) return;
  if (caretAfterNode) placeCaretAfter(caretAfterNode);
  else if (caretNode) placeCaretInText(caretNode, caretAt);
  else if (after) placeCaretInText(after, 0);
}

let promotingTokens = false;

function promotePromptTokens(el, { includeTrailing = false } = {}) {
  if (!el || promotingTokens) return false;
  const sel = window.getSelection();
  const hasCaret = Boolean(sel?.rangeCount && el.contains(sel.anchorNode));
  const caretNode = hasCaret ? sel.anchorNode : null;
  const caretOffset = hasCaret ? sel.anchorOffset : -1;
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      if (!node.nodeValue) return NodeFilter.FILTER_REJECT;
      if (node.parentElement?.closest("[data-token]")) return NodeFilter.FILTER_REJECT;
      return NodeFilter.FILTER_ACCEPT;
    },
  });
  const nodes = [];
  while (walker.nextNode()) nodes.push(walker.currentNode);
  let changed = false;
  promotingTokens = true;
  try {
    for (const node of nodes) {
      if (!node.parentNode) continue;
      const offset = node === caretNode ? caretOffset : -1;
      const matches = tokenMatchesInText(node.nodeValue ?? "", {
        includeTrailing,
        followedBy: followingChar(node),
      });
      if (!matches.length) continue;
      changed = true;
      replaceTokenMatches(node, matches, offset);
    }
  } finally {
    promotingTokens = false;
  }
  return changed;
}

function fieldText(el) {
  return serializePrompt(el);
}

function setField(el, text) {
  const value = String(text ?? "");
  el.replaceChildren();
  if (!value.trim()) return;
  const lines = value.split("\n");
  lines.forEach((line, index) => {
    if (index > 0) el.append(document.createElement("br"));
    appendPromptLine(el, line);
  });
}

function subjectText() {
  return fieldText(subjectEl);
}

function styleText() {
  return fieldText(styleEl);
}

function combinePrompt(subject = subjectText(), style = styleText()) {
  return [subject, style].map((part) => String(part ?? "").trim()).filter(Boolean).join("\n\n");
}

function setPrompts({ subject = "", style = "" } = {}) {
  setField(subjectEl, subject);
  setField(styleEl, style);
}

function descriptionOf(image) {
  const subject = String(image?.subject ?? "").trim();
  const style = String(image?.style ?? "").trim();
  return { subject, style, ready: Boolean(subject && style) };
}
const subjectBox = document.querySelector("#describe-subject");
const styleBox = document.querySelector("#describe-style");
const describeBoxes = { subject: subjectBox, style: styleBox };
const samplerBtn = document.querySelector("#sampler-btn");
const samplerLabel = document.querySelector("#sampler-label");
const samplerMenuEl = document.querySelector("#sampler-menu");
const generateBtn = document.querySelector("#generate-btn");
const statusEl = document.querySelector("#status");
const errorEl = document.querySelector("#error");
const statusPill = document.querySelector("#status-pill");
const appStatusLed = document.querySelector("#app-status-led");
const appStatusLabel = document.querySelector("#app-status-label");
const appStatusDetail = document.querySelector("#app-status-detail");
const appQueueCount = document.querySelector("#app-queue-count");
const appErrorCount = document.querySelector("#app-error-count");
const ratioSelect = document.querySelector("#image-ratio");
const stripPlayEl = document.querySelector("#strip-play");
const imageMenuEl = document.querySelector("#image-menu");
const imageActionDock = document.querySelector("#image-action-dock");
const imageActionList = document.querySelector("#image-action-list");
const customActionDialog = document.querySelector("#custom-action-dialog");
const customActionForm = document.querySelector("#custom-action-form");
const customActionName = document.querySelector("#custom-action-name");
const customActionType = document.querySelector("#custom-action-type");
const customActionPrompt = document.querySelector("#custom-action-prompt");
const customActionStatus = document.querySelector("#custom-action-status");
const promptEditEl = document.querySelector("#prompt-edit");
const promptEditForm = document.querySelector("#prompt-edit-form");
const promptEditInput = document.querySelector("#prompt-edit-input");
const ENLARGE_LONG_SIDE = 1024;
const ENLARGE_STRENGTH = 1;
const enlargeDialog = document.querySelector("#enlarge-dialog");
const enlargePromptInput = document.querySelector("#enlarge-prompt");
const DEFAULT_CUSTOM_ENLARGE_PROMPT =
  "Preserve the exact materials, composition, shapes, colors and lighting. Reconstruct natural fine surface details, subtle material texture, realistic micro-texture and organic imperfections.";

function paintIcons(root = document) {
  window.lucide?.createIcons({
    root,
    attrs: { "stroke-width": "2" },
  });
}

function lucideIcon(name) {
  const icon = document.createElement("i");
  icon.setAttribute("data-lucide", name);
  return icon;
}

paintIcons();

function kleinLog(source, message, data) {
  console.debug("klein", source, message, data ?? "");
  fetch("/api/debug-log", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ source, message, data: data ?? null, at: Date.now() }),
  }).catch(() => {});
}

let config = {
  ratios: [
    { id: "1:1", width: 128, height: 128 },
    { id: "16:9", width: 256, height: 128 },
    { id: "3:4", width: 128, height: 192 },
    { id: "9:16", width: 128, height: 256 },
  ],
  minSlots: 1,
  maxSlots: 1,
  mlx: false,
};
let images = [];
let selected = null;
let actionDockTarget = null;
const BUILTIN_IMAGE_ACTIONS = [
  { id: "enlarge", label: "Enlarge", icon: "/my-icons/enlarge.png", iconReady: true, fallbackIcon: "maximize-2", custom: false },
  { id: "closeup", label: "Close up", icon: "/my-icons/closeup.png", iconReady: true, fallbackIcon: "zoom-in", custom: false },
  { id: "prompt", label: "Prompt", icon: "/my-icons/edit.png", iconReady: true, fallbackIcon: "pencil", custom: false },
  { id: "twin", label: "Twin image", icon: "/my-icons/twin.png", iconReady: true, fallbackIcon: "images", custom: false },
  { id: "shuffle", label: "Shuffle", icon: "/my-icons/blender.png", iconReady: true, fallbackIcon: "shuffle", custom: false },
];
const ACTION_FALLBACK_BY_ID = Object.fromEntries(
  BUILTIN_IMAGE_ACTIONS.map((action) => [action.id, action.fallbackIcon]),
);
let imageActions = { builtins: BUILTIN_IMAGE_ACTIONS, custom: [] };
let actionIconPoll = 0;
let busy = false;
const describing = { subject: false, style: false };
const describeGen = { subject: 0, style: 0 };
const describeAbort = { subject: null, style: null };

function isDescribing(part) {
  return part ? Boolean(describing[part]) : describing.subject || describing.style;
}
const RANDOM_SAMPLER = "random";
let currentSampler = 16;
let slotId = 0;
let slots = [];
let models = {
  klein: {
    key: "klein",
    title: "FLUX.2 Klein 4B",
    id: "flux_2_klein_4b_q8p.ckpt",
    loaded: false,
    action: "idle",
    percent: 0,
    message: "",
  },
  memoryGb: 0,
};

const IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/jpg", "image/webp"]);

function showError(message) {
  errorEl.hidden = !message;
  errorEl.textContent = message || "";
  syncAppStatus();
}

function setPill(text, kind) {
  statusPill.dataset.label = text;
  statusPill.setAttribute("aria-label", text);
  statusPill.className = `live-dot ${kind ?? ""}`.trim();
  syncAppStatus();
}

function syncAppStatus() {
  const error = errorEl.textContent.trim();
  const kind = error ? "bad" : statusPill.classList.contains("busy") ? "busy" : statusPill.classList.contains("ok") ? "ok" : "checking";
  const label = error ? "ERROR" : kind === "busy" ? "WORKING" : kind === "ok" ? "READY" : "CHECKING";
  appStatusLed.className = `canvas-plate-led ${kind}`;
  appStatusLabel.textContent = label;
  appStatusDetail.textContent = error || statusEl.textContent.trim() || (kind === "ok" ? "Local services online" : "Starting local services…");
  appErrorCount.textContent = error ? "1" : "0";
  appErrorCount.parentElement.classList.toggle("has-error", Boolean(error));
}

new MutationObserver(syncAppStatus).observe(statusEl, { childList: true, characterData: true, subtree: true });

function syncAppQueue() {
  const count = generateQueue.filter((job) => !job.cancelled).length;
  appQueueCount.textContent = String(count);
  appQueueCount.parentElement.classList.toggle("is-active", count > 0);
}

function applyModels(payload) {
  if (!payload) return;
  if (payload.klein) Object.assign(models.klein, payload.klein);
  if (payload.memoryGb != null) models.memoryGb = payload.memoryGb;
  renderDescribe();
}

function modelStateLabel(model) {
  if (model.action === "load") return `loading ${model.percent}%`;
  if (model.action === "unload") return `unloading ${model.percent}%`;
  return model.loaded ? "loaded" : "unloaded";
}

function renderDescribe() {
  subjectBox.dataset.state = describing.subject ? "describing" : subjectText() ? "ready" : "idle";
  styleBox.dataset.state = describing.style ? "describing" : styleText() ? "ready" : "idle";
}

async function unloadModel(which) {
  showError("");
  try {
    const response = await fetch("/api/models/unload", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model: which }),
    });
    const payload = await response.json();
    if (!response.ok) throw new Error(payload.error || "Unload failed.");
    applyModels(payload);
  } catch (error) {
    showError(error.message);
  }
}

function watchModels() {
  const source = new EventSource("/api/models/watch");
  source.onmessage = (event) => {
    try {
      applyModels(JSON.parse(event.data));
    } catch {
      // Ignore a truncated status frame.
    }
  };
}

function selectedSteps() {
  return Number(document.querySelector('input[name="steps"]:checked')?.value || 4);
}

function setSteps(steps) {
  const value = steps === 2 || steps === 4 ? String(steps) : "";
  if (!value) return;
  const input = document.querySelector(`input[name="steps"][value="${value}"]`);
  if (input) input.checked = true;
}

function samplerList() {
  return config.samplers ?? [];
}

function samplerMenuItems() {
  return [
    { id: RANDOM_SAMPLER, name: "Random", hint: "A different sampler each generate" },
    ...samplerList(),
  ];
}

function samplerById(id) {
  if (id == null || id === "") return null;
  const value = Number(id);
  if (!Number.isInteger(value)) return null;
  return samplerList().find((sampler) => sampler.id === value) ?? null;
}

function selectedSampler() {
  if (currentSampler === RANDOM_SAMPLER) return RANDOM_SAMPLER;
  return samplerById(currentSampler)?.id ?? config.defaultSampler ?? 16;
}

function resolveSampler() {
  const list = samplerList();
  if (currentSampler === RANDOM_SAMPLER) {
    if (!list.length) return config.defaultSampler ?? 16;
    return list[Math.floor(Math.random() * list.length)].id;
  }
  return samplerById(currentSampler)?.id ?? config.defaultSampler ?? 16;
}

function setSampler(id) {
  if (id === RANDOM_SAMPLER) {
    currentSampler = RANDOM_SAMPLER;
    samplerLabel.textContent = "Random";
    samplerBtn.setAttribute("aria-label", "Sampler Random");
    return;
  }
  const sampler = samplerById(id) ?? samplerById(config.defaultSampler) ?? samplerList()[0];
  if (!sampler) return;
  currentSampler = sampler.id;
  samplerLabel.textContent = sampler.name;
  samplerBtn.setAttribute("aria-label", `Sampler ${sampler.name}`);
}

function aspectFromImage(image) {
  const known = config.ratios.find((ratio) => ratio.id === image?.aspect);
  if (known) return known.id;
  const width = Number(image?.width);
  const height = Number(image?.height);
  if (!width || !height) return null;
  const target = width / height;
  let best = null;
  let bestDiff = Infinity;
  for (const ratio of config.ratios) {
    const parts = String(ratio.id).split(":");
    const w = Number(parts[0]);
    const h = Number(parts[1]);
    if (!w || !h) continue;
    const diff = Math.abs(w / h - target);
    if (diff < bestDiff) {
      best = ratio.id;
      bestDiff = diff;
    }
  }
  return bestDiff < 0.08 ? best : null;
}

function applyImageSettings(image) {
  setPrompts(descriptionOf(image));
  if (image.steps === 2 || image.steps === 4) setSteps(image.steps);
  if (samplerById(image.sampler)) setSampler(image.sampler);
  const aspect = aspectFromImage(image);
  if (!aspect) return;
  for (const slot of slots) {
    if (isPending(slot)) slot.aspect = aspect;
  }
  renderSlots();
}

function ratioFor(id) {
  return config.ratios.find((ratio) => ratio.id === id) ?? config.ratios[0];
}

function isPending(slot) {
  return !slot?.image;
}

function lastAspect() {
  return slots[0]?.aspect || "1:1";
}

function addSlot(aspect = lastAspect()) {
  const ratio = ratioFor(aspect);
  if (slots[0]) {
    slots[0].aspect = ratio.id;
    slots[0].image = null;
    slots[0].status = "idle";
    slots[0].error = "";
    renderSlots();
    return slots[0];
  }
  slots.push({
    id: ++slotId,
    aspect: ratio.id,
    image: null,
    status: "idle",
    error: "",
  });
  renderSlots();
  return slots[0];
}

async function finishGeneratedSlot(slot, generated) {
  slot.image = null;
  slot.status = "idle";
  slot.error = "";
  renderSlots();
  try {
    await loadImages();
  } catch (error) {
    showError(error.message);
  }
  if (generated?.filename) {
    const image = images.find((item) => item.filename === generated.filename) ?? generated;
    selectImage(image, { restore: false });
  }
}

function setSlotAspect(slot, aspect) {
  if (!isPending(slot)) return;
  slot.aspect = ratioFor(aspect).id;
  slot.image = null;
  slot.status = "idle";
  slot.error = "";
  renderSlots();
}

function closeImageMenu() {
  imageMenuEl.hidden = true;
  imageMenuEl.replaceChildren();
  imageMenuEl.style.maxHeight = "";
  imageMenuEl.style.overflowY = "";
}

let promptEditTarget = null;
let promptEditRaf = 0;

function stopPromptEditFollow() {
  if (promptEditRaf) cancelAnimationFrame(promptEditRaf);
  promptEditRaf = 0;
}

function promptEditAnchorRect() {
  const id = promptEditTarget?.nodeId;
  if (!id) return null;
  const node = document.querySelector(`.react-flow__node[data-id="${CSS.escape(String(id))}"]`);
  return node?.getBoundingClientRect() ?? null;
}

function placePromptEdit() {
  if (promptEditEl.hidden) return;
  const rect = promptEditAnchorRect();
  if (!rect || rect.width < 2 || rect.height < 2) return;
  promptEditEl.style.maxHeight = "none";
  promptEditEl.style.overflowY = "";
  promptEditEl.style.left = "0px";
  promptEditEl.style.top = "0px";
  const box = promptEditEl.getBoundingClientRect();
  const margin = 8;
  const gap = 12;
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const boxW = box.width;
  const boxH = box.height;
  let left = rect.right + gap;
  if (left + boxW > vw - margin) left = rect.left - gap - boxW;
  left = Math.min(Math.max(left, margin), vw - margin - boxW);
  let top = rect.top + (rect.height - boxH) / 2;
  top = Math.min(Math.max(top, margin), vh - margin - boxH);
  promptEditEl.style.left = `${Math.round(left)}px`;
  promptEditEl.style.top = `${Math.round(top)}px`;
}

function followPromptEdit() {
  placePromptEdit();
  if (promptEditEl.hidden) {
    promptEditRaf = 0;
    return;
  }
  promptEditRaf = window.requestAnimationFrame(followPromptEdit);
}

function closePromptEdit() {
  stopPromptEditFollow();
  promptEditEl.hidden = true;
  promptEditEl.removeAttribute("data-busy");
  promptEditEl.style.maxHeight = "";
  promptEditEl.style.overflowY = "";
  promptEditInput.disabled = false;
  promptEditInput.value = "";
  promptEditTarget = null;
}

function openPromptEdit(detail) {
  const image = images.find((item) => item.filename === detail?.image?.filename) ?? detail?.image;
  if (!image?.url) return;
  closeSamplerMenu();
  closeImageMenu();
  promptEditTarget = { image, nodeId: detail.nodeId || image.filename };
  promptEditEl.hidden = false;
  promptEditEl.removeAttribute("data-busy");
  promptEditInput.disabled = false;
  promptEditInput.value = "";
  promptEditInput.placeholder = "make it red…";
  placePromptEdit();
  stopPromptEditFollow();
  promptEditRaf = window.requestAnimationFrame(followPromptEdit);
  paintIcons(promptEditEl);
  boardPeek?.latch();
  window.requestAnimationFrame(() => promptEditInput.focus());
}

function reviseJobFor(image, nodeId) {
  const known = images.find((item) => item.filename === image?.filename) ?? image;
  const aspect = aspectFromImage(known) || known.aspect || lastAspect();
  const ratio = ratioFor(aspect);
  return {
    known,
    job: {
      id: `job-${++jobSeq}-${Date.now()}`,
      slotId: `revise-${jobSeq}`,
      aspect: ratio.id,
      width: ratio.width,
      height: ratio.height,
      subject: "",
      style: "",
      steps: known.steps === 2 || known.steps === 4 ? known.steps : selectedSteps(),
      sampler: samplerById(known.sampler) ? known.sampler : resolveSampler(),
      source: known.filename,
      beside: nodeId || known.filename,
    },
  };
}

function showGeneratingSlot(job) {
  kleinLog("app", "revise-start", { id: job.id, image: job.source, aspect: job.aspect });
  window.dispatchEvent(
    new CustomEvent("klein:generate-start", {
      detail: {
        beside: job.beside,
        slots: [
          {
            id: job.id,
            aspect: job.aspect,
            width: job.width,
            height: job.height,
          },
        ],
      },
    }),
  );
}

function enqueuePreparedJob(job) {
  if (job.cancelled) return;
  trackJob(job);
  job.queued = true;
  queueTotal += 1;
  generateQueue.push(job);
  syncAppQueue();
  startQueuedJobs();
}

function abortGeneratingSlot(job, message) {
  if (job) job.cancelled = true;
  trackedJobs.delete(job?.id);
  window.dispatchEvent(
    new CustomEvent("klein:generate-error", {
      detail: { id: job.id, error: message || "" },
    }),
  );
  showError(message);
  statusEl.textContent = "";
}

async function rewriteCanvasPrompt(image, nodeId, { action, pending, change = "" }) {
  const { job, known } = reviseJobFor(image, nodeId);
  if (!known?.filename && !known?.url) return;
  job.subject = known.subject ?? "";
  job.style = known.style ?? "";
  job.rewrite = {
    action,
    filename: known.filename,
    subject: job.subject,
    style: job.style,
    change,
  };
  showError("");
  statusEl.textContent = pending;
  showGeneratingSlot(job);
  enqueuePreparedJob(job);
}

async function submitPromptEdit(event) {
  event.preventDefault();
  const change = promptEditInput.value.trim();
  if (!change) {
    promptEditInput.focus();
    return;
  }
  const target = promptEditTarget;
  const image = target?.image;
  if (!image?.filename && !image?.url) return;
  const known = images.find((item) => item.filename === image.filename) ?? image;
  const { job } = reviseJobFor(known, target.nodeId);
  job.subject = known.subject ?? "";
  job.style = known.style ?? "";
  job.rewrite = {
    action: "revise",
    filename: known.filename,
    subject: job.subject,
    style: job.style,
    change,
  };
  closePromptEdit();
  showError("");
  statusEl.textContent = "Revising prompt…";
  showGeneratingSlot(job);
  enqueuePreparedJob(job);
}

function sizeForLongSide(width, height, longSide = ENLARGE_LONG_SIDE) {
  const w = Math.max(1, Number(width) || 1);
  const h = Math.max(1, Number(height) || 1);
  const scale = longSide / Math.max(w, h);
  const snap = (value) => Math.max(64, Math.round(value / 64) * 64);
  return { width: snap(w * scale), height: snap(h * scale) };
}

async function blobToPng(blob) {
  if (blob.type === "image/png") return blob;
  const bitmap = await createImageBitmap(blob);
  const canvas = document.createElement("canvas");
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;
  canvas.getContext("2d").drawImage(bitmap, 0, 0);
  bitmap.close?.();
  return canvasToPngBlob(canvas);
}

function canvasToPngBlob(canvas) {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new Error("Could not encode image."));
    }, "image/png");
  });
}

async function copyCanvasImage(image) {
  const response = await fetch(image.url);
  if (!response.ok) throw new Error("Could not read image.");
  const png = await blobToPng(await response.blob());
  await navigator.clipboard.write([new ClipboardItem({ "image/png": png })]);
}

function downloadCanvasImage(image) {
  const link = document.createElement("a");
  link.href = image.url;
  link.download = image.filename || "image.png";
  document.body.append(link);
  link.click();
  link.remove();
}

function enlargeCanvasImage(image, nodeId, enlargePrompt) {
  const known = images.find((item) => item.filename === image.filename) ?? image;
  const sized = sizeForLongSide(known.width, known.height);
  const parts = descriptionOf(known);
  const activeStyle = String(parts.style || "").trim();
  const activeSubject = String(parts.subject || "").trim();
  const job = {
    id: `job-${++jobSeq}-${Date.now()}`,
    slotId: `enlarge-${jobSeq}`,
    aspect: known.aspect || `${sized.width}x${sized.height}`,
    width: sized.width,
    height: sized.height,
    scale: 2,
    subject: activeSubject,
    style: activeStyle,
    steps: selectedSteps(),
    sampler: resolveSampler(),
    source: known.filename,
    image: known.filename,
    strength: ENLARGE_STRENGTH,
    enlargePrompt,
    mode: "enlarge",
    beside: nodeId || known.filename,
  };
  trackJob(job);
  job.queued = true;
  queueTotal += 1;
  generateQueue.push(job);
  syncAppQueue();
  kleinLog("app", "enlarge-start", { id: job.id, image: job.image, beside: job.beside });
  window.dispatchEvent(
    new CustomEvent("klein:generate-start", {
      detail: {
        beside: job.beside,
        slots: [
          {
            id: job.id,
            aspect: job.aspect,
            width: job.width,
            height: job.height,
            scale: 2,
            url: known.url,
            mode: "enlarge",
          },
        ],
      },
    }),
  );
  pumpGenerateQueue();
}

function openEnlargeDialog(image, nodeId) {
  enlargePromptInput.value = DEFAULT_CUSTOM_ENLARGE_PROMPT;
  enlargePromptInput.setCustomValidity("");
  enlargeDialog.showModal();
  enlargeDialog.querySelector("form").onsubmit = (event) => {
    if (event.submitter?.value === "cancel") return;
    event.preventDefault();
    const prompt = enlargePromptInput.value;
    if (!prompt.trim()) {
      enlargePromptInput.setCustomValidity("Enter an enlargement prompt.");
      enlargePromptInput.reportValidity();
      return;
    }
    enlargeDialog.close();
    enlargeCanvasImage(image, nodeId, prompt);
  };
}

enlargePromptInput.addEventListener("input", () => enlargePromptInput.setCustomValidity(""));

function appendEnlargeMenu(button, { image, nodeId, x, y }) {
  const child = document.createElement("div");
  child.className = "image-menu-child";
  child.hidden = true;
  button.setAttribute("aria-expanded", "false");
  button.append(lucideIcon("chevron-down"));
  button.addEventListener("click", () => {
    child.hidden = !child.hidden;
    button.setAttribute("aria-expanded", String(!child.hidden));
    placeOnScreen(imageMenuEl, x, y);
  });
  for (const [label, select] of [
    ["Auto", () => enlargeCanvasImage(image, nodeId)],
    ["Customize…", () => openEnlargeDialog(image, nodeId)],
  ]) {
    const option = document.createElement("button");
    option.type = "button";
    option.textContent = label;
    option.addEventListener("click", () => {
      closeImageMenu();
      select();
    });
    child.append(option);
  }
  imageMenuEl.append(button, child);
}

function appendDescriptionStatus(image) {
  const known = images.find((item) => item.filename === image?.filename) ?? image;
  const parts = descriptionOf(known);
  const sep = document.createElement("div");
  sep.className = "image-menu-sep";
  imageMenuEl.append(sep);

  for (const [label, value] of [
    ["Description", parts.subject],
    ["Style", parts.style],
  ]) {
    const present = Boolean(value);
    const meta = document.createElement("div");
    meta.className = "image-menu-meta";
    meta.dataset.state = present ? "present" : "missing";
    meta.setAttribute("role", "note");
    meta.title = present ? value : `${label} is missing`;
    const state = document.createElement("span");
    state.className = "image-menu-meta-state";
    state.textContent = present ? "Yes" : "No";
    meta.append(
      lucideIcon(present ? "circle-check" : "circle-x"),
      document.createTextNode(label),
      state,
    );
    imageMenuEl.append(meta);
  }
}

function openImageMenu(detail) {
  const multi = detail?.mode === "multi" && Array.isArray(detail.nodeIds) && detail.nodeIds.length > 1;
  const image = detail?.image;
  if (!multi && !image?.url) return;
  closeSamplerMenu();
  closePromptEdit();
  imageMenuEl.replaceChildren();
  const actions = multi
    ? [
        { id: "grid", label: "Grid", icon: "layout-grid" },
        { id: "delete", label: "Delete", icon: "trash-2" },
      ]
    : [
        { id: "copy", label: "Copy", icon: "copy" },
        { id: "download", label: "Download", icon: "download" },
      ];
  for (const action of actions) {
    const button = document.createElement("button");
    button.type = "button";
    button.append(lucideIcon(action.icon), document.createTextNode(action.label));
    button.addEventListener("click", async (event) => {
      event.stopPropagation();
      closeImageMenu();
      try {
        if (action.id === "copy") await copyCanvasImage(image);
        else if (action.id === "download") downloadCanvasImage(image);
        else if (action.id === "grid") {
          window.dispatchEvent(
            new CustomEvent("klein:selection-grid", { detail: { nodeIds: detail.nodeIds } }),
          );
        } else if (action.id === "delete") {
          window.dispatchEvent(
            new CustomEvent("klein:selection-delete", { detail: { nodeIds: detail.nodeIds } }),
          );
        }
      } catch (error) {
        showError(error.message);
      }
    });
    imageMenuEl.append(button);
  }
  if (!multi) {
    appendDescriptionStatus(image);
    const sampler = samplerById(image.sampler);
    if (sampler) {
      const sep = document.createElement("div");
      sep.className = "image-menu-sep";
      const meta = document.createElement("div");
      meta.className = "image-menu-sampler";
      meta.setAttribute("role", "note");
      meta.title = `Sampler used: ${sampler.name}`;
      meta.append(lucideIcon("blend"), document.createTextNode(sampler.name));
      imageMenuEl.append(sep, meta);
    }
  }
  imageMenuEl.hidden = false;
  placeOnScreen(imageMenuEl, detail.x, detail.y);
  paintIcons(imageMenuEl);
  boardPeek?.latch();
}

function customActionChange(action) {
  if (action.type === "change-style") {
    return `Change only the style. Preserve the exact subject, identity, pose, composition, and scene. New style direction: ${action.prompt}`;
  }
  if (action.type === "change-subject") {
    return `Change only the subject. Preserve the exact medium, palette, lighting, mood, and overall style. New subject direction: ${action.prompt}`;
  }
  return action.prompt;
}

async function runImageAction(action) {
  const target = actionDockTarget;
  if (!target?.image) return;
  const detail = { image: target.image, nodeId: target.nodeId };
  if (action.custom) {
    await rewriteCanvasPrompt(target.image, target.nodeId, {
      action: "revise",
      change: customActionChange(action),
      pending: `Applying ${action.label}…`,
    });
    return;
  }
  if (action.id === "enlarge") enlargeCanvasImage(target.image, target.nodeId);
  else if (action.id === "closeup") {
    await rewriteCanvasPrompt(target.image, target.nodeId, {
      action: "closeup",
      pending: "Framing a close up…",
    });
  } else if (action.id === "prompt") openPromptEdit(detail);
  else if (action.id === "twin") {
    await rewriteCanvasPrompt(target.image, target.nodeId, {
      action: "twin",
      pending: "Writing a twin prompt…",
    });
  } else if (action.id === "shuffle") {
    await rewriteCanvasPrompt(target.image, target.nodeId, {
      action: "shuffle",
      pending: "Shuffling prompt…",
    });
  }
}

// Action icons are rendered on slightly different grays (and some on a gradient).
// Re-light each one so its background lands exactly on the tile's #AAA:
// fit a plane to the border pixels per channel, scale every pixel by
// 170 / background, then snap what's left of the background to #AAA.
const ICON_BG = 170;
const toneMatchedIcons = new Map();

function fitBackgroundPlane(data, width, height, channel) {
  const band = 4;
  let samples = [];
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      if (x >= band && y >= band && x < width - band && y < height - band) continue;
      samples.push([x / width, y / height, data[(y * width + x) * 4 + channel]]);
    }
  }
  let plane = [ICON_BG, 0, 0];
  for (let pass = 0; pass < 3; pass += 1) {
    // Least squares for v = a + b*x + c*y.
    let n = 0, sx = 0, sy = 0, sv = 0, sxx = 0, syy = 0, sxy = 0, sxv = 0, syv = 0;
    for (const [x, y, v] of samples) {
      n += 1; sx += x; sy += y; sv += v;
      sxx += x * x; syy += y * y; sxy += x * y; sxv += x * v; syv += y * v;
    }
    if (n < 16) break;
    const m = [
      [n, sx, sy, sv],
      [sx, sxx, sxy, sxv],
      [sy, sxy, syy, syv],
    ];
    for (let i = 0; i < 3; i += 1) {
      const pivot = m[i][i] || 1e-9;
      for (let j = i; j < 4; j += 1) m[i][j] /= pivot;
      for (let k = 0; k < 3; k += 1) {
        if (k === i) continue;
        const factor = m[k][i];
        for (let j = i; j < 4; j += 1) m[k][j] -= factor * m[i][j];
      }
    }
    plane = [m[0][3], m[1][3], m[2][3]];
    // Drop border pixels that belong to the subject (shadows, feet) and refit.
    const kept = samples.filter(([x, y, v]) => Math.abs(v - (plane[0] + plane[1] * x + plane[2] * y)) < 10);
    if (kept.length === samples.length || kept.length < 16) break;
    samples = kept;
  }
  return plane;
}

function toneMatchIcon(source) {
  const width = source.naturalWidth;
  const height = source.naturalHeight;
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  context.drawImage(source, 0, 0);
  const pixels = context.getImageData(0, 0, width, height);
  const { data } = pixels;
  const planes = [0, 1, 2].map((channel) => fitBackgroundPlane(data, width, height, channel));
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const i = (y * width + x) * 4;
      let distance = 0;
      for (let c = 0; c < 3; c += 1) {
        const [a, b, cy] = planes[c];
        const background = Math.max(8, a + (b * x) / width + (cy * y) / height);
        const value = Math.min(255, (data[i + c] * ICON_BG) / background);
        data[i + c] = value;
        distance = Math.max(distance, Math.abs(value - ICON_BG));
      }
      // Pull the remaining background noise onto exactly #AAA.
      if (distance < 9) {
        const t = distance < 3 ? 1 : (9 - distance) / 6;
        for (let c = 0; c < 3; c += 1) data[i + c] += (ICON_BG - data[i + c]) * t;
      }
    }
  }
  context.putImageData(pixels, 0, 0);
  return canvas.toDataURL("image/png");
}

function loadToneMatchedIcon(url, cacheKey) {
  if (!toneMatchedIcons.has(cacheKey)) {
    toneMatchedIcons.set(
      cacheKey,
      new Promise((resolve, reject) => {
        const source = new Image();
        source.onload = () => {
          try {
            resolve(toneMatchIcon(source));
          } catch (error) {
            reject(error);
          }
        };
        source.onerror = () => reject(new Error(`Could not load ${url}`));
        source.src = url;
      }).catch((error) => {
        toneMatchedIcons.delete(cacheKey);
        throw error;
      }),
    );
  }
  return toneMatchedIcons.get(cacheKey);
}

function actionDockButton(action) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "image-action";
  button.title = action.label;
  const art = document.createElement("span");
  art.className = "image-action-art";
  const image = document.createElement("img");
  image.alt = "";
  image.width = 128;
  image.height = 128;
  image.draggable = false;
  if (action.custom || action.iconReady) {
    const iconUrl = `${action.icon}?v=${action.createdAt || ""}`;
    loadToneMatchedIcon(iconUrl, iconUrl)
      .then((dataUrl) => {
        image.src = dataUrl;
      })
      .catch(() => {
        image.src = iconUrl;
      });
  }
  const fallback = lucideIcon(
    action.custom ? "wand-sparkles" : ACTION_FALLBACK_BY_ID[action.id] || "image",
  );
  fallback.className = "image-action-fallback";
  image.addEventListener("load", () => art.classList.add("has-image"));
  image.addEventListener("error", () => art.classList.remove("has-image"));
  art.append(image, fallback);
  const label = document.createElement("span");
  label.className = "image-action-label";
  label.textContent = action.label;
  button.append(art, label);
  button.addEventListener("click", async () => {
    button.disabled = true;
    try {
      await runImageAction(action);
    } catch (error) {
      showError(error.message);
    } finally {
      button.disabled = false;
    }
  });
  return button;
}

function renderImageActionDock() {
  imageActionDock.hidden = !actionDockTarget?.image;
  imageActionList.replaceChildren();
  if (imageActionDock.hidden) return;
  for (const action of [...imageActions.builtins, ...imageActions.custom]) {
    imageActionList.append(actionDockButton(action));
  }
  const add = document.createElement("button");
  add.type = "button";
  add.className = "image-action image-action-add";
  add.title = "Add custom action";
  const art = document.createElement("span");
  art.className = "image-action-art";
  art.append(lucideIcon("plus"));
  const label = document.createElement("span");
  label.className = "image-action-label";
  label.textContent = "Add action";
  add.append(art, label);
  add.addEventListener("click", () => {
    customActionForm.reset();
    customActionStatus.textContent = "";
    customActionDialog.showModal();
    requestAnimationFrame(() => customActionName.focus());
  });
  imageActionList.append(add);
  paintIcons(imageActionDock);
}

async function loadImageActions({ silent = false } = {}) {
  try {
    const response = await fetch("/api/image-actions");
    const payload = await response.json();
    if (!response.ok) throw new Error(payload.error || "Could not load image actions.");
    imageActions = {
      builtins: Array.isArray(payload.builtins)
        ? payload.builtins.map((action) => ({
            ...action,
            fallbackIcon: ACTION_FALLBACK_BY_ID[action.id],
          }))
        : BUILTIN_IMAGE_ACTIONS,
      custom: Array.isArray(payload.custom) ? payload.custom : [],
    };
    renderImageActionDock();
    clearTimeout(actionIconPoll);
    if (imageActions.builtins.some((action) => !action.iconReady)) {
      actionIconPoll = window.setTimeout(() => loadImageActions({ silent: true }), 4000);
    }
  } catch (error) {
    if (!silent) throw error;
    clearTimeout(actionIconPoll);
    actionIconPoll = window.setTimeout(() => loadImageActions({ silent: true }), 4000);
  }
}

customActionDialog.querySelector('[value="cancel"]').addEventListener("click", () => {
  customActionDialog.close();
});

customActionForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const submit = customActionForm.querySelector('[type="submit"]');
  submit.disabled = true;
  customActionStatus.textContent = "Generating 128 × 128 thumbnail with the local model…";
  try {
    const response = await fetch("/api/image-actions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        label: customActionName.value,
        type: customActionType.value,
        prompt: customActionPrompt.value,
      }),
    });
    const payload = await response.json();
    if (!response.ok) throw new Error(payload.error || "Could not save custom action.");
    imageActions.custom.push(payload.action);
    customActionDialog.close();
    renderImageActionDock();
  } catch (error) {
    customActionStatus.textContent = error.message;
  } finally {
    submit.disabled = false;
  }
});

function placeOnScreen(el, x, y, margin = 8) {
  el.style.maxHeight = "none";
  el.style.overflowY = "";
  el.style.left = "0px";
  el.style.top = "0px";
  const { width, height } = el.getBoundingClientRect();
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const maxW = Math.max(0, vw - margin * 2);
  const maxH = Math.max(0, vh - margin * 2);
  const boxW = Math.min(width, maxW);
  const boxH = Math.min(height, maxH);
  let left = x + boxW > vw - margin ? x - boxW : x;
  let top = y + boxH > vh - margin ? y - boxH : y;
  left = Math.min(Math.max(left, margin), vw - margin - boxW);
  top = Math.min(Math.max(top, margin), vh - margin - boxH);
  el.style.left = `${Math.round(left)}px`;
  el.style.top = `${Math.round(top)}px`;
  if (height > maxH) {
    el.style.maxHeight = `${Math.round(maxH)}px`;
    el.style.overflowY = "auto";
  }
}

function closeSamplerMenu() {
  samplerMenuEl.hidden = true;
  samplerMenuEl.replaceChildren();
  samplerMenuEl.style.maxHeight = "";
  samplerMenuEl.style.overflowY = "";
  samplerBtn.setAttribute("aria-expanded", "false");
}

function openSamplerMenu() {
  if (!samplerMenuEl.hidden) {
    closeSamplerMenu();
    return;
  }
  samplerMenuEl.replaceChildren();
  for (const sampler of samplerMenuItems()) {
    const option = document.createElement("button");
    option.type = "button";
    option.setAttribute("role", "option");
    option.setAttribute("aria-current", sampler.id === selectedSampler() ? "true" : "false");
    if (sampler.id === RANDOM_SAMPLER) option.classList.add("sampler-option-random");
    option.innerHTML = `<span class="sampler-option-name">${sampler.name}</span><span class="sampler-option-hint">${sampler.hint}</span>`;
    option.addEventListener("click", (event) => {
      event.stopPropagation();
      setSampler(sampler.id);
      closeSamplerMenu();
    });
    samplerMenuEl.append(option);
  }
  samplerMenuEl.hidden = false;
  samplerBtn.setAttribute("aria-expanded", "true");
  const rect = samplerBtn.getBoundingClientRect();
  placeOnScreen(samplerMenuEl, rect.right, rect.bottom + 4);
  boardPeek?.latch();
}

function selectImage(image, { restore = false } = {}) {
  selected = image;
  if (restore && !busy) applyImageSettings(image);
  updateActionButtons();
}

// Visual aspect picker: one thumbnail per ratio, drawn at its true proportion.
const RATIO_THUMB_MAX = 18;

function buildRatioPicker(ratios) {
  ratioSelect.replaceChildren();
  for (const ratio of ratios) {
    const [w, h] = ratio.id.split(":").map(Number);
    const scale = RATIO_THUMB_MAX / Math.max(w, h);
    const option = document.createElement("button");
    option.type = "button";
    option.className = "ratio-option";
    option.dataset.ratio = ratio.id;
    option.setAttribute("role", "radio");
    option.setAttribute("aria-checked", "false");
    option.setAttribute("aria-label", `${ratio.id} (${ratio.width}×${ratio.height})`);
    option.title = `${ratio.id} · ${ratio.width}×${ratio.height}`;
    const thumb = document.createElement("span");
    thumb.className = "ratio-thumb";
    const thumbHeight = Math.round(h * scale);
    thumb.style.width = `${Math.round(w * scale)}px`;
    thumb.style.height = `${thumbHeight}px`;
    // Center every shape in the same square so the labels line up.
    thumb.style.marginBlock = `${(RATIO_THUMB_MAX - thumbHeight) / 2}px`;
    const label = document.createElement("span");
    label.className = "ratio-name";
    label.textContent = ratio.id;
    option.append(thumb, label);
    option.addEventListener("click", () => {
      setSlotAspect(slots[0], ratio.id);
      option.focus();
    });
    ratioSelect.append(option);
  }
  ratioSelect.addEventListener("keydown", (event) => {
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key];
    if (!step) return;
    const options = [...ratioSelect.querySelectorAll(".ratio-option:not(:disabled)")];
    if (!options.length) return;
    event.preventDefault();
    const current = options.findIndex((el) => el.getAttribute("aria-checked") === "true");
    const next = options[(current + step + options.length) % options.length];
    next.click();
  });
}

function renderRatioPicker(slot) {
  const enabled = Boolean(slot) && isPending(slot);
  ratioSelect.classList.toggle("is-disabled", !enabled);
  for (const option of ratioSelect.querySelectorAll(".ratio-option")) {
    const checked = Boolean(slot) && option.dataset.ratio === slot.aspect;
    option.disabled = !enabled;
    option.setAttribute("aria-checked", String(checked));
    option.tabIndex = checked ? 0 : -1;
  }
}

function renderSlots() {
  generateBtn.disabled = false;
  const slot = slots[0];
  renderRatioPicker(slot);
}

let imagesFetchSeq = 0;
async function loadImages() {
  const seq = ++imagesFetchSeq;
  const response = await fetch("/api/images");
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || "Could not load images.");
  if (seq !== imagesFetchSeq) {
    kleinLog("app", "images-stale", { seq, latest: imagesFetchSeq, count: data.images?.length ?? 0 });
    return data;
  }
  const previous = selected?.filename;
  images = data.images;
  if (previous) {
    selected = images.find((image) => image.filename === previous) ?? null;
  } else if (images[0]) {
    selected = images[0];
  }
  kleinLog("app", "images", { seq, count: images.length, last: images.at(-1)?.filename || null });
  window.dispatchEvent(new CustomEvent("klein:images", { detail: { images } }));
  updateActionButtons();
  return data;
}

function watchLibrary() {
  const source = new EventSource("/api/watch");
  source.onmessage = () => {
    loadImages().catch((error) => showError(error.message));
  };
  source.onerror = () => {
    // EventSource reconnects on its own.
  };
}

async function checkHealth() {
  const response = await fetch("/api/health");
  const data = await response.json();
  if (!data.ok) {
    setPill("missing", "bad");
    showError(data.error || "Draw Things Klein is not available.");
    return data;
  }
  if (data.models) applyModels(data.models);
  setPill(busy ? "working" : "ready", busy ? "busy" : "ok");
  return data;
}

function updateActionButtons() {
  generateBtn.disabled = false;
  renderDescribe();
}

function setBusy(isBusy, statusText = "") {
  busy = isBusy;
  statusEl.textContent = statusText;
  setPill(isBusy ? "working" : "ready", isBusy ? "busy" : "ok");
  updateActionButtons();
  renderSlots();
}

const DESCRIBE_MAX_EDGE = 256;
const DESCRIBE_JPEG_QUALITY = 0.4;
const DESCRIBE_MAX_BYTES = 20_000;

async function blobFromSource(source) {
  if (source instanceof Blob) return source;
  if (source?.file instanceof Blob) return source.file;
  const url = source?.url;
  if (!url) throw new Error("Drop an image onto the prompt to describe it.");
  const response = await fetch(url);
  if (!response.ok) throw new Error("Could not read dropped image.");
  return response.blob();
}

async function canvasToJpegBlob(canvas, quality) {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new Error("Could not compress image."));
    }, "image/jpeg", quality);
  });
}

async function shrinkForDescribe(blob) {
  const bitmap = await createImageBitmap(blob);
  const maxEdge = Math.max(bitmap.width, bitmap.height);
  let edge = Math.min(DESCRIBE_MAX_EDGE, maxEdge);
  let quality = DESCRIBE_JPEG_QUALITY;
  let out = blob;

  try {
    const draw = async (size, q) => {
      const scale = size / maxEdge;
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(bitmap.width * scale));
      canvas.height = Math.max(1, Math.round(bitmap.height * scale));
      const ctx = canvas.getContext("2d", { alpha: false });
      if (!ctx) throw new Error("Could not compress image.");
      ctx.fillStyle = "#fff";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      return canvasToJpegBlob(canvas, q);
    };

    out = await draw(edge, quality);
    while (out.size > DESCRIBE_MAX_BYTES && (quality > 0.28 || edge > 160)) {
      if (quality > 0.28) quality = Math.max(0.28, quality - 0.08);
      else edge = Math.max(160, Math.round(edge * 0.75));
      out = await draw(edge, quality);
    }
  } finally {
    bitmap.close?.();
  }
  return out;
}

function blobToDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

function rememberDescription(filename, patch) {
  if (!filename || !patch) return;
  const subject = String(patch.subject ?? "").trim();
  const style = String(patch.style ?? "").trim();
  if (!subject && !style) return;
  images = images.map((image) =>
    image.filename === filename
      ? {
          ...image,
          ...(subject ? { subject } : {}),
          ...(style ? { style } : {}),
        }
      : image,
  );
  if (selected?.filename === filename) {
    selected = {
      ...selected,
      ...(subject ? { subject } : {}),
      ...(style ? { style } : {}),
    };
  }
  window.dispatchEvent(new CustomEvent("klein:images", { detail: { images } }));
}

function storedPartFor(source, part) {
  if (!source?.filename) return "";
  const known = images.find((item) => item.filename === source.filename) ?? source;
  return String(part === "style" ? known.style ?? "" : known.subject ?? "").trim();
}

const COMBINE_MAX_IMAGES = 4;

function allHaveStoredPrompts(sources) {
  return (
    Array.isArray(sources) &&
    sources.length > 1 &&
    sources.every((item) => storedPartFor(item, "subject") && storedPartFor(item, "style"))
  );
}

async function describeWithFal(entries, part, signal) {
  const list = (Array.isArray(entries) ? entries : [entries]).filter(
    (item) => item?.image || item?.filename,
  );
  if (!list.length) throw new Error("Drop an image onto the prompt to describe it.");
  const task = part === "style" ? "style" : "subject";
  const combine = list.length > 1;
  const describeResponse = await fetch("/api/describe", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(
      combine
        ? {
            images: list.map((item) => ({
              ...(item.image ? { image: item.image } : {}),
              ...(item.filename ? { filename: item.filename } : {}),
            })),
            part: task,
          }
        : {
            image: list[0].image,
            part: task,
            ...(list[0].filename ? { filename: list[0].filename } : {}),
          },
    ),
    signal,
  });
  const described = await describeResponse.json();
  if (!describeResponse.ok) throw new Error(described.error || "Describe failed.");
  const text = String(described[task] ?? "").trim();
  if (!text) throw new Error("Describe failed.");
  if (!combine && list[0].filename) rememberDescription(list[0].filename, { [task]: text });
  return {
    text,
    local: Boolean(described.local),
    subject: String(described.subject ?? "").trim(),
    style: String(described.style ?? "").trim(),
  };
}

const mealObjectUrls = { subject: [], style: [] };

function releaseMealUrl(part) {
  if (!part) {
    releaseMealUrl("subject");
    releaseMealUrl("style");
    return;
  }
  for (const url of mealObjectUrls[part] || []) URL.revokeObjectURL(url);
  mealObjectUrls[part] = [];
}

function partOfBox(box) {
  return box?.dataset?.part === "style" ? "style" : "subject";
}

function describeStatus(text) {
  if (busy) return;
  statusEl.textContent = text;
}

function mealSizeFromNatural(width, height, box = subjectBox) {
  const maxW = Math.max(80, (box?.clientWidth || 320) - 20);
  const scale = Math.min(1, maxW / Math.max(1, width));
  return { width: width * scale, height: height * scale };
}

function boxMeals(box) {
  return box?.querySelector(".describe-meals");
}

function mealUrlsFrom(detail) {
  if (Array.isArray(detail?.urls) && detail.urls.length) return detail.urls.filter(Boolean).slice(0, COMBINE_MAX_IMAGES);
  return detail?.url ? [detail.url] : [];
}

function prepareEat(box, { width, height, force = false } = {}) {
  if (!box) return;
  const part = partOfBox(box);
  for (const [otherPart, other] of Object.entries(describeBoxes)) {
    if (other !== box && !describing[otherPart]) endEat(other, { keepMealUrl: true });
  }
  if (describing[part] && !force) return;
  const imgH = Math.max(80, Number(height) || 180);
  const imgW = Math.max(80, Number(width) || 180);
  box.classList.add("is-drop-target");
  box.classList.remove("is-eating", "is-swallowing", "is-waiting", "is-revealing");
  box.style.minHeight = `${Math.round(imgH + 50)}px`;
  box.style.setProperty("--eat-width", `${Math.round(imgW)}px`);
  box.style.setProperty("--eat-img-height", `${Math.round(imgH)}px`);
  const meals = boxMeals(box);
  if (meals) {
    meals.hidden = true;
    meals.replaceChildren();
    delete meals.dataset.count;
  }
}

function beginEat(box, { url, urls, width, height } = {}) {
  prepareEat(box, { width, height, force: true });
  if (!box) return;
  const meals = boxMeals(box);
  const list = mealUrlsFrom({ url, urls });
  if (meals) {
    meals.replaceChildren();
    meals.dataset.count = String(list.length);
    meals.hidden = !list.length;
    for (const src of list) {
      const img = document.createElement("img");
      img.className = "describe-meal";
      img.alt = "";
      img.src = src;
      meals.append(img);
    }
  }
  box.classList.add("is-eating");
}

function endEat(box, { keepMealUrl = false, force = false } = {}) {
  if (!box) {
    if (!describing.subject || force) endEat(subjectBox, { keepMealUrl, force });
    if (!describing.style || force) endEat(styleBox, { keepMealUrl, force });
    return;
  }
  const part = partOfBox(box);
  if (describing[part] && !force) return;
  box.classList.remove("is-drop-target", "is-eating", "is-swallowing", "is-waiting", "is-revealing");
  box.style.minHeight = "";
  box.style.removeProperty("--eat-width");
  box.style.removeProperty("--eat-img-height");
  const meals = boxMeals(box);
  if (meals) {
    meals.replaceChildren();
    meals.hidden = true;
    delete meals.dataset.count;
  }
  if (!keepMealUrl) releaseMealUrl(part);
}

function reduceDescribeMotion() {
  return Boolean(window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches);
}

function waitDescribe(ms) {
  if (reduceDescribeMotion()) return Promise.resolve();
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

function settleWaiting(box, gen) {
  const part = partOfBox(box);
  if (!box || (gen != null && describeGen[part] !== gen)) return false;
  box.classList.remove("is-eating", "is-swallowing", "is-drop-target", "is-revealing");
  box.classList.add("is-waiting");
  const meals = boxMeals(box);
  if (meals?.childElementCount) meals.hidden = false;
  return true;
}

async function fadeWaiting(box, gen, part) {
  if (!box) return;
  if (gen != null && describeGen[part] !== gen) return;
  if (box.classList.contains("is-waiting") && !reduceDescribeMotion()) {
    box.classList.add("is-revealing");
    await waitDescribe(520);
    if (gen != null && describeGen[part] !== gen) return;
  }
  endEat(box, { force: true });
}

async function presentFileMeals(files, box, gen) {
  const part = partOfBox(box);
  const list = (Array.isArray(files) ? files : [files]).filter((file) => file instanceof Blob).slice(0, COMBINE_MAX_IMAGES);
  if (!list.length) return;
  releaseMealUrl(part);
  const urls = list.map((file) => {
    const url = URL.createObjectURL(file);
    mealObjectUrls[part].push(url);
    return url;
  });
  const size = await new Promise((resolve) => {
    const img = new Image();
    img.onload = () => resolve(mealSizeFromNatural(img.naturalWidth, img.naturalHeight, box));
    img.onerror = () => resolve({ width: 180, height: 180 });
    img.src = urls[0];
  });
  if (gen != null && describeGen[part] !== gen) return;
  beginEat(box, { urls, ...size });
}

function applyDescribedPart(part, text) {
  if (part === "style") setField(styleEl, text);
  else setField(subjectEl, text);
  renderDescribe();
}

function asDescribeSources(source) {
  const list = Array.isArray(source) ? source : source ? [source] : [];
  return list.filter(Boolean).slice(0, COMBINE_MAX_IMAGES);
}

async function describeFromSource(source, { alreadyEating = false, part = "subject" } = {}) {
  const sources = asDescribeSources(source);
  if (!sources.length) return null;
  const task = part === "style" ? "style" : "subject";
  const combine = sources.length > 1;
  const box = describeBoxes[task];
  showError("");
  describeAbort[task]?.abort();
  const ac = new AbortController();
  describeAbort[task] = ac;
  const gen = ++describeGen[task];
  describing[task] = true;
  const status = box?.querySelector(".describe-status");
  if (status) status.textContent = combine ? "combining…" : "describing…";
  describeStatus(
    combine
      ? task === "style"
        ? "Combining styles…"
        : "Combining subjects…"
      : task === "style"
        ? "Describing style…"
        : "Describing subject…",
  );
  renderDescribe();
  boardPeek?.latch();
  let revealed = false;
  try {
    if (!alreadyEating) {
      const files = sources.map((item) => item.file).filter((file) => file instanceof Blob);
      if (files.length) await presentFileMeals(files, box, gen);
      else {
        const first = sources[0];
        beginEat(box, {
          urls: sources.map((item) => item.url).filter(Boolean),
          url: first.url,
          width: first.width,
          height: first.height,
        });
      }
    }
    if (describeGen[task] !== gen) return null;
    settleWaiting(box, gen);
    let text = combine ? "" : storedPartFor(sources[0], task);
    let fused = null;
    if (!text) {
      const localCombine = combine && allHaveStoredPrompts(sources);
      const entries = [];
      if (localCombine) {
        for (const item of sources) entries.push({ filename: item.filename });
      } else {
        for (const item of sources) {
          const blob = await blobFromSource(item);
          const small = await shrinkForDescribe(blob);
          if (describeGen[task] !== gen) return null;
          entries.push({ image: await blobToDataUrl(small), filename: item.filename });
        }
      }
      fused = await describeWithFal(entries, task, ac.signal);
      text = fused.text;
    } else {
      await waitDescribe(450);
    }
    if (describeGen[task] !== gen) return null;
    describing[task] = false;
    if (fused?.local) {
      if (fused.subject) applyDescribedPart("subject", fused.subject);
      if (fused.style) applyDescribedPart("style", fused.style);
    } else {
      applyDescribedPart(task, text);
    }
    describeStatus(combine ? "Combination ready." : "Description ready.");
    revealed = true;
    await fadeWaiting(box, gen, task);
    return text;
  } catch (error) {
    if (error?.name === "AbortError" || describeGen[task] !== gen) return null;
    showError(error.message);
    return null;
  } finally {
    if (describeGen[task] === gen) {
      describing[task] = false;
      if (describeAbort[task] === ac) describeAbort[task] = null;
      if (!revealed) await fadeWaiting(box, gen, task);
      renderDescribe();
    }
  }
}

function extensionForType(type) {
  if (type === "image/jpeg" || type === "image/jpg") return ".jpg";
  if (type === "image/webp") return ".webp";
  return ".png";
}

function namedImageFile(file, index) {
  const type = file.type || "image/png";
  if (!IMAGE_TYPES.has(type) && !/\.(png|jpe?g|webp)$/i.test(file.name || "")) {
    return null;
  }
  if (file.name && /\.(png|jpe?g|webp)$/i.test(file.name)) return file;
  return new File([file], `paste-${Date.now()}-${index}${extensionForType(type)}`, {
    type: type === "image/jpg" ? "image/jpeg" : type,
  });
}

function filesFromDataTransfer(dataTransfer) {
  if (!dataTransfer) return [];
  const collected = [];
  const seen = new Set();

  const take = (file) => {
    if (!file || seen.has(file)) return;
    const named = namedImageFile(file, collected.length);
    if (!named) return;
    seen.add(file);
    collected.push(named);
  };

  if (dataTransfer.files) {
    for (const file of dataTransfer.files) take(file);
  }
  if (dataTransfer.items) {
    for (const item of dataTransfer.items) {
      if (item.kind === "file") take(item.getAsFile());
    }
  }
  return collected;
}

function hasImageFiles(dataTransfer) {
  if (!dataTransfer) return false;
  if (dataTransfer.files) {
    for (const file of dataTransfer.files) {
      if (IMAGE_TYPES.has(file.type) || /\.(png|jpe?g|webp)$/i.test(file.name || "")) {
        return true;
      }
    }
  }
  if (dataTransfer.items) {
    for (const item of dataTransfer.items) {
      if (item.kind === "file" && (IMAGE_TYPES.has(item.type) || item.type.startsWith("image/"))) {
        return true;
      }
    }
    if ([...dataTransfer.types].includes("Files")) return true;
  }
  return false;
}

async function importFiles(fileList) {
  showError("");
  let last = null;
  for (const file of fileList) {
    const named = namedImageFile(file, 0);
    if (!named) continue;
    const data = await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(named);
    });
    const response = await fetch("/api/import", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ filename: named.name, data }),
    });
    const payload = await response.json();
    if (!response.ok) throw new Error(payload.error || "Import failed.");
    last = payload.image;
    selectImage(payload.image);
  }
  await loadImages();
  if (last) {
    const fresh = images.find((image) => image.filename === last.filename);
    if (fresh) selectImage(fresh);
  }
}

async function readSseEvents(response, onEvent) {
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const parts = buffer.split("\n\n");
    buffer = parts.pop() ?? "";
    for (const part of parts) {
      const line = part.split("\n").find((row) => row.startsWith("data: "));
      if (!line) continue;
      onEvent(JSON.parse(line.slice(6)));
    }
  }
}

let generateQueue = [];
let queueRunning = false;
let queueDone = 0;
let queueTotal = 0;
let jobSeq = 0;
const trackedJobs = new Map();
let activeGenerate = null;

function jobIdFrom(value) {
  return String(value ?? "").replace(/^gen:/, "");
}

function trackJob(job) {
  const existing = trackedJobs.get(job.id);
  if (existing) return existing.abort;
  const abort = new AbortController();
  trackedJobs.set(job.id, { job, abort });
  return abort;
}

function cancelGenerateJob(rawId) {
  const jobId = jobIdFrom(rawId);
  if (!jobId) return;
  const tracked = trackedJobs.get(jobId);
  const job = tracked?.job;
  const wasQueued = Boolean(job?.queued);
  if (job) job.cancelled = true;
  generateQueue = generateQueue.filter((item) => item.id !== jobId && item.slotId !== jobId);
  tracked?.abort.abort();
  trackedJobs.delete(jobId);
  if (activeGenerate && (activeGenerate.job.id === jobId || activeGenerate.job.slotId === jobId)) {
    activeGenerate.job.cancelled = true;
    activeGenerate.controller.abort();
  }
  if (wasQueued) queueTotal = Math.max(0, queueTotal - 1);
  syncAppQueue();
  kleinLog("app", "generate-cancel", { id: jobId });
}

function queueStatus(aspect, extra = "", verb = "Generating") {
  const current = Math.min(queueDone + 1, Math.max(queueTotal, 1));
  const more = generateQueue.length;
  const suffix = extra ? ` · ${extra}` : "";
  const waiting = more ? ` · ${more} queued` : "";
  return `${verb} ${current} / ${queueTotal} · ${aspect}${waiting}${suffix}`;
}

async function runGenerateJob(job) {
  if (job.cancelled) return "cancelled";
  let generated = null;
  const controller = trackedJobs.get(job.id)?.abort ?? new AbortController();
  activeGenerate = { job, controller };
  setBusy(true, queueStatus(job.aspect, "", job.mode === "enlarge" ? "Enlarging" : "Generating"));
  try {
    const response = await fetch("/api/generate", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        id: job.id,
        subject: job.subject,
        style: job.style,
        steps: job.steps,
        sampler: job.sampler,
        aspect: job.aspect,
        source: job.source,
        ...(job.rewrite
          ? {
              rewrite: job.rewrite,
              filename: job.rewrite.filename,
              change: job.rewrite.change,
            }
          : {}),
        ...(job.mode === "enlarge"
          ? {
              mode: "enlarge",
              image: job.image,
              strength: job.strength,
              enlargePrompt: job.enlargePrompt,
            }
          : {}),
      }),
      signal: controller.signal,
    });
    if (job.cancelled) return "cancelled";
    if (response.status === 409) {
      await new Promise((resolve) => setTimeout(resolve, 400));
      if (job.cancelled) return "cancelled";
      return false;
    }
    if (!response.ok) {
      const payload = await response.json().catch(() => ({}));
      throw new Error(payload.error || "Generation failed.");
    }
    await readSseEvents(response, (event) => {
      if (job.cancelled) return;
      if (event.type === "preview") {
        window.dispatchEvent(
          new CustomEvent("klein:generate-preview", {
            detail: { id: job.id, url: event.url },
          }),
        );
      } else if (event.type === "progress") {
        statusEl.textContent = queueStatus(
          job.aspect,
          `${event.step}/${event.total}`,
          job.mode === "enlarge" ? "Enlarging" : "Generating",
        );
        window.dispatchEvent(
          new CustomEvent("klein:generate-progress", {
            detail: {
              id: job.id,
              step: event.step,
              total: event.total,
              mode: job.mode || "generate",
            },
          }),
        );
      } else if (event.type === "status") {
        statusEl.textContent = event.message || statusEl.textContent;
      } else if (event.type === "model") {
        applyModels({
          klein: {
            ...models.klein,
            action: event.action ?? models.klein.action,
            percent: event.percent ?? models.klein.percent,
            message: event.message ?? models.klein.message,
            loaded: event.kleinLoaded ?? models.klein.loaded,
          },
          memoryGb: event.memoryGb ?? models.memoryGb,
        });
      } else if (event.type === "done") {
        generated = event.image;
      } else if (event.type === "error") {
        throw new Error(event.error || "Generation failed.");
      }
    });
    if (job.cancelled) return "cancelled";
    if (!generated?.filename) throw new Error("Generation ended without an image.");
    kleinLog("app", "generate-done", { id: job.id, filename: generated.filename, mode: job.mode || "generate" });
    trackedJobs.delete(job.id);
    window.dispatchEvent(
      new CustomEvent("klein:generate-done", {
        detail: { id: job.id, image: generated },
      }),
    );
    await finishGeneratedSlot(
      slots.find((slot) => slot.id === job.slotId) ?? {
        id: job.slotId,
        aspect: job.aspect,
        image: null,
        status: "idle",
        error: "",
      },
      generated,
    );
    return true;
  } catch (error) {
    if (job.cancelled || error?.name === "AbortError") return "cancelled";
    trackedJobs.delete(job.id);
    throw error;
  } finally {
    if (activeGenerate?.job === job) activeGenerate = null;
  }
}

// Keep exactly one generation request active; the rest remain in the client queue.
const MAX_GENERATION_STREAMS = 1;
let inflightJobs = 0;
let queueFailed = 0;

function finishQueueIfIdle() {
  if (inflightJobs > 0) return;
  if (generateQueue.some((job) => !job.cancelled)) return;
  generateQueue = [];
  syncAppQueue();
  queueRunning = false;
  const failed = queueFailed;
  const generatedCount = Math.max(0, queueTotal - failed);
  statusEl.textContent =
    failed && generatedCount
      ? `Generated ${generatedCount}, ${failed} failed.`
      : failed
        ? `${failed} thumbnail${failed === 1 ? "" : "s"} failed.`
        : `Generated ${generatedCount} thumbnail${generatedCount === 1 ? "" : "s"}.`;
  kleinLog("app", "generate-end", { generated: generatedCount, failed });
  queueDone = 0;
  queueTotal = 0;
  queueFailed = 0;
  window.dispatchEvent(new CustomEvent("klein:generate-end"));
  setBusy(false, statusEl.textContent);
}

function startQueuedJobs() {
  const pending = generateQueue
    .filter((job) => !job.started && !job.cancelled)
    .slice(0, MAX_GENERATION_STREAMS - inflightJobs);
  if (!pending.length) {
    finishQueueIfIdle();
    return;
  }
  queueRunning = true;
  setBusy(true, statusEl.textContent || "Generating…");
  for (const job of pending) {
    job.started = true;
    inflightJobs += 1;
    setBusy(true, queueStatus(job.aspect, "", job.mode === "enlarge" ? "Enlarging" : "Generating"));
    runGenerateJob(job)
      .then((result) => {
        if (result === true) queueDone += 1;
        if (result === false) job.started = false;
      })
      .catch((error) => {
        queueFailed += 1;
        queueDone += 1;
        window.dispatchEvent(
          new CustomEvent("klein:generate-error", {
            detail: { id: job.id, error: error.message },
          }),
        );
        kleinLog("app", "generate-error", { id: job.id, error: error.message });
        console.warn("Klein generate failed:", error.message);
        showError(error.message);
      })
      .finally(() => {
        inflightJobs = Math.max(0, inflightJobs - 1);
        if (job.started || job.cancelled) {
          generateQueue = generateQueue.filter((item) => item.id !== job.id);
        }
        syncAppQueue();
        startQueuedJobs();
      });
  }
}

function pumpGenerateQueue() {
  startQueuedJobs();
}

function generateBoard() {
  showError("");
  for (const el of promptEls) promotePromptTokens(el, { includeTrailing: true });
  const subject = subjectText();
  const style = styleText();
  if (!combinePrompt(subject, style)) {
    showError("Add a subject or style first.");
    return;
  }
  const slot = slots[0] ?? addSlot("1:1");
  const ratio = ratioFor(slot.aspect);
  const job = {
    id: `job-${++jobSeq}-${Date.now()}`,
    slotId: slot.id,
    aspect: slot.aspect,
    width: ratio.width,
    height: ratio.height,
    subject,
    style,
    steps: selectedSteps(),
    sampler: resolveSampler(),
    source: selected?.filename,
  };
  trackJob(job);
  job.queued = true;
  queueTotal += 1;
  generateQueue.push(job);
  syncAppQueue();
  kleinLog("app", "generate-start", { id: job.id, aspect: job.aspect, queued: generateQueue.length });
  window.dispatchEvent(
    new CustomEvent("klein:generate-start", {
      detail: {
        slots: [
          {
            id: job.id,
            aspect: job.aspect,
            width: job.width,
            height: job.height,
          },
        ],
      },
    }),
  );
  pumpGenerateQueue();
}

function describeTransfers(dataTransfer) {
  return filesFromDataTransfer(dataTransfer).slice(0, COMBINE_MAX_IMAGES);
}

function bindDescribeBox(box, part) {
  if (!box) return;
  box.addEventListener("dragenter", (event) => {
    if (!hasImageFiles(event.dataTransfer)) return;
    event.preventDefault();
    event.stopPropagation();
    prepareEat(box, { width: box.clientWidth - 20, height: 180 });
  });
  box.addEventListener("dragover", (event) => {
    if (!hasImageFiles(event.dataTransfer)) return;
    event.preventDefault();
    event.stopPropagation();
    event.dataTransfer.dropEffect = "copy";
    if (!box.classList.contains("is-drop-target")) {
      prepareEat(box, { width: box.clientWidth - 20, height: 180 });
    }
  });
  box.addEventListener("dragleave", (event) => {
    if (event.relatedTarget instanceof Node && box.contains(event.relatedTarget)) return;
    if (!describing[part]) endEat(box);
  });
  box.addEventListener("drop", (event) => {
    if (!hasImageFiles(event.dataTransfer)) return;
    event.preventDefault();
    event.stopPropagation();
    const files = describeTransfers(event.dataTransfer);
    if (files.length) describeFromSource(files.map((file) => ({ file })), { part });
    else if (!describing[part]) endEat(box);
  });
}

bindDescribeBox(subjectBox, "subject");
bindDescribeBox(styleBox, "style");

for (const el of promptEls) {
  el.addEventListener("keydown", (event) => {
    if (event.key !== "Enter" || !(event.metaKey || event.ctrlKey) || event.isComposing) return;
    event.preventDefault();
    generateBoard();
  });
  el.addEventListener("input", (event) => {
    if (event.isComposing) return;
    promotePromptTokens(el);
    if (!fieldText(el)) el.replaceChildren();
    renderDescribe();
  });
  el.addEventListener("compositionend", () => {
    promotePromptTokens(el);
    if (!fieldText(el)) el.replaceChildren();
    renderDescribe();
  });
  el.addEventListener("blur", () => {
    promotePromptTokens(el, { includeTrailing: true });
    if (!fieldText(el)) el.replaceChildren();
    renderDescribe();
  });
  el.addEventListener("paste", (event) => {
    event.preventDefault();
    const files = describeTransfers(event.clipboardData);
    if (files.length) {
      describeFromSource(files.map((file) => ({ file })), { part: el === styleEl ? "style" : "subject" });
      return;
    }
    const text = event.clipboardData?.getData("text/plain") ?? "";
    document.execCommand("insertText", false, text);
  });
}

window.addEventListener("klein:cancel-generate", (event) => {
  cancelGenerateJob(event.detail?.id);
});
window.addEventListener("klein:describe", async (event) => {
  const list = (
    Array.isArray(event.detail?.images) && event.detail.images.length
      ? event.detail.images
      : event.detail?.image
        ? [event.detail.image]
        : []
  ).filter((image) => image?.url || image?.filename).slice(0, COMBINE_MAX_IMAGES);
  if (!list.length) return;
  const part = event.detail?.part === "style" ? "style" : "subject";
  const known = list.map((image) => images.find((item) => item.filename === image.filename) ?? image);
  const items = Array.isArray(event.detail?.items) ? event.detail.items : [];
  const box = describeBoxes[part];
  const firstSize = items[0] || event.detail || known[0];
  beginEat(box, {
    urls: known.map((image, index) => image.url || items[index]?.url).filter(Boolean),
    width: firstSize.width,
    height: firstSize.height,
  });
  if (known.length === 1 && known[0].filename) selectImage(known[0], { restore: false });
  describeFromSource(
    known.map((image, index) => ({
      ...image,
      width: items[index]?.width ?? image.width,
      height: items[index]?.height ?? image.height,
    })),
    { alreadyEating: true, part },
  );
});
window.addEventListener("klein:describe-hover", (event) => {
  if (event.detail?.on) {
    const part = event.detail.part === "style" ? "style" : "subject";
    prepareEat(describeBoxes[part], {
      width: event.detail.width,
      height: event.detail.height,
    });
    return;
  }
  endEat();
});
generateBtn.addEventListener("click", generateBoard);
promptEditForm.addEventListener("submit", submitPromptEdit);
promptEditEl.addEventListener("mousedown", (event) => event.stopPropagation());
promptEditEl.addEventListener("click", (event) => event.stopPropagation());
samplerBtn.addEventListener("click", (event) => {
  event.stopPropagation();
  openSamplerMenu();
});
document.addEventListener("click", (event) => {
  if (!imageMenuEl.hidden && !imageMenuEl.contains(event.target)) closeImageMenu();
  if (!promptEditEl.hidden && !promptEditEl.contains(event.target) && !promptEditEl.dataset.busy) {
    closePromptEdit();
  }
  if (
    !samplerMenuEl.hidden &&
    !samplerMenuEl.contains(event.target) &&
    !samplerBtn.contains(event.target)
  ) {
    closeSamplerMenu();
  }
});
window.addEventListener("keydown", (event) => {
  if (event.key === "Escape") {
    closeSamplerMenu();
    closeImageMenu();
    closePromptEdit();
  }
});
window.addEventListener("klein:image-menu", (event) => {
  const detail = event.detail;
  window.requestAnimationFrame(() => openImageMenu(detail));
});
document.addEventListener("contextmenu", (event) => {
  if (imageMenuEl.hidden) return;
  if (imageMenuEl.contains(event.target)) {
    event.preventDefault();
    return;
  }
  closeImageMenu();
});
window.addEventListener("resize", () => {
  if (!samplerMenuEl.hidden) {
    const rect = samplerBtn.getBoundingClientRect();
    placeOnScreen(samplerMenuEl, rect.right, rect.bottom + 4);
  }
  if (!promptEditEl.hidden) placePromptEdit();
});

window.addEventListener("klein:select", (event) => {
  const image = event.detail?.image;
  actionDockTarget = image
    ? { image, nodeId: event.detail?.nodeId || image.filename }
    : null;
  if (image) selectImage(image);
  renderImageActionDock();
});

window.addEventListener("klein:error", (event) => {
  showError(event.detail?.message || "Canvas error.");
});

window.addEventListener("dragover", (event) => {
  if (hasImageFiles(event.dataTransfer)) event.preventDefault();
});

window.addEventListener("drop", (event) => {
  if (hasImageFiles(event.dataTransfer)) event.preventDefault();
});

const APPROACH_ZONE_PX = 100;
const FULL_OPEN_PX = 70;
const FOLLOW_HZ = 22;
const MENU_HIT_EXTEND_PX = 190;
const PEEK_OVERHANG_PX = 28;

function attachEdgePeek({
  panel,
  track,
  content,
  side,
  isLocked,
  alwaysOpen = false,
  followPointerY = true,
}) {
  const mobile = window.matchMedia("(max-width: 980px)");
  const pointer = {
    x: side === "left" ? APPROACH_ZONE_PX + 1 : window.innerWidth - APPROACH_ZONE_PX - 1,
    y: 0,
  };
  let current = 0;
  let target = 0;
  let latched = false;
  let menuHitExtend = false;
  let lastTs = 0;
  let interactive = false;
  let raf = 0;

  function panelWidth() {
    return panel.getBoundingClientRect().width || (side === "left" ? 176 : 168);
  }

  function closeClear(withExtend = true) {
    const extra = withExtend && (isLocked() || menuHitExtend) ? MENU_HIT_EXTEND_PX : 0;
    return panelWidth() + PEEK_OVERHANG_PX + extra;
  }

  function openFromX(x) {
    if (side === "left") {
      if (x <= FULL_OPEN_PX) return 1;
      if (x >= APPROACH_ZONE_PX) return 0;
      const t = 1 - (x - FULL_OPEN_PX) / (APPROACH_ZONE_PX - FULL_OPEN_PX);
      return t * t;
    }
    const fromRight = window.innerWidth - x;
    if (fromRight <= FULL_OPEN_PX) return 1;
    if (fromRight >= APPROACH_ZONE_PX) return 0;
    const t = 1 - (fromRight - FULL_OPEN_PX) / (APPROACH_ZONE_PX - FULL_OPEN_PX);
    return t * t;
  }

  function stillOverStrip(x, withExtend = true) {
    const clear = closeClear(withExtend);
    if (side === "left") return x <= clear;
    return x >= window.innerWidth - clear;
  }

  function applyReveal(reveal) {
    if (mobile.matches || alwaysOpen) {
      panel.style.transform = "none";
      panel.style.pointerEvents = "auto";
      panel.setAttribute("aria-hidden", "false");
      return;
    }
    const width = panelWidth();
    const x = side === "left" ? (reveal - 1) * width : (1 - reveal) * width;
    panel.style.transform = `translate3d(${x}px, 0, 0)`;
    const on = reveal > 0.015 || Boolean(isLocked?.());
    if (on !== interactive) {
      interactive = on;
      panel.style.pointerEvents = on ? "auto" : "none";
      panel.setAttribute("aria-hidden", on ? "false" : "true");
    }
  }

  function syncScroll(clientY) {
    if (!followPointerY || mobile.matches) return;
    const rect = track.getBoundingClientRect();
    if (rect.height <= 0) return;
    const t = Math.min(1, Math.max(0, (clientY - rect.top) / rect.height));
    const overflow = Math.max(0, content.scrollHeight - track.clientHeight);
    content.style.transform = `translate3d(0, ${-t * overflow}px, 0)`;
  }

  function tick(ts) {
    raf = requestAnimationFrame(tick);
    if (mobile.matches || alwaysOpen) {
      applyReveal(1);
      return;
    }
    const last = lastTs || ts;
    lastTs = ts;
    const dt = Math.min(0.05, (ts - last) / 1000);
    const x = pointer.x;
    const locked = Boolean(isLocked?.());

    if (menuHitExtend && !locked && stillOverStrip(x, false)) {
      menuHitExtend = false;
    }

    let nextTarget;
    if (locked) {
      latched = true;
      nextTarget = 1;
    } else if (latched) {
      if (!stillOverStrip(x)) {
        latched = false;
        menuHitExtend = false;
        nextTarget = 0;
      } else {
        nextTarget = 1;
      }
    } else {
      const open = openFromX(x);
      if (open >= 1) latched = true;
      nextTarget = open;
    }

    target = nextTarget;
    const alpha = 1 - Math.exp(-FOLLOW_HZ * dt);
    let next = current + (target - current) * alpha;
    if (Math.abs(target - next) < 0.001) next = target;

    if (next !== current) {
      current = next;
      applyReveal(next);
    }

    if (current > 0.02 && !locked) syncScroll(pointer.y);
  }

  function onMove(event) {
    pointer.x = event.clientX;
    pointer.y = event.clientY;
  }

  window.addEventListener("mousemove", onMove, { passive: true });
  panel.addEventListener("mousemove", (event) => {
    onMove(event);
    if (followPointerY && !isLocked?.()) syncScroll(event.clientY);
  });
  if (!followPointerY) content.style.transform = "none";
  applyReveal(alwaysOpen ? 1 : 0);
  raf = requestAnimationFrame(tick);

  return {
    latch() {
      latched = true;
      menuHitExtend = true;
      target = 1;
      current = 1;
      applyReveal(1);
    },
    stop() {
      cancelAnimationFrame(raf);
      window.removeEventListener("mousemove", onMove);
    },
  };
}

const boardPeek = attachEdgePeek({
  panel: document.querySelector("#board-panel"),
  track: document.querySelector("#board-track"),
  content: document.querySelector("#board-content"),
  side: "right",
  alwaysOpen: true,
  followPointerY: false,
  isLocked: () =>
    busy ||
    isDescribing() ||
    promptEls.includes(document.activeElement) ||
    ratioSelect.contains(document.activeElement) ||
    !samplerMenuEl.hidden ||
    !imageMenuEl.hidden ||
    !promptEditEl.hidden,
});

for (const el of promptEls) {
  el.addEventListener("focus", () => boardPeek.latch());
  el.addEventListener("input", () => boardPeek.latch());
}

config = await fetch("/api/config").then((response) => response.json());
if (config.model) models.klein.id = config.model;
setSampler(config.defaultSampler);
buildRatioPicker(config.ratios);
addSlot("1:1");
renderDescribe();
await checkHealth();
loadImageActions().catch((error) => showError(error.message));
await loadImages().catch((error) => showError(error.message));
watchLibrary();
watchModels();
