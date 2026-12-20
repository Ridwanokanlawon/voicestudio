"use strict";
const $ = (id) => document.getElementById(id);
const S = { engines: [], engine: null, voice: {}, session: null, job: null, episodes: [], label: "script",
            peaks: null, lastCloud: 0, cloudGap: 3, playing: null, params: {}, prof: null, cmp: [],
            presets: [], preset: "", rawText: "", chunksDir: "", pron: [], reach: true };

async function api(path, opts = {}) {
  const o = { method: opts.method || (opts.body ? "POST" : "GET"), headers: {} };
  if (opts.body) { o.headers["Content-Type"] = "application/json"; o.body = JSON.stringify(opts.body); }
  let r;
  try { r = await fetch(path, o); }
  catch (e) { reach(false); throw new Error("Voice Studio is not running. Start it again from the Desktop shortcut, then reload this page."); }
  reach(true);
  let data = null;
  try { data = await r.json(); } catch (e) { /* no body */ }
  if (!r.ok) { const err = new Error((data && data.detail) || `Error ${r.status}`); err.status = r.status; throw err; }
  return data;
}
function el(tag, props = {}, ...kids) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === "class") n.className = v; else if (k === "text") n.textContent = v;
    else if (k.startsWith("on")) n.addEventListener(k.slice(2), v); else if (v !== false && v != null) n.setAttribute(k, v);
  }
  for (const k of kids) if (k) n.append(k);
  return n;
}
const store = { get(k) { try { return localStorage.getItem(k); } catch (e) { return null; } },
                set(k, v) { try { localStorage.setItem(k, v); } catch (e) { /* fine */ } } };
const fmt = (s) => { s = Math.max(0, s || 0); return `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`; };
function showError(msg) { const e = $("formError"); e.textContent = msg || ""; e.hidden = !msg; }
const UNREACHABLE = "Cannot reach the Voice Studio server. Is it still running?";
function reach(ok) {                 // the "cannot reach" line appears only while the server is silent, and clears itself
  if (ok === S.reach) return; S.reach = ok;
  const e = $("formError");
  if (!ok) { if (e.hidden) showError(UNREACHABLE); }
  else if (e.textContent === UNREACHABLE || e.textContent.startsWith("Voice Studio is not running")) showError("");
}

/* ---------- theme ---------- */
function setTheme(t) { document.documentElement.dataset.theme = t; store.set("vs-theme", t); drawWave(); }
$("themeBtn").onclick = () => setTheme(document.documentElement.dataset.theme === "dark" ? "light" : "dark");

/* ---------- engines and voices ---------- */
function currentEngine() { return S.engines.find((e) => e.id === S.engine); }
const STATE_TEXT = { ready: "Ready. ", loading: "", idle: "", missing: "", unconfigured: "", error: "Problem: " };
function activate(id) { return api(`/api/engines/${id}/activate`, { method: "POST" }).then(() => refresh()).catch(() => {}); }
function renderEngines() {
  const box = $("engines"); box.replaceChildren();
  for (const e of S.engines) {
    const radio = el("input", { type: "radio", name: "engine", value: e.id });
    radio.checked = e.id === S.engine;
    const row = el("label", { class: "engine" + (e.id === S.engine ? " sel" : "") }, radio,
      el("span", { class: "name", text: e.name }),
      el("span", { class: "badge " + (e.kind === "cloud" ? "cloud" : "local"), text: e.badge }),
      el("span", { class: "st" + (e.status.state === "error" || e.status.state === "missing" ? " bad" : ""),
                   text: (STATE_TEXT[e.status.state] || "") + (e.status.detail || "") }));
    if (e.status.repairable) {
      const b = el("button", { class: "btn small primary", type: "button", text: "Download missing files", style: "grid-column: 2 / 4; justify-self: start; margin-top: 6px" });
      b.onclick = async (ev) => { ev.preventDefault(); b.disabled = true;
        try { await api(`/api/engines/${e.id}/repair`, { method: "POST" }); } catch (x) { showError(x.message); }
        refresh().catch(() => {}); };
      row.append(b);
    }
    radio.onchange = () => { S.engine = e.id; store.set("vs-engine", e.id); renderEngines(); renderVoices(); renderParams(); syncControls(); runEstimate();
      if (e.kind === "local" && ["idle", "error"].includes(e.status.state)) activate(e.id); };
    box.append(row);
  }
  const cur = currentEngine(), pill = $("enginePill");
  if (cur) {
    const st = cur.status.state;
    pill.textContent = `${cur.name}: ${st === "ready" ? cur.status.detail || "ready" : st === "loading" ? "Loading engine..." : st === "idle" ? "not loaded" : st === "missing" ? "not installed" : st === "unconfigured" ? "needs a key" : "problem"}`;
    pill.className = "pill " + (st === "ready" ? "ok" : st === "error" || st === "missing" ? "bad" : "");
  }
}
function renderVoices() {
  const e = currentEngine(), box = $("voices"); box.replaceChildren();
  if (!e) return;
  const ids = e.voices.map((v) => v.id);
  const saved = S.voice[e.id] || store.get("vs-voice-" + e.id);
  S.voice[e.id] = ids.includes(saved) ? saved : ids[0];
  for (const v of e.voices) {
    box.append(el("button", { class: "voice" + (S.voice[e.id] === v.id ? " sel" : ""), type: "button",
      onclick: () => { S.voice[e.id] = v.id; store.set("vs-voice-" + e.id, v.id); renderVoices(); runEstimate(); } },
      document.createTextNode(v.label), el("small", { text: v.note || "" })));
  }
  $("noProfiles").hidden = !(e.uses_profiles && !ids.some((i) => i.startsWith("p:")));
}
function paramValues(e) {
  if (!S.params[e.id]) { try { S.params[e.id] = JSON.parse(store.get("vs-params-" + e.id) || "{}"); } catch (x) { S.params[e.id] = {}; } }
  const out = {};
  for (const p of e.params) out[p.id] = S.params[e.id][p.id] != null ? S.params[e.id][p.id] : p.default;
  return out;
}
function setParam(e, id, v) { paramValues(e); S.params[e.id][id] = v; store.set("vs-params-" + e.id, JSON.stringify(S.params[e.id])); }
function renderParams() {
  const e = currentEngine(), list = $("paramList"); list.replaceChildren();
  $("params").hidden = !e || !e.params.length;
  if (!e) return;
  const vals = paramValues(e);
  $("paramsReset").hidden = !e.params.some((p) => p.type === "range");
  for (const p of e.params) {
    if (p.type === "range") {
      const out = el("output", { text: (+vals[p.id]).toFixed(2) });
      const inp = el("input", { type: "range", min: p.min, max: p.max, step: p.step, value: vals[p.id], "aria-label": p.label });
      inp.oninput = () => { out.textContent = (+inp.value).toFixed(2); setParam(e, p.id, +inp.value); };
      list.append(el("div", { class: "slider" }, el("div", { class: "label" }, el("span", { text: p.label }), out), inp,
        p.hint ? el("p", { class: "hint", text: p.hint }) : null));
    } else {
      const sel = el("select", { "aria-label": p.label });
      for (const o of p.options) sel.append(el("option", { value: o.id, text: o.label }));
      sel.value = vals[p.id]; sel.onchange = () => { setParam(e, p.id, sel.value); renderCompare(); };
      list.append(el("div", { class: "slider" }, el("div", { class: "label" }, el("span", { text: p.label })), sel));
    }
  }
}
$("paramsReset").onclick = () => { const e = currentEngine(); if (!e) return;
  for (const p of e.params) if (p.type === "range") setParam(e, p.id, p.default); renderParams(); };
$("noProfilesBtn").onclick = () => openProfiles();
function syncControls() {
  const e = currentEngine(); if (!e) return;
  const cloud = e.kind === "cloud";
  $("rateNote").textContent = e.rate_note || "";
  $("gapWrap").hidden = cloud;
  const note = $("cloudNote"); note.hidden = !cloud;
  note.textContent = cloud ? `Cloud safety rules: one request per click, no retries, at least ${S.cloudGap} seconds between requests, and a voice-safe check before sending.` : "";
  const usable = !["missing", "unconfigured"].includes(e.status.state);
  $("genBtn").disabled = $("previewBtn").disabled = $("cmpBtn").disabled = !usable || !!S.job;
  $("cmpBtn").disabled = !!S.job;
  const all = $("allBtn"); all.hidden = !(S.episodes.length > 1 && !cloud);
  all.textContent = `Generate all ${S.episodes.length} episodes`; all.disabled = !usable || !!S.job;
  const info = clipRows($("script").value), nClips = countClips($("script").value);
  const cb = $("clipsBtn"); cb.hidden = nClips < 2; $("clipsHint").hidden = cb.hidden;
  $("clipsOpts").hidden = cb.hidden;
  cb.textContent = `Generate all ${nClips} clips`;
  cb.disabled = !usable || !!S.job || info.dupes.length > 0;
  cb.title = info.dupes.length ? `Repeated file names: ${info.dupes.join(", ")}. Remove the repeats first.` : "";
  runCheck();
}

/* ---------- clip sheets: one file per row, named by its first column (local engines) ---------- */
/* The file names of a clip sheet, one per row. Header rows are skipped wherever they appear,
   and both comma and tab rows count. Repeated names are returned in dupes. */
function clipRows(text) {
  const ids = [];
  for (const l of text.replace(/\r/g, "").split("\n")) {
    if (/^\s*file[,\t]/i.test(l)) continue;
    const m = l.match(/^\s*([A-Za-z0-9][A-Za-z0-9_-]*)(?=[,\t]|\s*$)/);
    if (m && /-/.test(m[1]) && /\d/.test(m[1])) ids.push(m[1]);
  }
  const seen = new Map();
  for (const id of ids) seen.set(id.toLowerCase(), (seen.get(id.toLowerCase()) || 0) + 1);
  const dupes = [...seen].filter(([, n]) => n > 1).map(([id]) => id);
  return { ids, dupes };
}
function countClips(text) {
  const r = clipRows(text);
  return r.ids.length === 0 ? 0 : new Set(r.ids.map((x) => x.toLowerCase())).size;
}
/* The note added to the script's word line when the text is a clip sheet. */
function sheetNote(text) {
  const n = countClips(text);
  if (n < 2) return "";
  const { dupes } = clipRows(text);
  const head = `. Clip sheet: ${n} clips, one file each. The header row is not read aloud`;
  return dupes.length ? `${head}. Repeated file names: ${dupes.slice(0, 5).join(", ")}. Remove the repeats before generating.` : `${head}.`;
}
$("clipsBtn").onclick = async () => {
  const e = currentEngine(); if (!e || S.job || e.kind === "cloud") return;
  showError("");
  const text = $("script").value;
  let pv;
  try { pv = await api("/api/clips/preview", { body: { text } }); } catch (x) { return showError(x.message); }
  const hard = pv.problems.filter((p) => !p.includes("sheet says"));
  if (hard.length) return showError(hard.slice(0, 3).join(" "));
  const warn = pv.problems.filter((p) => p.includes("sheet says"));
  const folder = prompt(`Save ${pv.clips.length} clips (about ${pv.minutes} minutes of speech) to which folder?\n` +
    "Type a full path, for example C:\\Users\\Name\\Voice clips. Leave it empty for C:\\Temp.", store.get("vs-clips-dir") || "");
  if (folder === null) return;
  const out = folder.trim();
  if (out) store.set("vs-clips-dir", out);
  const only = $("clipsOnly").value.split(",").map((x) => x.trim()).filter(Boolean);
  const subs = $("clipsSubs").checked;
  const more = warn.length ? `\nWord-count warnings: ${warn.slice(0, 3).join(" ")}` : "";
  const what = only.length ? `Re-record ${only.length} clip(s): ${only.join(", ")}. Their existing files in that folder are replaced.`
    : `Generate ${pv.clips.length} clips with ${e.name}, one after another. A file that already exists in that folder is not replaced.`;
  const billed = e.kind === "cloud" ? "\nThis is a cloud voice, so the provider bills for every character sent." : "";
  if (!confirm(`${what}${subs ? "\nSubtitle files (.srt) are saved beside each MP3." : ""}${billed}${more}`)) return;
  try {
    const body = { text, engine: e.id, voice: S.voice[e.id], rate: +$("rate").value,
      pause_ms: +$("pause").value, gap_ms: +$("gap").value, params: paramValues(e), out_dir: out,
      overwrite: only.length > 0, mp3: true, only, subtitles: subs };
    let job;
    for (;;) {
      try { job = await api("/api/clips/generate", { body }); break; }
      catch (x) {
        if (x.status === 402 && !body.confirm_cost) {
          if (!confirm(x.message.replace("Confirm the cost to start it.", "") + "\n\nStart it and accept this cost?")) return;
          body.confirm_cost = true; continue;
        }
        if (x.status === 409 && /already in that folder/.test(x.message) && !body.resume && !only.length && out) {
          if (!confirm(x.message + "\n\nResume: keep those files and make only the clips that are missing?")) return;
          body.resume = true; continue;
        }
        throw x;
      }
    }
    if (job.folder) store.set("vs-clips-dir", job.folder);
    S.job = job.id; syncControls(); $("progress").hidden = false;
    const tick = async () => {
      let j; try { j = await api("/api/jobs/" + job.id); } catch (x) { j = { status: "error", error: x.message, total: 1, done: 0, results: [] }; }
      $("barFill").style.width = `${Math.round(100 * (j.done || 0) / Math.max(1, j.total))}%`;
      $("progText").textContent = j.message || "";
      const box = $("batchBox"); box.hidden = false; box.replaceChildren();
      box.append(el("div", { class: "b-row" }, el("b", { text: "Folder" }), el("span", { text: j.folder || "" })));
      for (const r of j.results || []) {
        const line = r.state === "done" ? (r.wav || "") + (r.note ? `  |  ${r.note}` : "")
          : r.state === "error" ? r.error : r.state === "working" ? "Working" : "Waiting";
        box.append(el("div", { class: "b-row" + (r.state === "error" ? " bad" : "") }, el("b", { text: r.episode }), el("span", { text: line })));
      }
      if (j.status === "running") return setTimeout(tick, 700);
      S.job = null; $("progress").hidden = true; syncControls(); refresh().catch(() => {});
      showError(j.status === "error" ? j.error : (j.message && !j.message.startsWith("All ") ? j.message : ""));
    };
    tick();
  } catch (x) { showError(x.message); }
};
for (const [id, out, unit] of [["rate", "rateOut", "%"], ["pause", "pauseOut", " ms"], ["gap", "gapOut", " ms"]]) {
  $(id).oninput = () => { $(out).textContent = (id === "rate" ? Math.round($(id).value * 100) : $(id).value) + unit; runEstimate(); };
}
function setSlider(id, v) { $(id).value = v; $(id).oninput(); }

/* ---------- script input ---------- */
$("openBtn").onclick = () => $("fileIn").click();
const loadSample = async (ev) => {   // loads the sample into the box: a download link does nothing in the desktop window
  ev.preventDefault();
  try {
    const r = await fetch("/api/clips/sample");
    if (!r.ok) throw new Error("The sample could not be loaded.");
    loadText((await r.text()).replace(/^\uFEFF/, ""), "sample");
  } catch (e) { showError(e.message); }
};
$("clipsSample").onclick = loadSample;
$("clipsSample2").onclick = loadSample;
$("clearBtn").onclick = () => { $("script").value = ""; S.episodes = []; S.rawText = ""; S.label = "script"; $("episodeSel").hidden = true; $("episode").value = ""; episodeNote(); syncControls(); };
function parseEpisodes(md) {
  const heads = [...md.matchAll(/^## (EP\d+) \|[ \t]*(.*?)[ \t]*$/gm)], eps = [];
  heads.forEach((h, i) => {
    const body = md.slice(h.index + h[0].length, i + 1 < heads.length ? heads[i + 1].index : md.length);
    const vo = body.split("\n").filter((l) => l.startsWith("> ")).map((l) => l.slice(2).trim());
    if (vo.length) eps.push({ id: h[1], title: h[2], text: vo.join(" ") });
  });
  return eps;
}
function loadText(text, name) {
  text = text.replace(/^\uFEFF/, "").replace(/\r/g, "");
  S.episodes = parseEpisodes(text); S.rawText = text;
  const sel = $("episodeSel"); sel.replaceChildren();
  if (S.episodes.length) {
    for (const [i, ep] of S.episodes.entries()) sel.append(el("option", { value: i, text: `${ep.id} | ${ep.title}` }));
    sel.hidden = false; pickEpisode(0);
  } else {
    sel.hidden = true; S.label = (name || "script").replace(/\.[^.]+$/, "").replace(/[^A-Za-z0-9_-]+/g, "").slice(0, 40) || "script";
    $("script").value = text;
    const m = /^(EP\d+)/i.exec(S.label); $("episode").value = m ? m[1].toUpperCase() : "";
  }
  episodeNote(); syncControls(); showError("");
}
async function openFile(f) {
  if (!f) return;
  try {
    if (!/\.(txt|md|csv|tsv|docx|xlsx)$/i.test(f.name)) throw new Error("Use a .txt, .md, .csv, .tsv, .docx or .xlsx file.");
    if (/\.(docx|xlsx)$/i.test(f.name)) {     // Word and Excel files are unpacked by the local server
      const buf = new Uint8Array(await f.arrayBuffer());
      let bin = ""; for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode.apply(null, buf.subarray(i, i + 0x8000));
      loadText((await api("/api/parse", { body: { name: f.name, b64: btoa(bin) } })).text, f.name);
    } else loadText(await f.text(), f.name);    // text files are read right here in the browser
  } catch (e) { showError(e.message); }
}
$("fileIn").onchange = (ev) => { const f = ev.target.files[0]; ev.target.value = ""; openFile(f); };
$("pasteBtn").onclick = async () => {
  try { const t = await navigator.clipboard.readText(); if (!t.trim()) throw new Error("The clipboard has no text."); loadText(t, "script"); }
  catch (e) { showError(e.name === "NotAllowedError" ? "Allow clipboard access when the browser asks, or click in the script box and press Ctrl+V." : e.message); }
};
const box = $("script");
box.addEventListener("paste", (e) => {           // Ctrl+V of a copied file opens it; copied text pastes as usual
  const f = e.clipboardData && [...e.clipboardData.files][0];
  if (f) { e.preventDefault(); openFile(f); return; }
  const t = e.clipboardData && e.clipboardData.getData("text");
  if (t && !box.value.trim() && parseEpisodes(t).length) { e.preventDefault(); loadText(t, "script"); }
});
["dragenter", "dragover"].forEach((n) => box.addEventListener(n, (e) => { e.preventDefault(); box.classList.add("drop"); }));
["dragleave", "drop"].forEach((n) => box.addEventListener(n, () => box.classList.remove("drop")));
box.addEventListener("drop", (e) => { const f = e.dataTransfer && e.dataTransfer.files[0]; if (f) { e.preventDefault(); openFile(f); } });
function pickEpisode(i) { const ep = S.episodes[i]; if (!ep) return; $("script").value = ep.text; S.label = ep.id; $("episode").value = ep.id; episodeNote(); runCheck(); }
function episodeCode() { return $("episode").value.trim(); }
function episodeNote() {
  const ep = episodeCode(), n = $("episodeNote");
  if (ep && !/^[A-Za-z0-9][A-Za-z0-9_-]{0,29}$/.test(ep)) n.textContent = "The episode code may contain only letters, digits, - and _.";
  else if (ep && S.chunksDir) n.textContent = `The finished WAV is also copied to ${S.chunksDir}\\${ep}_audio.wav. A file already there is never replaced without asking.`;
  else if (ep) n.textContent = "To also copy the finished WAV into your video folder, set that folder under Settings, Folders.";
  else n.textContent = "";
}
$("episode").oninput = episodeNote;
$("episodeSel").onchange = (e) => pickEpisode(+e.target.value);

/* ---------- voice-safe check (local, never blocks) ---------- */
let checkTimer = null, lastCheck = { warnings: [] };
function runCheck() { clearTimeout(checkTimer); checkTimer = setTimeout(doCheck, 350); }
async function doCheck() {
  const text = $("script").value;
  if (!text.trim()) { $("scriptMeta").textContent = "0 words"; $("safe").hidden = true; $("estimate").hidden = true; lastCheck = { warnings: [] }; return lastCheck; }
  try {
    const r = await api("/api/check", { body: { text } });
    lastCheck = r;
    $("scriptMeta").textContent = `${r.words} words, ${r.sentences} sentences, ${r.pauses} pause${r.pauses === 1 ? "" : "s"}` + sheetNote(text);
    runEstimate();
    const cloud = currentEngine() && currentEngine().kind === "cloud";
    renderWarnings($("safe"), r.warnings, cloud
      ? "Voice-safe check: review these before sending to the cloud engine."
      : "Voice-safe check: fine for an engine that runs on this PC. These lines would matter for a cloud engine.");
    return r;
  } catch (e) { return lastCheck; }
}
function renderWarnings(box, warnings, heading) {
  box.replaceChildren(); box.hidden = !warnings.length;
  if (!warnings.length) return;
  box.append(el("div", { class: "head", text: heading }));
  for (const w of warnings) {
    const q = el("q"); const i = w.sentence.toLowerCase().indexOf(w.match.toLowerCase());
    if (i >= 0 && w.category !== "money_words") {
      q.append(w.sentence.slice(0, i), el("mark", { text: w.sentence.slice(i, i + w.match.length) }), w.sentence.slice(i + w.match.length));
    } else q.textContent = w.sentence;
    box.append(el("div", { class: "item" + (w.level === "note" ? " note" : "") },
      el("b", { text: `Sentence ${w.index + 1}: ${w.reason}` + (w.category === "money_words" ? ` (${w.match})` : "") +
        (w.level === "note" ? " (already described, low risk)" : "") }), q, el("span", { text: w.suggestion })));
  }
}
$("script").addEventListener("input", () => syncControls());

/* ---------- estimated length and target ---------- */
let estTimer = null;
function runEstimate() { clearTimeout(estTimer); estTimer = setTimeout(doEstimate, 400); }
async function doEstimate() {
  const e = currentEngine(), box = $("estimate"), text = $("script").value;
  if (!e || !text.trim() || !S.voice[e.id]) { box.hidden = true; return; }
  try {
    const r = await api("/api/estimate", { body: { text, engine: e.id, voice: S.voice[e.id], rate: +$("rate").value,
      pause_ms: +$("pause").value, gap_ms: +$("gap").value, target: $("target").value } });
    if (r.empty) { box.hidden = true; return; }
    box.hidden = false; box.classList.toggle("off", r.fit === "long" || r.fit === "short");
    $("estText").textContent = r.message;
    const b = $("estApply"), want = r.suggest_rate;
    b.hidden = !(want && Math.abs(want - +$("rate").value) > 0.004);
    if (!b.hidden) { b.textContent = `Set rate to ${Math.round(want * 100)}%`; b.onclick = () => setSlider("rate", want); }
  } catch (x) { box.hidden = true; }
}
$("target").oninput = () => { store.set("vs-target", $("target").value); runEstimate(); };

/* ---------- presets ---------- */
function renderPresets() {
  const sel = $("presetSel"); sel.replaceChildren(el("option", { value: "", text: "No preset" }));
  for (const p of S.presets) sel.append(el("option", { value: p.name, text: p.name }));
  if (!S.presets.some((p) => p.name === S.preset)) S.preset = "";
  sel.value = S.preset; $("presetDel").hidden = !S.preset;
}
function applyPreset(name, quiet) {
  const p = S.presets.find((x) => x.name === name);
  S.preset = p ? p.name : ""; renderPresets();
  api("/api/presets/last", { body: { name: S.preset } }).catch(() => {});
  if (!p) return;
  const e = S.engines.find((x) => x.id === p.engine);
  if (!e) { if (!quiet) showError(`The preset "${p.name}" uses an engine this copy of the app does not have.`); return; }
  S.engine = e.id; store.set("vs-engine", e.id);
  if (e.voices.some((v) => v.id === p.voice)) { S.voice[e.id] = p.voice; store.set("vs-voice-" + e.id, p.voice); }
  else if (!quiet) showError(`The preset "${p.name}" uses a voice that is hidden or no longer exists. Pick a voice and save the preset again.`);
  for (const [k, v] of Object.entries(p.params || {})) setParam(e, k, v);
  setSlider("rate", p.rate); setSlider("pause", p.pause_ms); setSlider("gap", p.gap_ms);
  $("mp3").checked = !!p.mp3 && !$("mp3").disabled;
  $("target").value = p.target || ""; store.set("vs-target", $("target").value);
  renderEngines(); renderVoices(); renderParams(); syncControls(); runEstimate();
  if (e.kind === "local" && ["idle", "error"].includes(e.status.state)) activate(e.id);
}
$("presetSel").onchange = (ev) => { showError(""); applyPreset(ev.target.value); };
$("presetSave").onclick = async () => {
  const e = currentEngine(); if (!e) return;
  const v = e.voices.find((x) => x.id === S.voice[e.id]);
  const name = prompt("Name for this preset (engine, voice, rate, pauses, MP3 and target length are saved)", S.preset || `${v ? v.label : e.name}`);
  if (!name || !name.trim()) return;
  try {
    const p = await api("/api/presets", { body: { name: name.trim(), engine: e.id, voice: S.voice[e.id], rate: +$("rate").value,
      pause_ms: +$("pause").value, gap_ms: +$("gap").value, mp3: $("mp3").checked, params: paramValues(e), target: $("target").value } });
    S.presets = (await api("/api/presets")).presets; S.preset = p.name; renderPresets(); showError("");
  } catch (x) { showError(x.message); }
};
$("presetDel").onclick = async () => {
  if (!S.preset || !confirm(`Delete the preset "${S.preset}"?`)) return;
  try { await api("/api/presets?name=" + encodeURIComponent(S.preset), { method: "DELETE" });
    S.presets = (await api("/api/presets")).presets; S.preset = ""; renderPresets(); } catch (x) { showError(x.message); }
};

/* ---------- generate / preview ---------- */
function confirmCloud(warnings) {
  return new Promise((resolve) => {
    renderWarnings($("safeList"), warnings, "");
    const d = $("safeDlg");
    $("safeSend").onclick = () => { d.close(); resolve(true); };
    $("safeEdit").onclick = () => { d.close(); resolve(false); };
    d.oncancel = () => resolve(false);
    d.showModal();
  });
}
async function generate(preview) {
  const e = currentEngine(); if (!e || S.job) return;
  showError("");
  const text = $("script").value;
  if (!text.trim()) return showError("Add some text first.");
  if (e.kind === "cloud") {
    clearTimeout(checkTimer);
    const r = await doCheck();
    const check = preview ? r.warnings.filter((w) => w.index === 0) : r.warnings;
    if (check.length && !(await confirmCloud(check))) return;
  }
  try {
    const body = {
      text, engine: e.id, voice: S.voice[e.id], rate: +$("rate").value, pause_ms: +$("pause").value,
      gap_ms: +$("gap").value, preview, mp3: $("mp3").checked, label: S.label, params: paramValues(e),
      episode: preview ? "" : episodeCode(), if_exists: "ask" };
    let job;
    try { job = await api("/api/generate", { body }); }
    catch (x) {
      if (x.status !== 402) throw x;
      if (!confirm(x.message.replace("Confirm the cost to start it.", "") + "\n\nStart it and accept this cost?")) return;
      job = await api("/api/generate", { body: { ...body, confirm_cost: true } });
    }
    watch(job, preview);
  } catch (err) { showError(err.message); }
}
$("genBtn").onclick = () => {
  const n = countClips($("script").value);
  if (n >= 2) {   // a clip sheet: reading it whole would speak the headings and the ids
    alert(`This is a clip sheet with ${n} rows. Use "Generate all ${n} clips" so each row becomes its own file.`);
    return;
  }
  generate(false);
};

/* ---------- all episodes in a file (engines on this PC only) ---------- */
$("allBtn").onclick = async () => {
  const e = currentEngine(); if (!e || S.job || e.kind === "cloud" || S.episodes.length < 2) return;
  showError("");
  const copy = S.chunksDir ? ` Each finished WAV is also copied to the video folder as EPxx_audio.wav; a file already there is kept and the new one is saved as _v2.` : "";
  if (!confirm(`Generate all ${S.episodes.length} episodes in this file with ${e.name}, one after another?${copy}`)) return;
  try {
    const job = await api("/api/generate_all", { body: { text: S.rawText, engine: e.id, voice: S.voice[e.id], rate: +$("rate").value,
      pause_ms: +$("pause").value, gap_ms: +$("gap").value, mp3: $("mp3").checked, params: paramValues(e), deliver: true } });
    S.job = job.id; syncControls(); $("progress").hidden = false;
    const tick = async () => {
      let j; try { j = await api("/api/jobs/" + job.id); } catch (x) { j = { status: "error", error: x.message, total: 1, done: 0, results: [] }; }
      $("barFill").style.width = `${Math.round(100 * (j.done || 0) / Math.max(1, j.total))}%`;
      $("progText").textContent = j.message || "";
      const box = $("batchBox"); box.hidden = false; box.replaceChildren();
      for (const r of j.results || []) {
        const d = r.delivery || {};
        const line = r.state === "done" ? `${fmt(r.duration)}  ${r.wav}` + (d.status === "copied" ? `  |  copied to ${d.path}` : d.status === "error" ? `  |  not copied: ${d.why}` : "") + (r.note ? `  |  ${r.note}` : "")
          : r.state === "error" ? r.error : r.state === "working" ? "Working" : "Waiting";
        box.append(el("div", { class: "b-row" + (r.state === "error" ? " bad" : "") }, el("b", { text: r.episode }), el("span", { text: line })));
      }
      if (j.status === "running") return setTimeout(tick, 700);
      S.job = null; $("progress").hidden = true; syncControls(); refresh().catch(() => {}); loadHistory();
      showError(j.status === "error" ? j.error : (j.message && !j.message.startsWith("All ") ? j.message : ""));
    };
    tick();
  } catch (x) { showError(x.message); }
};
$("previewBtn").onclick = () => generate(true);

function watch(job, preview) {
  S.job = job.id; syncControls();
  $("progress").hidden = false;
  const tick = async () => {
    let j;
    try { j = await api("/api/jobs/" + job.id); } catch (e) { j = { status: "error", error: e.message, total: 1, done: 0 }; }
    $("barFill").style.width = `${Math.round(100 * (j.done || 0) / Math.max(1, j.total))}%`;
    $("progText").textContent = j.message || "";
    if (!preview && j.session) { S.session = j.session; renderSession(j.current); }
    if (j.status === "running") return setTimeout(tick, 500);
    S.job = null; $("progress").hidden = true; syncControls(); refresh().catch(() => {});
    if (j.status === "error") showError(j.error);
    else if (j.message && j.message !== "Done") showError(j.message);
    if (preview && j.session && j.session.sentences[0] && j.session.sentences[0].url) {
      $("previewBox").hidden = false; const a = $("previewAudio"); a.src = j.session.sentences[0].url; a.play().catch(() => {});
    }
    if (!preview && j.session) { S.session = j.session; renderSession(); loadFinal(); loadHistory(); runEstimate();
      if (j.session.delivery && j.session.delivery.status === "exists") askExists(); }
  };
  tick();
}

/* ---------- sentence editor ---------- */
const sentAudio = new Audio();
sentAudio.onended = sentAudio.onpause = () => { S.playing = null; markPlaying(); };
function markPlaying() { document.querySelectorAll(".mini-play").forEach((b) => b.classList.toggle("on", b.dataset.i === String(S.playing))); }
function renderSession(current) {
  const s = S.session; if (!s || s.preview) return;
  $("resultCard").hidden = false;
  const list = $("sentences"); const focused = document.activeElement && document.activeElement.dataset ? document.activeElement.dataset.si : null;
  const drafts = {}; list.querySelectorAll("input[data-si]").forEach((i) => { if (i.dataset.dirty) drafts[i.dataset.si] = i.value; });
  list.replaceChildren();
  $("sentHint").textContent = s.merged
    ? "The cloud engine returned this take as one piece, so sentences cannot be redone one at a time. Press Generate to redo it."
    : "Play each sentence. If one sounds wrong, fix the text if needed and press Regenerate. Only that sentence is redone, then the full file is rebuilt as a new version.";
  for (const x of s.sentences) {
    const input = el("input", { type: "text", value: x.text, "data-si": x.index, "aria-label": `Sentence ${x.index + 1} text` });
    if (drafts[x.index] != null) { input.value = drafts[x.index]; input.dataset.dirty = "1"; }
    input.oninput = () => { input.dataset.dirty = "1"; };
    const working = x.state === "working" || (current === x.index && x.state !== "done");
    const sub = x.error ? el("div", { class: "sub bad", text: x.error })
      : x.flag ? el("div", { class: "sub warn", text: "Possible glitch: " + x.flag })
      : el("div", { class: "sub", text: working ? "Generating" : x.state === "pending" ? "Waiting" : x.state === "merged" ? "Included in the first clip" : `${x.dur}s` });
    const play = el("button", { class: "mini-play", type: "button", "data-i": x.index, "aria-label": `Play sentence ${x.index + 1}`,
      onclick: () => {
        if (!x.url) return;
        if (S.playing === x.index) { sentAudio.pause(); return; }
        $("mainAudio").pause(); sentAudio.src = x.url; sentAudio.play().catch(() => {}); S.playing = x.index; markPlaying();
      } });
    play.innerHTML = '<svg viewBox="0 0 24 24" width="14" height="14"><path fill="currentColor" d="M8 5v14l11-7z"/></svg>';
    play.disabled = !x.url;
    const regen = el("button", { class: "btn small", type: "button", text: "Regenerate",
      onclick: () => regenerate(x.index, input.dataset.dirty ? input.value : null) });
    regen.disabled = !!S.job || s.merged || x.state === "pending" && !x.error;
    const said = x.subs && x.subs.length ? el("div", { class: "said", text: "Said as: " +
      [...new Map(x.subs.map((u) => [u.from + ">" + u.to, `${u.from} \u2192 ${u.to}`])).values()].join(", ") }) : null;
    list.append(el("li", { class: x.error ? "err" : x.flag ? "flag" : "" },
      el("span", { class: "n", text: x.index + 1 }), play, el("div", { class: "txt" }, input, said, sub), regen));
  }
  if (focused != null) { const f = list.querySelector(`input[data-si="${focused}"]`); if (f) f.focus(); }
  markPlaying();
}
async function regenerate(index, text) {
  if (S.job) return;
  showError("");
  const s = S.session;
  if (s.engine_kind === "cloud" && text) {
    const r = await api("/api/check", { body: { text } });
    if (r.warnings.length && !(await confirmCloud(r.warnings))) return;
  }
  try {
    const job = await api(`/api/sessions/${s.id}/regenerate`, { body: { index, text } });
    document.querySelectorAll("#sentences input").forEach((i) => { if (+i.dataset.si === index) delete i.dataset.dirty; });
    watch(job, false);
  } catch (e) { showError(e.message); }
}

/* ---------- player and waveform ---------- */
const main = $("mainAudio");
async function loadFinal() {
  const f = S.session && S.session.final; if (!f) return;
  main.src = f.url;
  $("saveMp3Btn").hidden = !f.mp3; $("saveSrtBtn").hidden = !f.srt; $("deliverBtn").hidden = false;
  $("captionMeta").textContent = f.srt ? `${f.srt}` + (f.srt_words ? `  |  word-by-word captions: ${f.srt_words}` : "") + `  |  ${f.captions || ""}` : (f.captions || "");
  renderDelivery();
  $("resultMeta").textContent = `${f.wav}  |  48 kHz mono WAV, ${fmt(f.duration)}` +
    (f.lufs != null ? `, ${f.lufs} LUFS` : "") + (f.version > 1 ? `, version ${f.version}` : "") + (f.mp3 ? "  |  MP3 saved next to it" : "");
  try {
    const buf = await (await fetch(f.url)).arrayBuffer();
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    const data = (await ctx.decodeAudioData(buf)).getChannelData(0); ctx.close();
    const n = 900, step = Math.max(1, Math.floor(data.length / n)); S.peaks = new Float32Array(n);
    for (let i = 0; i < n; i++) { let m = 0; for (let j = i * step, e = Math.min(data.length, j + step); j < e; j += 8) { const v = Math.abs(data[j]); if (v > m) m = v; } S.peaks[i] = m; }
  } catch (e) { S.peaks = null; }
  drawWave();
}
function drawWave() {
  const c = $("wave"); if (!c || $("resultCard").hidden) return;
  const dpr = window.devicePixelRatio || 1, w = c.clientWidth, h = 96;
  c.width = w * dpr; c.height = h * dpr;
  const g = c.getContext("2d"); g.scale(dpr, dpr); g.clearRect(0, 0, w, h);
  const css = getComputedStyle(document.documentElement);
  const accent = css.getPropertyValue("--accent").trim(), muted = css.getPropertyValue("--muted").trim();
  if (!S.peaks) return;
  const bars = Math.floor(w / 3), pos = main.duration ? main.currentTime / main.duration : 0;
  const max = Math.max(0.05, ...S.peaks);
  for (let i = 0; i < bars; i++) {
    const p = S.peaks[Math.floor(i / bars * S.peaks.length)] / max, bh = Math.max(2, p * (h - 8));
    g.fillStyle = i / bars < pos ? accent : muted;
    g.globalAlpha = i / bars < pos ? 1 : 0.55;
    g.fillRect(i * 3, (h - bh) / 2, 2, bh);
  }
  g.globalAlpha = 1;
}
function tickTime() {
  $("time").textContent = `${fmt(main.currentTime)} / ${fmt(main.duration || (S.session && S.session.final && S.session.final.duration))}`;
  $("playIcon").setAttribute("d", main.paused ? "M8 5v14l11-7z" : "M6 5h4v14H6zm8 0h4v14h-4z");
  drawWave();
}
main.ontimeupdate = main.onplay = main.onpause = main.onloadedmetadata = main.onended = tickTime;
$("playBtn").onclick = () => { sentAudio.pause(); main.paused ? main.play().catch(() => {}) : main.pause(); };
document.querySelector(".wave-wrap").onclick = (e) => {
  if (!main.duration) return; const r = $("wave").getBoundingClientRect();
  main.currentTime = Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)) * main.duration;
};
window.addEventListener("resize", drawWave);
(function raf() { if (!main.paused) drawWave(); requestAnimationFrame(raf); })();

async function saveAs(fmtName) {
  const f = S.session && S.session.final; if (!f) return;
  const name = fmtName === "mp3" ? f.name.replace(/\.wav$/, ".mp3") : f.name;
  const url = `/api/sessions/${S.session.id}/final?fmt=${fmtName}`;
  try {
    if (window.showSaveFilePicker) {
      const h = await window.showSaveFilePicker({ suggestedName: name,
        types: [{ description: fmtName.toUpperCase() + " audio", accept: { [fmtName === "mp3" ? "audio/mpeg" : "audio/wav"]: ["." + fmtName] } }] });
      const w = await h.createWritable(); await w.write(await (await fetch(url)).blob()); await w.close();
    } else { const a = el("a", { href: url, download: name }); document.body.append(a); a.click(); a.remove(); }
  } catch (e) { if (e.name !== "AbortError") showError(e.message); }
}
function renderDelivery() {
  const d = S.session && S.session.delivery, m = $("deliverMeta");
  m.textContent = !d || d.status === "off" ? "" : d.status === "copied" ? `Copied to the video folder: ${d.path}` + (d.replaced ? " (the old file was replaced)" : "")
    : d.status === "exists" ? `Not copied yet: ${d.target} is already there. Press Copy to video folder to choose what to do.`
    : d.status === "skipped" ? "Not copied to the video folder (you chose to leave the existing file alone)." : `Not copied to the video folder: ${d.why}`;
}
async function deliver(mode, episode) {
  try { S.session = await api(`/api/sessions/${S.session.id}/deliver`, { body: { mode, episode } }); renderDelivery();
    if (S.session.delivery && S.session.delivery.status === "exists") askExists(); }
  catch (e) { showError(e.message); }
}
function askExists() {
  const d = S.session.delivery, dlg = $("existsDlg");
  $("existsText").textContent = `${d.target} already exists. Nothing has been replaced. You can keep it and save this take beside it as ${d.suggest}, replace it with this take, or leave the folder as it is.`;
  $("existsKeep").textContent = `Keep both: save as ${d.suggest}`;
  $("existsKeep").onclick = () => { dlg.close(); deliver("version"); };
  $("existsReplace").onclick = () => { dlg.close(); deliver("overwrite"); };
  $("existsSkip").onclick = () => { dlg.close(); deliver("skip"); };
  if (!dlg.open) dlg.showModal();
}
$("deliverBtn").onclick = () => {
  if (!S.session) return; showError("");
  const ep = episodeCode() || S.session.episode;
  if (!S.chunksDir) return showError("Set the video folder first: Settings, Folders.");
  if (!ep) return showError("Type the episode code (for example EP22) in the Episode box under the script, then press Copy to video folder again.");
  deliver("ask", ep);
};
$("saveSrtBtn").onclick = () => { const f = S.session && S.session.final; if (!f || !f.srt) return;
  const a = el("a", { href: `/api/sessions/${S.session.id}/final?fmt=srt`, download: f.name.replace(/\.wav$/, ".srt") }); document.body.append(a); a.click(); a.remove(); };
$("saveAsBtn").onclick = () => saveAs("wav");
$("saveMp3Btn").onclick = () => saveAs("mp3");
$("openFolderBtn").onclick = () => S.session && api(`/api/sessions/${S.session.id}/open`, { method: "POST" }).catch((e) => showError(e.message));

/* ---------- history ---------- */
// The list is filtered, sorted and cut into pages by the app, so only one page is ever drawn.
const H = { page: 1 };
const H_FIELDS = ["hQ", "hKind", "hEngine", "hVoice", "hSeries", "hSince", "hFiles", "hSort", "hPer"];
const H_DEFAULT = { hQ: "", hKind: "", hEngine: "", hVoice: "", hSeries: "", hSince: "all", hFiles: "all", hSort: "newest", hPer: "25" };
function hLoadPrefs() {
  let saved = {}; try { saved = JSON.parse(store.get("vs-history-filters") || "{}"); } catch (e) { saved = {}; }
  for (const id of H_FIELDS) H[id] = saved[id] !== undefined ? saved[id] : H_DEFAULT[id];
  for (const id of H_FIELDS) if (!["hEngine", "hVoice", "hSeries"].includes(id)) $(id).value = H[id];
}
function hSavePrefs() { const o = {}; for (const id of H_FIELDS) o[id] = H[id]; store.set("vs-history-filters", JSON.stringify(o)); }
function fillSelect(id, label, counts) {
  const sel = $(id), want = H[id];
  sel.replaceChildren(el("option", { value: "", text: label }));
  for (const [name, n] of Object.entries(counts || {})) sel.append(el("option", { value: name, text: `${name} (${n})` }));
  sel.value = Object.prototype.hasOwnProperty.call(counts || {}, want) ? want : "";
  H[id] = sel.value;
}
function dayLabel(d) {
  const day = new Date(d.getFullYear(), d.getMonth(), d.getDate()), now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const diff = Math.round((today - day) / 86400000);
  if (diff === 0) return "Today";
  if (diff === 1) return "Yesterday";
  return d.toLocaleDateString([], { weekday: "short", day: "numeric", month: "short", year: d.getFullYear() === now.getFullYear() ? undefined : "numeric" });
}
const KIND_TEXT = { clip: "Clip", episode: "Episode", script: "Script", preview: "Preview" };
async function loadHistory() {
  if (H.hQ === undefined) hLoadPrefs();
  const qs = new URLSearchParams({ q: H.hQ, kind: H.hKind, engine: H.hEngine, voice: H.hVoice, series: H.hSeries, since: H.hSince,
    files: H.hFiles, sort: H.hSort, page: H.page, per: H.hPer });
  let r; try { r = await api("/api/history/page?" + qs); } catch (e) { showError(e.message); return; }
  H.page = r.page;
  fillSelect("hEngine", "All engines", r.facets.engines);
  fillSelect("hVoice", "All voices", r.facets.voices);
  fillSelect("hSeries", "All series", r.facets.series);
  $("hSeries").hidden = !Object.keys(r.facets.series || {}).length;
  const box = $("history"); box.replaceChildren();
  const filtered = r.total !== r.total_all;
  $("histCount").textContent = r.total_all ? (filtered ? `${r.total} of ${r.total_all}` : `${r.total_all} item${r.total_all === 1 ? "" : "s"}`) : "";
  $("hClear").hidden = !H_FIELDS.some((id) => id !== "hPer" && id !== "hSort" && H[id] !== H_DEFAULT[id]);
  if (!r.items.length) {
    box.append(el("p", { class: "hint", text: r.total_all ? "Nothing matches these filters." : "Nothing generated yet." }));
    $("hPager").hidden = true; return;
  }
  const byDate = !["name", "longest", "shortest"].includes(H.hSort);
  let lastDay = "";
  for (const h of r.items) {
    const d = new Date(h.date);
    if (byDate) {
      const lab = dayLabel(d);
      if (lab !== lastDay) { box.append(el("div", { class: "h-day", text: lab })); lastDay = lab; }
    }
    const acts = el("div", { class: "row" });
    if (h.exists) acts.append(el("a", { href: `/api/sessions/${h.id}/final?fmt=wav`, text: "WAV", download: "" }));
    if (h.exists && h.mp3) acts.append(el("a", { href: `/api/sessions/${h.id}/final?fmt=mp3`, text: "MP3", download: "" }));
    if (h.editable) acts.append(el("button", { class: "btn small", type: "button", text: "Open", onclick: async () => {
      try { S.session = await api("/api/sessions/" + h.id); renderSession(); await loadFinal(); $("resultCard").scrollIntoView({ behavior: "smooth" }); }
      catch (e) { showError(e.message); } } }));
    const when = byDate ? d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })
      : d.toLocaleString([], { dateStyle: "medium", timeStyle: "short" });
    box.append(el("div", { class: "h-row" + (h.exists ? "" : " gone") },
      el("div", { class: "when" }, el("span", { class: "kind k-" + h.kind, text: KIND_TEXT[h.kind] || h.kind }), el("span", { text: when })),
      el("div", {}, el("div", { class: "ex", title: h.excerpt, text: (h.label !== "script" ? h.label + ": " : "") + h.excerpt }),
        el("div", { class: "who", text: `${h.engine}, ${h.voice}, ${fmt(h.duration)}  |  ${h.exists ? h.wav : "file moved or deleted"}` })),
      acts));
  }
  $("hPager").hidden = r.pages <= 1 && r.total <= 25;
  $("hPrev").disabled = r.page <= 1; $("hNext").disabled = r.page >= r.pages;
  const from = (r.page - 1) * r.per + 1, to = Math.min(r.total, r.page * r.per);
  $("hPageText").textContent = `${from}-${to} of ${r.total}  |  page ${r.page} of ${r.pages}`;
}
let hTimer = null;
function hChanged(id, value, wait) {
  H[id] = value; H.page = 1; hSavePrefs();
  clearTimeout(hTimer); hTimer = setTimeout(() => loadHistory(), wait || 0);
}
$("hQ").oninput = () => hChanged("hQ", $("hQ").value, 300);
for (const id of ["hKind", "hEngine", "hVoice", "hSeries", "hSince", "hFiles", "hSort", "hPer"]) $(id).onchange = () => hChanged(id, $(id).value);
$("hClear").onclick = () => {
  for (const id of H_FIELDS) if (id !== "hPer" && id !== "hSort") H[id] = H_DEFAULT[id];
  for (const id of H_FIELDS) if (!["hEngine", "hVoice", "hSeries"].includes(id)) $(id).value = H[id];
  H.page = 1; hSavePrefs(); loadHistory();
};
$("hPrev").onclick = () => { H.page = Math.max(1, H.page - 1); loadHistory().then(() => $("history").scrollIntoView({ block: "start", behavior: "smooth" })); };
$("hNext").onclick = () => { H.page += 1; loadHistory().then(() => $("history").scrollIntoView({ block: "start", behavior: "smooth" })); };

/* ---------- settings ---------- */
function openSettings(tab) { showTab(tab || "general"); renderVoiceToggles(); renderPron(S.pron); $("chunksDir").value = S.chunksDir; loadMcp(); loadCloud(); loadClean(); $("settingsDlg").showModal(); }

// Claude Desktop connection (Settings, General)
const mcpMsg = (t) => { $("mcpMsg").textContent = t; };
function drawMcp(s) {
  $("mcpConnect").hidden = false;
  $("mcpDisconnect").hidden = !s.connected;
  if (!s.readable) { $("mcpState").textContent = "Claude's settings file cannot be read, so it was left alone."; $("mcpConnect").hidden = true; }
  else if (s.connected) $("mcpState").textContent = "Connected to Claude Desktop.";
  else if (s.needs_update) $("mcpState").textContent = "Connected, but to an older copy of Voice Studio. Connect again to fix it.";
  else $("mcpState").textContent = "Not connected yet.";
  $("mcpConnect").textContent = s.connected ? "Reconnect" : "Connect to Claude";
}
async function loadMcp() {
  try { drawMcp(await api("/api/mcp")); } catch (e) { $("mcpState").textContent = e.message; }
  try {
    const c = await api("/api/mcp/connectors");
    const box = $("mcpConn"); box.textContent = c.message; box.classList.toggle("warn", c.stale);
  } catch (e) { $("mcpConn").textContent = ""; }
}
$("mcpTest").onclick = async () => {
  const box = $("mcpTestOut"); box.hidden = false; box.replaceChildren(el("div", { text: "Testing the connector. This takes a few seconds." }));
  $("mcpTest").disabled = true;
  try {
    const r = await api("/api/mcp/test", { body: {} });
    box.replaceChildren(...r.steps.map((st) => el("div", { class: "b-row" + (st.ok ? "" : " bad") },
      el("b", { text: (st.ok ? "OK  " : "FAILED  ") + st.step }), el("span", { text: st.detail || "" }))),
      el("p", { class: "hint", text: r.message }));
  } catch (e) { box.replaceChildren(el("div", { class: "b-row bad", text: e.message })); }
  finally { $("mcpTest").disabled = false; loadMcp(); }
};

// Azure usage and the confirm limit (Settings, General)
async function loadCloud() {
  try {
    const u = await api("/api/cloud/usage");
    const sent = `This month this app has sent ${u.month_used.toLocaleString()} characters to Azure`;
    const cost = (u.month_used * u.prices.neural / 1e6);
    $("cloudUse").textContent = (u.plan === "free"
      ? `${sent} (${Math.max(0, u.free_monthly - u.month_used).toLocaleString()} of the ${u.free_monthly.toLocaleString()} free neural characters left). `
      : `${sent} (${cost >= 0.01 ? "about $" + cost.toFixed(2) : cost > 0 ? "under $0.01" : "$0"} at the neural list price; the Standard plan bills from the first character). `) +
      `List prices: $${u.prices.neural} per million characters, $${u.prices.hd} for HD voices. Counted on this PC only; your Azure bill is the final word.`;
    $("cloudLimit").value = u.confirm_limit;
  } catch (e) { $("cloudUse").textContent = e.message; }
}
$("azPlan").onchange = async () => {
  try { await api("/api/cloud/plan", { body: { plan: $("azPlan").value } }); S.plan = $("azPlan").value; loadCloud(); runEstimate();
    azMsg($("azPlan").value === "free" ? "Plan saved: Free. Estimates count down the 500,000 free characters." : "Plan saved: Standard. Estimates show the full cost.");
  } catch (e) { azMsg(e.message); }
};

// More Azure voices (Settings, Voices)
const AZV = { rows: [], picked: new Set() };
const azvMsg = (t) => { $("azVoicesMsg").textContent = t; };
function drawAzv() {
  const q = $("azvQ").value.trim().toLowerCase(), lang = $("azvLang").value, only = $("azvShow").value === "added";
  const rows = AZV.rows.filter((v) => (!lang || v.lang.toLowerCase().startsWith(lang)) && (!only || AZV.picked.has(v.id))
    && (!q || `${v.label} ${v.note} ${v.name}`.toLowerCase().includes(q)));
  const box = $("azvList"); box.replaceChildren();
  for (const v of rows.slice(0, 150)) {
    const cb = el("input", { type: "checkbox", value: v.id });
    cb.checked = v.builtin || AZV.picked.has(v.id); cb.disabled = v.builtin;
    cb.onchange = () => { if (cb.checked) AZV.picked.add(v.id); else AZV.picked.delete(v.id); azvMsg(`${AZV.picked.size} picked. Save to keep them.`); };
    box.append(el("label", {}, cb, el("span", { text: v.label }), el("small", { text: (v.builtin ? "built in, " : "") + v.note })));
  }
  if (rows.length > 150) box.append(el("p", { class: "hint", text: `Showing 150 of ${rows.length}. Search to narrow the list.` }));
  if (!rows.length) box.append(el("p", { class: "hint", text: "No voice matches." }));
}
$("azVoicesLoad").onclick = async () => {
  azvMsg("Loading Azure's voice list");
  try {
    const r = await api("/api/azure/voices");
    AZV.rows = r.voices; AZV.picked = new Set(r.added);
    $("azVoicesBox").hidden = false; drawAzv();
    azvMsg(`${r.voices.length} voices in your region. ${r.added.length} picked.`);
  } catch (e) { azvMsg(e.message); }
};
for (const id of ["azvQ", "azvLang", "azvShow"]) $(id).oninput = drawAzv;
$("azVoicesSave").onclick = async () => {
  try {
    const r = await api("/api/azure/voices", { body: { ids: [...AZV.picked] } });
    azvMsg(`Saved. ${r.count} extra Azure voice${r.count === 1 ? "" : "s"} now in the voice list.`);
    await refresh(); renderVoiceToggles();
  } catch (e) { azvMsg(e.message); }
};

$("cloudLimitSave").onclick = async () => {
  try { const r = await api("/api/cloud/settings", { body: { value: Math.max(0, parseInt($("cloudLimit").value || "0", 10)) } });
    $("cloudLimit").value = r.confirm_limit;
    $("cloudMsg").textContent = r.confirm_limit ? `A cloud run above ${r.confirm_limit.toLocaleString()} characters now asks first.` : "Cloud runs no longer ask about cost first.";
  } catch (e) { $("cloudMsg").textContent = e.message; }
};

// Old backups (Settings, General)
async function loadClean() {
  const keep = Math.max(1, parseInt($("keepBackups").value || S.keepBackups || 5, 10));
  try {
    const r = await api("/api/housekeeping?keep=" + keep);
    $("cleanInfo").textContent = r.items.length ? `${r.items.length} old backup(s), ${r.total_mb} MB, can be removed.` : "Nothing to clean up.";
    $("cleanRun").disabled = !r.items.length;
    return r;
  } catch (e) { $("cleanInfo").textContent = e.message; return null; }
}
$("keepBackups").onchange = () => loadClean();
$("cleanRun").onclick = async () => {
  const keep = Math.max(1, parseInt($("keepBackups").value || "5", 10));
  const r = await loadClean();
  if (!r || !r.items.length) return;
  const list = r.items.slice(0, 8).map((i) => `- ${i.what}: ${i.path} (${i.mb} MB)`).join("\n");
  if (!confirm(`Delete ${r.items.length} old backup(s), ${r.total_mb} MB? The newest ${keep} of each kind are kept.\n\n${list}` +
    (r.items.length > 8 ? `\n...and ${r.items.length - 8} more` : "") + "\n\nThey are deleted for good, not moved to the Recycle Bin.")) return;
  try {
    const out = await api("/api/housekeeping", { body: { value: keep } });
    $("cleanMsg").textContent = out.failed.length ? `Deleted ${out.deleted.length}. Could not delete: ${out.failed.join("; ")}` : `Deleted ${out.deleted.length} old backup(s).`;
    S.keepBackups = keep;
  } catch (e) { $("cleanMsg").textContent = e.message; }
  loadClean();
};
$("mcpConnect").onclick = async () => {
  mcpMsg("Connecting");
  try { const r = await api("/api/mcp/connect", { body: {} }); drawMcp(r); mcpMsg(r.message); }
  catch (e) { mcpMsg(e.message); }
};
$("mcpExtension").onclick = async () => {
  mcpMsg("Opening the extension");
  try { const r = await api("/api/mcp/extension", { body: {} }); mcpMsg(r.message); }
  catch (e) { mcpMsg(e.message); }
};
$("mcpDisconnect").onclick = async () => {
  if (!confirm("Disconnect Claude Desktop from Voice Studio? Claude will no longer be able to use it until you connect again.")) return;
  try { const r = await api("/api/mcp/disconnect", { method: "POST" }); drawMcp(r); mcpMsg(r.message); }
  catch (e) { mcpMsg(e.message); }
};
$("settingsBtn").onclick = () => openSettings();
function showTab(name) {
  document.querySelectorAll("#settingsDlg .tab").forEach((t) => t.classList.toggle("sel", t.dataset.tab === name));
  document.querySelectorAll("#settingsDlg .pane").forEach((p) => { p.hidden = p.dataset.pane !== name; });
}
document.querySelectorAll("#settingsDlg .tab").forEach((t) => { t.onclick = () => showTab(t.dataset.tab); });
function renderVoiceToggles() {
  const box = $("voiceToggles"); box.replaceChildren();
  for (const e of S.engines) {
    if (!e.all_voices || !e.all_voices.length) continue;
    const list = el("div", { class: "vt-list" });
    for (const v of e.all_voices) {
      const cb = el("input", { type: "checkbox", "data-engine": e.id, value: v.id }); cb.checked = !v.hidden; cb.onchange = saveVoices;
      list.append(el("label", {}, cb, el("span", { text: v.label }), el("small", { text: v.note || "" })));
    }
    box.append(el("div", { class: "vt-group" }, el("h3", { text: e.name }), list));
  }
}
async function saveVoices() {
  const hidden = {};
  $("voiceToggles").querySelectorAll("input[type=checkbox]").forEach((c) => { if (!c.checked) (hidden[c.dataset.engine] = hidden[c.dataset.engine] || []).push(c.value); });
  try { await api("/api/settings/voices", { body: { hidden } }); const n = Object.values(hidden).reduce((a, x) => a + x.length, 0);
    $("voicesMsg").textContent = n ? `Saved. ${n} voice${n === 1 ? " is" : "s are"} hidden.` : "Saved. Every voice is shown."; await refresh(); renderVoiceToggles(); }
  catch (e) { $("voicesMsg").textContent = e.message; }
}
$("voicesAll").onclick = () => { $("voiceToggles").querySelectorAll("input[type=checkbox]").forEach((c) => { c.checked = true; }); saveVoices(); };
function pronRow(w, t) {
  const row = el("div", { class: "pron-row" }, el("input", { type: "text", value: w || "", maxlength: 60, "aria-label": "Written as" }),
    el("input", { type: "text", value: t || "", maxlength: 120, "aria-label": "Say as" }));
  row.append(el("button", { class: "icon-btn", type: "button", title: "Remove", "aria-label": "Remove", text: "\u00d7", onclick: () => row.remove() }));
  return row;
}
function renderPron(rows) { const box = $("pronRows"); box.replaceChildren(); for (const [w, t] of rows || []) box.append(pronRow(w, t)); }
$("pronAdd").onclick = () => { const r = pronRow("", ""); $("pronRows").append(r); r.querySelector("input").focus(); };
$("pronSave").onclick = async () => {
  const rows = [...$("pronRows").querySelectorAll(".pron-row")].map((r) => [...r.querySelectorAll("input")].map((i) => i.value.trim())).filter((r) => r[0] && r[1]);
  try { S.pron = (await api("/api/settings/pronunciations", { body: { rows } })).rows; renderPron(S.pron); $("pronMsg").textContent = `Saved ${S.pron.length} word${S.pron.length === 1 ? "" : "s"}. Used from the next generation on.`; runEstimate(); }
  catch (e) { $("pronMsg").textContent = e.message; }
};
$("pronReset").onclick = async () => { if (!confirm("Replace the list with the starting list? Words you added are removed.")) return;
  try { S.pron = (await api("/api/settings/pronunciations/reset", { method: "POST" })).rows; renderPron(S.pron); $("pronMsg").textContent = "Back to the starting list."; } catch (e) { $("pronMsg").textContent = e.message; } };
$("chunksSave").onclick = async () => {
  try { S.chunksDir = (await api("/api/settings/folders", { body: { chunks_dir: $("chunksDir").value } })).chunks_dir;
    $("chunksMsg").textContent = S.chunksDir ? "Saved. The folder is created the first time a file is copied there." : "Saved. Copying to a video folder is off."; episodeNote(); }
  catch (e) { $("chunksMsg").textContent = e.message; }
};
$("quitBtn").onclick = async () => { if (confirm("Stop Voice Studio?")) { await api("/api/quit", { method: "POST" }).catch(() => {}); document.body.innerHTML = '<p style="padding:40px">Voice Studio has stopped. You can close this tab.</p>'; } };
const azMsg = (t) => { $("azMsg").textContent = t; };
$("azSave").onclick = async () => {
  try { await api("/api/settings/azure", { body: { key: $("azKey").value || null, region: $("azRegion").value || null } });
    $("azKey").value = ""; azMsg("Saved to Windows Credential Manager."); refresh(); } catch (e) { azMsg(e.message); }
};
$("azTest").onclick = async () => {
  azMsg("Testing");
  try { const r = await api("/api/settings/azure/test", { body: { key: $("azKey").value || null, region: $("azRegion").value || null } }); azMsg(r.message); }
  catch (e) { azMsg(e.message); }
};
$("azForget").onclick = async () => { if (!confirm("Remove the Azure key and region from Credential Manager?")) return;
  await api("/api/settings/azure", { method: "DELETE" }); azMsg("Removed."); refresh(); };
const upMsg = (t) => { $("upMsg").textContent = t; };
$("upSave").onclick = async () => {
  try { await api("/api/update/settings", { body: { repo: $("upRepo").value, auto_check: $("upAuto").checked, auto_install: $("upInstall").checked } }); S.autoInstall = $("upInstall").checked; upMsg("Saved."); }
  catch (e) { upMsg(e.message); }
};
async function checkUpdate(force) {
  try {
    const r = await api("/api/update/check" + (force ? "?force=true" : ""));
    if (r.error) { if (force) upMsg(r.error); return; }
    if (!r.configured) { if (force) upMsg("Add the repository first, then check again."); return; }
    if (r.skipped) return;
    $("upApply").hidden = !r.newer;
    const pill = $("updatePill"); pill.hidden = !r.newer;
    if (r.newer) { pill.textContent = `Update ${r.latest} available`; upMsg(`Version ${r.latest} is available (you have ${r.current}). ${r.notes || ""}`); }
    else if (force) upMsg(`You have the latest version (${r.current}).`);
    return r;
  } catch (e) { if (force) upMsg(e.message); }
}
$("upCheck").onclick = () => checkUpdate(true);
async function restartInto(version) {             // ask the app to restart, then reload this page when the new one answers
  await api("/api/restart", { method: "POST" }).catch(() => {});
  for (let i = 0; i < 90; i++) {
    await new Promise((r) => setTimeout(r, 1000));
    try { const st = await (await fetch("/api/state")).json(); if (!version || st.version === version) { location.reload(); return; } } catch (e) { /* not up yet */ }
  }
}
async function autoUpdate(r) {                    // start-up only: never in the middle of a session
  const key = "vs-autoupdate-" + r.latest, last = +(store.get(key) || 0);
  if (Date.now() - last < 6 * 3600 * 1000) return;          // a failed try is not repeated for 6 hours
  store.set(key, String(Date.now()));
  const pill = $("updatePill"); pill.hidden = false; pill.textContent = `Installing update ${r.latest}...`;
  showError(`Voice Studio is updating itself to ${r.latest} and will restart in a moment. The old files are backed up first.`);
  try {
    const out = await api("/api/update/apply", { method: "POST" });
    if (!out.updated) { showError(""); return; }
    upMsg(out.message + (out.backup ? ` Backup: ${out.backup}` : ""));
    pill.textContent = "Restarting"; await restartInto(r.latest);
  } catch (e) { pill.textContent = `Update ${r.latest} available`; showError(`The automatic update did not finish: ${e.message} You can retry under Settings, General, Updates.`); }
}
$("updatePill").onclick = () => openSettings("general");
$("upApply").onclick = async () => {
  if (!confirm("Install the update now? The current app files are backed up first, then replaced. You will need to restart Voice Studio.")) return;
  upMsg("Downloading and installing");
  try { const r = await api("/api/update/apply", { method: "POST" }); upMsg(r.message + (r.backup ? ` Backup: ${r.backup}` : "")); $("upApply").hidden = true; $("updatePill").hidden = true;
    if (r.updated && confirm(`Updated to ${r.to}. Restart Voice Studio now?`)) { upMsg("Restarting"); restartInto(r.to); } }
  catch (e) { upMsg(e.message); }
};

/* ---------- A/B compare ---------- */
function renderCompare() {
  const box = $("cmpRows"); if (!box) return;
  if (!S.cmp.length) { try { S.cmp = JSON.parse(store.get("vs-cmp") || "[]"); } catch (x) { S.cmp = []; } }
  while (S.cmp.length < 3) S.cmp.push({ engine: "", voice: "", opt: "" });
  box.replaceChildren();
  S.cmp.forEach((row, i) => {
    const eSel = el("select", { "aria-label": `Compare ${i + 1} engine` }, el("option", { value: "", text: i ? "None" : "Choose engine" }));
    for (const e of S.engines) if (!["missing", "unconfigured"].includes(e.status.state)) eSel.append(el("option", { value: e.id, text: e.name }));
    const e = S.engines.find((x) => x.id === row.engine && eSel.querySelector(`option[value="${x.id}"]`));
    eSel.value = e ? e.id : ""; if (!e) row.engine = "";
    const vSel = el("select", { "aria-label": `Compare ${i + 1} voice` }), oSel = el("select", { "aria-label": `Compare ${i + 1} option` });
    const selParam = e && e.params.find((p) => p.type === "select");
    if (e) {
      for (const v of e.voices) vSel.append(el("option", { value: v.id, text: v.label }));
      if (!e.voices.some((v) => v.id === row.voice)) row.voice = e.voices[0] ? e.voices[0].id : "";
      vSel.value = row.voice;
      if (selParam) {
        for (const o of selParam.options) oSel.append(el("option", { value: o.id, text: o.label }));
        if (!selParam.options.some((o) => o.id === row.opt)) row.opt = paramValues(e)[selParam.id];
        oSel.value = row.opt;
      }
    }
    vSel.disabled = !e; oSel.disabled = !selParam; if (!selParam) oSel.append(el("option", { text: e ? "No extra option" : "" }));
    const save = () => store.set("vs-cmp", JSON.stringify(S.cmp));
    eSel.onchange = () => { row.engine = eSel.value; row.voice = ""; row.opt = ""; save(); renderCompare(); };
    vSel.onchange = () => { row.voice = vSel.value; save(); };
    oSel.onchange = () => { row.opt = oSel.value; save(); };
    box.append(el("div", { class: "cmp-row" }, el("span", { class: "n", text: "ABC"[i] }), eSel, vSel, oSel));
  });
}
$("cmpBtn").onclick = async () => {
  if (S.job) return;
  const msg = (t) => { $("cmpMsg").textContent = t || ""; };
  const text = $("script").value;
  if (!text.trim()) return msg("Add some text first.");
  const choices = [];
  for (const row of S.cmp) {
    const e = S.engines.find((x) => x.id === row.engine); if (!e || !row.voice) continue;
    const params = paramValues(e), sp = e.params.find((p) => p.type === "select");
    if (sp && row.opt) params[sp.id] = row.opt;
    choices.push({ engine: e.id, voice: row.voice, params, cloud: e.kind === "cloud" });
  }
  if (!choices.length) return msg("Choose at least one engine and voice.");
  if (choices.some((c) => c.cloud)) {
    clearTimeout(checkTimer); const r = await doCheck();
    const w = r.warnings.filter((x) => x.index < 2);
    if (w.length && !(await confirmCloud(w))) return;
  }
  try {
    const job = await api("/api/compare", { body: { text, choices, rate: +$("rate").value, pause_ms: +$("pause").value, gap_ms: +$("gap").value } });
    S.job = job.id; syncControls(); $("cmpResults").replaceChildren();
    const tick = async () => {
      let j; try { j = await api("/api/jobs/" + job.id); } catch (e) { j = { status: "error", message: e.message, results: [] }; }
      msg(j.status === "running" ? j.message : j.status === "error" ? j.message : `Compared: "${j.text}"`);
      const box = $("cmpResults"); box.replaceChildren();
      (j.results || []).forEach((r, i) => {
        const right = r.state === "done" ? el("audio", { controls: "", src: r.url, preload: "auto" })
          : el("span", { class: r.state === "error" ? "error" : "hint", text: r.state === "error" ? r.error : "Waiting" });
        box.append(el("div", { class: "cmp-res" }, el("div", {}, el("b", { text: "ABC"[i] + "  " }), document.createTextNode(r.label)), right));
      });
      if (j.status === "running") return setTimeout(tick, 700);
      S.job = null; syncControls(); refresh().catch(() => {});
    };
    tick();
  } catch (e) { msg(e.message); }
};

/* ---------- voice profiles ---------- */
const REC = { ctx: null, stream: null, node: null, src: null, chunks: [], t0: 0, timer: null, token: null, url: null, mode: { kind: "new" } };
const profMsg = (t) => { const e = $("profMsg"); e.textContent = t || ""; e.hidden = !t; };
function openProfiles() { $("passage").textContent = S.prof.passage; $("consentText").textContent = S.prof.consent; setRecMode({ kind: "new" }); loadProfiles(); $("profilesDlg").showModal(); }
$("profilesBtn").onclick = openProfiles;
$("profClose").onclick = () => { stopRec(true); $("profilesDlg").close(); };
$("profilesDlg").addEventListener("close", () => stopRec(true));
// Voice profiles: several takes each; Chatterbox hears the best 10 seconds, OpenVoice hears every take.
const PROF_SAMPLE_ENGINES = () => (S.allEngines || S.engines).filter((e) => e.uses_profiles && e.status.state !== "missing");
function setRecMode(mode) {
  REC.mode = mode; resetRec();
  const named = mode.kind === "new";
  $("recTitle").textContent = named ? "Create voice profile" : mode.kind === "add" ? `Add a take to "${mode.name}"` : `Re-record "${mode.name}"`;
  $("recIntro").textContent = named ? "Read this passage in your normal speaking voice, in a quiet room, about a hand's width from the microphone (about 20 seconds):"
    : mode.kind === "add" ? "Read the passage again, the same way, in the same room and with the same microphone. Each take adds to the profile."
    : "This replaces every take of this profile. Its name stays, so presets that use it keep working.";
  $("profNameRow").hidden = !named; $("recCancel").hidden = named;
  $("profSave").textContent = named ? "Save profile" : mode.kind === "add" ? "Add take" : "Replace recording";
  if (!named) $("recTitle").scrollIntoView({ behavior: "smooth", block: "start" });
}
$("recCancel").onclick = () => setRecMode({ kind: "new" });
async function runSample(p, eng, slot) {
  slot.replaceChildren(el("span", { class: "hint", text: `${eng.name}: making the sample (the first one can take a minute while the engine loads)` }));
  try {
    const r = await api(`/api/profiles/${p.id}/sample`, { body: { engine: eng.id } });
    slot.replaceChildren(el("span", { class: "lab", text: eng.name + " sample" }), el("audio", { controls: "", src: r.url }));
  } catch (e) { slot.replaceChildren(el("span", { class: "hint", text: `${eng.name}: ${e.message}` })); }
}
async function runSamples(p, box) {
  for (const eng of PROF_SAMPLE_ENGINES()) {
    let slot = box.querySelector(`[data-sample="${eng.id}"]`);
    if (!slot) { slot = el("div", { class: "prof-audio" }); slot.dataset.sample = eng.id; box.append(slot); }
    await runSample(p, eng, slot);
  }
}
async function loadProfiles(sampleFor) {
  const rows = await api("/api/profiles"), box = $("profList"); box.replaceChildren();
  if (!rows.length) box.append(el("p", { class: "hint", text: "No voice profiles yet. You can make as many as you like, for example one for narration and one for a calmer read." }));
  for (const p of rows) {
    const t = Date.now(), cb = p.chatterbox || {};
    const samples = el("div", { class: "prof-samples" });
    for (const id of p.samples || []) {
      const eng = (S.allEngines || S.engines).find((e) => e.id === id);
      const slot = el("div", { class: "prof-audio" }, el("span", { class: "lab", text: (eng ? eng.name : id) + " sample" }),
        el("audio", { controls: "", preload: "none", src: `/api/profiles/${p.id}/sample/${id}?t=${t}` }));
      slot.dataset.sample = id; samples.append(slot);
    }
    const takes = el("div", { class: "prof-takes" });
    for (const tk of p.takes || []) {
      takes.append(el("div", { class: "prof-take" },
        el("span", { class: "lab", text: `Take ${tk.n}, ${tk.duration}s` + (cb.take === tk.n ? "  (Chatterbox uses this one)" : "") }),
        el("audio", { controls: "", preload: "none", src: `/api/profiles/${p.id}/takes/${tk.n}/audio?t=${t}` }),
        (p.takes.length > 1 ? el("button", { class: "btn small ghost", type: "button", text: "Remove", onclick: async () => {
          if (!confirm(`Remove take ${tk.n} from "${p.name}"? The recording is deleted.`)) return;
          try { await api(`/api/profiles/${p.id}/takes/${tk.n}`, { method: "DELETE" }); loadProfiles(); } catch (e) { profMsg(e.message); } } }) : el("span"))));
    }
    const full = (p.takes || []).length >= 4;
    box.append(el("div", { class: "prof" },
      el("div", { class: "prof-head" },
        el("div", {}, el("div", { class: "ex", text: p.name }),
          el("div", { class: "when", text: `${new Date(p.created).toLocaleDateString([], { dateStyle: "medium" })}, ${(p.takes || []).length} take${(p.takes || []).length === 1 ? "" : "s"}, ${p.duration}s in all` })),
        el("div", { class: "row" },
          el("button", { class: "btn small", type: "button", text: "Hear a sample", onclick: () => runSamples(p, samples) }),
          el("button", { class: "btn small", type: "button", text: "Add a take", disabled: full, title: full ? "A profile holds 4 takes. Remove one first." : "", onclick: () => setRecMode({ kind: "add", pid: p.id, name: p.name }) }),
          el("button", { class: "btn small", type: "button", text: "Re-record", onclick: () => setRecMode({ kind: "replace", pid: p.id, name: p.name }) }),
          el("button", { class: "btn small ghost", type: "button", text: "Rename", onclick: async () => {
            const name = prompt("New name for this voice profile", p.name); if (!name) return;
            try { await api(`/api/profiles/${p.id}`, { method: "PATCH", body: { name } }); loadProfiles(); refresh(); } catch (e) { profMsg(e.message); } } }),
          el("button", { class: "btn small ghost", type: "button", text: "Delete", onclick: async () => {
            if (!confirm(`Delete the voice profile "${p.name}" and all its recordings? This cannot be undone.`)) return;
            try { await api(`/api/profiles/${p.id}`, { method: "DELETE" }); loadProfiles(); refresh(); } catch (e) { profMsg(e.message); } } }))),
      el("div", { class: "prof-audio" }, el("span", { class: "lab", text: "What Chatterbox hears" + (cb.start !== undefined ? ` (take ${cb.take}, ${cb.start}s to ${cb.end}s)` : "") }),
        el("audio", { controls: "", preload: "none", src: `/api/profiles/${p.id}/audio?part=chatterbox&t=${t}` })),
      takes, samples));
    if (sampleFor === p.id) runSamples(p, samples);
  }
}
function resetRec() {
  REC.token = null; $("recSave").hidden = true; $("recReport").hidden = true; $("recTime").textContent = ""; $("meterWrap").hidden = true;
  $("profConsent").checked = false; $("profSave").disabled = true; $("recBtn").textContent = "Record"; profMsg("");
}
function wavBlob(chunks, sr) {
  const n = chunks.reduce((a, c) => a + c.length, 0), buf = new ArrayBuffer(44 + n * 2), v = new DataView(buf);
  const w = (o, t) => { for (let i = 0; i < t.length; i++) v.setUint8(o + i, t.charCodeAt(i)); };
  w(0, "RIFF"); v.setUint32(4, 36 + n * 2, true); w(8, "WAVEfmt "); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, sr, true); v.setUint32(28, sr * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); w(36, "data"); v.setUint32(40, n * 2, true);
  let o = 44; for (const c of chunks) for (let i = 0; i < c.length; i++, o += 2) { const x = Math.max(-1, Math.min(1, c[i])); v.setInt16(o, x < 0 ? x * 0x8000 : x * 0x7FFF, true); }
  return new Blob([buf], { type: "audio/wav" });
}
async function blobB64(blob) {
  const buf = new Uint8Array(await blob.arrayBuffer()); let bin = "";
  for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode.apply(null, buf.subarray(i, i + 0x8000));
  return btoa(bin);
}
async function startRec() {
  resetRec();
  try {
    REC.stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: false, noiseSuppression: false, autoGainControl: false } });
  } catch (e) { return profMsg("The microphone could not be opened. Allow microphone access for this page in the browser, and check that a microphone is connected."); }
  REC.ctx = new (window.AudioContext || window.webkitAudioContext)();
  REC.src = REC.ctx.createMediaStreamSource(REC.stream);
  REC.node = REC.ctx.createScriptProcessor(4096, 1, 1);
  REC.chunks = []; REC.t0 = Date.now();
  REC.node.onaudioprocess = (ev) => {
    const d = ev.inputBuffer.getChannelData(0); REC.chunks.push(new Float32Array(d));
    let m = 0; for (let i = 0; i < d.length; i += 16) m = Math.max(m, Math.abs(d[i]));
    const bar = $("meter"); bar.style.width = Math.min(100, m * 100) + "%"; bar.classList.toggle("hot", m > 0.97);
  };
  REC.src.connect(REC.node); REC.node.connect(REC.ctx.destination);
  $("recBtn").textContent = "Stop"; $("meterWrap").hidden = false; $("recTime").classList.add("live");
  REC.timer = setInterval(() => {
    const s = (Date.now() - REC.t0) / 1000; $("recTime").textContent = `Recording ${s.toFixed(0)}s (aim for about 20)`;
    if (s >= 40) stopRec(false);
  }, 250);
}
async function stopRec(discard) {
  if (!REC.ctx) return;
  clearInterval(REC.timer); $("recTime").classList.remove("live");
  const sr = REC.ctx.sampleRate, chunks = REC.chunks;
  try { REC.node.disconnect(); REC.src.disconnect(); REC.stream.getTracks().forEach((t) => t.stop()); await REC.ctx.close(); } catch (e) { /* already closed */ }
  REC.ctx = null; $("recBtn").textContent = "Record"; $("meterWrap").hidden = true;
  if (!discard) await checkTake(wavBlob(chunks, sr));
}
$("recBtn").onclick = () => (REC.ctx ? stopRec(false) : startRec());
$("recAgain").onclick = () => startRec();
$("importBtn").onclick = () => $("importIn").click();
$("importIn").onchange = async (ev) => {
  const f = ev.target.files[0]; ev.target.value = ""; if (!f) return;
  resetRec();
  try {
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    const ab = await ctx.decodeAudioData(await f.arrayBuffer()); ctx.close();
    const mono = new Float32Array(ab.length);
    for (let c = 0; c < ab.numberOfChannels; c++) { const d = ab.getChannelData(c); for (let i = 0; i < d.length; i++) mono[i] += d[i] / ab.numberOfChannels; }
    await checkTake(wavBlob([mono], ab.sampleRate));
  } catch (e) { profMsg("That file could not be read. Use a WAV or MP3 recording of your own voice."); }
};
async function checkTake(blob) {
  $("recTime").textContent = "Checking the recording";
  try {
    const r = await api("/api/profiles/check", { body: { b64: await blobB64(blob) } });
    const box = $("recReport"); box.replaceChildren(); box.hidden = false;
    $("recTime").textContent = `${r.duration}s of speech`;
    if (r.ok) {
      box.append(el("div", { class: "item good" }, el("b", { text: "Good recording" }),
        el("span", { text: ` ${r.duration} seconds of speech, no clipping, low background noise.` + (r.trimmed_s > 0.2 ? ` ${r.trimmed_s}s of silence was trimmed from the ends.` : "") })));
      REC.token = r.token; if (REC.url) URL.revokeObjectURL(REC.url); REC.url = URL.createObjectURL(blob);
      $("recAudio").src = REC.url; $("recSave").hidden = false;
    } else {
      for (const pr of r.problems) box.append(el("div", { class: "item" }, el("b", { text: "Please record again" }), el("q", { text: pr })));
      box.append(el("button", { class: "btn", type: "button", text: "Record again", onclick: startRec }));
    }
  } catch (e) { profMsg(e.message); $("recTime").textContent = ""; }
}
const saveReady = () => { $("profSave").disabled = !($("profConsent").checked && (REC.mode.kind !== "new" || $("profName").value.trim()) && REC.token); };
$("profConsent").onchange = saveReady; $("profName").oninput = saveReady;
$("profSave").onclick = async () => {
  const m = REC.mode, consent = $("profConsent").checked;
  try {
    let p;
    if (m.kind === "add") p = await api(`/api/profiles/${m.pid}/takes`, { body: { token: REC.token, consent } });
    else if (m.kind === "replace") p = await api(`/api/profiles/${m.pid}/recording`, { method: "PUT", body: { token: REC.token, consent } });
    else p = await api("/api/profiles", { body: { token: REC.token, name: $("profName").value, consent } });
    $("profName").value = ""; setRecMode({ kind: "new" }); await refresh();
    await loadProfiles(p.id);                          // hear it straight away, next to the real recording
  } catch (e) { profMsg(e.message); }
};

/* ---------- engines: download and install from inside the app ---------- */
let packTimer = null;
const packMsg = (t) => { $("packMsg").textContent = t || ""; };
function renderPacks(st) {
  const box = $("packList"), keep = {};
  box.querySelectorAll("input[type=checkbox]").forEach((c) => { keep[c.value] = c.checked; });
  box.replaceChildren();
  for (const p of st.packs) {
    const cb = el("input", { type: "checkbox", value: p.id, "aria-label": p.name });
    cb.checked = p.installed || (keep[p.id] != null ? keep[p.id] : false) || st.installing.includes(p.id);
    cb.disabled = p.installed || st.running;
    box.append(el("label", { class: "pack" + (p.installed ? " done" : "") }, cb, el("span", { class: "name", text: p.name }),
      el("span", { class: "size", text: p.installed ? "Installed" : p.size }), el("span", { class: "detail", text: p.detail })));
  }
  $("packInstall").disabled = st.running || st.packs.every((p) => p.installed);
  $("packInstall").hidden = st.packs.every((p) => p.installed);
  const prog = $("packProgress"); prog.hidden = !st.running;
  if (st.running) {
    $("packStep").textContent = st.step || "Starting";
    $("packLine").textContent = st.line || "";
    $("packMeta").textContent = `Running for ${fmt(st.elapsed)}` + (st.models_gb ? `. Model files on disk so far: ${st.models_gb} GB.` : ".") +
      " Large downloads can sit on one line for several minutes. Keep Voice Studio open.";
  }
  if (st.done && !st.running) packMsg(st.error ? "It did not finish: " + st.error + " Press Download and install to try again; finished parts are skipped."
    : "Done. The new engines are in the Engine list.");
}
async function pollPacks() {
  clearTimeout(packTimer);
  let st; try { st = await api("/api/setup"); } catch (e) { return packMsg(e.message); }
  renderPacks(st);
  if (st.running) packTimer = setTimeout(pollPacks, 1500);
  else if (st.done) refresh().catch(() => {});
  return st;
}
async function loadLeftovers() {
  const box = $("leftBox"); let r;
  try { r = await api("/api/cleanup"); } catch (e) { box.hidden = true; return; }
  box.replaceChildren(); box.hidden = !r.items.length;
  if (!r.items.length) return;
  const btn = el("button", { class: "btn small", type: "button", text: `Delete these files (${r.total_mb} MB)`, onclick: async () => {
    if (!confirm(`Delete the Pocket TTS leftovers (${r.total_mb} MB)? They are deleted for good, not moved to the Recycle Bin. Kokoro and the other engines are not touched.`)) return;
    btn.disabled = true; btn.textContent = "Deleting";
    try { const out = await api("/api/cleanup", { method: "POST" });
      packMsg(out.failed.length ? "Some files could not be deleted: " + out.failed.join("; ") : "The Pocket TTS leftovers are deleted."); }
    catch (e) { packMsg(e.message); }
    loadLeftovers(); refresh().catch(() => {}); } });
  box.append(el("div", { class: "item note" }, el("b", { text: "Pocket TTS is no longer part of Voice Studio" }),
    el("q", { text: "It left these on this PC: " + r.items.map((i) => `${i.what} (${i.mb} MB)`).join("; ") + "." }), btn));
}
function openEngines() { packMsg(""); $("enginesDlg").showModal(); pollPacks(); loadLeftovers(); }
$("enginesBtn").onclick = openEngines;
$("engClose").onclick = () => $("enginesDlg").close();
$("packInstall").onclick = async () => {
  const packs = [...$("packList").querySelectorAll("input[type=checkbox]")].filter((c) => c.checked && !c.disabled).map((c) => c.value);
  if (!packs.length) return packMsg("Tick at least one engine.");
  packMsg("");
  try { renderPacks(await api("/api/setup", { body: { packs } })); packTimer = setTimeout(pollPacks, 1200); }
  catch (e) { packMsg(e.message); }
};

/* ---------- startup ---------- */
async function refresh() {
  const st = await api("/api/state");
  // A cloud engine without a key is left out everywhere, so a PC without Azure never sees it.
  S.allEngines = st.engines;
  S.engines = st.engines.filter((e) => !(e.kind === "cloud" && e.status.state === "unconfigured"));
  S.azureOn = st.azure.configured; S.plan = (st.cloud_usage || {}).plan || "standard";
  $("azPlan").value = S.plan; $("azVoices").hidden = !st.azure.configured;
  if (!S.engine || !S.engines.find((e) => e.id === S.engine)) {
    const saved = store.get("vs-engine"); S.engine = (S.engines.find((e) => e.id === saved) || S.engines[0] || {}).id;
  }
  $("ver").textContent = "v" + st.version;
  $("mp3").disabled = !st.mp3; if (!st.mp3) $("mp3").parentElement.title = "MP3 export needs the lameenc package (run Setup.bat).";
  if (document.activeElement !== $("azRegion")) $("azRegion").value = st.azure.region;
  $("azKey").placeholder = st.azure.configured ? "A key is saved. Paste a new one to replace it." : "Paste Key 1";
  if (document.activeElement !== $("upRepo")) $("upRepo").value = st.update.repo;
  $("upAuto").checked = st.update.auto_check;
  if (document.activeElement !== $("upInstall")) $("upInstall").checked = st.update.auto_install !== false;
  S.autoInstall = st.update.auto_install !== false;
  $("about").textContent = `Voice Studio ${st.version}. Runs on this PC at 127.0.0.1 only. Output folder: ${st.out_root}. ` +
    "No analytics or telemetry. The only network calls are Azure requests you start and the update check above. Voice profiles stay on this PC.";
  $("places").textContent = `This window is running the copy in ${st.root}` + (st.is_installed_copy ? " (the installed app)." : ".") +
    ` Voice profiles, history, presets and settings are kept in ${st.data}` +
    (st.data_shared ? ". That is the installed app's data folder: this copy shares it, so everything stays in one place." : ".") +
    (st.installed && !st.is_installed_copy ? ` The installed app is in ${st.installed}; updates from GitHub go there when you update from inside the installed app.` : "");
  S.pron = st.pronunciations; S.chunksDir = st.chunks_dir; S.presets = st.presets;
  S.keepBackups = st.keep_backups || 5; $("keepBackups").value = S.keepBackups;
  if (!S.presetInit) { S.presetInit = true; S.preset = st.last_preset || ""; }
  renderPresets(); episodeNote();
  S.prof = st.profiles;
  renderEngines(); renderVoices(); renderParams(); syncControls(); renderCompare();
  return st;
}
(async function init() {
  setTheme(store.get("vs-theme") || "dark");
  $("target").value = store.get("vs-target") || "";
  try {
    await refresh();
    if (S.preset) applyPreset(S.preset, true);
    // A local voice loads on the first Generate (server ensure_loaded), not when the window opens.
  } catch (e) { showError(S.reach ? e.message : UNREACHABLE); }
  loadHistory().catch(() => {});
  try {                                    // an older server has no Engines screen: that is not "cannot reach"
    const setup = await api("/api/setup");
    if (setup.running) openEngines();
    else if (!setup.packs.some((p) => p.installed) && !store.get("vs-engines-seen")) { store.set("vs-engines-seen", "1"); openEngines(); }
  } catch (e) { /* nothing to show */ }
  let quiet = 0;
  setInterval(() => { const c = currentEngine();
    const loading = !S.job && (S.engines.some((e) => e.status.state === "loading") || (c && c.kind === "local" && c.status.state === "idle"));
    if (loading || !S.reach || ++quiet >= 15) { quiet = 0; refresh().catch(() => {}); } }, 2000);
  const up = await checkUpdate(false);
  if (up && up.newer && S.autoInstall && !S.job && !$("script").value.trim()) autoUpdate(up);
})();
