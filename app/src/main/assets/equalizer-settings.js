import { request, listen } from "./bridge.js";

const FREQUENCIES = [31, 62, 125, 250, 500, 1000, 2000, 4000, 8000, 16000];
const GAIN_MIN = -12;
const GAIN_MAX = 12;
const PREAMP_MIN = -12;
const PREAMP_MAX = 6;
const BUILTIN_PRESETS = [
  { id: "flat", name: "Flat", bands: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0], preamp: 0 },
  { id: "bass-boost", name: "Bass Boost", bands: [6, 5.5, 4.5, 3, 1, 0, 0, 0, 0, 0], preamp: 0 },
  { id: "treble-boost", name: "Treble Boost", bands: [0, 0, 0, 0, 0, 1, 2.5, 4, 5, 6], preamp: 0 },
  { id: "vocal", name: "Vocal", bands: [-2, -2, -1, 0, 2, 3.5, 3.5, 2, 0, -1], preamp: 0 },
  { id: "rock", name: "Rock", bands: [5, 4, 3, 1, -1, -1, 1, 3, 4, 4.5], preamp: 0 },
  { id: "electronic", name: "Electronic", bands: [5, 4.5, 1.5, 0, -2, 1.5, 1, 1.5, 4, 5], preamp: 0 },
  { id: "classical", name: "Classical", bands: [4, 3, 2.5, 2, -1, -1, 0, 2, 3, 3.5], preamp: 0 },
];

let latest = {
  enabled: false,
  bands: FREQUENCIES.map(() => 0),
  preamp: 0,
  presetId: "flat",
  custom: [],
  supported: true,
  message: "",
};

const subscribers = new Set();
function notify(state) {
  latest = { ...latest, ...state };
  for (const fn of subscribers) {
    try { fn(latest); } catch {}
  }
}

listen("equalizer", data => { if (data) notify(data); });

const formatDb = db => `${db > 0 ? "+" : ""}${Number(db).toFixed(Math.abs(db % 1) > 0 ? 1 : 0)} dB`;
const formatFreq = f => (f >= 1000 ? `${f / 1000}k` : String(f));

function previewApply(op, payload) {
  const next = { ...latest, bands: [...latest.bands], custom: latest.custom.map(p => ({ ...p, bands: [...p.bands] })) };
  const find = id => [...BUILTIN_PRESETS, ...next.custom].find(p => p.id === id);
  const matchId = () => {
    const cur = find(next.presetId);
    return cur && cur.preamp === next.preamp && cur.bands.every((v, i) => v === next.bands[i]) ? cur.id : "";
  };
  if (op === "toggle") next.enabled = !next.enabled;
  else if (op === "band") { next.bands[payload.band] = Number(payload.value) || 0; next.presetId = matchId(); }
  else if (op === "preamp") { next.preamp = Number(payload.value) || 0; next.presetId = matchId(); }
  else if (op === "preset") {
    const p = find(payload.presetId);
    if (p) { next.bands = [...p.bands]; next.preamp = p.preamp; next.presetId = p.id; }
  } else if (op === "reset") { next.bands = FREQUENCIES.map(() => 0); next.preamp = 0; next.presetId = "flat"; }
  else if (op === "savePreset") {
    const name = String(payload.name || "").trim().slice(0, 40);
    if (!name) throw new Error("Enter a preset name.");
    if (BUILTIN_PRESETS.some(p => p.name.toLowerCase() === name.toLowerCase())) throw new Error("That name is used by a built-in preset.");
    const existing = next.custom.find(p => p.name.toLowerCase() === name.toLowerCase());
    if (existing) { existing.name = name; existing.bands = [...next.bands]; existing.preamp = next.preamp; next.presetId = existing.id; }
    else { const p = { id: `custom-${Date.now().toString(36)}`, name, bands: [...next.bands], preamp: next.preamp }; next.custom.push(p); next.presetId = p.id; }
  } else if (op === "deletePreset") {
    next.custom = next.custom.filter(p => p.id !== payload.presetId);
    if (next.presetId === payload.presetId) next.presetId = "";
  }
  notify(next);
  return next;
}

async function sendUpdate(native, op, payload = {}) {
  if (!native) return previewApply(op, payload);
  const result = await request("equalizerUpdate", { op, ...payload });
  if (result) notify(result);
  return result;
}

export async function refreshEqualizer(native) {
  if (!native) { notify(latest); return latest; }
  try {
    const result = await request("equalizerGet");
    if (result) notify(result);
    return result;
  } catch {
    return latest;
  }
}

/** Compact Settings row: "Equalizer" button (opens modal) + quick "On/Off" toggle button. */
export function mountEqualizerMenuRow(parent, { native, openModal }) {
  const row = document.createElement("div");
  row.className = "equalizerMenuRow";
  const openBtn = document.createElement("button");
  openBtn.type = "button";
  openBtn.className = "equalizerMenuOpen";
  openBtn.textContent = "Equalizer";
  openBtn.onclick = () => openModal();

  const toggleBtn = document.createElement("button");
  toggleBtn.type = "button";
  toggleBtn.className = "equalizerQuickToggle";
  toggleBtn.setAttribute("aria-label", "Toggle equalizer");
  toggleBtn.onclick = () => { void sendUpdate(native, "toggle").catch(() => {}); };

  row.append(openBtn, toggleBtn);
  parent.append(row);

  const render = state => {
    if (!row.isConnected) { subscribers.delete(render); return; }
    const on = Boolean(state.enabled);
    toggleBtn.textContent = on ? "On" : "Off";
    toggleBtn.classList.toggle("is-active", on);
    toggleBtn.setAttribute("aria-pressed", String(on));
    toggleBtn.disabled = state.supported === false;
  };
  subscribers.add(render);
  render(latest);
  void refreshEqualizer(native);
}

/** Full 10-band graphic equalizer UI mounted inside the Equalizer popup dialog. */
export function renderEqualizerModal(container, { native }) {
  const root = document.createElement("div");
  root.className = "equalizerPanel";

  const header = document.createElement("div");
  header.className = "equalizerHeader";
  const headerLabel = document.createElement("span");
  headerLabel.className = "equalizerHeaderLabel";
  headerLabel.textContent = "Enable equalizer";
  const toggleBtn = document.createElement("button");
  toggleBtn.type = "button";
  toggleBtn.className = "equalizerQuickToggle";
  header.append(headerLabel, toggleBtn);

  const presetLabel = document.createElement("label");
  presetLabel.className = "equalizerFieldLabel";
  presetLabel.textContent = "Preset";
  const presetSelect = document.createElement("select");
  presetSelect.id = "equalizer-preset-select";
  presetLabel.htmlFor = presetSelect.id;

  const bandsRow = document.createElement("div");
  bandsRow.className = "equalizerBands";
  const bandControls = FREQUENCIES.map((freq, index) => {
    const col = document.createElement("div");
    col.className = "equalizerBand";
    const val = document.createElement("span");
    val.className = "equalizerBandValue";
    const input = document.createElement("input");
    input.type = "range";
    input.className = "equalizerSlider";
    input.id = `equalizer-band-${index}`;
    input.min = String(GAIN_MIN);
    input.max = String(GAIN_MAX);
    input.step = "0.5";
    input.dataset.band = String(index);
    input.setAttribute("aria-label", `${formatFreq(freq)} Hz`);
    const lbl = document.createElement("label");
    lbl.className = "equalizerBandLabel";
    lbl.htmlFor = input.id;
    lbl.textContent = formatFreq(freq);
    col.append(val, input, lbl);
    bandsRow.append(col);
    return { input, val };
  });

  const preampRow = document.createElement("div");
  preampRow.className = "equalizerPreamp";
  const preampLabel = document.createElement("label");
  preampLabel.className = "equalizerFieldLabel";
  preampLabel.textContent = "Preamp";
  const preampInput = document.createElement("input");
  preampInput.type = "range";
  preampInput.className = "equalizerPreampSlider";
  preampInput.id = "equalizer-preamp";
  preampInput.min = String(PREAMP_MIN);
  preampInput.max = String(PREAMP_MAX);
  preampInput.step = "0.5";
  preampLabel.htmlFor = preampInput.id;
  const preampVal = document.createElement("span");
  preampVal.className = "equalizerBandValue";
  preampRow.append(preampLabel, preampInput, preampVal);

  const actions = document.createElement("div");
  actions.className = "equalizerActions";
  const makeBtn = text => { const b = document.createElement("button"); b.type = "button"; b.textContent = text; actions.append(b); return b; };
  const resetBtn = makeBtn("Reset to Flat");
  const saveBtn = makeBtn("Save preset…");
  const deleteBtn = makeBtn("Delete preset");

  const saveForm = document.createElement("form");
  saveForm.className = "equalizerInlineRow";
  saveForm.hidden = true;
  const saveInput = document.createElement("input");
  saveInput.type = "text";
  saveInput.maxLength = 40;
  saveInput.placeholder = "Preset name";
  saveInput.setAttribute("aria-label", "Preset name");
  const saveConfirmBtn = document.createElement("button");
  saveConfirmBtn.type = "submit";
  saveConfirmBtn.className = "primary";
  saveConfirmBtn.textContent = "Save";
  const saveCancelBtn = document.createElement("button");
  saveCancelBtn.type = "button";
  saveCancelBtn.textContent = "Cancel";
  saveForm.append(saveInput, saveConfirmBtn, saveCancelBtn);

  const deleteRow = document.createElement("div");
  deleteRow.className = "equalizerInlineRow";
  deleteRow.hidden = true;
  const deletePrompt = document.createElement("span");
  deletePrompt.className = "equalizerInlinePrompt";
  const deleteConfirmBtn = document.createElement("button");
  deleteConfirmBtn.type = "button";
  deleteConfirmBtn.textContent = "Delete";
  const deleteCancelBtn = document.createElement("button");
  deleteCancelBtn.type = "button";
  deleteCancelBtn.textContent = "Cancel";
  deleteRow.append(deletePrompt, deleteConfirmBtn, deleteCancelBtn);

  const status = document.createElement("p");
  status.className = "hint";
  status.setAttribute("role", "status");

  root.append(header, presetLabel, presetSelect, bandsRow, preampRow, actions, saveForm, deleteRow, status);
  container.append(root);

  let flash = "";
  const setProgress = (input, value, min, max) => {
    input.style.setProperty("--eq-progress", `${((value - min) / (max - min)) * 100}%`);
  };

  function renderPresets(state) {
    const opts = [];
    if (!state.presetId) opts.push(new Option("Custom (unsaved)", ""));
    const builtIn = document.createElement("optgroup");
    builtIn.label = "Built-in";
    for (const p of BUILTIN_PRESETS) builtIn.append(new Option(p.name, p.id));
    opts.push(builtIn);
    if (state.custom?.length) {
      const custom = document.createElement("optgroup");
      custom.label = "My presets";
      for (const p of state.custom) custom.append(new Option(p.name, p.id));
      opts.push(custom);
    }
    presetSelect.replaceChildren(...opts);
    presetSelect.value = state.presetId || "";
  }

  const render = state => {
    if (!root.isConnected) { subscribers.delete(render); return; }
    const on = Boolean(state.enabled);
    toggleBtn.textContent = on ? "On" : "Off";
    toggleBtn.classList.toggle("is-active", on);
    toggleBtn.setAttribute("aria-pressed", String(on));
    toggleBtn.disabled = state.supported === false;
    root.classList.toggle("is-bypassed", !on);
    renderPresets(state);
    bandControls.forEach(({ input, val }, i) => {
      const gain = Number(state.bands?.[i]) || 0;
      if (document.activeElement !== input || Number(input.value) !== gain) input.value = String(gain);
      val.textContent = `${gain > 0 ? "+" : ""}${gain}`;
      input.setAttribute("aria-valuetext", formatDb(gain));
      setProgress(input, gain, GAIN_MIN, GAIN_MAX);
    });
    const preamp = Number(state.preamp) || 0;
    if (document.activeElement !== preampInput || Number(preampInput.value) !== preamp) preampInput.value = String(preamp);
    preampVal.textContent = formatDb(preamp);
    setProgress(preampInput, preamp, PREAMP_MIN, PREAMP_MAX);
    deleteBtn.disabled = !(state.custom || []).some(p => p.id === state.presetId);
    status.textContent = flash || state.message || "";
  };

  let bandTimer = 0;
  let pendingBand = null;
  const flushBand = () => {
    bandTimer = 0;
    if (!pendingBand) return;
    const { band, value } = pendingBand;
    pendingBand = null;
    void sendUpdate(native, "band", { band, value }).catch(e => { flash = e.message; render(latest); });
  };

  toggleBtn.onclick = () => { flash = ""; void sendUpdate(native, "toggle").catch(e => { flash = e.message; render(latest); }); };
  presetSelect.onchange = () => {
    if (!presetSelect.value) return;
    flash = "";
    void sendUpdate(native, "preset", { presetId: presetSelect.value }).catch(e => { flash = e.message; render(latest); });
  };
  bandsRow.addEventListener("input", event => {
    const index = Number(event.target?.dataset?.band);
    if (!Number.isInteger(index)) return;
    const value = Number(event.target.value) || 0;
    bandControls[index].val.textContent = `${value > 0 ? "+" : ""}${value}`;
    setProgress(bandControls[index].input, value, GAIN_MIN, GAIN_MAX);
    pendingBand = { band: index, value };
    if (!bandTimer) bandTimer = setTimeout(flushBand, 30);
  });
  bandsRow.addEventListener("change", () => { if (bandTimer) { clearTimeout(bandTimer); flushBand(); } });

  let preampTimer = 0;
  preampInput.addEventListener("input", () => {
    const value = Number(preampInput.value) || 0;
    preampVal.textContent = formatDb(value);
    setProgress(preampInput, value, PREAMP_MIN, PREAMP_MAX);
    clearTimeout(preampTimer);
    preampTimer = setTimeout(() => {
      void sendUpdate(native, "preamp", { value }).catch(e => { flash = e.message; render(latest); });
    }, 30);
  });

  resetBtn.onclick = () => {
    saveForm.hidden = true;
    deleteRow.hidden = true;
    flash = "";
    void sendUpdate(native, "reset").catch(e => { flash = e.message; render(latest); });
  };
  saveBtn.onclick = () => {
    deleteRow.hidden = true;
    const current = (latest.custom || []).find(p => p.id === latest.presetId);
    saveInput.value = current?.name || "";
    saveForm.hidden = false;
    flash = "";
    render(latest);
    saveInput.focus();
    saveInput.select();
  };
  saveCancelBtn.onclick = () => { saveForm.hidden = true; };
  saveForm.onsubmit = event => {
    event.preventDefault();
    const name = saveInput.value.trim();
    if (!name) { flash = "Enter a preset name."; render(latest); saveInput.focus(); return; }
    flash = "";
    void sendUpdate(native, "savePreset", { name })
      .then(() => { saveForm.hidden = true; flash = `Saved “${name}”.`; render(latest); })
      .catch(e => { flash = e.message; render(latest); });
  };
  let pendingDeleteId = "";
  deleteBtn.onclick = () => {
    saveForm.hidden = true;
    const current = (latest.custom || []).find(p => p.id === latest.presetId);
    if (!current) return;
    pendingDeleteId = current.id;
    deletePrompt.textContent = `Delete “${current.name}”?`;
    deleteRow.hidden = false;
  };
  deleteCancelBtn.onclick = () => { deleteRow.hidden = true; pendingDeleteId = ""; };
  deleteConfirmBtn.onclick = () => {
    const current = (latest.custom || []).find(p => p.id === pendingDeleteId);
    deleteRow.hidden = true;
    pendingDeleteId = "";
    if (!current) return;
    flash = "";
    void sendUpdate(native, "deletePreset", { presetId: current.id })
      .then(() => { flash = `Deleted “${current.name}”.`; render(latest); })
      .catch(e => { flash = e.message; render(latest); });
  };

  subscribers.add(render);
  render(latest);
  void refreshEqualizer(native);
}
