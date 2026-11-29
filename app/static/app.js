"use strict";
/* 薬剤師国試 フラッシュカード — 画面 */

const RATING = {
  good: { sym: "○", label: "○", cls: "r-good" },
  fair: { sym: "△", label: "△", cls: "r-fair" },
  again: { sym: "✖", label: "✖", cls: "r-again" },
};
const LEVELS = [
  ["", "理解度：すべて"], ["new", "未学習"], ["good", "○（最後の評価）"], ["fair", "△（最後の評価）"],
  ["again", "✖（最後の評価）"], ["mature", "定着（間隔30日以上）"],
];
const DUES = [["", "期日：すべて"], ["due", "今日までが期日"], ["next7", "明日〜7日後"], ["later", "8日後以降"]];
const SORTS = [["due", "期日が近い順"], ["new", "追加が新しい順"], ["old", "追加が古い順"], ["updated", "更新が新しい順"]];

let META = null;
let keyHandler = null;   // 画面ごとのキー操作
const $main = document.getElementById("main");

/* ---------- 共通 ---------- */
function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}
function h(html) { const t = document.createElement("template"); t.innerHTML = html.trim(); return t.content.firstElementChild; }
const store = {
  get(k, d) { try { const v = localStorage.getItem("yf:" + k); return v === null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem("yf:" + k, JSON.stringify(v)); } catch { /* 使えなくても動く */ } },
};

async function api(method, path, body) {
  const opt = { method, headers: { "X-Yakushi-Flash": "1" } };
  if (body !== undefined) { opt.headers["Content-Type"] = "application/json"; opt.body = JSON.stringify(body); }
  let res;
  try { res = await fetch("/api/" + path, opt); }
  catch { throw new Error("アプリに接続できません。黒い画面（サーバー）が閉じていないか確認してください"); }
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && data.auth) { showLogin(data.mode); throw new Error(data.error); }
  if (!res.ok) throw new Error(data.error || `エラー（${res.status}）`);
  return data;
}

let toastTimer = null;
function toast(msg, isError = false) {
  const el = document.getElementById("toast");
  el.textContent = msg;
  el.className = "toast show" + (isError ? " error" : "");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.className = "toast"; }, isError ? 5000 : 2200);
}
function fail(e) { console.error(e); toast(e.message || String(e), true); }

function intervalLabel(stage) {
  if (!stage) return "新規";
  return `${META.intervals[stage - 1]}日`;
}
function ratingChip(r) {
  if (!r) return `<span class="r r-new">未学習</span>`;
  return `<span class="r ${RATING[r].cls}">${RATING[r].sym}</span>`;
}
function fmtDate(iso, withWeekday = true) {
  if (!iso) return "";
  const d = new Date(iso + "T00:00:00");
  const w = "日月火水木金土"[d.getDay()];
  return `${d.getMonth() + 1}/${d.getDate()}` + (withWeekday ? `（${w}）` : "");
}
function relDue(iso) {
  const t = new Date(META.today + "T00:00:00"), d = new Date(iso + "T00:00:00");
  const n = Math.round((d - t) / 86400000);
  if (n < 0) return `<span class="r-again">${-n}日遅れ</span>`;
  if (n === 0) return "今日";
  if (n === 1) return "明日";
  return `${n}日後`;
}
function pct(x) { return (x * 100).toFixed(1) + "%"; }
function subjectOptions(selected, allLabel) {
  return (allLabel !== undefined ? `<option value="">${esc(allLabel)}</option>` : "") +
    META.subjects.map(s => `<option ${s === selected ? "selected" : ""}>${esc(s)}</option>`).join("");
}
function options(list, selected) {
  return list.map(([v, l]) => `<option value="${esc(v)}" ${v === selected ? "selected" : ""}>${esc(l)}</option>`).join("");
}
function parseHash() {
  const raw = location.hash.replace(/^#\/?/, "");
  const [page, qs] = raw.split("?");
  return { page: page || "today", params: new URLSearchParams(qs || "") };
}
function go(page, params) {
  const qs = params ? new URLSearchParams(params).toString() : "";
  location.hash = "#/" + page + (qs ? "?" + qs : "");
}
function isTyping(e) {
  const t = e.target;
  return t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT" || t.isContentEditable);
}

/* 選択範囲を {{cN::…}} で囲む（Alt+C） */
function wrapCloze(ta) {
  const nums = [...ta.value.matchAll(/\{\{c(\d+)::/g)].map(m => +m[1]);
  const n = nums.length ? Math.max(...nums) : 1;
  const s = ta.selectionStart, e = ta.selectionEnd, sel = ta.value.slice(s, e);
  const ins = `{{c${n}::${sel}}}`;
  ta.setRangeText(ins, s, e, "end");
  if (!sel) ta.setSelectionRange(s + ins.length - 2, s + ins.length - 2);
  ta.dispatchEvent(new Event("input"));
}

/* ---------- 画像 ---------- */
const IMG_MAX = 1600, THUMB_MAX = 240;

function loadImage(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => resolve({ img, url });
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error("画像を読み込めませんでした（対応していない形式かもしれません）")); };
    img.src = url;
  });
}
function drawScaled(img, max, png, quality = 0.88) {
  const r = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
  const w = Math.max(1, Math.round(img.naturalWidth * r)), hgt = Math.max(1, Math.round(img.naturalHeight * r));
  const cv = document.createElement("canvas");
  cv.width = w; cv.height = hgt;
  const ctx = cv.getContext("2d");
  if (!png) { ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, w, hgt); }   // 透明部分を白に
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(img, 0, 0, w, hgt);
  return { url: cv.toDataURL(png ? "image/png" : "image/jpeg", quality), w, h: hgt };
}
/* 画像ファイルを縮小（長い辺 1600px まで）してサーバーに登録し、id を返す */
async function uploadImage(file) {
  if (!file.type.startsWith("image/")) throw new Error("画像ファイルを選んでください");
  const { img, url } = await loadImage(file);
  try {
    const png = file.type === "image/png" || file.type === "image/gif";   // スクリーンショットや図は PNG のまま
    const main = drawScaled(img, IMG_MAX, png);
    const thumb = drawScaled(img, THUMB_MAX, false, 0.8);
    const r = await api("POST", "images", { data: main.url, thumb: thumb.url, width: main.w, height: main.h });
    return r.id;
  } finally { URL.revokeObjectURL(url); }
}
function imageFiles(list) { return [...(list || [])].filter(f => f.type && f.type.startsWith("image/")); }

/* ---------- 画像の穴埋め（四角形）の編集 ---------- */
function openMaskEditor(imgId, rects, onDone) {
  const dlg = document.createElement("dialog");
  dlg.className = "modal wide";
  dlg.innerHTML = `<div class="mh"><b>画像の穴埋め</b>
      <span class="sub">ドラッグで四角形を描くと、その部分が隠れます。四角形はドラッグで移動、右下の角で大きさを変更</span>
      <span class="spacer"></span><button class="btn small" data-a="cancel">キャンセル</button><button class="btn small primary" data-a="done">完了</button></div>
    <div class="mb"><div class="me-wrap"><div class="me-stage"><img src="/api/images/${imgId}" alt="" draggable="false"><div class="me-layer"></div></div></div>
      <div class="row me-tools">
        <label class="field" style="flex:1;min-width:200px">選んだ四角形のヒント（任意・空なら塗りつぶすだけ）
          <input type="text" id="mh" maxlength="40" placeholder="例：官能基" disabled></label>
        <button class="btn small danger" data-a="del" disabled>この四角形を消す</button>
        <button class="btn small" data-a="clear">全部消す</button>
        <span class="sub" id="mc"></span></div></div>`;
  document.body.append(dlg);
  const layer = dlg.querySelector(".me-layer"), $hint = dlg.querySelector("#mh"), $del = dlg.querySelector("[data-a=del]");
  let rs = (rects || []).map(r => ({ ...r })), sel = -1, drag = null;
  const clamp = (v, lo = 0, hi = 1) => Math.min(hi, Math.max(lo, v));
  const pct = v => (v * 100).toFixed(3) + "%";

  function render() {
    layer.innerHTML = rs.map((r, i) => `<div class="me-rect ${i === sel ? "sel" : ""}" data-i="${i}"
        style="left:${pct(r.x)};top:${pct(r.y)};width:${pct(r.w)};height:${pct(r.h)}">
        <span class="me-hint">${esc(r.hint || "")}</span><span class="me-no">${i + 1}</span><span class="me-handle" data-h="${i}"></span></div>`).join("");
    $hint.disabled = $del.disabled = sel < 0;
    if (document.activeElement !== $hint) $hint.value = sel >= 0 ? (rs[sel].hint || "") : "";
    dlg.querySelector("#mc").textContent = `四角形 ${rs.length}個`;
  }
  const pt = e => { const b = layer.getBoundingClientRect(); return { x: clamp((e.clientX - b.left) / b.width), y: clamp((e.clientY - b.top) / b.height) }; };
  layer.addEventListener("pointerdown", e => {
    e.preventDefault();
    layer.setPointerCapture(e.pointerId);
    const p = pt(e), hd = e.target.closest("[data-h]"), rc = e.target.closest("[data-i]");
    if (hd) { sel = +hd.dataset.h; drag = { mode: "resize", start: p, orig: { ...rs[sel] } }; }
    else if (rc) { sel = +rc.dataset.i; drag = { mode: "move", start: p, orig: { ...rs[sel] } }; }
    else { rs.push({ x: p.x, y: p.y, w: 0, h: 0, hint: "" }); sel = rs.length - 1; drag = { mode: "new", start: p }; }
    $hint.blur();
    render();
  });
  layer.addEventListener("pointermove", e => {
    if (!drag) return;
    const p = pt(e), r = rs[sel], dx = p.x - drag.start.x, dy = p.y - drag.start.y;
    if (drag.mode === "new") {
      r.x = Math.min(drag.start.x, p.x); r.y = Math.min(drag.start.y, p.y);
      r.w = Math.abs(dx); r.h = Math.abs(dy);
    } else if (drag.mode === "move") {
      r.x = clamp(drag.orig.x + dx, 0, 1 - r.w); r.y = clamp(drag.orig.y + dy, 0, 1 - r.h);
    } else {
      r.w = clamp(drag.orig.w + dx, 0.01, 1 - r.x); r.h = clamp(drag.orig.h + dy, 0.01, 1 - r.y);
    }
    render();
  });
  const end = () => {
    if (!drag) return;
    if (drag.mode === "new" && (rs[sel].w < 0.01 || rs[sel].h < 0.01)) { rs.splice(sel, 1); sel = -1; }
    drag = null;
    render();
  };
  layer.addEventListener("pointerup", end);
  layer.addEventListener("pointercancel", end);
  $hint.addEventListener("input", () => { if (sel >= 0) { rs[sel].hint = $hint.value; render(); } });
  $del.addEventListener("click", () => { if (sel >= 0) { rs.splice(sel, 1); sel = -1; render(); } });
  dlg.querySelector("[data-a=clear]").addEventListener("click", () => {
    if (rs.length && confirm("この画像の四角形をすべて消します。よろしいですか？")) { rs = []; sel = -1; render(); }
  });
  dlg.addEventListener("keydown", e => {   // Delete / Backspace で選んだ四角形を消す（ヒント入力中は除く）
    if ((e.key === "Delete" || e.key === "Backspace") && e.target !== $hint && sel >= 0) {
      e.preventDefault(); rs.splice(sel, 1); sel = -1; render();
    }
  });
  dlg.querySelector("[data-a=cancel]").addEventListener("click", () => dlg.close());
  dlg.querySelector("[data-a=done]").addEventListener("click", () => { onDone(rs.filter(r => r.w >= 0.01 && r.h >= 0.01)); dlg.close(); });
  dlg.addEventListener("close", () => dlg.remove());
  render();
  dlg.showModal();
}

/* ---------- 表面・裏面の入力欄（追加・編集で共通） ---------- */
function cardForm(el, init = {}) {
  let masks = JSON.parse(JSON.stringify(init.masks || {}));
  el.innerHTML = `
    <div class="field-head"><b>表面</b><span class="muted">穴埋め {{c1::語句}} / {{c1::語句::ヒント}}</span><span class="spacer"></span>
      <button type="button" class="btn small" data-a="cloze">選んだ語句を穴埋め <kbd>Alt</kbd>+<kbd>C</kbd></button>
      <button type="button" class="btn small" data-a="uncloze" title="カーソルを穴埋めの中に置くか、範囲を選んで押す">穴埋めを解除 <kbd>Alt</kbd>+<kbd>Shift</kbd>+<kbd>C</kbd></button>
      <button type="button" class="btn small" data-a="steps" title="計算の解き方を1行1手順で書き、その行を選んで押す">選んだ行を手順にする</button>
      <button type="button" class="btn small" data-a="img" data-side="front">画像を追加</button></div>
    <textarea class="cf-front" rows="4" placeholder="例：β1受容体を刺激すると心拍数は{{c1::増加::増減}}する"></textarea>
    <div class="sub cf-cap">プレビュー<span class="cf-imgnote" hidden>　—　<b>画像をクリック（タップ）すると、画像の上に穴を作れます</b></span></div>
    <div class="preview cf-pv-front"></div>
    <div class="field-head" style="margin-top:14px"><b>裏面</b><span class="muted">説明・解説（穴埋めカードなら省略可）</span><span class="spacer"></span>
      <button type="button" class="btn small" data-a="img" data-side="back">画像を追加</button></div>
    <textarea class="cf-back" rows="4"></textarea>
    <div class="preview cf-pv-back" hidden></div>
    <p class="sub" style="margin:6px 0 0">画像は、スクリーンショットを <kbd>Ctrl</kbd>+<kbd>V</kbd> で貼り付けるか、ファイルを入力欄にドラッグしても入れられます。</p>
    <input type="file" class="cf-file" accept="image/*" multiple hidden>`;
  const $f = el.querySelector(".cf-front"), $b = el.querySelector(".cf-back");
  const $pf = el.querySelector(".cf-pv-front"), $pb = el.querySelector(".cf-pv-back"), $file = el.querySelector(".cf-file");
  $f.value = init.front || ""; $b.value = init.back || "";
  let timer = null, seq = 0, fileSide = "front";

  async function preview() {
    const my = ++seq;
    if (!$f.value.trim() && !$b.value.trim()) {
      $pf.innerHTML = '<span class="muted">（入力するとここに表示）</span>'; $pb.hidden = true;
      el.querySelector(".cf-imgnote").hidden = true; return;
    }
    try {
      const r = await api("POST", "render", { front: $f.value, back: $b.value, masks });
      if (my !== seq) return;
      $pf.innerHTML = r.question_html || '<span class="muted">（表面が空です）</span>';
      $pb.innerHTML = r.back_html; $pb.hidden = !$b.value.trim();
      el.querySelector(".cf-imgnote").hidden = !r.image_ids.length;
      $pf.querySelectorAll(".card-img").forEach(im => im.addEventListener("error", () => im.replaceWith(h(`<span class="r-again">［画像が見つかりません］</span>`))));
    } catch (e) { fail(e); }
  }
  const schedule = () => { clearTimeout(timer); timer = setTimeout(preview, 200); };
  $f.addEventListener("input", schedule);
  $b.addEventListener("input", schedule);

  // 画像の上の穴の編集
  $pf.addEventListener("click", e => {
    const t = e.target.closest("[data-img]");
    if (!t) return;
    const id = t.dataset.img;
    openMaskEditor(id, masks[id] || [], rects => {
      if (rects.length) masks[id] = rects; else delete masks[id];
      preview();
    });
  });

  // 画像の追加
  function insertToken(ta, id) {
    const v = ta.value, a = ta.selectionStart ?? v.length, b = ta.selectionEnd ?? v.length;
    const before = a > 0 && v[a - 1] !== "\n" ? "\n" : "";
    const after = b < v.length && v[b] !== "\n" ? "\n" : "";
    ta.setRangeText(`${before}[[img:${id}]]${after}`, a, b, "end");
    ta.dispatchEvent(new Event("input"));
  }
  async function addFiles(files, ta) {
    files = imageFiles(files);
    if (!files.length) return;
    toast(files.length > 1 ? `画像を${files.length}枚取り込み中…` : "画像を取り込み中…");
    for (const f of files) {
      try { insertToken(ta, await uploadImage(f)); } catch (e) { fail(e); return; }
    }
    toast(files.length > 1 ? `画像を${files.length}枚追加しました` : "画像を追加しました");
  }
  for (const ta of [$f, $b]) {
    ta.addEventListener("paste", e => {
      const files = imageFiles(e.clipboardData && e.clipboardData.files);
      if (files.length) { e.preventDefault(); addFiles(files, ta); }
    });
    ta.addEventListener("dragover", e => { if (e.dataTransfer && [...e.dataTransfer.types].includes("Files")) { e.preventDefault(); ta.classList.add("drop"); } });
    ta.addEventListener("dragleave", () => ta.classList.remove("drop"));
    ta.addEventListener("drop", e => {
      ta.classList.remove("drop");
      const files = imageFiles(e.dataTransfer && e.dataTransfer.files);
      if (files.length) { e.preventDefault(); ta.focus(); addFiles(files, ta); }
    });
  }
  el.querySelectorAll("[data-a=img]").forEach(btn => btn.addEventListener("click", () => { fileSide = btn.dataset.side; $file.click(); }));
  $file.addEventListener("change", () => { addFiles($file.files, fileSide === "back" ? $b : $f); $file.value = ""; });
  const clozeBtn = el.querySelector("[data-a=cloze]");
  clozeBtn.addEventListener("mousedown", e => e.preventDefault());   // 選択を保ったまま
  clozeBtn.addEventListener("click", () => { $f.focus(); wrapCloze($f); });
  const unBtn = el.querySelector("[data-a=uncloze]");
  unBtn.addEventListener("mousedown", e => e.preventDefault());
  unBtn.addEventListener("click", () => unwrapCloze($f));
  const stBtn = el.querySelector("[data-a=steps]");
  stBtn.addEventListener("mousedown", e => e.preventDefault());
  stBtn.addEventListener("click", () => wrapSteps($f));
  el.addEventListener("keydown", e => {
    if (e.code === "KeyC" && e.altKey && !e.ctrlKey && e.target.tagName === "TEXTAREA") {
      e.preventDefault();
      if (e.shiftKey) unwrapCloze(e.target); else wrapCloze(e.target);
    }
  });
  preview();
  return {
    get: () => ({ front: $f.value, back: $b.value, masks }),
    reset() { $f.value = ""; $b.value = ""; masks = {}; preview(); },
    focus() { $f.focus(); },
  };
}

/* カーソル位置（または選んだ範囲）にある {{c1::語句::ヒント}} を「語句」に戻す（Alt+Shift+C） */
function unwrapCloze(ta) {
  const v = ta.value, a = ta.selectionStart, b = ta.selectionEnd;
  const re = /\{\{c(\d+)::([\s\S]*?)(?:::([\s\S]*?))?\}\}/g;
  const hits = [...v.matchAll(re)].filter(m => m.index <= b && m.index + m[0].length >= a &&
    (a !== b || (a > m.index && a < m.index + m[0].length)));
  if (!hits.length) { toast("戻したい穴埋め {{c1::…}} の中にカーソルを置くか、範囲を選んでから押してください", true); return; }
  const start = hits[0].index, last = hits[hits.length - 1], end = last.index + last[0].length;
  let seg = "", pos = start;
  for (const m of hits) { seg += v.slice(pos, m.index) + m[2]; pos = m.index + m[0].length; }
  seg += v.slice(pos, end);
  ta.focus();
  ta.setRangeText(seg, start, end, "select");
  ta.dispatchEvent(new Event("input"));
  toast(hits.length > 1 ? `${hits.length}か所の穴埋めを元の文章に戻しました` : "穴埋めを元の文章に戻しました");
}

/* ---------- タグの入力（追加・一括追加・編集で共通） ---------- */
function splitTags(text) {
  const out = [];
  for (let t of String(text || "").split(/[\s,、，]+/)) { t = t.replace(/^[#＃]+/, "").trim(); if (t && !out.includes(t)) out.push(t); }
  return out;
}
/* input: タグの入力欄、box: 今あるタグのボタンを並べる場所 */
async function tagPicker(input, box) {
  let all = [];
  try { all = await api("GET", "tags"); } catch { /* なくても入力はできる */ }
  function render() {
    const cur = splitTags(input.value);
    const names = [...new Set([...all.map(t => t.tag), ...cur])].slice(0, 40);
    box.innerHTML = names.length ? `<span class="sub">今あるタグ：</span>` + names.map(t =>
      `<button type="button" class="chip ${cur.includes(t) ? "on" : ""}" data-t="${esc(t)}">${esc(t)}</button>`).join("") : "";
    box.querySelectorAll("[data-t]").forEach(b => b.addEventListener("click", () => {
      const now = splitTags(input.value), t = b.dataset.t;
      input.value = (now.includes(t) ? now.filter(x => x !== t) : [...now, t]).join(" ");
      input.dispatchEvent(new Event("change"));
      render();
    }));
  }
  input.addEventListener("input", render);
  render();
  return { refresh: async () => { try { all = await api("GET", "tags"); } catch { } render(); } };
}

/* ---------- ルーター ---------- */
const PAGES = { today: pageToday, study: pageStudy, add: pageAdd, memos: pageMemos, cards: pageCards, past: pagePast, gen: pageGen,
  stats: pageStats, weak: pageWeak, data: pageData };

async function route() {
  if (loginShown) return;
  const { page, params } = parseHash();
  const fn = PAGES[page] || pageToday;
  document.querySelectorAll("#tabs a").forEach(a => a.classList.toggle("active", a.dataset.page === page));
  keyHandler = null;
  $main.innerHTML = "";
  try { await fn(params); } catch (e) { fail(e); }
  refreshGenBadge();
}
window.addEventListener("hashchange", route);
document.addEventListener("keydown", e => {
  if (document.querySelector("dialog[open]")) return;   // 編集・穴の編集の画面を開いている間は無効
  if ((e.key === "m" || e.key === "M") && !isTyping(e) && !e.ctrlKey && !e.altKey && !e.metaKey && !loginShown && META) {
    e.preventDefault(); openMemoDialog(); return;
  }
  if (keyHandler) keyHandler(e);
});
document.getElementById("memoBtn").addEventListener("click", () => { if (META && !loginShown) openMemoDialog(); });

/* ---------- メモ箱 ---------- */
function openMemoDialog() {
  const dlg = document.createElement("dialog");
  dlg.className = "modal";
  dlg.innerHTML = `<form method="dialog">
    <div class="mh"><b>メモを書き留める</b><span class="sub">あとで「メモ」タブからカードにできます</span><span class="spacer"></span>
      <button class="btn small" value="cancel" formnovalidate>閉じる</button></div>
    <div class="mb"><textarea name="text" rows="4" placeholder="例：β遮断薬の禁忌（喘息）をカードにする"></textarea>
      <div class="row" style="margin-top:8px"><label class="field" style="flex-direction:row;align-items:center;gap:8px">科目（任意）
        <select name="subject">${subjectOptions(store.get("memoSubject", ""), "未定")}</select></label></div></div>
    <div class="mf"><button class="btn primary" value="save">保存 <kbd>Ctrl</kbd>+<kbd>Enter</kbd></button></div></form>`;
  document.body.append(dlg);
  const form = dlg.querySelector("form");
  async function save() {
    try {
      await api("POST", "memos", { text: form.text.value, subject: form.subject.value });
      store.set("memoSubject", form.subject.value);
      toast("メモを保存しました");
      dlg.close();
      if (["memos", "today"].includes(parseHash().page)) route();
    } catch (e) { fail(e); }
  }
  form.addEventListener("submit", e => { if (e.submitter && e.submitter.value === "save") { e.preventDefault(); save(); } });
  form.addEventListener("keydown", e => { if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); save(); } });
  dlg.addEventListener("close", () => dlg.remove());
  dlg.showModal();
  form.text.focus();
}

async function pageMemos() {
  const memos = await api("GET", "memos");
  $main.append(h(`<div>
    <div class="row" style="margin-bottom:12px"><h1 style="margin:0">メモ箱</h1><span class="sub">${memos.length}件</span>
      <span class="spacer"></span><button class="btn primary" id="newMemo">メモを書く <kbd>M</kbd></button></div>
    <p class="sub">授業中や問題演習中は一言だけ書き留めておき、あとでまとめてカードにします。どの画面でも <kbd>M</kbd> キーか右上の「＋メモ」で書けます。「カードにする」で保存すると、メモは自動で消えます。</p>
    <div class="panel">${memos.length ? `<div class="table-wrap"><table><thead><tr><th>メモ</th><th>科目</th><th>書いた日</th><th></th></tr></thead><tbody>
      ${memos.map(m => `<tr><td class="memo-text">${esc(m.text).replace(/\n/g, "<br>")}</td><td>${esc(m.subject || "")}</td>
        <td class="sub" style="white-space:nowrap">${fmtDate(m.created_at.slice(0, 10))}</td>
        <td style="white-space:nowrap"><a class="btn small primary" href="#/add?memo=${m.id}">カードにする</a>
          <button class="btn small danger" data-del="${m.id}">削除</button></td></tr>`).join("")}</tbody></table></div>`
      : `<p class="empty">メモはありません</p>`}</div></div>`));
  $main.querySelector("#newMemo").addEventListener("click", openMemoDialog);
  $main.querySelectorAll("[data-del]").forEach(b => b.addEventListener("click", async () => {
    if (!confirm("このメモを削除します。よろしいですか？")) return;
    try { await api("DELETE", "memos/" + b.dataset.del); route(); } catch (e) { fail(e); }
  }));
}

/* ---------- 過去問（探す・テーマ別カバー率） ---------- */
async function pagePast(params) {
  const view = params.get("view") === "coverage" ? "coverage" : "search";
  $main.append(h(`<div>
    <div class="row" style="margin-bottom:12px"><h1 style="margin:0">過去問</h1>
      <div class="seg"><button data-v="search" class="${view === "search" ? "on" : ""}">問題を探してカードにする</button>
        <button data-v="coverage" class="${view === "coverage" ? "on" : ""}">出題テーマ別カバー率</button></div></div>
    <div id="pbody"></div></div>`));
  $main.querySelectorAll(".seg [data-v]").forEach(b => b.addEventListener("click", () => go("past", b.dataset.v === "coverage" ? { view: "coverage" } : null)));
  const el = $main.querySelector("#pbody");
  if (!META.past_available) { el.innerHTML = `<div class="panel empty">過去問のデータ（flashcards/data/hissu.json）が見つかりません</div>`; return; }
  if (view === "coverage") return pastCoverage(el);
  return pastSearch(el, params);
}

async function pastSearch(el, params) {
  const f = { subject: params.get("subject") || "", theme: params.get("theme") || "", q: params.get("q") || "",
    hide_made: params.get("hide_made") === "1" };
  let offset = +(params.get("offset") || 0);
  const LIMIT = 20;
  el.append(h(`<div><div class="panel">
    <div class="row">
      <select id="ps">${subjectOptions(f.subject, "科目：すべて")}</select>
      <select id="pt"><option value="">テーマ：すべて</option></select>
      <input type="search" id="pq" placeholder="キーワード（問題文・選択肢）" value="${esc(f.q)}" style="flex:1;min-width:180px">
      <label class="row" style="gap:6px"><input type="checkbox" id="ph" ${f.hide_made ? "checked" : ""}> カード化済みを隠す</label>
    </div>
    <p class="sub" style="margin:8px 0 0">第102〜111回の必須問題900問。「下書き」を押すと追加画面に入るので、直してから保存してください。自分が間違えた・あやふやだった問題を選んでカードにするのがおすすめです。</p>
  </div><div id="plist"></div><div class="pager" id="ppager"></div></div>`));
  async function loadThemes() {
    const ts = await api("GET", "past/themes" + (f.subject ? "?subject=" + encodeURIComponent(f.subject) : ""));
    if (f.theme && !ts.some(t => t.theme === f.theme)) f.theme = "";
    el.querySelector("#pt").innerHTML = `<option value="">テーマ：すべて</option>` + ts.map(t =>
      `<option value="${esc(t.theme)}" ${t.theme === f.theme ? "selected" : ""}>${f.subject ? "" : esc(t.subject) + "／"}${esc(t.theme)}（10年で${t.questions}問）</option>`).join("");
  }
  const update = () => {
    const p = {};
    if (f.subject) p.subject = f.subject;
    if (f.theme) p.theme = f.theme;
    if (f.q) p.q = f.q;
    if (f.hide_made) p.hide_made = "1";
    if (offset) p.offset = offset;
    history.replaceState(null, "", "#/past" + (Object.keys(p).length ? "?" + new URLSearchParams(p) : ""));
    load();
  };
  async function load() {
    const qs = new URLSearchParams({ limit: LIMIT, offset, subject: f.subject, theme: f.theme, q: f.q, hide_made: f.hide_made ? "1" : "" });
    const r = await api("GET", "past?" + qs);
    el.querySelector("#plist").innerHTML = r.items.length ? r.items.map(x => `<div class="panel past-q">
        <div class="row"><b>第${x.kai}回 問${x.q}</b><span class="tag accent">${esc(x.subject)}</span><span class="tag">${esc(x.theme)}（10年で${x.theme_count}問）</span>
          ${x.negative ? '<span class="tag warn">否定形</span>' : ""}${x.calc ? '<span class="tag">計算</span>' : ""}${x.figure ? '<span class="tag warn">図が必要</span>' : ""}
          ${x.made ? `<span class="tag ok">カード化済み ${x.made}枚</span>` : ""}<span class="spacer"></span>
          <a class="btn small primary" href="#/add?past=${x.id}&style=qa">下書き：問題＋選択肢 → 正答</a>
          ${x.options.length ? `<a class="btn small" href="#/add?past=${x.id}&style=cloze">下書き：正答を穴埋め</a>` : ""}</div>
        <div class="past-stem">${esc(x.stem)}</div>
        ${x.options.length ? `<ol class="past-opts">${x.options.map((o, i) => `<li class="${String(i + 1) === x.answer ? "correct" : ""}">${esc(o)}</li>`).join("")}</ol>`
          : `<p class="sub">（選択肢は図のため読み取れていません。正答：${esc(x.answer)}）</p>`}
      </div>`).join("") : `<div class="panel empty">該当する問題はありません</div>`;
    const pages = Math.max(1, Math.ceil(r.total / LIMIT)), cur = Math.floor(offset / LIMIT) + 1;
    const pg = el.querySelector("#ppager");
    pg.innerHTML = `<span class="sub">${r.total}問</span>` + (r.total > LIMIT ? `<button class="btn small" id="pp" ${cur <= 1 ? "disabled" : ""}>前へ</button>
      <span class="sub">${cur} / ${pages}</span><button class="btn small" id="pn" ${cur >= pages ? "disabled" : ""}>次へ</button>` : "");
    pg.querySelector("#pp")?.addEventListener("click", () => { offset = Math.max(0, offset - LIMIT); update(); window.scrollTo(0, 0); });
    pg.querySelector("#pn")?.addEventListener("click", () => { offset += LIMIT; update(); window.scrollTo(0, 0); });
  }
  el.querySelector("#ps").addEventListener("change", async e => { f.subject = e.target.value; f.theme = ""; offset = 0; await loadThemes(); update(); });
  el.querySelector("#pt").addEventListener("change", e => { f.theme = e.target.value; offset = 0; update(); });
  let t = null;
  el.querySelector("#pq").addEventListener("input", e => { clearTimeout(t); t = setTimeout(() => { f.q = e.target.value.trim(); offset = 0; update(); }, 300); });
  el.querySelector("#ph").addEventListener("change", e => { f.hide_made = e.target.checked; offset = 0; update(); });
  await loadThemes();
  await load();
}

async function pastCoverage(el) {
  const cov = await api("GET", "past/coverage");
  const s = cov.summary;
  el.append(h(`<div>
    <div class="tiles">
      <div class="tile"><div class="label">カバー率（出題数で重み付け）</div><div class="value">${(s.rate * 100).toFixed(1)}<small>%</small></div>
        <div class="note">カードのあるテーマの過去問 ÷ 全${s.questions}問</div></div>
      <div class="tile"><div class="label">カードのあるテーマ</div><div class="value">${s.covered}<small>/ ${s.themes}</small></div>
        <div class="note">テーマの数で数えた場合</div></div>
    </div>
    <div class="panel"><h2>科目別</h2><div class="table-wrap"><table><thead><tr><th>科目</th><th class="num">テーマ</th><th class="num">カードあり</th><th>カバー率（出題数で重み付け）</th></tr></thead><tbody>
      ${cov.by_subject.map(b => `<tr><td>${esc(b.subject)}</td><td class="num">${b.themes}</td><td class="num">${b.covered}</td>
        <td style="white-space:nowrap"><span class="meter"><i style="width:${(b.rate * 100).toFixed(1)}%"></i></span>${pct(b.rate)}</td></tr>`).join("")}
    </tbody></table></div></div>
    <div class="panel"><div class="row"><h2 style="margin:0">テーマ別（科目ごとによく出る順）</h2><span class="spacer"></span>
      <label class="row" style="gap:6px"><input type="checkbox" id="onlyZero"> カードがないテーマだけ</label></div>
      <p class="sub">カードの「系統」かタグがテーマ名と同じもの、またはそのテーマの過去問から作ったカードを数えています（同じ科目のカードだけ）。
        追加画面の「系統」の候補にテーマ名が出るので、そこから選ぶと自動で数えられます。</p>
      <div class="table-wrap"><table><thead><tr><th>科目</th><th>テーマ</th><th class="num">10年の出題</th><th class="num">出た回</th><th class="num">カード</th><th></th></tr></thead>
        <tbody id="crows"></tbody></table></div></div></div>`));
  const render = () => {
    const only = el.querySelector("#onlyZero").checked;
    el.querySelector("#crows").innerHTML = cov.themes.filter(t => !only || !t.cards).map(t => `<tr class="${t.cards ? "" : "zero"}">
      <td>${esc(t.subject)}</td><td>${esc(t.theme)}</td><td class="num">${t.questions}問</td><td class="num">${t.years}/10回</td>
      <td class="num">${t.cards ? `${t.cards}枚` : '<span class="r-again">0</span>'}</td>
      <td style="white-space:nowrap"><a class="btn small" href="#/past?subject=${encodeURIComponent(t.subject)}&theme=${encodeURIComponent(t.theme)}">過去問を見る</a></td></tr>`).join("");
  };
  el.querySelector("#onlyZero").addEventListener("change", render);
  render();
}


/* ---------- 今日 ---------- */
async function pageToday() {
  const d = await api("GET", "dashboard");
  META.today = d.today;
  const subjBtns = d.due_by_subject.filter(x => x.count > 0)
    .map(x => `<a class="btn small" href="#/study?subject=${encodeURIComponent(x.subject)}">${esc(x.subject)} <b>${x.count}</b></a>`).join("");
  $main.append(h(`<div>
    <div class="row" style="margin-bottom:16px">
      <h1 style="margin:0">今日 <span class="sub">${fmtDate(d.today)}（午前${META.day_boundary_hour}時で日付が変わります）</span></h1>
    </div>
    <div class="tiles">
      <div class="tile"><div class="label">今日の期日</div><div class="value">${d.due_today}<small>枚</small></div>
        <div class="note">${d.overdue ? `うち期限切れ ${d.overdue}枚` : "期限切れなし"}</div></div>
      <div class="tile"><div class="label">今日の復習数</div><div class="value">${d.reviewed_today}<small>回</small></div>
        <div class="note">再確認は含めません</div></div>
      <div class="tile"><div class="label">連続日数</div><div class="value">${d.streak}<small>日</small></div>
        <div class="note">${d.reviewed_today ? "今日も学習済み" : (d.streak ? "今日学習すると続きます" : "今日から始めましょう")}</div></div>
      <div class="tile"><div class="label">全カード</div><div class="value">${d.total}<small>枚</small></div>
        <div class="note">未学習 ${d.unlearned}枚</div></div>
    </div>
    ${d.memos || d.flagged || d.leech ? `<div class="panel row">
      ${d.memos ? `<a class="btn" href="#/memos">メモ箱 <b>${d.memos}</b>件をカードにする</a>` : ""}
      ${d.flagged ? `<a class="btn" href="#/cards?tag=${encodeURIComponent(META.flag_tag)}">あとで直す <b>${d.flagged}</b>枚</a>` : ""}
      ${d.leech ? `<a class="btn" href="#/weak">要見直し <b>${d.leech}</b>枚</a>` : ""}</div>` : ""}
    <div class="panel">
      <div class="row">
        ${d.due_today ? `<a class="btn primary big" href="#/study">学習を始める（${d.due_today}枚）</a>` : `<button class="btn big" disabled>今日の期日はありません</button>`}
        ${subjBtns ? `<span class="sub">科目を絞る：</span>${subjBtns}` : `<a class="btn" href="#/add">カードを追加する</a>`}
      </div>
    </div>
    <div class="grid g2" style="margin-top:16px">
      <div class="panel"><h2>直近14日の実績</h2><div id="recent"></div></div>
      <div class="panel"><h2>今後7日の予定</h2><div id="forecast"></div></div>
    </div>
    <div class="panel"><h2>段階ごとの枚数</h2><div id="stages"></div></div>
  </div>`));

  stackedChart(document.getElementById("recent"), d.recent, d.today);
  forecastChart(document.getElementById("forecast"), d.forecast, d.today);
  const maxStage = Math.max(1, ...d.stages.map(s => s.count));
  document.getElementById("stages").append(h(`<div class="hbars">${d.stages.map(s => `
      <div class="lab">${s.stage ? `段階${s.stage}・${s.interval}日` : "新規"}</div>
      <div class="track"><i style="width:${(s.count / maxStage * 100).toFixed(1)}%"></i></div>
      <div class="n">${s.count}</div>`).join("")}</div>`));
  keyHandler = e => { if (e.key === "Enter" && !isTyping(e) && d.due_today) go("study"); };
}

function attachTip(chart) {
  const tip = h(`<div class="tip"></div>`);
  chart.append(tip);
  chart.querySelectorAll("[data-tip]").forEach(el => {
    el.addEventListener("mouseenter", () => { tip.innerHTML = el.dataset.tip; tip.style.display = "block"; });
    el.addEventListener("mousemove", ev => {
      const r = chart.getBoundingClientRect();
      let x = ev.clientX - r.left + 12;
      if (x + tip.offsetWidth > r.width) x = ev.clientX - r.left - tip.offsetWidth - 12;
      tip.style.left = x + "px"; tip.style.top = (ev.clientY - r.top - 10) + "px";
    });
    el.addEventListener("mouseleave", () => { tip.style.display = "none"; });
  });
}

function stackedChart(el, rows, today) {
  const max = Math.max(1, ...rows.map(r => r.good + r.fair + r.again));
  const total = rows.reduce((a, r) => a + r.good + r.fair + r.again, 0);
  const bars = rows.map(r => {
    const sum = r.good + r.fair + r.again;
    const seg = k => r[k] ? `<div class="seg-fill c-${k}" style="height:${(r[k] / max * 100).toFixed(2)}%"></div>` : "";
    const top = (sum / max * 100);
    return `<div class="bar" data-tip="<b>${fmtDate(r.date)}</b>○ ${r.good}　△ ${r.fair}　✖ ${r.again}<br>計 ${sum}回">
      ${seg("good")}${seg("fair")}${seg("again")}
      ${sum ? `<span class="val" style="bottom:calc(${top}% + 2px)">${sum}</span>` : ""}</div>`;
  }).join("");
  const labels = rows.map((r, i) => `<span class="${r.date === today ? "today" : ""}">${i % 2 === rows.length % 2 || r.date === today ? fmtDate(r.date, false) : ""}</span>`).join("");
  el.append(h(`<div class="chart">
    <div class="legend"><span><i class="c-good"></i>○</span><span><i class="c-fair"></i>△</span><span><i class="c-again"></i>✖</span>
      <span class="spacer"></span><span>14日で計 ${total}回（再確認を除く）</span></div>
    <div class="bars">${bars}</div><div class="xlabels">${labels}</div></div>`));
  attachTip(el.querySelector(".chart"));
}

function forecastChart(el, rows, today) {
  const max = Math.max(1, ...rows.map(r => r.count));
  const bars = rows.map(r => `<div class="bar" data-tip="<b>${fmtDate(r.date)}</b>${r.date === today ? "期限切れを含む " : ""}${r.count}枚">
      ${r.count ? `<div class="seg-fill c-accent" style="height:${(r.count / max * 100).toFixed(2)}%"></div>` : ""}
      <span class="val" style="bottom:calc(${(r.count / max * 100)}% + 2px)">${r.count}</span></div>`).join("");
  const labels = rows.map(r => `<span class="${r.date === today ? "today" : ""}">${r.date === today ? "今日" : fmtDate(r.date)}</span>`).join("");
  el.append(h(`<div class="chart"><div class="legend"><span>期日になる枚数（今日は期限切れを含む）</span></div>
    <div class="bars">${bars}</div><div class="xlabels">${labels}</div></div>`));
  attachTip(el.querySelector(".chart"));
}

/* ---------- 学習：開始前の設定 ---------- */
const ORDER_OPTS = [["due", "期日が古い順"], ["random", "ランダム"], ["added", "追加した順（古い→新しい）"], ["added_desc", "追加した順（新しい→古い）"],
  ["grouped", "新規はテーマごと・復習は混ぜる"]];
function newSessionId() {
  return "p" + Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
}
async function pageStudy(params) {
  if (params.get("run")) return runStudy(params);
  const saved = store.get("study", {});
  const st = {
    scope: saved.scope === "practice" ? "practice" : "due",
    subject: params.has("subject") ? params.get("subject") : (saved.subject || ""),
    tags: params.has("tags") ? splitTags(params.get("tags").replace(/,/g, " ")) : (saved.tags || []),
    tag_mode: saved.tag_mode === "and" ? "and" : "or",
    order: ORDER_OPTS.some(([v]) => v === saved.order) ? saved.order : "due",
    why: saved.why !== false,
  };
  const allTags = await api("GET", "tags").catch(() => []);
  st.tags = st.tags.filter(t => allTags.some(x => x.tag === t));
  if (st.subject && !META.subjects.includes(st.subject)) st.subject = "";
  const seg = (name, cur, list) => `<div class="seg" data-name="${name}">${list.map(([v, l]) =>
    `<button type="button" data-v="${esc(v)}" class="${v === cur ? "on" : ""}">${esc(l)}</button>`).join("")}</div>`;
  $main.append(h(`<div class="study-wrap">
    <h1>学習を始める</h1>
    <div class="panel setup">
      <div class="setup-row"><div class="setup-lab">対象</div><div>
        ${seg("scope", st.scope, [["due", "期日のカード（いつもの復習）"], ["practice", "全カードで練習"]])}
        <p class="sub" id="scopeNote"></p></div></div>
      <div class="setup-row"><div class="setup-lab">科目</div><div><select id="subject">${subjectOptions(st.subject, "全科目")}</select></div></div>
      <div class="setup-row"><div class="setup-lab">タグ</div><div>
        ${allTags.length ? `<div class="chips" id="tags">${allTags.map(t =>
          `<button type="button" class="chip ${st.tags.includes(t.tag) ? "on" : ""}" data-t="${esc(t.tag)}">${esc(t.tag)} <span class="muted">${t.n}</span></button>`).join("")}</div>
          <div class="row" style="margin-top:8px"><span class="sub">複数選んだとき：</span>${seg("tag_mode", st.tag_mode, [["or", "どれか1つを含む"], ["and", "全部を含む"]])}
          <button type="button" class="btn small" id="clearTags">タグの選択を外す</button></div>`
          : `<span class="muted">タグの付いたカードはまだありません（追加・編集画面で付けられます）</span>`}
      </div></div>
      <div class="setup-row"><div class="setup-lab">順番</div><div><div class="chips" data-name="order">${ORDER_OPTS.map(([v, l]) =>
        `<button type="button" class="chip ${v === st.order ? "on" : ""}" data-v="${v}">${esc(l)}</button>`).join("")}</div>
        <p class="sub">どの順番でも、✖ にしたカードは最後に1回だけ再確認として出ます。「新規はテーマごと・復習は混ぜる」は、新しく覚えるカードを同じテーマで続けて出し（頭の負担を軽く）、覚えたあとの復習は科目をまたいで混ぜます。</p></div></div>
      <div class="setup-row"><div class="setup-lab">✖ のとき</div><div><label class="row" style="gap:6px"><input type="checkbox" id="why" ${st.why ? "checked" : ""}>
        間違えた理由・覚え方を一言書く欄を出す（書いた内容は裏面に足されます。空のまま Enter で飛ばせます）</label></div></div>
      <div class="row setup-start"><span id="count" class="sub"></span><span class="spacer"></span>
        <button class="btn primary big" id="start">始める <kbd>Enter</kbd></button></div>
    </div></div>`));
  const $count = $main.querySelector("#count"), $start = $main.querySelector("#start");
  let counts = { due: 0, total: 0 }, seq = 0;
  async function refresh() {
    store.set("study", st);
    $main.querySelector("#scopeNote").textContent = st.scope === "due"
      ? "今日が期日のカードを出します。○△✖ で次の期日が決まります。"
      : "条件に合うカードを期日に関係なく全部出します。評価は履歴に残りますが、間隔や集計（今日の復習数・苦手リストなど）は変わりません。";
    const qs = new URLSearchParams({ subject: st.subject, tags: st.tags.join(","), tag_mode: st.tag_mode });
    const my = ++seq;
    try { counts = await api("GET", "session/count?" + qs); } catch (e) { fail(e); return; }
    if (my !== seq) return;
    const n = st.scope === "due" ? counts.due : counts.total;
    $count.innerHTML = st.scope === "due"
      ? `この条件の期日のカード：<b>${counts.due}</b>枚（条件に合うカードは全部で ${counts.total}枚）`
      : `この条件のカード：<b>${counts.total}</b>枚（うち今日が期日 ${counts.due}枚）`;
    $start.disabled = !n;
  }
  $main.querySelectorAll("[data-name]").forEach(g => g.querySelectorAll("button").forEach(b => b.addEventListener("click", () => {
    st[g.dataset.name] = b.dataset.v;
    g.querySelectorAll("button").forEach(x => x.classList.toggle("on", x === b));
    refresh();
  })));
  $main.querySelector("#subject").addEventListener("change", e => { st.subject = e.target.value; refresh(); });
  $main.querySelector("#why").addEventListener("change", e => { st.why = e.target.checked; store.set("study", st); });
  $main.querySelectorAll("#tags [data-t]").forEach(b => b.addEventListener("click", () => {
    const t = b.dataset.t;
    st.tags = st.tags.includes(t) ? st.tags.filter(x => x !== t) : [...st.tags, t];
    b.classList.toggle("on", st.tags.includes(t));
    refresh();
  }));
  $main.querySelector("#clearTags")?.addEventListener("click", () => {
    st.tags = []; $main.querySelectorAll("#tags .chip").forEach(x => x.classList.remove("on")); refresh();
  });
  function start() {
    if ($start.disabled) return;
    const p = { run: 1, scope: st.scope, order: st.order, why: st.why ? 1 : 0 };
    if (st.subject) p.subject = st.subject;
    if (st.tags.length) { p.tags = st.tags.join(","); p.tag_mode = st.tag_mode; }
    if (st.scope === "practice") p.session = newSessionId();
    go("study", p);
  }
  $start.addEventListener("click", start);
  keyHandler = e => { if (e.key === "Enter" && !isTyping(e)) { e.preventDefault(); start(); } };
  await refresh();
}

function studySummary(params) {
  const parts = [];
  parts.push(params.get("session") ? "全カードで練習" : "期日のカード");
  if (params.get("subject")) parts.push(params.get("subject"));
  const tags = (params.get("tags") || "").split(",").filter(Boolean);
  if (tags.length) parts.push("タグ：" + tags.join(params.get("tag_mode") === "and" ? " かつ " : " または "));
  parts.push((ORDER_OPTS.find(([v]) => v === (params.get("order") || "due")) || ORDER_OPTS[0])[1]);
  return parts;
}

/* ---------- 学習：実行中 ---------- */
async function runStudy(params) {
  const subject = params.get("subject") || "";
  const session = params.get("session") || "";
  const query = new URLSearchParams({ subject, tags: params.get("tags") || "", tag_mode: params.get("tag_mode") || "or",
    order: params.get("order") || "due" });
  if (session) query.set("session", session);
  const wrap = h(`<div class="study-wrap">
    <div class="study-head">
      <h1 style="margin:0">${session ? "練習" : "学習"}</h1>
      <span class="chips">${studySummary(params).map(t => `<span class="tag">${esc(t)}</span>`).join("")}</span>
      <a class="btn small" href="#/study">条件を変える</a>
      <span class="spacer"></span><span class="sub" id="counts"></span>
    </div>
    <div class="progress"><i id="prog" style="width:0"></i></div>
    <div id="stage"></div>
    <div class="hint-keys keys-only"><kbd>Space</kbd> 次の穴を開ける／答えを表示　<kbd>Enter</kbd> 全部表示　<kbd>1</kbd> ○　<kbd>2</kbd> △　<kbd>3</kbd> ✖　<kbd>E</kbd> 編集　<kbd>F</kbd> あとで直す</div>
  </div>`);
  $main.append(wrap);

  let current = null, revealed = false, busy = false, doneCount = 0, startTotal = null, genAfterSession = false;
  const stageEl = wrap.querySelector("#stage");

  async function load() {
    const n = await api("GET", "session/next?" + query);
    const remaining = n.remaining_due + n.remaining_recheck;
    if (startTotal === null) startTotal = remaining;
    startTotal = Math.max(startTotal, doneCount + remaining);
    wrap.querySelector("#counts").innerHTML =
      `残り <b>${n.remaining_due}</b>枚` + (n.remaining_recheck ? `　再確認 <b>${n.remaining_recheck}</b>枚` : "") +
      (doneCount ? `　｜このセッション ${doneCount}回` : "");
    wrap.querySelector("#prog").style.width = startTotal ? (doneCount / startTotal * 100) + "%" : "100%";
    current = n.card ? { ...n.card, kind: n.kind } : null;
    revealed = false;
    render();
  }

  function nextWhen(r) {
    if (session) return "練習（間隔は変わりません）";
    if (current.kind === "recheck") return "間隔は変わりません";
    const s = current.stage, iv = META.intervals;
    if (r === "good") { const ns = Math.min(s + 1, iv.length); return `${iv[ns - 1]}日後`; }
    if (r === "fair") return s ? `${iv[s - 1]}日後` : "明日";
    return "明日・最後に再確認";
  }

  function render() {
    stageEl.innerHTML = "";
    if (!current) {
      stageEl.append(h(`<div class="flash"><div class="done">
        <div class="big">🎉</div><h2>${session ? "練習が終わりました" : "この条件の今日の分は終わりました"}</h2>
        <p class="sub">${esc(studySummary(params).join("・"))}　—　このセッションで ${doneCount}回 評価しました。</p>
        <div class="row" style="justify-content:center"><a class="btn" href="#/today">今日の画面へ</a>
        ${session ? `<button class="btn primary" id="again">同じ条件でもう一度練習</button>` : ""}
        <a class="btn" href="#/study">条件を変えて続ける</a></div></div></div>`));
      if (doneCount && !genAfterSession) { genAfterSession = true; autoGen("session"); }   // 学習を1回終えたら自動生成
      stageEl.querySelector("#again")?.addEventListener("click", () => {
        const p = Object.fromEntries(params.entries()); p.session = newSessionId(); go("study", p);
      });
      return;
    }
    const c = current;
    stageEl.append(h(`<div>
      <div class="flash ${revealed ? "revealed" : ""}">
        <div class="meta"><span class="tag accent">${esc(c.subject)}</span>${c.unit ? `<span>${esc(c.unit)}</span>` : ""}
          ${c.tags.map(t => `<span class="tag">${esc(t)}</span>`).join("")}
          <span class="spacer"></span><span class="sub" id="holes"></span>
          ${c.kind === "recheck" ? `<span class="tag warn">再確認</span>` : session ? `<span class="tag accent">練習</span>` : `<span class="tag">${intervalLabel(c.stage)}</span>`}
          <span class="muted">周回 ${c.reps}</span></div>
        <div class="q">${c.question_html}</div>
        <div class="a">${revealed ? c.back_html : ""}</div>
      </div>
      <div class="answer-bar">${revealed
        ? ["good", "fair", "again"].map((r, i) => `<button class="btn rate ${r}" data-r="${r}">
              <span class="sym">${RATING[r].sym}</span><span class="when"><kbd>${i + 1}</kbd> ${nextWhen(r)}</span></button>`).join("")
        : `<span id="pre"></span>`}</div>
      <div class="row" style="justify-content:center;margin-top:10px"><button class="btn small" id="edit">このカードを編集 <kbd>E</kbd></button>
        <button class="btn small ${c.tags.includes(META.flag_tag) ? "flag-on" : ""}" id="flag">${c.tags.includes(META.flag_tag) ? "★ あとで直す（印を外す）" : "☆ あとで直す"} <kbd>F</kbd></button></div>
    </div>`));
    holes = [...stageEl.querySelectorAll(".q .cl, .q .mask")];
    if (revealed) holes.forEach(x => x.classList.add("open"));
    holes.forEach(x => x.addEventListener("click", e => { e.stopPropagation(); openHole(x); }));
    if (!revealed) stageEl.querySelector(".flash").addEventListener("click", openNext);   // カードをタップすると次の穴
    stageEl.querySelectorAll("[data-r]").forEach(b => b.addEventListener("click", () => rate(b.dataset.r)));
    stageEl.querySelector("#edit").addEventListener("click", edit);
    stageEl.querySelector("#flag").addEventListener("click", toggleFlag);
    stageEl.querySelectorAll(".q .card-img").forEach(im => im.addEventListener("error", () => im.replaceWith(h(`<span class="r-again">［画像が見つかりません］</span>`))));
    updateHoles();
  }
  let holes = [];
  function updateHoles() {
    const left = holes.filter(x => !x.classList.contains("open")).length;
    const $h = stageEl.querySelector("#holes");
    if ($h) $h.textContent = holes.length && !revealed ? `穴 ${holes.length - left}/${holes.length}` : "";
    const pre = stageEl.querySelector("#pre");
    if (!pre) return;
    pre.innerHTML = holes.length
      ? `<button class="btn primary big" id="next">次を開ける <kbd>Space</kbd></button><button class="btn big" id="all">全部表示 <kbd>Enter</kbd></button>`
      : `<button class="btn primary big" id="all">答えを表示 <kbd>Space</kbd></button>`;
    pre.querySelector("#next")?.addEventListener("click", openNext);
    pre.querySelector("#all").addEventListener("click", reveal);
  }
  /* 穴を1つ開ける。全部開いたら裏面と評価ボタンを出す */
  function openHole(x) {
    if (revealed || x.classList.contains("open")) return;
    x.classList.add("open");
    if (holes.every(y => y.classList.contains("open"))) reveal(); else updateHoles();
  }
  function openNext() {
    if (!current || revealed) return;
    const next = holes.find(x => !x.classList.contains("open"));
    if (next) openHole(next); else reveal();
  }
  function reveal() { if (current && !revealed) { revealed = true; render(); } }
  async function rate(r) {
    if (!current || !revealed || busy) return;
    busy = true;
    try {
      const res = await api("POST", "review", session ? { card_id: current.id, rating: r, session } : { card_id: current.id, rating: r });
      if (res.leech) toast(`✖ が${META.leech_threshold}回になったので「${META.leech_tag}」を付けました（苦手リストで作り直せます）`);
      doneCount++;
      if (r === "again" && params.get("why") === "1") await askWhy(current.id);
      await load();
    } catch (e) { fail(e); } finally { busy = false; }
  }
  /* ✖ のとき、間違えた理由・覚え方を一言（C6）。Enter で保存（空なら飛ばす）、Esc で飛ばす */
  function askWhy(cardId) {
    return new Promise(resolve => {
      const bar = stageEl.querySelector(".answer-bar");
      bar.innerHTML = `<div class="why-box"><label class="field">間違えた理由・覚え方を一言（任意。裏面に足されます）
        <input type="text" id="whyText" maxlength="200" placeholder="例：β1 と β2 を取り違えた／語呂：〇〇"></label>
        <div class="row"><button class="btn primary small" id="whySave">保存して次へ <kbd>Enter</kbd></button>
        <button class="btn small" id="whySkip">飛ばす <kbd>Esc</kbd></button></div></div>`;
      const input = bar.querySelector("#whyText");
      const prevKeys = keyHandler;
      keyHandler = null;
      const finish = async save => {
        input.removeEventListener("keydown", onKey);
        keyHandler = prevKeys;
        if (save && input.value.trim()) {
          try { await api("POST", `cards/${cardId}/note`, { text: input.value }); toast("裏面にメモを足しました"); } catch (e) { fail(e); }
        }
        resolve();
      };
      const onKey = e => {
        if (e.key === "Enter") { e.preventDefault(); finish(true); }
        else if (e.key === "Escape") { e.preventDefault(); finish(false); }
      };
      input.addEventListener("keydown", onKey);
      bar.querySelector("#whySave").addEventListener("click", () => finish(true));
      bar.querySelector("#whySkip").addEventListener("click", () => finish(false));
      input.focus();
    });
  }
  async function toggleFlag() {   // 学習を止めずに「あとで直す」印を付け外し（開けた穴はそのまま）
    if (!current) return;
    const on = !current.tags.includes(META.flag_tag);
    try {
      const r = await api("POST", `cards/${current.id}/flag`, { on });
      current.tags = r.tags;
      const b = stageEl.querySelector("#flag");
      b.classList.toggle("flag-on", on);
      b.innerHTML = (on ? "★ あとで直す（印を外す）" : "☆ あとで直す") + " <kbd>F</kbd>";
      toast(on ? "「あとで直す」を付けました（カード一覧のタグで探せます）" : "「あとで直す」を外しました");
    } catch (e) { fail(e); }
  }
  function edit() {
    if (!current) return;
    openEditor(current.id, async changed => {
      if (changed === "deleted") { await load(); return; }
      const fresh = await api("GET", "cards/" + current.id).catch(() => null);
      if (fresh) { current = { ...fresh, kind: current.kind }; render(); }
    });
  }
  keyHandler = e => {
    if (isTyping(e) || e.ctrlKey || e.altKey || e.metaKey) return;
    if (e.code === "Space" || e.key === " ") { e.preventDefault(); openNext(); }
    else if (e.key === "Enter" && !revealed) { e.preventDefault(); reveal(); }
    else if (["1", "2", "3"].includes(e.key)) { e.preventDefault(); rate(["good", "fair", "again"][+e.key - 1]); }
    else if (e.key === "e" || e.key === "E") { e.preventDefault(); edit(); }
    else if (e.key === "f" || e.key === "F") { e.preventDefault(); toggleFlag(); }
  };
  await load();
}

/* ---------- 追加 ---------- */
async function pageAdd(params) {
  const mode = ["bulk", "image"].includes(params.get("mode")) ? params.get("mode") : "single";
  // メモ・過去問からの下書き
  let prefill = null;
  try {
    if (params.get("memo")) {
      const m = await api("GET", "memos/" + params.get("memo"));
      prefill = { kind: "memo", memoId: m.id, subject: m.subject || null, front: m.text, back: "" };
    } else if (params.get("past")) {
      const d = await api("GET", `past/draft?id=${encodeURIComponent(params.get("past"))}&style=${params.get("style") || "qa"}`);
      prefill = { kind: "past", ...d };
    }
  } catch (e) { fail(e); }
  const subject = prefill?.subject || store.get("subject", META.subjects[0]);
  const unit = prefill ? (prefill.unit ?? "") : store.get("unit:" + subject, "");
  const tagsInit = prefill?.tags ? prefill.tags.join(" ") : store.get("addTags", "");
  $main.append(h(`<div>
    <div class="row" style="margin-bottom:16px"><h1 style="margin:0">カードを追加</h1>
      ${prefill ? `<span class="tag accent">${prefill.kind === "memo" ? "メモから作成" : "過去問から作成"}</span>
        <button class="btn small" id="backBtn">戻る</button>` : `<div class="seg"><button data-m="single" class="${mode === "single" ? "on" : ""}">1枚ずつ</button>
      <button data-m="image" class="${mode === "image" ? "on" : ""}">画像から作る</button>
      <button data-m="bulk" class="${mode === "bulk" ? "on" : ""}">まとめて（1行1枚）</button></div>`}</div>
    ${prefill?.notes?.length ? `<div class="panel notice">${prefill.notes.map(n => `<div>${esc(n)}</div>`).join("")}</div>` : ""}
    ${prefill?.kind === "memo" ? `<div class="panel notice">保存すると、このメモはメモ箱から消えます。</div>` : ""}
    <div class="panel"><div class="form-grid" style="margin-bottom:12px">
      <label class="field">科目<select id="subject">${subjectOptions(subject)}</select></label>
      <label class="field">系統・単元（任意）<input type="text" id="unit" list="units" value="${esc(unit)}" placeholder="例：自律神経系"><datalist id="units"></datalist></label>
      <label class="field" style="grid-column:1/-1">タグ（任意・スペース区切りで複数）<input type="text" id="tags" value="${esc(tagsInit)}" placeholder="例：頻出 計算 第110回"></label>
      <div class="chips" id="tagchips" style="grid-column:1/-1"></div>
    </div><div id="body"></div></div>
  </div>`));
  $main.querySelectorAll("[data-m]").forEach(b => b.addEventListener("click", () => go("add", b.dataset.m === "single" ? null : { mode: b.dataset.m })));
  $main.querySelector("#backBtn")?.addEventListener("click", () => history.back());
  const $s = $main.querySelector("#subject"), $u = $main.querySelector("#unit"), $t = $main.querySelector("#tags");
  if (!prefill) {   // 下書きのときは、いつものタグの既定値を書き換えない
    $t.addEventListener("change", () => store.set("addTags", $t.value.trim()));
    $t.addEventListener("input", () => store.set("addTags", $t.value.trim()));
  }
  const picker = await tagPicker($t, $main.querySelector("#tagchips"));
  async function loadUnits() {   // 系統の候補 = 使ったことのある系統 ＋ 過去問の出題テーマ
    const subj = encodeURIComponent($s.value);
    const [list, themes] = await Promise.all([api("GET", "units?subject=" + subj).catch(() => []),
      META.past_available ? api("GET", "past/themes?subject=" + subj).catch(() => []) : []]);
    const names = [...new Set([...list.filter(x => x.unit).map(x => x.unit), ...themes.map(t => t.theme)])];
    $main.querySelector("#units").innerHTML = names.map(n => `<option value="${esc(n)}">`).join("");
  }
  $s.addEventListener("change", () => { if (!prefill) { store.set("subject", $s.value); $u.value = store.get("unit:" + $s.value, ""); } loadUnits(); });
  $u.addEventListener("change", () => { if (!prefill) store.set("unit:" + $s.value, $u.value.trim()); });
  loadUnits();
  const body = $main.querySelector("#body");
  if (prefill || mode === "single") addSingle(body, $s, $u, $t, picker, prefill);
  else if (mode === "image") addImageCards(body, $s, $u, $t, picker);
  else addBulk(body, $s, $u, $t, picker);
}

function addSingle(body, $s, $u, $t, picker, prefill = null) {
  body.append(h(`<div>
    <div class="cf"></div>
    <div class="row" style="margin-top:12px"><button class="btn primary" id="save">追加する <kbd>Ctrl</kbd>+<kbd>Enter</kbd></button>
      <span class="sub">追加したカードは今日が期日になります。追加後も科目と系統はそのまま残ります。</span></div>
    <div id="recent" style="margin-top:16px"></div>
  </div>`));
  const form = cardForm(body.querySelector(".cf"), prefill ? { front: prefill.front, back: prefill.back } : {});
  const added = [];
  let saving = false;
  async function save() {
    if (saving) return;
    saving = true;
    try {
      if (!prefill) store.set("unit:" + $s.value, $u.value.trim());
      const body = { subject: $s.value, unit: $u.value, tags: $t.value, ...form.get(), ...(prefill?.source ? { source: prefill.source } : {}) };
      const choice = await overloadChoice(body.front, body.masks);
      if (choice === "cancel") return;
      let c;
      if (choice === "split") {
        const r = await api("POST", "cards/split", body);
        c = await api("GET", "cards/" + r.card_ids[0]);
        toast(`穴ごとに分けて ${r.card_ids.length}枚 追加しました`);
      } else {
        c = await api("POST", "cards", body);
      }
      if (prefill) {   // 下書きから作ったら、元の画面（メモ箱・過去問）に戻る
        if (prefill.kind === "memo") await api("DELETE", "memos/" + prefill.memoId).catch(() => {});
        toast(prefill.kind === "memo" ? "カードを追加し、メモを消しました" : "過去問からカードを追加しました");
        history.back();
        return;
      }
      picker.refresh();
      added.unshift(c);
      form.reset(); form.focus();
      toast(`追加しました（${c.subject}${c.unit ? "／" + c.unit : ""}）`);
      renderRecent();
    } catch (e) { fail(e); } finally { saving = false; }
  }
  function renderRecent() {
    const el = body.querySelector("#recent");
    el.innerHTML = added.length ? `<h2>今追加したカード（${added.length}枚）</h2><div class="table-wrap"><table><thead><tr><th></th><th>科目</th><th>系統</th><th>表面</th><th></th></tr></thead><tbody>
      ${added.slice(0, 10).map(c => `<tr><td class="thumb-cell">${thumbTag(c)}</td><td>${esc(c.subject)}</td><td>${esc(c.unit)}</td><td class="front-cell">${esc(c.front_plain)}</td>
        <td><button class="btn small" data-id="${c.id}">編集</button></td></tr>`).join("")}</tbody></table></div>` : "";
    el.querySelectorAll("[data-id]").forEach(b => b.addEventListener("click", () => openEditor(+b.dataset.id, async ch => {
      const i = added.findIndex(x => x.id === +b.dataset.id);
      if (ch === "deleted") added.splice(i, 1); else added[i] = await api("GET", "cards/" + b.dataset.id);
      renderRecent();
    })));
  }
  body.querySelector("#save").addEventListener("click", save);
  // 画面のどこにいても Ctrl+Enter で追加（画像の穴の編集を閉じた直後なども）
  keyHandler = e => { if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); save(); } };
  form.focus();
}

function addImageCards(body, $s, $u, $t, picker) {
  body.append(h(`<div>
    <label class="field">問いの文（画像の上に表示。前回の文を使います）
      <input type="text" id="iq" value="${esc(store.get("imageQuestion", "隠れた部分を答えよ"))}"></label>
    <div class="dropzone" id="dz" tabindex="0">
      <div class="dz-big">ここで <kbd>Ctrl</kbd>+<kbd>V</kbd>（スクリーンショットを貼り付け）</div>
      <div class="sub">画像ファイルをここにドラッグするか、クリック（タップ）して選ぶこともできます。<br>
        貼り付けると穴の編集画面が開きます。隠したい部分に四角形を描いて「完了」を押すと、そのままカードとして保存されます。</div>
    </div>
    <input type="file" id="ifile" accept="image/*" hidden>
    <div id="recent" style="margin-top:16px"></div>
  </div>`));
  const $q = body.querySelector("#iq"), $dz = body.querySelector("#dz"), $file = body.querySelector("#ifile");
  $q.addEventListener("input", () => store.set("imageQuestion", $q.value));
  const added = [];
  let busy = false;
  async function fromFile(file) {
    if (busy || !file) return;
    busy = true;
    try {
      toast("画像を取り込み中…");
      const id = await uploadImage(file);
      openMaskEditor(id, [], async rects => {
        if (!rects.length) { toast("穴がないので保存しませんでした（四角形を1つ以上描いてください）", true); return; }
        try {
          const front = ($q.value.trim() ? $q.value.trim() + "\n" : "") + `[[img:${id}]]`;
          const c = await api("POST", "cards", { subject: $s.value, unit: $u.value, tags: $t.value, front, back: "", masks: { [id]: rects } });
          store.set("unit:" + $s.value, $u.value.trim());
          added.unshift(c);
          picker.refresh();
          toast(`画像カードを追加しました（穴 ${rects.length}個）`);
          renderRecent();
        } catch (e) { fail(e); }
      });
    } catch (e) { fail(e); } finally { busy = false; }
  }
  function renderRecent() {
    const el = body.querySelector("#recent");
    el.innerHTML = added.length ? `<h2>今追加したカード（${added.length}枚）</h2><div class="table-wrap"><table><tbody>
      ${added.slice(0, 10).map(c => `<tr><td class="thumb-cell">${thumbTag(c)}</td><td>${esc(c.subject)}</td><td>${esc(c.unit)}</td>
        <td class="front-cell">${esc(c.front_plain)}</td><td><button class="btn small" data-id="${c.id}">編集</button></td></tr>`).join("")}</tbody></table></div>` : "";
    el.querySelectorAll("[data-id]").forEach(b => b.addEventListener("click", () => openEditor(+b.dataset.id, async ch => {
      const i = added.findIndex(x => x.id === +b.dataset.id);
      if (ch === "deleted") added.splice(i, 1); else added[i] = await api("GET", "cards/" + b.dataset.id);
      renderRecent();
    })));
  }
  // 画面のどこで貼り付けても受け付ける（入力欄で文字を貼る場合を除く）
  const onPaste = e => {
    if (!document.body.contains($dz)) { document.removeEventListener("paste", onPaste); return; }
    if (document.querySelector("dialog[open]")) return;
    const files = imageFiles(e.clipboardData && e.clipboardData.files);
    if (files.length) { e.preventDefault(); fromFile(files[0]); }
  };
  document.addEventListener("paste", onPaste);
  $dz.addEventListener("click", () => $file.click());
  $file.addEventListener("change", () => { fromFile($file.files[0]); $file.value = ""; });
  $dz.addEventListener("dragover", e => { e.preventDefault(); $dz.classList.add("drop"); });
  $dz.addEventListener("dragleave", () => $dz.classList.remove("drop"));
  $dz.addEventListener("drop", e => {
    e.preventDefault(); $dz.classList.remove("drop");
    const files = imageFiles(e.dataTransfer && e.dataTransfer.files);
    if (files.length) fromFile(files[0]);
  });
  $dz.focus();
}

function thumbTag(c) {
  return c.thumb_id ? `<img class="thumb" src="/api/images/${c.thumb_id}/thumb" alt="" loading="lazy">` : "";
}

function addBulk(body, $s, $u, $tags, picker) {
  body.append(h(`<div>
    <label class="field"><span>1行に1枚：<b>表面[Tab]裏面</b>　<span class="muted">Excel の2列をコピーして貼り付けると Tab 区切りになります。穴埋めだけの行は Tab なしでも可。空行は無視します</span></span>
      <textarea id="text" rows="12" placeholder="アトロピン&#9;ムスカリン受容体遮断&#10;{{c1::ピロカルピン}}は緑内障に使う"></textarea></label>
    <div id="pv" style="margin-top:12px"></div>
    <div class="row" style="margin-top:12px"><button class="btn primary" id="add" disabled>追加する</button>
      <span class="sub">すべて上の科目・系統・タグで、今日が期日の新規カードとして追加されます。</span></div>
  </div>`));
  const $t = body.querySelector("#text"), $pv = body.querySelector("#pv"), $add = body.querySelector("#add");
  $t.addEventListener("keydown", e => {   // テキスト欄で Tab を入力できるようにする
    if (e.key === "Tab" && !e.shiftKey && !e.ctrlKey) { e.preventDefault(); $t.setRangeText("\t", $t.selectionStart, $t.selectionEnd, "end"); $t.dispatchEvent(new Event("input")); }
    if (e.key === "Enter" && e.ctrlKey) { e.preventDefault(); $add.click(); }
  });
  let timer = null;
  $t.addEventListener("input", () => { clearTimeout(timer); timer = setTimeout(preview, 250); });
  async function preview() {
    if (!$t.value.trim()) { $pv.innerHTML = ""; $add.disabled = true; $add.textContent = "追加する"; return; }
    try {
      const p = await api("POST", "cards/bulk", { subject: $s.value, unit: $u.value, text: $t.value, dry_run: true });
      $pv.innerHTML = `<div class="sub"><b>${p.count}枚</b> を読み取りました${p.errors.length ? `。<span class="r-again">${p.errors.length}行に問題があります（直すまで追加できません）</span>` : ""}</div>
        ${p.errors.length ? `<ul class="errors">${p.errors.slice(0, 20).map(x => `<li>${x.line}行目：${esc(x.message)}</li>`).join("")}</ul>` : ""}
        ${p.samples.length ? `<div class="table-wrap" style="margin-top:8px"><table><thead><tr><th>表面（最初の5枚）</th><th>裏面</th></tr></thead><tbody>
          ${p.samples.map(s => `<tr><td>${s.question_html}</td><td>${s.back_html}</td></tr>`).join("")}</tbody></table></div>` : ""}`;
      $add.disabled = !p.count || p.errors.length > 0;
      $add.textContent = p.count ? `${p.count}枚を追加する` : "追加する";
    } catch (e) { fail(e); }
  }
  $add.addEventListener("click", async () => {
    if ($add.disabled) return;
    $add.disabled = true;
    try {
      store.set("unit:" + $s.value, $u.value.trim());
      const r = await api("POST", "cards/bulk", { subject: $s.value, unit: $u.value, tags: $tags.value, text: $t.value });
      picker.refresh();
      toast(`${r.added}枚を追加しました（${$s.value}${$u.value.trim() ? "／" + $u.value.trim() : ""}）`);
      $t.value = ""; $pv.innerHTML = ""; $add.textContent = "追加する";
    } catch (e) { fail(e); $add.disabled = false; }
  });
  $t.focus();
}

/* ---------- カード一覧 ---------- */
async function pageCards(params) {
  const f = {
    q: params.get("q") || "", subject: params.get("subject") || "", level: params.get("level") || "",
    due: params.get("due") || "", sort: params.get("sort") || "due", unit: params.has("unit") ? params.get("unit") : null,
    tag: params.get("tag") || "",
  };
  const allTags = await api("GET", "tags").catch(() => []);
  let offset = +(params.get("offset") || 0);
  const LIMIT = 50;
  $main.append(h(`<div>
    <div class="row" style="margin-bottom:12px"><h1 style="margin:0">カード一覧</h1><span class="sub" id="total"></span></div>
    <div class="panel">
      <div class="row" style="margin-bottom:12px">
        <input type="search" id="q" placeholder="表面・裏面・系統を検索" value="${esc(f.q)}" style="flex:1;min-width:200px">
        <select id="subject">${subjectOptions(f.subject, "科目：すべて")}</select>
        <select id="level">${options(LEVELS, f.level)}</select>
        <select id="due">${options(DUES, f.due)}</select>
        <select id="tag"></select>
        <select id="sort">${options(SORTS, f.sort)}</select>
      </div>
      ${f.unit !== null ? `<div class="row" style="margin-bottom:10px"><span class="tag accent">系統：${esc(f.unit || "（未設定）")}</span><button class="btn small" id="clearUnit">系統の絞り込みを外す</button></div>` : ""}
      <div class="table-wrap"><table><thead><tr><th></th><th>科目</th><th>系統</th><th>表面</th><th>間隔</th><th>期日</th><th class="num">周回</th><th>最後</th></tr></thead>
        <tbody id="rows"></tbody></table></div>
      <div class="pager" id="pager"></div>
    </div></div>`));
  const update = () => {
    const p = {};
    for (const k of ["q", "subject", "level", "due", "tag"]) if (f[k]) p[k] = f[k];
    if (f.sort !== "due") p.sort = f.sort;
    if (f.unit !== null) p.unit = f.unit;
    if (offset) p.offset = offset;
    history.replaceState(null, "", "#/cards" + (Object.keys(p).length ? "?" + new URLSearchParams(p) : ""));
    load();
  };
  const tagOptions = tags => options([["", "タグ：すべて"], ...tags.map(t => [t.tag, `${t.tag}（${t.n}）`]),
    ...(f.tag && !tags.some(t => t.tag === f.tag) ? [[f.tag, `${f.tag}（0）`]] : [])], f.tag);
  $main.querySelector("#tag").innerHTML = tagOptions(allTags);
  async function refreshTags() {   // 編集でタグが増減したとき
    const tags = await api("GET", "tags").catch(() => null);
    if (tags) $main.querySelector("#tag").innerHTML = tagOptions(tags);
  }
  let qTimer = null;
  $main.querySelector("#q").addEventListener("input", e => { clearTimeout(qTimer); qTimer = setTimeout(() => { f.q = e.target.value.trim(); offset = 0; update(); }, 250); });
  for (const k of ["subject", "level", "due", "sort", "tag"]) {
    $main.querySelector("#" + k).addEventListener("change", e => { f[k] = e.target.value; offset = 0; if (k === "subject") f.unit = null; update(); });
  }
  $main.querySelector("#clearUnit")?.addEventListener("click", () => { f.unit = null; offset = 0; go("cards", Object.fromEntries(Object.entries({ q: f.q, subject: f.subject, level: f.level, due: f.due, tag: f.tag }).filter(([, v]) => v))); });

  async function load() {
    const qs = new URLSearchParams({ limit: LIMIT, offset });
    for (const k of ["q", "subject", "level", "due", "sort", "tag"]) if (f[k]) qs.set(k, f[k]);
    if (f.unit !== null) qs.set("unit", f.unit);
    const res = await api("GET", "cards?" + qs);
    $main.querySelector("#total").textContent = `${res.total}枚`;
    const tb = $main.querySelector("#rows");
    tb.innerHTML = res.items.length ? res.items.map(c => `<tr class="clickable" data-id="${c.id}">
      <td class="thumb-cell">${thumbTag(c)}</td><td>${esc(c.subject)}</td><td>${esc(c.unit)}</td><td class="front-cell" title="${esc(c.front_plain)}">${esc(c.front_plain)}${c.tags.length ? `<div class="tagline">${c.tags.map(t => `<span class="tag">${esc(t)}</span>`).join("")}</div>` : ""}</td>
      <td>${intervalLabel(c.stage)}</td><td>${fmtDate(c.due)} <span class="sub">${relDue(c.due)}</span></td>
      <td class="num">${c.reps}</td><td>${ratingChip(c.last_rating)}</td></tr>`).join("")
      : `<tr><td colspan="8" class="empty">該当するカードはありません</td></tr>`;
    tb.querySelectorAll("tr[data-id]").forEach(tr => tr.addEventListener("click", () => openEditor(+tr.dataset.id, () => { refreshTags(); load(); })));
    const pg = $main.querySelector("#pager");
    const pages = Math.max(1, Math.ceil(res.total / LIMIT)), cur = Math.floor(offset / LIMIT) + 1;
    pg.innerHTML = res.total > LIMIT ? `<button class="btn small" id="prev" ${cur <= 1 ? "disabled" : ""}>前へ</button>
      <span class="sub">${cur} / ${pages}ページ</span><button class="btn small" id="next" ${cur >= pages ? "disabled" : ""}>次へ</button>` : "";
    pg.querySelector("#prev")?.addEventListener("click", () => { offset = Math.max(0, offset - LIMIT); update(); });
    pg.querySelector("#next")?.addEventListener("click", () => { offset += LIMIT; update(); });
  }
  keyHandler = e => { if (e.key === "/" && !isTyping(e)) { e.preventDefault(); $main.querySelector("#q").focus(); } };
  await load();
}

/* ---------- 編集ダイアログ ---------- */
async function openEditor(id, onChange) {
  const dlg = document.getElementById("modal");
  let c, hist;
  try { [c, hist] = await Promise.all([api("GET", "cards/" + id), api("GET", `cards/${id}/history`)]); }
  catch (e) { fail(e); return; }
  dlg.innerHTML = `<form method="dialog" id="ef">
    <div class="mh"><b>カードを編集</b><span class="tag">${intervalLabel(c.stage)}</span><span class="sub">期日 ${fmtDate(c.due)}・周回 ${c.reps}・${ratingChip(c.last_rating)}</span>
      <span class="spacer"></span><button class="btn small" value="cancel" formnovalidate>閉じる</button></div>
    <div class="mb">
      <div class="form-grid" style="margin-bottom:12px">
        <label class="field">科目<select name="subject">${subjectOptions(c.subject)}</select></label>
        <label class="field">系統・単元<input type="text" name="unit" value="${esc(c.unit)}"></label>
        <label class="field" style="grid-column:1/-1">タグ（スペース区切りで複数）<input type="text" name="tags" value="${esc(c.tags.join(" "))}" placeholder="例：頻出 計算"></label>
        <div class="chips etags" style="grid-column:1/-1"></div></div>
      <div class="cf"></div>
      <h2 style="margin-top:18px">評価の履歴（${hist.length}件）</h2>
      ${hist.length ? `<div class="table-wrap" style="max-height:200px"><table><thead><tr><th>学習日</th><th>日時</th><th>評価</th><th>間隔</th><th></th></tr></thead><tbody>
        ${hist.map(r => `<tr class="${r.before_reset ? "muted" : ""}"><td>${fmtDate(r.review_date)}</td><td class="sub">${esc(r.reviewed_at.replace("T", " "))}</td>
          <td>${ratingChip(r.rating)}</td><td>${r.is_recheck ? "—" : `${intervalLabel(r.stage_before)} → ${intervalLabel(r.stage_after)}`}</td>
          <td>${r.is_recheck ? '<span class="tag">再確認</span>' : ""}${r.before_reset ? '<span class="tag">リセット前</span>' : ""}</td></tr>`).join("")}
        </tbody></table></div>` : `<p class="muted">まだ評価していません</p>`}
    </div>
    <div class="mf"><button class="btn primary" value="save" id="esave">保存 <kbd>Ctrl</kbd>+<kbd>Enter</kbd></button>
      ${c.tags.includes(META.flag_tag) || c.tags.includes(META.leech_tag) ? `<button class="btn" type="button" id="efixed">${c.tags.includes(META.leech_tag) ? "作り直した" : "直した"}（印を外して保存）</button>` : ""}
      <span class="spacer"></span>
      <button class="btn" type="button" id="ereset">学習状況をリセット</button>
      <button class="btn danger" type="button" id="edel">削除</button></div></form>`;
  const form = dlg.querySelector("#ef");
  const cf = cardForm(dlg.querySelector(".cf"), c);
  tagPicker(form.tags, dlg.querySelector(".etags"));
  const close = () => dlg.close();
  async function save() {
    try {
      const body = { subject: form.subject.value, unit: form.unit.value, tags: form.tags.value, ...cf.get() };
      const choice = await overloadChoice(body.front, body.masks);
      if (choice === "cancel") return;
      if (choice === "split") {
        if (!confirm("このカードを、穴ごとの新しいカードに分けます。元のカードと、その評価の履歴は消えます。よろしいですか？")) return;
        const r = await api("POST", "cards/split", { ...body, source: c.source, replace_id: id });
        toast(`穴ごとに ${r.card_ids.length}枚 に分けました`); close(); onChange && onChange("deleted");
        return;
      }
      await api("PUT", "cards/" + id, body);
      toast("保存しました"); close(); onChange && onChange("saved");
    } catch (e) { fail(e); }
  }
  form.addEventListener("submit", e => { if (e.submitter && e.submitter.value === "save") { e.preventDefault(); save(); } });
  form.addEventListener("keydown", e => {
    if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); save(); }
  });
  dlg.querySelector("#efixed")?.addEventListener("click", () => {
    form.tags.value = splitTags(form.tags.value).filter(t => t !== META.flag_tag && t !== META.leech_tag).join(" ");
    save();
  });
  dlg.querySelector("#ereset").addEventListener("click", async () => {
    if (!confirm("このカードを新規に戻し、今日を期日にします。\n評価の履歴は残りますが、集計（周回数・○△✖・定着率）には数えなくなります。よろしいですか？")) return;
    try { await api("POST", `cards/${id}/reset`, {}); toast("学習状況をリセットしました"); close(); onChange && onChange("reset"); } catch (e) { fail(e); }
  });
  dlg.querySelector("#edel").addEventListener("click", async () => {
    if (!confirm("このカードを削除します。評価の履歴も消え、元に戻せません。よろしいですか？")) return;
    try { await api("DELETE", "cards/" + id); toast("削除しました"); close(); onChange && onChange("deleted"); } catch (e) { fail(e); }
  });
  dlg.showModal();
  cf.focus();
}

/* ---------- 科目別・系統別 ---------- */
async function pageStats() {
  const res = await api("GET", "stats/subjects");
  const open = new Set(store.get("openSubjects", []));
  $main.append(h(`<div>
    <div class="row" style="margin-bottom:12px"><h1 style="margin:0">科目別・系統別</h1>
      <span class="sub">科目の行をクリックすると系統別が開きます。○△✖は各カードの最後の評価（再確認を除く）。定着率＝間隔30日以上のカード÷全カード。</span></div>
    <div class="panel"><div class="table-wrap"><table>
      <thead><tr><th>科目／系統</th><th class="num">枚数</th><th class="num">○</th><th class="num">△</th><th class="num">✖</th><th class="num">未学習</th>
        <th class="num">平均周回</th><th>定着率</th><th></th></tr></thead>
      <tbody id="rows"></tbody></table></div></div></div>`));
  const tb = $main.querySelector("#rows");
  const cells = r => `<td class="num">${r.total}</td><td class="num r-good">${r.good}</td><td class="num r-fair">${r.fair}</td>
    <td class="num r-again">${r.again}</td><td class="num muted">${r.unlearned}</td><td class="num">${r.avg_reps.toFixed(2)}</td>
    <td style="white-space:nowrap"><span class="meter"><i style="width:${(r.mature_rate * 100).toFixed(1)}%"></i></span>${r.total ? pct(r.mature_rate) : "—"}</td>`;
  async function render() {
    tb.innerHTML = "";
    for (const r of res.rows) {
      const isOpen = open.has(r.subject) && r.total;
      const tr = h(`<table><tbody><tr class="${r.total ? "clickable" : ""}"><td><span class="caret">${r.total ? (isOpen ? "▾" : "▸") : ""}</span><b>${esc(r.subject)}</b></td>${cells(r)}
        <td><a class="btn small" href="#/cards?subject=${encodeURIComponent(r.subject)}">一覧</a></td></tr></tbody></table>`).querySelector("tr");
      tb.append(tr);
      if (r.total) tr.addEventListener("click", e => {
        if (e.target.closest("a")) return;
        open.has(r.subject) ? open.delete(r.subject) : open.add(r.subject);
        store.set("openSubjects", [...open]); render();
      });
      if (isOpen) {
        const units = await api("GET", "stats/units?subject=" + encodeURIComponent(r.subject));
        for (const u of units) {
          const ur = h(`<table><tbody><tr class="child"><td>${u.unit ? esc(u.unit) : '<span class="muted">（系統未設定）</span>'}</td>${cells(u)}
            <td><a class="btn small" href="#/cards?subject=${encodeURIComponent(r.subject)}&unit=${encodeURIComponent(u.unit)}">一覧</a></td></tr></tbody></table>`).querySelector("tr");
          tb.append(ur);
        }
      }
    }
    const t = res.total;
    tb.append(h(`<table><tbody><tr class="total"><td>合計</td>${cells(t)}<td></td></tr></tbody></table>`).querySelector("tr"));
  }
  await render();
}

/* ---------- 苦手リスト ---------- */
async function pageWeak(params) {
  const days = +(params.get("days") || 14), min = +(params.get("min") || 2);
  const w = await api("GET", `weak?days=${days}&min=${min}`);
  const seg = (name, cur, list) => `<div class="seg">${list.map(([v, l]) => `<button data-${name}="${v}" class="${v === cur ? "on" : ""}">${l}</button>`).join("")}</div>`;
  $main.append(h(`<div class="weak-wrap">
    <div class="row" style="margin-bottom:12px"><h1 style="margin:0">苦手リスト</h1>
      <span class="sub">${fmtDate(w.start)}〜${fmtDate(w.end)} の評価から（再確認の✖は数えません）</span></div>
    <div class="row" style="margin-bottom:16px">期間 ${seg("days", days, [[7, "7日"], [14, "14日"], [30, "30日"]])}
      ✖の回数 ${seg("min", min, [[1, "1回以上"], [2, "2回以上"], [3, "3回以上"]])}</div>
    <div class="panel"><h2>✖が多いカード（${w.cards.length}枚）</h2>
      ${w.cards.length ? `<div class="table-wrap"><table><thead><tr><th class="num">✖</th><th class="num">評価</th><th>科目</th><th>系統</th><th>表面</th><th>最後の✖</th><th>間隔</th></tr></thead><tbody>
        ${w.cards.map(c => `<tr class="clickable" data-id="${c.id}"><td class="num r-again"><b>${c.again}</b></td><td class="num">${c.reviews}</td>
          <td>${esc(c.subject)}</td><td>${esc(c.unit)}</td><td class="front-cell">${esc(c.front_plain)}</td><td>${fmtDate(c.last_again)}</td><td>${intervalLabel(c.stage)}</td></tr>`).join("")}
        </tbody></table></div>` : `<p class="empty">この条件に当てはまるカードはありません</p>`}</div>
    <div class="panel"><h2>✖が多い系統</h2>
      ${w.units.length ? `<div class="table-wrap"><table><thead><tr><th>科目</th><th>系統</th><th class="num">✖</th><th class="num">✖のカード</th><th class="num">評価</th><th>✖率</th><th></th></tr></thead><tbody>
        ${w.units.map(u => `<tr><td>${esc(u.subject)}</td><td>${u.unit ? esc(u.unit) : '<span class="muted">（系統未設定）</span>'}</td>
          <td class="num r-again"><b>${u.again}</b></td><td class="num">${u.again_cards}</td><td class="num">${u.reviews}</td>
          <td style="white-space:nowrap"><span class="meter"><i style="width:${(u.again_rate * 100).toFixed(1)}%;background:var(--again)"></i></span>${pct(u.again_rate)}</td>
          <td><a class="btn small" href="#/cards?subject=${encodeURIComponent(u.subject)}&unit=${encodeURIComponent(u.unit)}">一覧</a></td></tr>`).join("")}
        </tbody></table></div>` : `<p class="empty">この期間に✖はありません</p>`}</div></div>`));
  const leech = await api("GET", "cards?limit=200&sort=updated&tag=" + encodeURIComponent(META.leech_tag)).catch(() => ({ items: [] }));
  $main.querySelector(".weak-wrap").append(h(`<div class="panel"><h2>覚えにくいカード（「${esc(META.leech_tag)}」${leech.items.length}枚）</h2>
    <p class="sub">✖ が通算${META.leech_threshold}回になったカードに自動で付きます（再確認と練習の ✖ は数えません）。何度も間違えるカードは、覚え方より<b>カードの作り方</b>に原因があることが多いので、作り直してみてください。</p>
    <ul class="tips"><li><b>1枚に1つのことだけ</b>：答えが複数あるなら、カードを分ける（例：「副作用を3つ」→ 1つずつ）</li>
      <li><b>手がかりを足す</b>：ヒント {{c1::語句::ヒント}}、語呂合わせ、理由（なぜそうなるか）を裏面に書く</li>
      <li><b>似たものと区別する</b>：取り違える相手（例：β1 と β2）を並べた表や画像のカードを作る</li>
      <li><b>画像で覚える</b>：構造式・図・表は、画像の穴埋めにする</li>
      <li>作り直したら、編集画面の「作り直した（印を外して保存）」を押すと、そこから ✖ を数え直します</li></ul>
    ${leech.items.length ? `<div class="table-wrap"><table><thead><tr><th></th><th>科目</th><th>系統</th><th>表面</th><th>間隔</th></tr></thead><tbody>
      ${leech.items.map(c => `<tr class="clickable" data-id="${c.id}"><td class="thumb-cell">${thumbTag(c)}</td><td>${esc(c.subject)}</td><td>${esc(c.unit)}</td>
        <td class="front-cell">${esc(c.front_plain)}</td><td>${intervalLabel(c.stage)}</td></tr>`).join("")}</tbody></table></div>` : `<p class="empty">今はありません</p>`}
  </div>`));
  $main.querySelectorAll("[data-days]").forEach(b => b.addEventListener("click", () => go("weak", { days: b.dataset.days, min })));
  $main.querySelectorAll("[data-min]").forEach(b => b.addEventListener("click", () => go("weak", { days, min: b.dataset.min })));
  $main.querySelectorAll("tr[data-id]").forEach(tr => tr.addEventListener("click", () => openEditor(+tr.dataset.id, () => route())));
}

/* ---------- データ ---------- */
async function pageData() {
  const m = await api("GET", "meta");
  const urls = (m.lan_urls || []).length ? m.lan_urls.map(u => `<div class="path" style="margin:4px 0">${esc(u)}</div>`).join("")
    : `<p class="r-again">この PC の Wi-Fi のアドレスが見つかりませんでした。Wi-Fi につながっているか確認してください。</p>`;
  const ipad = m.mode === "cloud" ? `<div class="panel"><h2>クラウドモードで使用中</h2>
      <p class="sub">Tailscale でつないだ自分の端末から使っています。パスワードの変更はサーバーで <b>python server.py --set-password</b> を実行します（変更すると全端末がログアウトします）。</p></div>`
    : m.mode === "lan" ? `<div class="panel"><h2>iPad から使う</h2>
      ${m.is_local ? "" : `<p class="sub">データは PC の下のファイルに保存されています。バックアップや取り込みも PC のファイルに対して行われます。</p>`}
      <p class="sub">iPad を PC と同じ Wi-Fi につなぎ、Safari で次のアドレスを開いて、<b>登録用パスコード</b>を入力してください。</p>
      ${urls}
      <p class="sub">登録用パスコードは <b>PC の黒い画面</b>に表示されています（安全のため、この画面には表示しません）。一度入力した端末は、次回から入力不要です。</p>
      <div class="row" style="margin-top:6px">
        <span class="sub">新しい端末の登録：</span><b id="regState">${m.registration_open ? "受付中" : "停止中"}</b>
        <button class="btn small" id="regToggle">${m.registration_open ? "登録を止める" : "登録を再開する"}</button>
        <button class="btn small" id="reissue">パスコードを再発行する</button></div>
      <p class="sub">登録したい端末をすべて登録したら「登録を止める」にすると、パスコードを知られても新しい端末は入れません。
        再発行しても登録済みの端末はそのまま使えます。</p></div>`
    : `<div class="panel"><h2>iPad から使うには</h2>
      <p class="sub">いまは PC 専用モードで起動しています。黒い画面を閉じ、<b>start_ipad.bat</b> で起動し直すと、同じ Wi-Fi の iPad から使えます（パスコード付き）。</p></div>`;
  const devices = m.mode === "local" ? "" : `<div class="panel"><h2>登録済みの端末</h2>
      <div id="devList"><p class="sub">読み込み中…</p></div>
      <div class="row" style="margin-top:10px"><button class="btn small" id="revokeOthers">この端末以外をすべて解除</button>
        <button class="btn small" id="logout">この端末からログアウト</button></div>
      <p class="sub">iPad をなくしたときは、その端末の「解除」を押してください。解除した端末は、もう一度${m.mode === "cloud" ? "パスワード" : "パスコード"}を入れるまで使えません。</p></div>`;
  $main.append(h(`<div>
    <h1>データ（バックアップ・書き出し・取り込み）</h1>
    ${ipad}
    ${devices}
    ${m.can_shortcut ? `<div class="panel"><h2>デスクトップのショートカット</h2>
      <div class="row"><button class="btn primary" id="sc">デスクトップにショートカットを作る</button>
        <span class="sub">「国試フラッシュカード」と「国試フラッシュカード（iPad）」の2つを作ります（同じ名前があれば作り直します）。</span></div></div>` : ""}
    <div class="panel"><h2>データファイルの場所</h2>
      <div class="path">${esc(m.db_path)}</div>
      <p class="sub">カードと評価の履歴はすべてこの1つのファイルに入っています。このファイルをコピーすればバックアップになります。</p>
      <h2 style="margin-top:16px">バックアップ</h2>
      <div class="row"><button class="btn primary" id="bk">今すぐバックアップを作る</button>
        <span class="sub">保存先：</span><span class="path">${esc(m.backup_dir)}</span></div>
      <p class="sub">起動時と、起動中も${esc(String(m.backup_policy.interval_hours))}時間ごとに自動でバックアップを作り、作った直後に壊れていないか検査します。
        自動のものは日ごと${esc(String(m.backup_policy.keep_daily))}個・週ごと${esc(String(m.backup_policy.keep_weekly))}個・月ごと${esc(String(m.backup_policy.keep_monthly))}個を残します。
        手動・JSONの取り込み前・復元前のバックアップは自動では消しません。</p>
      <h2 style="margin-top:16px">バックアップから戻す</h2>
      <ol class="steps sub">
        <li>黒い画面（サーバー）を閉じてアプリを終了する</li>
        <li>アプリのフォルダの <b>restore.bat</b> をダブルクリックする</li>
        <li>一覧から戻したいバックアップの番号を入力し、内容を確認して <b>yes</b> と入力する（今のデータは自動でバックアップされます）</li>
        <li>アプリを起動し直す</li></ol>
      <p class="sub">バックアップのファイルの名前を変えて置いても起動しません（取り違えを防ぐため）。必ず restore.bat で戻してください。</p>
    </div>
    <div class="grid g2" style="margin-top:16px">
      <div class="panel"><h2>JSONで書き出す</h2>
        <p class="sub">全カードと評価の履歴を1つのJSONファイルに保存します。別のPCへの移動や、念のための控えに使えます。</p>
        <a class="btn primary" href="/api/export" download>JSONファイルを書き出す</a></div>
      <div class="panel"><h2>JSONを取り込む</h2>
        <p class="sub">このアプリで書き出したJSONを読み込みます。</p>
        <div class="row" style="margin-bottom:10px"><input type="file" id="file" accept=".json,application/json"></div>
        <div style="margin-bottom:10px">
          <label class="row" style="gap:6px"><input type="radio" name="mode" value="append" checked> <b>追加</b>：今のカードはそのまま、JSONのカードを新しいカードとして足す</label>
          <label class="row" style="gap:6px"><input type="radio" name="mode" value="replace"> <b>全置き換え</b>：今のカードと履歴をすべて消して、JSONの内容にする</label></div>
        <button class="btn" id="imp" disabled>取り込む</button>
        <p class="sub">どちらの場合も、取り込む前に自動でバックアップを作ります。</p></div>
    </div>
    <p class="sub" style="margin-top:16px">バージョン ${esc(m.version)}</p>
  </div>`));
  const secretKey = m.mode === "cloud" ? "password" : "current_passcode";
  const secretLabel = m.mode === "cloud" ? "パスワード" : "今の登録用パスコード（PC の黒い画面に表示）";
  $main.querySelector("#reissue")?.addEventListener("click", async () => {
    const code = await askSecret("パスコードの再発行", secretLabel, "再発行する");
    if (code === null) return;
    try {
      const r = await api("POST", "lan/passcode", { current_passcode: code });
      await showOnce("新しい登録用パスコード", r.passcode, "新しく登録する端末で、このパスコードを入力してください。この画面を閉じると、もう表示しません（PC の黒い画面には表示されます）。");
    } catch (e) { fail(e); }
  });
  $main.querySelector("#regToggle")?.addEventListener("click", async () => {
    const enable = !m.registration_open;
    let body = { enabled: enable };
    if (enable) {
      const code = await askSecret("新しい端末の登録を再開", secretLabel, "再開する");
      if (code === null) return;
      body.current_passcode = code;
    } else if (!confirm("新しい端末の登録を止めます（登録済みの端末はそのまま使えます）。よろしいですか？")) return;
    try { await api("POST", "lan/registration", body); toast(enable ? "新しい端末の登録を再開しました" : "新しい端末の登録を止めました"); route(); } catch (e) { fail(e); }
  });
  async function loadDevices() {
    const box = $main.querySelector("#devList");
    if (!box) return;
    let list;
    try { list = await api("GET", "devices"); } catch (e) { box.innerHTML = `<p class="r-again">${esc(e.message)}</p>`; return; }
    const d = iso => iso ? `${fmtDate(iso.slice(0, 10), false)} ${iso.slice(11, 16)}` : "";
    box.innerHTML = list.length ? `<div class="table-wrap"><table><thead><tr><th>端末</th><th>登録</th><th>最後に使った日時</th><th>期限</th><th></th></tr></thead><tbody>
      ${list.map(x => `<tr><td>${esc(x.name)}${x.current ? ` <span class="tag accent">この端末</span>` : ""}</td>
        <td>${x.legacy ? `<span class="sub">以前の版で登録</span>` : esc(d(x.created_at))}</td><td>${esc(d(x.last_used))}</td><td>${esc(d(x.expires_at))}</td>
        <td><button class="btn small danger" data-rev="${esc(x.id)}" data-cur="${x.current ? 1 : 0}">解除</button></td></tr>`).join("")}</tbody></table></div>`
      : `<p class="empty">登録済みの端末はありません</p>`;
    box.querySelectorAll("[data-rev]").forEach(b => b.addEventListener("click", async () => {
      const self = b.dataset.cur === "1";
      if (!confirm(self ? "この端末の登録を解除します（ログアウトします）。よろしいですか？" : "この端末の登録を解除します。よろしいですか？")) return;
      try { await api("DELETE", "devices/" + encodeURIComponent(b.dataset.rev)); if (self) { location.reload(); return; } toast("登録を解除しました"); loadDevices(); } catch (e) { fail(e); }
    }));
  }
  loadDevices();
  $main.querySelector("#revokeOthers")?.addEventListener("click", async () => {
    const code = await askSecret("この端末以外をすべて解除", m.mode === "cloud" ? "パスワード" : secretLabel, "すべて解除する");
    if (code === null) return;
    try { const r = await api("POST", "devices/revoke-others", { [secretKey]: code }); toast(`${r.revoked}台の登録を解除しました`); loadDevices(); } catch (e) { fail(e); }
  });
  $main.querySelector("#logout")?.addEventListener("click", async () => {
    if (!confirm("この端末からログアウトします。次に使うときはもう一度入力が必要です。よろしいですか？")) return;
    try { await api("POST", "logout", {}); location.reload(); } catch (e) { fail(e); }
  });
  $main.querySelector("#sc")?.addEventListener("click", async () => {
    try { const r = await api("POST", "shortcut", {}); toast(`デスクトップにショートカットを${r.created.length}つ作りました`); } catch (e) { fail(e); }
  });
  $main.querySelector("#bk").addEventListener("click", async () => {
    try { const r = await api("POST", "backup", {}); toast("バックアップを作りました：" + r.path.split(/[\\/]/).pop()); } catch (e) { fail(e); }
  });
  const $file = $main.querySelector("#file"), $imp = $main.querySelector("#imp");
  $file.addEventListener("change", () => { $imp.disabled = !$file.files.length; });
  $imp.addEventListener("click", async () => {
    const file = $file.files[0];
    if (!file) return;
    const mode = $main.querySelector("input[name=mode]:checked").value;
    let data;
    try { data = JSON.parse(await file.text()); } catch { toast("JSONファイルを読み取れませんでした", true); return; }
    const n = Array.isArray(data.cards) ? data.cards.length : "?";
    const msg = mode === "replace"
      ? `今のカードと履歴をすべて消して、「${file.name}」の ${n} 枚に置き換えます。\n（取り込む前に自動でバックアップを作ります）\nよろしいですか？`
      : `「${file.name}」の ${n} 枚を、今のカードに追加します。よろしいですか？`;
    if (!confirm(msg)) return;
    $imp.disabled = true;
    try {
      const r = await api("POST", "import", { mode, data });
      toast(`${r.cards}枚（評価 ${r.reviews}件）を取り込みました`);
      $file.value = "";
    } catch (e) { fail(e); } finally { $imp.disabled = !$file.files.length; }
  });
}

/* ---------- ログイン（LAN: 登録用パスコード／クラウド: パスワード） ---------- */
let loginShown = false;
function showLogin(mode) {
  if (loginShown) return;
  loginShown = true;
  keyHandler = null;
  document.getElementById("tabs").style.visibility = "hidden";
  $main.innerHTML = "";
  const cloud = mode === "cloud";
  $main.append(h(`<div class="panel login">
    <h1>${cloud ? "パスワードを入力" : "登録用パスコードを入力"}</h1>
    <p class="sub">${cloud ? "サーバーで設定したパスワードを入力してください。<br>一度入力すれば、この端末ではしばらく入力不要です（使わない日が続くと期限切れになります）。"
      : "PC の黒い画面に表示されている6桁の数字です（この PC で開いた場合も必要です）。<br>一度入力すれば、この端末は登録され、次回から入力不要です。"}</p>
    <form id="lf" class="row" autocomplete="${cloud ? "on" : "off"}">
      ${cloud ? `<input type="password" id="pc" class="pw" autocomplete="current-password" minlength="12" aria-label="パスワード" required>`
        : `<input type="text" id="pc" inputmode="numeric" pattern="[0-9]*" maxlength="6" placeholder="000000" aria-label="パスコード">`}
      <button class="btn primary big">入る</button></form>
    <p class="errors" id="lerr" style="padding:0"></p></div>`));
  const $pc = $main.querySelector("#pc");
  $pc.focus();
  $main.querySelector("#lf").addEventListener("submit", async e => {
    e.preventDefault();
    try {
      await api("POST", "login", cloud ? { password: $pc.value } : { passcode: $pc.value });
      location.reload();
    } catch (err) { $main.querySelector("#lerr").textContent = err.message; $pc.select(); }
  });
}

/* 確認のための入力（パスコード・パスワード）。キャンセルなら null */
function askSecret(title, label, okLabel) {
  return new Promise(resolve => {
    const dlg = document.createElement("dialog");
    dlg.className = "modal";
    dlg.innerHTML = `<form method="dialog"><div class="mh"><b>${esc(title)}</b></div>
      <div class="mb"><label class="field">${esc(label)}<input type="password" id="sec" autocomplete="off" required></label></div>
      <div class="row" style="justify-content:flex-end;padding:0 16px 16px"><button class="btn" value="cancel" formnovalidate>キャンセル</button>
        <button class="btn primary" value="ok">${esc(okLabel)}</button></div></form>`;
    document.body.append(dlg);
    let result = null;
    const $sec = dlg.querySelector("#sec");
    dlg.querySelector("form").addEventListener("submit", e => { if (e.submitter && e.submitter.value === "ok") result = $sec.value; });
    $sec.addEventListener("keydown", e => {   // Enter は「キャンセル」ではなく確定にする
      if (e.key === "Enter") { e.preventDefault(); if ($sec.value) { result = $sec.value; dlg.close(); } }
    });
    dlg.addEventListener("close", () => { dlg.remove(); resolve(result); });
    dlg.showModal();
  });
}
/* 一度だけ表示する（新しいパスコードなど） */
function showOnce(title, value, note) {
  return new Promise(resolve => {
    const dlg = document.createElement("dialog");
    dlg.className = "modal";
    dlg.innerHTML = `<form method="dialog"><div class="mh"><b>${esc(title)}</b></div>
      <div class="mb"><div class="passcode" style="text-align:center;margin:8px 0">${esc(value)}</div><p class="sub">${esc(note)}</p></div>
      <div class="row" style="justify-content:flex-end;padding:0 16px 16px"><button class="btn primary">閉じる</button></div></form>`;
    document.body.append(dlg);
    dlg.addEventListener("close", () => { dlg.remove(); resolve(); });
    dlg.showModal();
  });
}

/* ---------- 詰め込みすぎの確認（C2）：分けるかどうかは自分で選ぶ ---------- */
function holeStats(front, masks) {
  const text = String(front || "");
  const clozes = (text.match(/\{\{c\d+::/g) || []).length;
  const steps = /\{\{s\d+::/.test(text) ? 1 : 0;
  const rects = Object.values(masks || {}).reduce((a, v) => a + v.length, 0);
  const plain = text.replace(/\{\{[cs]\d+::([\s\S]*?)(?:::[\s\S]*?)?\}\}/g, "$1").replace(/\[\[img:\d+\]\]/g, "");
  return { holes: clozes + steps + rects, units: clozes + rects, length: plain.trim().length };
}
/* 戻り値: "keep"（このまま保存）/ "split"（穴ごとに分ける）/ "cancel"（戻って直す） */
function overloadChoice(front, masks) {
  const st = holeStats(front, masks);
  const many = st.holes >= META.overload_holes, long = st.length > 200;
  if (!many && !long) return Promise.resolve("keep");
  return new Promise(resolve => {
    const dlg = document.createElement("dialog");
    dlg.className = "modal";
    dlg.innerHTML = `<div class="mh"><b>1枚に詰め込みすぎていませんか？</b></div>
      <div class="mb"><p>${many ? `穴が <b>${st.holes}個</b> あります。` : ""}${long ? `文が <b>${st.length}文字</b> あります。` : ""}</p>
        <p class="sub">1枚に覚えることが多いと、一度に頭で処理する量が増えて覚えにくくなります（認知負荷）。
          穴ごとに別のカードに分けると、1枚1枚が軽くなり、どこが苦手かもはっきりします。</p>
        ${st.units >= 2 ? `<p class="sub">「穴ごとに分ける」を選ぶと、穴1つ（四角形1つ）ずつの <b>${st.units}枚</b> になります。ほかの穴は答えの語句に戻ります。</p>` : ""}</div>
      <div class="mf">${st.units >= 2 ? `<button class="btn primary" data-v="split">穴ごとに分ける（${st.units}枚）</button>` : ""}
        <button class="btn" data-v="keep">このまま保存</button><span class="spacer"></span>
        <button class="btn" data-v="cancel">戻って直す</button></div>`;
    document.body.append(dlg);
    let answer = "cancel";
    dlg.querySelectorAll("[data-v]").forEach(b => b.addEventListener("click", () => { answer = b.dataset.v; dlg.close(); }));
    dlg.addEventListener("close", () => { dlg.remove(); resolve(answer); });
    dlg.showModal();
  });
}

/* 選んだ行を計算の手順 {{s1::…}} {{s2::…}} にする（C5） */
function wrapSteps(ta) {
  const v = ta.value;
  let a = ta.selectionStart, b = ta.selectionEnd;
  a = v.lastIndexOf("\n", a - 1) + 1;
  const e = v.indexOf("\n", b);
  b = e === -1 ? v.length : e;
  const nums = [...v.matchAll(/\{\{s(\d+)::/g)].map(m => +m[1]);
  let n = nums.length ? Math.max(...nums) : 0;
  const lines = v.slice(a, b).split("\n").map(line => {
    if (!line.trim() || /\{\{s\d+::/.test(line)) return line;
    n += 1;
    return `{{s${n}::${line.trim()}}}`;
  });
  if (!n) { toast("手順にしたい行（1行に1手順）を選んでから押してください", true); return; }
  ta.focus();
  ta.setRangeText(lines.join("\n"), a, b, "select");
  ta.dispatchEvent(new Event("input"));
}

/* ---------- 自動生成 ---------- */
async function refreshGenBadge() {
  try {
    const r = await api("GET", "generated/count");
    const b = document.getElementById("genBadge");
    b.textContent = r.pending ? String(r.pending) : "";
    b.hidden = !r.pending;
  } catch { /* 表示できなくても動作に影響なし */ }
}
async function autoGen(trigger) {
  try {
    const r = await api("POST", "generated/run", { trigger });
    if (r.created) toast(`自動生成：新しいカードが ${r.created}枚 できました（未処理 ${r.pending}枚）。「自動生成」タブで追加するか選んでください`);
    refreshGenBadge();
    return r;
  } catch (e) { console.warn(e); return null; }
}

async function pageGen() {
  const [items, info] = await Promise.all([api("GET", "generated"), api("GET", "generated/style")]);
  const sty = info.style;
  const reasons = Object.entries(META.gen_reasons);
  $main.append(h(`<div>
    <div class="row" style="margin-bottom:12px"><h1 style="margin:0">自動生成</h1>
      <span class="tag ${items.length ? "warn" : ""}">未処理 ${items.length}枚</span>
      <span class="sub">（${META.gen_pending_limit}枚を超えると作るのを止めます）</span><span class="spacer"></span>
      <button class="btn primary" id="genNow">今すぐ作る</button></div>
    <div class="grid g2">
      <div class="panel"><h2>苦手なテーマ（直近30日の演習から）</h2>
        ${info.weak.length ? `<table><thead><tr><th>科目／テーマ</th><th class="num">評価</th><th class="num">✖</th><th class="num">要見直し</th></tr></thead><tbody>
          ${info.weak.map(w => `<tr><td>${esc(w.subject)}／${esc(w.theme)}</td><td class="num">${w.reviews}</td><td class="num r-again">${w.again}</td><td class="num">${w.leech}</td></tr>`).join("")}</tbody></table>`
          : `<p class="muted">まだ演習の結果がありません。カードの「系統」を出題テーマ名にして学習すると、苦手なテーマから作られます。</p>`}</div>
      <div class="panel"><h2>あなたの作り方の学習</h2>
        <p class="sub">あなたのカードで穴にした語句の傾向（語句の種類・長さ・文中の位置など）を数えて、同じような場所に穴を開けます。カードが増えるほど、あなたの傾向の比重が上がります。</p>
        <ul class="tips"><li>手本にしたカード：${sty.cards}枚（穴 ${sty.holes}か所）</li>
          <li>あなたの傾向の比重：<b>${Math.round(sty.alpha * 100)}%</b>（残りは標準のルール）</li>
          <li>1枚の穴の数：${sty.target_holes}つ　／　ヒント：${sty.use_hints ? "付ける" : "付けない"}</li>
          ${sty.favorite_types.length ? `<li>よく穴にする語句：${sty.favorite_types.map(esc).join("・")}</li>` : ""}
          <li>破棄の理由（${reasons.map(([, l]) => l).join("・")}）も、次の作り方に反映します</li></ul></div>
    </div>
    <div id="glist"></div></div>`));
  $main.querySelector("#genNow").addEventListener("click", async () => {
    const r = await autoGen("manual");
    if (r && !r.created) {
      const why = { pending_limit: `未処理が${META.gen_pending_limit}枚あるので作りませんでした。先に追加か破棄をしてください`,
        no_results: "演習の結果があるテーマがまだありません", daily_limit: "今日の上限に達しました" }[r.skipped]
        || "新しく作れる知識が見つかりませんでした（苦手なテーマの材料をすべて使ったか、すでにカードがあります）";
      toast(why, true);
    }
    route();
  });
  const list = $main.querySelector("#glist");
  if (!items.length) { list.innerHTML = `<div class="panel empty">未処理のカードはありません</div>`; return; }
  list.innerHTML = items.map(g => `<div class="panel gen-card" data-id="${g.id}">
      <div class="row"><span class="tag accent">${esc(g.subject)}</span><span class="tag">${esc(g.unit)}</span>
        <span class="tag">${esc(META.gen_kinds[g.kind] || g.kind)}</span><span class="sub">${fmtDate(g.created_date)}</span><span class="spacer"></span>
        <button class="btn small" data-a="peek">答えを見る</button></div>
      <div class="gen-q">${g.question_html}</div>
      <div class="sub gen-back">${g.back_html}</div>
      <div class="row gen-actions"><button class="btn primary small" data-a="add">追加</button>
        <button class="btn small" data-a="edit">直して追加</button><span class="spacer"></span>
        <span class="sub">破棄：</span>${reasons.map(([k, l]) => `<button class="chip" data-a="discard" data-r="${k}">${esc(l)}</button>`).join("")}
        <button class="chip" data-a="discard" data-r="">理由なし</button></div></div>`).join("");
  const done = (el, msg) => { el.classList.add("gen-done"); el.innerHTML = `<p class="sub">${esc(msg)}</p>`; refreshGenBadge(); };
  list.querySelectorAll(".gen-card").forEach(el => {
    const id = +el.dataset.id, g = items.find(x => x.id === id);
    el.querySelector("[data-a=peek]").addEventListener("click", () => el.querySelectorAll(".gen-q .cl").forEach(x => x.classList.toggle("open")));
    el.querySelector("[data-a=add]").addEventListener("click", async () => {
      try { await api("POST", `generated/${id}/add`, {}); done(el, "追加しました（タグ「自動生成」）"); } catch (e) { fail(e); }
    });
    el.querySelector("[data-a=edit]").addEventListener("click", () => editGenerated(g, ok => ok && done(el, "直して追加しました")));
    el.querySelectorAll("[data-a=discard]").forEach(b => b.addEventListener("click", async () => {
      try {
        await api("POST", `generated/${id}/discard`, { reason: b.dataset.r || null });
        done(el, b.dataset.r ? `破棄しました（${META.gen_reasons[b.dataset.r]}）。次の作り方に反映します` : "破棄しました");
      } catch (e) { fail(e); }
    }));
  });
}

function editGenerated(g, onDone) {
  const dlg = document.createElement("dialog");
  dlg.className = "modal";
  dlg.innerHTML = `<form method="dialog">
    <div class="mh"><b>直して追加</b><span class="sub">穴埋めは自由に直せます（${esc(META.gen_kinds[g.kind] || "")}）</span><span class="spacer"></span>
      <button class="btn small" value="cancel" formnovalidate>閉じる</button></div>
    <div class="mb"><div class="form-grid" style="margin-bottom:12px">
      <label class="field">科目<select name="subject">${subjectOptions(g.subject)}</select></label>
      <label class="field">系統・単元<input type="text" name="unit" value="${esc(g.unit)}"></label>
      <label class="field" style="grid-column:1/-1">タグ<input type="text" name="tags" value="${esc(META.gen_tag)}"></label></div>
      <div class="cf"></div></div>
    <div class="mf"><button class="btn primary" value="save">追加する <kbd>Ctrl</kbd>+<kbd>Enter</kbd></button></div></form>`;
  document.body.append(dlg);
  const form = dlg.querySelector("form");
  const cf = cardForm(dlg.querySelector(".cf"), { front: g.front, back: g.back });
  let ok = false;
  async function save() {
    const body = { subject: form.subject.value, unit: form.unit.value, tags: form.tags.value, ...cf.get() };
    const choice = await overloadChoice(body.front, body.masks);
    if (choice === "cancel") return;
    try {
      await api("POST", `generated/${g.id}/add`, { ...body, split: choice === "split" });
      ok = true;
      toast(choice === "split" ? "穴ごとに分けて追加しました" : "直して追加しました");
      dlg.close();
    } catch (e) { fail(e); }
  }
  form.addEventListener("submit", e => { if (e.submitter && e.submitter.value === "save") { e.preventDefault(); save(); } });
  form.addEventListener("keydown", e => { if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); save(); } });
  dlg.addEventListener("close", () => { dlg.remove(); onDone(ok); });
  dlg.showModal();
  cf.focus();
}

/* ---------- 起動 ---------- */
(async function init() {
  try { META = await api("GET", "meta"); }
  catch (e) { if (!loginShown) $main.innerHTML = `<div class="panel empty">${esc(e.message)}</div>`; return; }
  route();
  autoGen("daily");   // その日初めて開いたときに自動生成
})();
