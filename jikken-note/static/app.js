/* 実験ノート印刷ツール 画面プログラム */
'use strict';

// ============================================================
// 共通
// ============================================================
const $app = document.getElementById('app');
const NO_SERVER = 'ツールのサーバにつながりません。保存されていません。\n\n・起動.bat の黒い画面が開いているか確認してください（閉じると止まります）。\n・ZIPファイルは「すべて展開」してから起動.bat を開いてください。\n・他のPCから開いている場合は、ツールを起動しているPCが動いているか確認してください。\n\n入力した内容は画面に残っているので、サーバを起動し直してからもう一度保存してください。';
async function req(method, u, body) {
  let r;
  try {
    r = await fetch('/api/' + u, { method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  } catch (e) { alert(NO_SERVER); throw e; }
  let j;
  try { j = await r.json(); } catch (e) { alert('サーバから予期しない応答がありました（' + r.status + '）。保存されていない可能性があります。'); throw e; }
  if (j && j.login) { alert(j.error + (dirty ? '\n（入力中の内容は保存されていません）' : '')); dirty = false; location.reload(); throw new Error('login'); }
  if (j && j.error) { alert('保存・読み込みに失敗しました: ' + j.error); throw new Error(j.error); }
  return j;
}
const api = {
  get: u => req('GET', u),
  send: (method, u, body) => req(method, u, body),
};
// 同時編集の確認つき保存（他の人が先に保存していたら知らせる）
async function putWithCheck(u, data, base) {
  let r = await api.send('PUT', u, { data, base });
  if (r.conflict) {
    if (!confirm('このデータは、開いた後に別の人（または別の画面）が保存しています。\n\nOK：自分の内容で上書きする（相手の変更は消えます）\nキャンセル：保存しない（ページを開き直すと相手の内容を確認できます）')) return null;
    r = await api.send('PUT', u, { data, base, force: true });
  }
  return r.updated;
}
const esc = s => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const clone = o => JSON.parse(JSON.stringify(o));
const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
function toast(msg) { const t = document.getElementById('toast'); t.textContent = msg; t.classList.add('show'); clearTimeout(toast._t); toast._t = setTimeout(() => t.classList.remove('show'), 2200); }
function jpDate(s) { if (!s) return ''; const [y, m, d] = s.split('-'); return `${y}年${+m}月${+d}日`; }
function getPath(o, path) { return path.split('.').reduce((a, k) => (a == null ? a : a[k]), o); }
function setPath(o, path, v) { const ks = path.split('.'); const last = ks.pop(); const t = ks.reduce((a, k) => a[k], o); t[last] = v; }
function fmtNum(x) {
  if (x === '' || x == null || isNaN(x)) return '';
  const r = Math.round(x * 1000) / 1000;
  return String(r);
}
function num(v) { if (v === '' || v == null) return NaN; return parseFloat(String(v).replace(/[，,]/g, '').replace(/[０-９．]/g, c => String.fromCharCode(c.charCodeAt(0) - 0xFEE0))); }

let dirty = false;
window.addEventListener('beforeunload', e => { if (dirty) { e.preventDefault(); e.returnValue = ''; } });
function leaveOk() { if (!dirty) return true; if (confirm('保存していない変更があります。破棄して移動しますか？')) { dirty = false; return true; } return false; }

// ============================================================
// 文字の書式（可変欄・強調・上付き/下付きの自動変換）
// ============================================================
const TOKEN_RE = /\[\[([^\]]*)\]\]/g;
function parseToken(inner) {
  inner = inner.replace(/^⁣\d+⁣/, '');   // numberTokens で付けた通し番号の目印は除く
  const i = inner.indexOf('=');
  if (i < 0) return { label: inner.trim(), value: '' };
  return { label: inner.slice(0, i).trim(), value: inner.slice(i + 1) };
}
function setToken(str, k, value) {
  let n = -1;
  return str.replace(TOKEN_RE, (m, inner) => {
    n++;
    if (n !== k) return m;
    const t = parseToken(inner);
    return value === '' ? `[[${t.label}]]` : `[[${t.label}=${value}]]`;
  });
}
function countBlanks(doc) {
  let c = 0;
  const walk = v => {
    if (typeof v === 'string') { for (const m of v.matchAll(TOKEN_RE)) if (parseToken(m[1]).value === '') c++; }
    else if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === 'object') for (const k in v) { if (k !== 'src') walk(v[k]); }
  };
  const blocks = doc.blocks.filter(b => b.print !== false);
  walk(blocks); walk(doc.title);
  for (const b of blocks) if ((b.type === 'materials' && (b.n === '' || b.n == null)) || (b.type === 'dilution' && (b.conc === '' || b.conc == null)) || false) c++;
  for (const b of blocks) if (b.type === 'mastermix') {
    mmNorm(b);
    for (const m of b.mixes) if (m.n === '' || m.n == null) c++;
    if (b.pre && !b.pre.auto_n && (b.pre.n === '' || b.pre.n == null)) c++;
  }
  for (const b of blocks) if (b.type === 'gibson') {
    ensureGibson(b);
    for (const s2 of b.sets) {
      for (const f of s2.frags || []) for (const k of ['bp', 'conc']) if (f[k] === '' || f[k] == null) c++;
      // 減圧乾燥が必要な断片は、乾燥後の量が手入力の可変欄。未入力なら数える
      const g = gibCompute(s2, b);
      const mixesDef = [['s', g.rows]];
      if (s2.control !== false) { mixesDef.push(['c', [g.rows[0]]]); if (g.rows.length > 1) mixesDef.push(['ci', g.rows.slice(1)]); }
      for (const [key, rows] of mixesDef) {
        const ready = rows.every(r => !isNaN(r.vol));
        const sumv = rows.reduce((a, r) => a + (isNaN(r.vol) ? 0 : r.vol), 0);
        if (ready && sumv > g.max + 1e-9) {
          const d = (s2.dry && s2.dry[key]) || [];
          for (const r of rows) if (d[r.k] === '' || d[r.k] == null) c++;
        }
      }
    }
    if (b.mm && b.mm_show !== false && (b.mm.n === '' || b.mm.n == null)) c++;
  }
  return c;
}

const ELEMENTS = new Set('H He Li Be B C N O F Ne Na Mg Al Si P S Cl Ar K Ca Sc Ti V Cr Mn Fe Co Ni Cu Zn Ga Ge As Se Br Kr Rb Sr Y Zr Nb Mo Tc Ru Rh Pd Ag Cd In Sn Sb Te I Xe Cs Ba La Ce Pr Nd Pm Sm Eu Gd Tb Dy Ho Er Tm Yb Lu Hf Ta W Re Os Ir Pt Au Hg Tl Pb Bi Po At Rn Fr Ra Ac Th Pa U Np Pu'.split(' '));
const CHEM_OK = new Set(['H2O', 'H2O2', 'CO2', 'O2', 'N2', 'H2', 'H2SO4', 'H3PO4', 'HNO3', 'KH2PO4', 'K2HPO4', 'K3PO4', '(NH4)2SO4', 'NH4HCO3', 'NH4', 'SO4', 'PO4', 'K2CO3', 'KIO3', 'HIO4', 'B2O3', 'P2O5']);
function isFormula(tok) {
  if (!/\d/.test(tok)) return false;
  if (CHEM_OK.has(tok)) return true;
  const body = tok.replace(/[()]/g, '');
  const parts = body.match(/[A-Z][a-z]?\d*/g);
  if (!parts || parts.join('') !== body || parts.length < 2) return false;
  let two = false;
  for (const p of parts) { const el = p.replace(/\d+/g, ''); if (!ELEMENTS.has(el)) return false; if (el.length === 2) two = true; }
  if (/^\d/.test(tok)) return false;
  return two;
}
function autoScript(text, chem) {
  // 1) タンパク質名の直後の残基範囲 → 上付き  例: Orc2(1-236)
  text = text.replace(/([A-Z][A-Za-z0-9Δ]*[A-Za-z0-9Δ])\((\d+\s*[-–−~～]\s*\d+)\)/g, '$1<sup>$2</sup>');
  // 2) タグの個数 → 下付き  例: His12, His6, FLAG3
  text = text.replace(/(^|[^A-Za-z])(His|HIS|FLAG|Flag|Myc|myc|HA|Strep)(\d{1,2})(?![\d])/g, '$1$2<sub>$3</sub>');
  // 3) 化学式の数字 → 下付き  例: MgCl2, (NH4)2SO4
  if (chem) {
    text = text.replace(/(^|[^A-Za-z0-9])(\(?[A-Z][A-Za-z0-9()]*\d[A-Za-z0-9()]*)(?![A-Za-z0-9])/g, (m, pre, tok) => {
      if (!isFormula(tok)) return m;
      return pre + tok.replace(/([A-Za-z)])(\d+)/g, '$1<sub>$2</sub>');
    });
  }
  return text;
}
function markup(s) {
  return s
    .replace(/\*\*(.+?)\*\*/g, '<b>$1</b>')
    .replace(/==(.+?)==/g, '<mark class="hl">$1</mark>')
    .replace(/!!(.+?)!!/g, '<span class="red">$1</span>')
    .replace(/__(.+?)__/g, '<u>$1</u>')
    .replace(/\|\|(.+?)\|\|/g, '<span class="box">$1</span>')
    .replace(/\^\{(.+?)\}/g, '<sup>$1</sup>')
    .replace(/_\{(.+?)\}/g, '<sub>$1</sub>');
}
// 可変欄に、欄全体（文章なら全行）での通し番号を付けておく。
//   文章・操作手順は1行ずつ書式にするので、付けておかないと行ごとに 0 から数え直してしまい、
//   入力した文字が別の行の可変欄に入ってしまう（setToken は欄全体で数えるため）
function numberTokens(str) {
  let n = -1;
  return String(str ?? '').replace(TOKEN_RE, (m, inner) => `[[\u2063${++n}\u2063${inner}]]`);
}
function inlineFmt(raw, ctx) {
  // ctx: {mode:'print'|'preview'|'fill', path, chem}
  const toks = [];
  let s = String(raw ?? '').replace(TOKEN_RE, (m, inner) => {
    // 文章・操作手順では numberTokens で付けた通し番号を使う（無ければこの文字列の中での番号）
    const no = inner.match(/^\u2063(\d+)\u2063/);
    toks.push({ ...parseToken(no ? inner.slice(no[0].length) : inner), no: no ? +no[1] : toks.length });
    return '' + (toks.length - 1) + '';
  });
  s = markup(esc(s));
  s = s.split(/(<[^>]+>)/).map(part => part.startsWith('<') ? part : autoScript(part, ctx.chem)).join('');
  return s.replace(/(\d+)/g, (m, i) => tokenHtml(toks[+i], toks[+i].no, ctx));
}
function tokenHtml(t, k, ctx) {
  if (ctx.mode === 'fill' && ctx.path != null) {
    const v = t.value;
    const w = Math.max(3, Math.min(30, (v || t.label || '').length * 0.75 + 1.5));
    return `<input class="vin${v ? '' : ' empty'}" data-path="${esc(ctx.path)}" data-k="${k}" data-key="${esc(ctx.path)}#${k}" value="${esc(v)}" placeholder="${esc(t.label)}" title="${esc(t.label || '可変欄')}" style="width:${w}em">`;
  }
  if (t.value !== '') return `<span class="vf">${autoScript(markup(esc(t.value)), ctx.chem)}</span>`;
  const w = Math.max(3, Math.min(20, t.label.length * 1.0 + 1));
  const lbl = ctx.mode === 'preview' && t.label ? `<span class="lbl">${esc(t.label)}</span>` : '&nbsp;';
  return `<span class="vf blank" style="min-width:${w}em">${lbl}</span>`;
}

// ============================================================
// 書面の描画（印刷・プレビュー・入力モード共通）
// ============================================================
const HANG = /^[・※★→⇒〇●◎①②③④⑤⑥⑦⑧⑨⑩⑪⑫⑬⑭⑮⑯⑰⑱⑲⑳]/;
function splitIndent(line) {
  // 行頭の空白（半角・全角・タブ・Word由来の特殊なスペース）を字下げとして数える
  const m = line.match(/^[ 　\t\u00a0\u2000-\u200b\u202f\u205f]*/)[0];
  let ind = 0;
  for (const ch of m) ind += ch === '　' ? 1 : ch === '\t' ? 2 : ch === '\u200b' ? 0 : 0.5;
  if (m.length && ind === 0) ind = 0.5;
  return { ind, text: line.slice(m.length) };
}
function lineHtml(text, ind, ctx, extraCls = '') {
  if (text === '') return '<div class="gap"></div>';
  if (/^[↓⇓]$/.test(text.trim())) return `<div class="arrow" style="padding-left:${ind}em">↓</div>`;
  text = text.replace(/\t+/g, '　');
  const hang = HANG.test(text);
  return `<div class="ln${hang ? ' hang' : ''} ${extraCls}" style="padding-left:${ind + (hang ? 1 : 0)}em">${inlineFmt(text, ctx)}</div>`;
}
// 行の途中のタブで区切った行のまとまり → 列をそろえた並び（Word のタブ位置と同じ見た目）
function tabGroupHtml(rows, ind, ctx) {
  const n = Math.max(...rows.map(r => r.length));
  const cells = rows.map(r => Array.from({ length: n }, (_, k) => `<div class="tab-c">${inlineFmt(r[k] || '', ctx)}</div>`).join('')).join('');
  return `<div class="tabg" style="padding-left:${ind}em;grid-template-columns:repeat(${n - 1}, max-content) 1fr">${cells}</div>`;
}
function renderText(str, ctx, link) {
  // 行頭から始まる行と、その下の字下げした行をひとまとまりにして、ページの途中で切れないようにする
  let out = '', unit = '', br = null, brk = 'paren', tg = null;
  const flush = () => { if (unit) out += `<div class="keep">${unit}</div>`; unit = ''; };
  const flushTab = () => { if (tg) unit += tabGroupHtml(tg.rows, tg.ind, ctx); tg = null; };
  for (const l of String(str || '').split('\n')) {
    const { ind, text } = splitIndent(l);
    const t = text.trim();
    const isTab = !br && text.includes('\t') && !isMarker(t);
    if (tg && (!isTab || ind !== tg.ind)) flushTab();
    if (isTab) { if (!tg) { if (ind === 0) flush(); tg = { ind, rows: [] }; } tg.rows.push(text.replace(/\s+$/, '').split(/\t+/)); continue; }
    // 「((」〜「))」の間は、まとめてかっこでくくる
    if (BR_OPEN.test(t)) { br = []; brk = brKind(t); continue; }
    if (BRACE_OPEN.test(t)) { br = []; brk = 'brace'; continue; }
    const bcm = t.match(BRACE_CLOSE);
    if (bcm || BR_CLOSE.test(t)) { if (br) unit += notesHtml([{ open: true, kind: brk }, ...br, { close: true, label: bcm ? bcm[1] : '' }], 0, ctx); br = null; continue; }
    if (br) { br.push(text === '' ? { blank: true } : { ind, text }); continue; }
    if (text === '') { flush(); out += '<div class="gap"></div>'; continue; }
    if (ind === 0) flush();
    unit += lineHtml(text, ind, ctx);
  }
  if (br) unit += notesHtml([{ open: true, kind: brk }, ...br, { close: true }], 0, ctx);
  flushTab();
  flush();
  // 前後の「操作手順」をつなぐ矢印が、この文章（補足）の左を通る
  if (link) return `<div class="flow link keep">${link.head ? ARROW_HTML : ARROW_LINE_HTML}<div class="link-body">${out}</div>${link.head ? '<div class="flow-end short"></div>' : ''}</div>`;
  return out;
}
// ステップ間の下向き矢印（線と矢じりを同じ中心線にそろえる）
const ARROW_HTML = '<div class="flow-arrow"><div class="fa-line"></div><svg class="fa-head" viewBox="0 0 10 8" preserveAspectRatio="none"><polygon points="0,0 10,0 5,8" fill="#000"/></svg></div>';
const ARROW_LINE_HTML = '<div class="flow-arrow noh"><div class="fa-line"></div></div>';   // 矢じりなし（次のブロックへ続く）
// 補足をまとめてくくる：「((」〜「))」の行＝角の丸いかっこ、「{{」〜「}}」の行＝角の丸い枠
const BR_OPEN = /^(?:[(（]{2}|[{｛]{2})$/, BR_CLOSE = /^(?:[)）]{2}|[}｝]{2})\s*(.*)$/;
const brKind = t => /^[{｛]/.test(t) ? 'box' : 'paren';
// 数行まとめて右側に中かっこ「}」を付け、その右にコメント：「>>」〜「<< コメント」の行
//   コメントは中かっこのとがった所（高さの中心）にそろう
const BRACE_OPEN = /^[>＞]{2}$/, BRACE_CLOSE = /^[<＜]{2}\s*(.*)$/;
const isMarker = t => BR_OPEN.test(t) || BR_CLOSE.test(t) || BRACE_OPEN.test(t) || BRACE_CLOSE.test(t);
function braceWrap(inner, label, ctx, style = '') {
  // 上下の巻き込みと中央のとがりは大きさ固定、その間の縦線だけが行の数に合わせて伸びる
  const brace = '<div class="brace"><svg class="bt" viewBox="0 0 10 6" preserveAspectRatio="none"><path d="M0,0.7 Q5,0.7 5,6"/></svg><div class="bl"></div>'
    + '<svg class="bm" viewBox="0 0 10 12" preserveAspectRatio="none"><path d="M5,0 Q5,6 10,6 Q5,6 5,12"/></svg><div class="bl"></div>'
    + '<svg class="bb" viewBox="0 0 10 6" preserveAspectRatio="none"><path d="M5,0 Q5,5.3 0,5.3"/></svg></div>';
  return `<div class="brw" style="${style}"><div class="brw-body">${inner}</div>${brace}${label ? `<div class="brw-lbl">${inlineFmt(label, ctx)}</div>` : ''}</div>`;
}
// 補足の行の並び（{ind,text} / {blank} / {open} / {close}）→ HTML
function notesHtml(notes, minInd, ctx) {
  let h = '', buf = null, kind = 'paren';
  const one = n => n.blank ? '<div class="gap"></div>' : lineHtml(n.text, Math.max(n.ind, minInd), ctx);
  for (const n of notes) {
    if (n.open) { buf = []; kind = n.kind || 'paren'; continue; }
    if (n.close) {
      if (buf && buf.length && kind === 'brace') {
        const base = Math.min(...buf.filter(x => !x.blank).map(x => Math.max(x.ind, minInd)));
        h += braceWrap(buf.map(x => x.blank ? '<div class="gap"></div>' : lineHtml(x.text, Math.max(x.ind, minInd) - base, ctx)).join(''), n.label, ctx, `margin-left:${base}em`);
      } else if (buf && buf.length) {
        const base = Math.min(...buf.filter(x => !x.blank).map(x => Math.max(x.ind, minInd)));
        h += `<div class="nbr${kind === 'box' ? ' box' : ''}" style="margin-left:${base}em">${buf.map(x => x.blank ? '<div class="gap"></div>' : lineHtml(x.text, Math.max(x.ind, minInd) - base, ctx)).join('')}</div>`;
      }
      buf = null; continue;
    }
    if (buf) buf.push(n); else h += one(n);
  }
  if (buf && buf.length) h += notesHtml([{ open: true, kind }, ...buf, { close: true }], minInd, ctx);   // 「))」を書き忘れたとき
  return h;
}
function renderSteps(str, ctx, linkOut, lead) {
  // 1行1ステップ。字下げした行・※で始まる行は補足。
  // ステップの間には下向きの矢印を自動で入れる。補足があるときは、矢印が補足の横を通って長くなる。
  // 空行で区切ると矢印は入らない。
  // 行頭に空白（半角・全角）がある行と「※」で始まる行は補足。補足の間の空行も飛び越えて、
  // 次の「行頭から始まる行」まで矢印をつなげる。空行のすぐ後が行頭から始まる行なら矢印は入らない。
  // 「((」〜「))」の間の行は補足として、まとめてかっこでくくる。
  const isNote = (ind, text) => ind > 0 || /^[※＊*]/.test(String(text).replace(/\*\*|__|==|!!/g, ''));
  const rows = String(str || '').split('\n').map(splitIndent).filter(r => !/^[↓⇓]$/.test(r.text.trim()));
  const groups = [[]];
  let inBr = false, inBrace = false, pendBrace = false, stepBrace = false;
  const addNote = (g, n) => { if (g.length) g[g.length - 1].notes.push(n); else g.push({ step: null, notes: [n] }); };
  const nextReal = i => rows.slice(i + 1).find(x => x.text.trim() !== '' && !BR_OPEN.test(x.text.trim()) && !BRACE_OPEN.test(x.text.trim()));
  rows.forEach((r, i) => {
    const g = groups[groups.length - 1];
    const t = r.text.trim();
    if (BR_OPEN.test(t)) { inBr = true; addNote(g, { open: true, kind: brKind(t) }); return; }
    if (BR_CLOSE.test(t)) { if (inBr) addNote(g, { close: true }); inBr = false; return; }
    if (BRACE_OPEN.test(t)) {
      // 次の行が操作の項目なら項目をまとめる、補足なら補足をまとめる
      const nx = nextReal(i);
      if (nx && !isNote(nx.ind, nx.text)) { pendBrace = true; stepBrace = true; }
      else { inBr = true; inBrace = true; addNote(g, { open: true, kind: 'brace' }); }
      return;
    }
    const bc = t.match(BRACE_CLOSE);
    if (bc) {
      if (inBrace) { addNote(g, { close: true, label: bc[1] }); inBr = false; inBrace = false; }
      else if (stepBrace) { const last = g[g.length - 1]; if (last) { last.braceClose = true; last.label = bc[1]; } stepBrace = false; }
      return;
    }
    if (t === '') {
      if (inBr) { addNote(g, { blank: true }); return; }
      const next = nextReal(i);
      const opener = rows.slice(i + 1).find(x => x.text.trim() !== '');
      const ot = opener ? opener.text.trim() : '';
      if (g.length && next && (isNote(next.ind, next.text) || BR_OPEN.test(ot) || (BRACE_OPEN.test(ot) && isNote(next.ind, next.text)))) g[g.length - 1].notes.push({ blank: true });
      else if (g.length) groups.push([]);
      return;
    }
    if (inBr || isNote(r.ind, r.text)) addNote(g, { ind: inBr ? Math.max(r.ind, 1) : r.ind, text: r.text });
    else { g.push({ step: r.text, notes: [], braceOpen: pendBrace }); pendBrace = false; }
  });
  const parts = [];
  const lastG = groups.filter(g => g.length).pop();
  const firstG = groups.find(g => g.length);
  for (const g of groups) {
    if (!g.length) continue;
    let h = '', bw = null;
    g.forEach((st, i) => {
      // 項目・補足・次への矢印をひとまとまりにして、ページの途中で切れないようにする
      const line = st.step !== null ? lineHtml(st.step, 0, ctx) : '';
      let fl = '';
      const next = g[i + 1];
      const out = !next && g === lastG && linkOut && st.step !== null;   // 次の「操作手順」ブロックへ矢印でつなぐ
      if (st.step !== null && ((next && next.step !== null) || out)) {
        const lineOnly = out && linkOut === 'line';
        fl = `<div class="flow">${lineOnly ? ARROW_LINE_HTML : ARROW_HTML}${notesHtml(st.notes, 1.2, ctx)}<div class="flow-end${lineOnly ? ' short' : ''}"></div></div>`;
      } else {
        fl = notesHtml(st.notes, 0, ctx);
      }
      const ld = lead && g === firstG && i === 0 ? `<div class="flow lead">${ARROW_HTML}<div class="flow-end"></div></div>` : '';   // 前のブロックからの矢印
      // 項目を中かっこでまとめるとき：最後の項目の行までを中かっこの中に入れ、その下の矢印は外に出す
      if (st.braceOpen && !bw) bw = { inner: '' };
      if (bw) {
        if (st.braceClose || i === g.length - 1) {
          h += `<div class="stepunit keep">${ld}${braceWrap(bw.inner + line, st.label, ctx)}${fl}</div>`;
          bw = null;
        } else bw.inner += ld + line + fl;
        return;
      }
      h += `<div class="stepunit keep">${ld}${line}${fl}</div>`;
    });
    parts.push(h);
  }
  return parts.join('<div class="gap"></div>');
}
// 全体量で決める計算：「基準量あたりの量」×（作製量 ÷ 基準量）。単位は uL・mL・L を換算する
const VOL_UNITS = { uL: 0.001, mL: 1, L: 1000 };
function matVolInfo(b) {
  const base = isNaN(num(b.base)) || num(b.base) <= 0 ? 1 : num(b.base);
  const bu = VOL_UNITS[b.base_unit] ? b.base_unit : 'L';
  const mu = VOL_UNITS[b.make_unit] ? b.make_unit : 'mL';
  return { base, bu, mu, ratio: VOL_UNITS[mu] / (base * VOL_UNITS[bu]), per: base === 1 ? `/${bu}` : `/${fmtNum(base)}${bu}` };
}
function matCompute(b) {
  const n = num(b.n);
  const vol = b.mode === 'volume';
  const vi = vol ? matVolInfo(b) : null;
  const factor = isNaN(n) ? NaN : (vol ? n * vi.ratio : n);
  const total = num(b.total);
  let sumCalc = 0;
  for (const r of b.rows) if ((r.kind || 'calc') === 'calc' && !isNaN(num(r.per1))) sumCalc += num(r.per1);
  const restPer1 = isNaN(total) ? NaN : Math.round((total - sumCalc) * 1000) / 1000;
  return { n, factor, total, restPer1, vol, vi };
}
// ---------- 試薬と量：「式（自分で決める）」 ----------
//   =N*0.5*1.1 ／ =[[終濃度=10]]*N/[[原液濃度]] ／ =N-{Tris}-{NaCl} ／ =ROUNDUP(N*0.37*2)/2
//   N＝作製量（またはサンプル数）、{試薬名}＝その行の量（その行の単位のまま）、[[ ]]＝毎回入力する欄
//   使える記号：+ - * / ^ ( ) と ×・÷、% （10% = 0.1）。関数：ROUND・ROUNDUP・ROUNDDOWN・MAX・MIN・ABS・SQRT
const matNameKey = t => String(t || '').normalize('NFKC').replace(/\*\*|==|!!|__|\|\||\[\[[^\]]*\]\]/g, '').replace(/\s+/g, '').toLowerCase();
class FormulaError extends Error {}
const MAT_FUNCS = {
  ROUND: (x, d = 0) => { const p = 10 ** d; return Math.round(x * p) / p; },
  ROUNDUP: (x, d = 0) => { const p = 10 ** d; return Math.sign(x) * Math.ceil(Math.abs(x) * p - 1e-9) / p; },
  ROUNDDOWN: (x, d = 0) => { const p = 10 ** d; return Math.sign(x) * Math.floor(Math.abs(x) * p + 1e-9) / p; },
  MAX: (...a) => Math.max(...a), MIN: (...a) => Math.min(...a), ABS: x => Math.abs(x), SQRT: x => Math.sqrt(x),
};
// 式 → { value, error }。value が NaN で error が空なら「まだ入力していない欄がある」
function evalFormula(src, env) {
  const raw = String(src || '').trim().replace(/^[=＝]/, '');
  if (!raw.trim()) return { value: NaN, error: '式が空です' };
  // [[ ]] は先に取り出しておく（中の文字を計算の記号として読まないため）
  const toks = [];
  const text = raw.replace(TOKEN_RE, (m, inner) => { toks.push(parseToken(inner)); return `\u0001${toks.length - 1}\u0001`; })
    .normalize('NFKC').replace(/×/g, '*').replace(/÷/g, '/').replace(/[−–—]/g, '-');
  let i = 0;
  const peek = () => { while (text[i] === ' ' || text[i] === '\t') i++; return text[i]; };
  const fail = msg => { throw new FormulaError(msg); };
  function primary() {
    const ch = peek();
    if (ch === undefined) fail('式が途中で終わっています');
    if (ch === '(') { i++; const v = expr(); if (peek() !== ')') fail('「)」が足りません'); i++; return v; }
    if (ch === '\u0001') { const j = text.indexOf('\u0001', i + 1); const t = toks[+text.slice(i + 1, j)]; i = j + 1; return t.value.trim() === '' ? NaN : (isNaN(num(t.value)) ? fail(`[[${t.label}]] に数字でない値（${t.value}）が入っています`) : num(t.value)); }
    if (ch === '{') {
      const j = text.indexOf('}', i);
      if (j < 0) fail('「}」が足りません（試薬名は {Tris} のように書きます）');
      const name = text.slice(i + 1, j); i = j + 1;
      return env.ref(name);
    }
    const m = text.slice(i).match(/^(\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?/i);
    if (m) { i += m[0].length; let v = parseFloat(m[0]); if (peek() === '%') { i++; v /= 100; } return v; }
    const w = text.slice(i).match(/^[A-Za-z_]+/);
    if (w) {
      const name = w[0].toUpperCase(); i += w[0].length;
      if (name === 'N' && peek() !== '(') return env.N;
      const fn = MAT_FUNCS[name];
      if (!fn) fail(`「${w[0]}」は使えません（使える関数：${Object.keys(MAT_FUNCS).join('・')}、作製量は N）`);
      if (peek() !== '(') fail(`${name} の後ろに「(」が必要です`);
      i++;
      const args = [];
      if (peek() !== ')') { args.push(expr()); while (peek() === ',') { i++; args.push(expr()); } }
      if (peek() !== ')') fail(`${name}( の「)」が足りません`);
      i++;
      if (!args.length) fail(`${name}( ) の中に数を書いてください`);
      return fn(...args);
    }
    fail(`「${ch}」は式に使えません`);
  }
  function unary() { const ch = peek(); if (ch === '-') { i++; return -unary(); } if (ch === '+') { i++; return unary(); } return power(); }
  function power() { const b = primary(); if (peek() === '^') { i++; return b ** unary(); } return b; }
  function term() { let v = unary(); for (;;) { const ch = peek(); if (ch === '*') { i++; v *= unary(); } else if (ch === '/') { i++; const d = unary(); v = d === 0 ? fail('0 で割っています') : v / d; } else return v; } }
  function expr() { let v = term(); for (;;) { const ch = peek(); if (ch === '+') { i++; v += term(); } else if (ch === '-') { i++; v -= term(); } else return v; } }
  try {
    const v = expr();
    if (peek() !== undefined) fail(peek() === ')' ? '「(」が足りません' : `「${peek()}」の所がおかしいです（* や + が抜けていませんか）`);
    return { value: v, error: '' };
  } catch (e) {
    if (e instanceof FormulaError) return { value: NaN, error: e.message };
    throw e;
  }
}
// 試薬と量の各行の量（その行の単位のまま）。式の行は、ほかの行を {試薬名} で使える
function matAmounts(b, c = matCompute(b)) {
  const out = b.rows.map(() => null), busy = new Set();
  const keyIdx = {};
  b.rows.forEach((r, j) => { const k = matNameKey(r.name); if (k && !(k in keyIdx)) keyIdx[k] = j; });
  const one = j => {
    if (out[j]) return out[j];
    const r = b.rows[j], kind = r.kind || 'calc';
    let v = NaN, error = '';
    if (kind === 'calc') v = num(r.per1) * c.factor;
    else if (kind === 'rest') v = c.restPer1 * c.factor;
    else if (kind === 'vol' || kind === 'ratio') {
      const k = kind === 'ratio' ? num(r.per1) : 1, mu = c.vol ? c.vi.mu : null;
      v = c.n * k * (mu && VOL_UNITS[r.unit] ? VOL_UNITS[mu] / VOL_UNITS[r.unit] : 1);
    } else if (kind === 'text') v = num(String(r.value || '').replace(TOKEN_RE, (m, inner) => parseToken(inner).value));
    else if (kind === 'formula') {
      if (busy.has(j)) return { v: NaN, error: '式が自分自身を使っています（ぐるぐる回る参照）' };
      busy.add(j);
      const res = evalFormula(r.formula, {
        N: c.n,
        ref: name => {
          const k = matNameKey(name);
          if (!(k in keyIdx)) throw new FormulaError(`{${name}} という試薬が見つかりません（試薬名を変えたときは、式も直してください）`);
          if (busy.has(keyIdx[k])) throw new FormulaError(`{${name}} を使うと、式がぐるぐる回ってしまいます（自分自身を使っていませんか）`);
          const o = one(keyIdx[k]);
          if (o.error) throw new FormulaError(`{${name}} の式にエラーがあります`);
          return o.v;
        },
      });
      busy.delete(j);
      v = res.value; error = res.error;
    }
    return (out[j] = { v, error });
  };
  b.rows.forEach((_, j) => one(j));
  return out;
}
// 式を、印刷で読める形に（{Tris} → Tris、* → ×、/ → ÷、N → 作製量）
function formulaReadable(src, b) {
  return String(src || '').trim().replace(/^[=＝]/, '').replace(TOKEN_RE, (m, inner) => { const t = parseToken(inner); return t.value !== '' ? t.value : t.label || '□'; })
    .replace(/\{([^}]*)\}/g, '$1').replace(/\bN\b/g, b.mode === 'volume' ? '作製量' : (b.nunit || 'サンプル') + '数').replace(/\*/g, '×').replace(/\//g, '÷');
}
function renderMaterials(b, bp, ctx) {
  const c = matCompute(b);
  const nHtml = ctx.mode === 'fill'
    ? `<input class="vin${b.n === '' || b.n == null ? ' empty' : ''}" data-num="1" data-path="${bp}.n" data-key="${bp}.n" value="${esc(b.n ?? '')}" placeholder="${c.vol ? '量' : '数'}" style="width:4em">`
    : (b.n !== '' && b.n != null ? `<span class="vf">${esc(b.n)}</span>` : `<span class="vf blank" style="min-width:3em">&nbsp;</span>`);
  const label = inlineFmt(b.label || '', { ...ctx, path: `${bp}.label` });
  const head = c.vol
    ? `${label}（作製量：${nHtml} ${esc(c.vi.mu)}）`
    : `${label}（×${nHtml}${esc(b.nunit || 'サンプル')}分）`;
  const amt = (per1, unit) => {
    if (isNaN(per1)) return `<span class="vf blank">&nbsp;</span>${esc(unit)}`;
    if (isNaN(c.factor)) return `<span class="vf blank" style="min-width:3em">&nbsp;</span>${esc(unit)}`;
    return `<span class="vf calc">${fmtNum(per1 * c.factor)}</span>${esc(unit)}`;
  };
  let rows = '';
  const amounts = b.rows.some(r => r.kind === 'formula') ? matAmounts(b, c) : null;
  b.rows.forEach((r, i) => {
    const kind = r.kind || 'calc';
    if (kind === 'formula') {
      const rp = `${bp}.rows.${i}`, o = amounts[i];
      const a = isNaN(o.v) ? `<span class="vf blank" style="min-width:3em">&nbsp;</span>${esc(r.unit || '')}` : `<span class="vf calc">${fmtNum(o.v)}</span>${esc(r.unit || '')}`;
      // 毎回入力する欄（[[原液濃度]] など）は、右側に「原液濃度 □」の形で出す（記録の入力画面では黄色の欄）
      const toks = [...String(r.formula || '').matchAll(TOKEN_RE)];
      const tokLine = toks.length ? inlineFmt(toks.map(m => `${parseToken(m[1]).label} ${m[0]}`).join('、'), { ...ctx, path: `${rp}.formula` }) : '';
      let refHtml = r.ref ? inlineFmt(r.ref, { ...ctx, path: `${rp}.ref` }) : '';
      if (!r.ref && r.showf) refHtml = `（${esc(formulaReadable(r.formula, b))}）`;
      if (tokLine && (ctx.mode === 'fill' || !r.showf)) refHtml += `（${tokLine}）`;
      if (o.error && ctx.mode === 'preview') refHtml += `<span class="mat-err">⚠ 式：${esc(o.error)}</span>`;
      const bullet = r.nobullet ? '' : '・';
      rows += `<tr><td class="nm" style="padding-left:${1 + (+r.indent || 0)}em">${bullet}${inlineFmt(r.name, { ...ctx, path: `${rp}.name` })}</td><td>：</td><td class="amt">${a}</td><td>${refHtml}</td><td class="note">${inlineFmt(r.note || '', { ...ctx, path: `${rp}.note` })}</td></tr>`;
      return;
    }
    const rp = `${bp}.rows.${i}`;
    let a = '', ref = '';
    const unitRef = r.unit + (c.vol ? c.vi.per : '');
    if (kind === 'calc') { a = amt(num(r.per1), r.unit); ref = isNaN(num(r.per1)) ? '' : fmtNum(num(r.per1)) + unitRef; }
    else if (kind === 'rest') { a = amt(c.restPer1, r.unit); ref = isNaN(c.restPer1) ? '残り' : fmtNum(c.restPer1) + unitRef; }
    else if (kind === 'vol' || kind === 'ratio') {
      // 作製量と同じ量（vol）、または作製量 × 割合（ratio）。単位が uL・mL・L なら作製量の単位から換算する
      const k = kind === 'ratio' ? num(r.per1) : 1;
      const mu = c.vol ? c.vi.mu : null;
      const conv = mu && VOL_UNITS[r.unit] ? VOL_UNITS[mu] / VOL_UNITS[r.unit] : 1;
      const v = c.n * k * conv;
      a = isNaN(v) ? `<span class="vf blank" style="min-width:3em">&nbsp;</span>${esc(r.unit)}` : `<span class="vf calc">${fmtNum(v)}</span>${esc(r.unit)}`;
      if (kind === 'ratio' && !r.ref && !isNaN(k)) ref = `作製量×${fmtNum(k)}`;
    }
    else { a = inlineFmt(r.value || '', { ...ctx, path: `${rp}.value` }) + esc(r.unit || ''); }
    const refHtml = (kind === 'text' || kind === 'vol' || kind === 'ratio') ? (r.ref ? inlineFmt(r.ref, { ...ctx, path: `${rp}.ref` }) : (ref ? `（${esc(ref)}）` : '')) : (ref ? `（${esc(ref)}）` : '');
    const bullet = r.nobullet ? '' : '・';
    rows += `<tr><td class="nm" style="padding-left:${1 + (+r.indent || 0)}em">${bullet}${inlineFmt(r.name, { ...ctx, path: `${rp}.name` })}</td><td>：</td><td class="amt">${a}</td><td>${refHtml}</td><td class="note">${inlineFmt(r.note || '', { ...ctx, path: `${rp}.note` })}</td></tr>`;
  });
  if (b.total !== '' && b.total != null) {
    rows += `<tr class="total"><td class="nm">　${esc(b.total_label || 'Total')}</td><td>：</td><td class="amt">${amt(c.total, b.total_unit || '')}</td><td>（${fmtNum(c.total)}${esc(b.total_unit || '')}${c.vol ? esc(c.vi.per) : ''}）</td><td></td></tr>`;
  }
  const hdr = c.vol ? '' : '<tr class="mh"><td></td><td></td><td></td><td>（×１量）</td><td></td></tr>';
  return `<div class="mat"><div class="mat-h"><span>${head}</span></div><table class="mat-t">${hdr}${rows}</table></div>`;
}
// ---------- 鋳型DNA・段階希釈 ----------
const AMT_UNITS = { ug: 1000, ng: 1, pg: 1e-3, fg: 1e-6 };   // ng を 1 とした大きさ
function fmtAmt(ng, suffix = '') {
  // 1〜1000 に収まる単位を選ぶ（例 0.1ng → 100pg）
  if (isNaN(ng)) return '';
  if (ng === 0) return '0 ng' + suffix;
  let u = 'fg';
  for (const k of ['ug', 'ng', 'pg', 'fg']) { if (Math.abs(ng) / AMT_UNITS[k] >= 1 - 1e-9) { u = k; break; } }
  const v = ng / AMT_UNITS[u];
  return `${+v.toPrecision(3)} ${u}${suffix}`;
}
function dilCompute(b) {
  const cu = AMT_UNITS[String(b.conc_unit || 'ng/uL').split('/')[0]] || 1;
  const c0 = num(b.conc) * cu;                     // ng/uL
  const v = num(b.per_rxn), make = num(b.make), takeDef = num(b.take);
  const R = b.rows || [];
  let fdef = num(b.factor);
  // 最終濃度で決める：段ごとに決めた倍率を除いた残りを、ほかの段で同じ倍率に分ける
  if (b.by === 'final') {
    const cf = num(b.final) * (AMT_UNITS[String(b.final_unit || b.conc_unit || 'ng/uL').split('/')[0]] || 1);
    const fixed = R.filter(r => !isNaN(num(r.f))), P = fixed.reduce((t, r) => t * num(r.f), 1), m = R.length - fixed.length;
    fdef = m > 0 && c0 > 0 && cf > 0 ? Math.pow(c0 / cf / P, 1 / m) : NaN;
  }
  const byTake = b.vol_by === 'take';
  const rows = [];
  let c = c0, total = 1;
  R.forEach((r, k) => {
    const f = isNaN(num(r.f)) ? fdef : num(r.f);
    total *= f;
    c = c / f;
    let mk, take;
    if (byTake) { take = isNaN(num(r.take)) ? takeDef : num(r.take); mk = take * f; }   // 前の液から取る量で決める（作製量＝取る量×倍率）
    else { mk = isNaN(num(r.make)) ? make : num(r.make); take = mk / f; }               // この段だけ作製量を変えられる
    rows.push({ k, f, total, c, amt: c * v, make: mk, take, dil: mk - take, note: r.note || '' });
  });
  // 次の段に取られる量と反応に使う量を引いても液が残るか
  rows.forEach((r, k) => { const nx = rows[k + 1]; r.short = (nx && !isNaN(nx.take) ? nx.take : 0) + (isNaN(v) ? 0 : v) > r.make + 1e-9; });
  return { c0, v, make, rows, fdef };
}
function renderDilution(b, bp, ctx) {
  const d = dilCompute(b);
  const cell = (txt, w = '3em') => txt ? `<span class="vf calc">${esc(txt)}</span>` : `<span class="vf blank" style="min-width:${w}">&nbsp;</span>`;
  const unit = esc(b.conc_unit || 'ng/uL');
  const concIn = ctx.mode === 'fill'
    ? `<input class="vin${b.conc === '' || b.conc == null ? ' empty' : ''}" data-num="1" data-path="${bp}.conc" data-key="${bp}.conc" value="${esc(b.conc ?? '')}" placeholder="濃度" style="width:4.5em">`
    : (b.conc !== '' && b.conc != null ? `<span class="vf">${esc(b.conc)}</span>` : '<span class="vf blank" style="min-width:3em">&nbsp;</span>');
  const nm = b.name ? `　${inlineFmt(b.name, { ...ctx, mode: ctx.mode === 'fill' ? 'print' : ctx.mode })}` : '';
  const head = `<div data-part="h"><div class="blk-h">【${inlineFmt(b.label || '鋳型DNA', { ...ctx, mode: ctx.mode === 'fill' ? 'print' : ctx.mode })}】<span class="extra">${nm}</span></div>
    <div class="dil-info">原液の濃度：${concIn} ${unit}</div>
    <div class="dil-info">1反応（1レーン）に ${cell(fmtNum(d.v), '2em')} uL 使用</div></div>`;
  const no = k => k < 0 ? '原液' : (b.marks === 'num' ? String(k + 1) : '①②③④⑤⑥⑦⑧⑨⑩⑪⑫⑬⑭⑮⑯⑰⑱⑲⑳'[k] || String(k + 1));
  const dil = esc(b.diluent || '1/10TE');
  let rows = '';
  if (b.show_stock !== false) rows += `<tr><td>${no(-1)}</td><td>—</td><td class="num">${cell(fmtAmt(d.c0, '/uL'))}</td><td class="num">${cell(fmtAmt(d.c0 * d.v))}</td><td></td><td></td><td></td><td></td></tr>`;
  d.rows.forEach(r => {
    rows += `<tr><td>${no(r.k)}</td><td>1/${esc(fmtNum(r.total))}</td><td class="num">${cell(fmtAmt(r.c, '/uL'))}</td><td class="num">${cell(fmtAmt(r.amt))}</td>
      <td class="num">${isNaN(r.take) ? cell('') : `${no(r.k - 1)} ${esc(fmtNum(r.take))} uL`}</td><td class="num">${isNaN(r.dil) ? cell('') : `${esc(fmtNum(r.dil))} uL`}</td><td class="num">${isNaN(r.make) ? cell('') : `${esc(fmtNum(r.make))} uL${r.short ? '<span class="red no-print-hint">（不足）</span>' : ''}`}</td>
      <td class="note">${inlineFmt(r.note, { ...ctx, mode: ctx.mode === 'fill' ? 'print' : ctx.mode })}</td></tr>`;
  });
  const hasNote = d.rows.some(r => r.note);
  const table = `<table class="grid dil-t${hasNote ? '' : ' no-note'}" data-part="table"><tr class="hr"><td>No.</td><td>希釈</td><td>濃度</td><td>鋳型量<br>(1反応)</td><td>前の液</td><td>${dil}</td><td>作製量</td><td>メモ</td></tr>${rows}</table>`;
  return `<div class="dil">${head}${table}</div>` + (ctx.mode === 'fill' ? `<details class="fig-ed no-print"><summary>この表を編集（倍率・段数・作製量など）</summary>${dilEdHtml(b, bp)}</details>` : '');
}
// ---------- Master mix（ピペッティング表） ----------
//   PCRの種類（温度Gradient PCR／QuickChange／Touch down）を選ぶと、pre-mix と Master mix の1反応あたりの量が自動で入る
//   作る順に上から：pre-mix（stMilliQ・Buffer・dNTP・ポリメラーゼをまとめて作る）→ Master mix（pre-mix ＋ Primer ＋ Template）
//   Master mix は Primer の組合せ違いで何パターンでも足せる（b.mixes）。pre-mix の反応数は「Master mix の分の合計」で自動にもできる
//   余剰分は pre-mix と Master mix で別々。「全体−他」の行（stMilliQ）は常に一番上
//   Template の濃度（元の濃度 → 希釈後）は、ブロックの一番下に1か所だけ（b.tmpl）。Template の行の量が空なら濃度から計算する
const MM_UNITS = ['uL', 'mL'];
const MM_CONC_UNITS = ['ng/uL', 'pg/uL', 'ug/uL', 'fg/uL', 'mg/mL', 'ug/mL', 'ng/mL', 'M', 'mM', 'uM', 'nM', 'pM', '×', 'U/uL', '%'];
const MM_CONC_FAM = [
  { 'mg/mL': 1e3, 'ug/uL': 1e3, 'ug/mL': 1, 'ng/uL': 1, 'ng/mL': 1e-3, 'pg/uL': 1e-3, 'fg/uL': 1e-6 },   // 重さ／体積（ng/uL を 1）
  { M: 1e9, mM: 1e6, uM: 1e3, nM: 1, pM: 1e-3 },                                                         // モル濃度（nM を 1）
];
// 濃度の単位を換えるときの倍率（from の値 × 倍率 ＝ to の値）。換えられない組合せは NaN
function mmConcFactor(from, to) {
  if (from === to) return 1;
  for (const f of MM_CONC_FAM) if (f[from] != null && f[to] != null) return f[from] / f[to];
  return NaN;
}
const MM_PRESETS = {
  gradient: { name: '温度Gradient PCR', pre: { total: '8.9', rows: [['5×PS Buffer', '2'], ['dNTP', '0.8'], ['Prime STAR', '0.1']] }, total: '10', primer: '0.05' },
  quickchange: { name: 'QuickChange', pre: { total: '8.5', rows: [['5×PS Buffer', '2'], ['dNTP', '0.8'], ['Prime STAR', '0.1']] }, total: '10', primer: '0.25' },
  touchdown: { name: 'Touch down', pre: { total: '48.5', rows: [['5×PS Buffer', '10'], ['dNTPs', '4'], ['Prime STAR', '0.5']] }, total: '50', primer: '0.25' },
};
const mmPreRows = p => [{ name: 'stMilliQ', kind: 'rest', per1: '', unit: 'uL' }, ...p.pre.rows.map(([name, v]) => ({ name, kind: 'calc', per1: v, unit: 'uL' }))];
const mmMixRows = (p, names = []) => [{ name: 'pre-mix', kind: 'pre', per1: '', unit: 'uL' }, { name: names[0] || 'Primer(fwd)', kind: 'calc', per1: p.primer, unit: 'uL' },
  { name: names[1] || 'Primer(rev)', kind: 'calc', per1: p.primer, unit: 'uL' }, { name: 'Template', kind: 'tmpl', per1: '1', unit: 'uL' }];
const MM_MARK = '①②③④⑤⑥⑦⑧⑨⑩';
function mmNewBlock() {
  const p = MM_PRESETS.gradient;
  return { type: 'mastermix', preset: 'gradient', total: p.total, total_unit: 'uL', extra: '1', extra_unit: 'rxn',
    pre: { label: '〇pre-mix', n: '', auto_n: true, total: p.pre.total, extra: '1', extra_unit: 'rxn', rows: mmPreRows(p) },
    mixes: [{ label: '〇Master mix', n: '', rows: mmMixRows(p) }],
    tmpl: { stock: '', stock_unit: 'ng/uL', final: '', final_unit: 'ng/uL', diluent: '1/10TE', nsteps: '', steps: [] } };
}
// 前の形（Master mix が1つ・行ごとの濃度）のブロックを、今の形に直す
function mmNorm(b) {
  if (!b.mixes) {
    b.mixes = [{ label: b.label || '〇Master mix', n: b.n ?? '', rows: b.rows || [] }];
    delete b.label; delete b.n; delete b.rows;
  }
  if (b.pre && b.pre.extra == null) { b.pre.extra = b.extra ?? '1'; b.pre.extra_unit = b.extra_unit || 'rxn'; }
  if (!b.tmpl) b.tmpl = { stock: '', stock_unit: 'ng/uL', final: '', final_unit: 'ng/uL' };
  if (b.tmpl.diluent == null) b.tmpl.diluent = '1/10TE';
  if (!Array.isArray(b.tmpl.steps)) b.tmpl.steps = [];
  while (b.tmpl.steps.length < 20) b.tmpl.steps.push({ f: '', take: '' });
  for (const m of b.mixes) for (const r of m.rows || []) {
    if (r.conc) {   // 行ごとに書いていた濃度は、下の「Template の濃度」に移す
      if (b.tmpl.stock === '' && r.stock) Object.assign(b.tmpl, { stock: r.stock, stock_unit: r.stock_unit || 'ng/uL', final: r.final || '', final_unit: r.final_unit || r.stock_unit || 'ng/uL' });
      if (r.kind === 'calc') r.kind = 'tmpl';
      delete r.conc; delete r.stock; delete r.stock_unit; delete r.final; delete r.final_unit;
    }
  }
  return b;
}
// 「全体−他」の行（stMilliQ など）を常に一番上にする
function mmRestTop(arr) {
  if (!Array.isArray(arr)) return;
  const rest = arr.filter(r => r.kind === 'rest'), other = arr.filter(r => r.kind !== 'rest');
  arr.splice(0, arr.length, ...rest, ...other);
}
// PCRの種類を選んだとき：量をその種類の値に置き換える（見出し・反応数・Primer の名前はそのまま）
function mmApplyPreset(b, key) {
  const p = MM_PRESETS[key];
  if (!p) return;
  mmNorm(b);
  b.total = p.total; b.total_unit = 'uL';
  b.pre = Object.assign({ label: '〇pre-mix', n: '', auto_n: true, extra: '1', extra_unit: 'rxn' }, b.pre || {}, { total: p.pre.total, rows: mmPreRows(p) });
  for (const m of b.mixes) {
    const names = (m.rows || []).filter(r => r.kind === 'calc').map(r => r.name);
    m.rows = mmMixRows(p, names);
  }
}
const mmMult = (n, extra, unit) => { const e = num(extra); return isNaN(n) ? NaN : (unit === 'pct' ? n * (1 + (isNaN(e) ? 0 : e) / 100) : n + (isNaN(e) ? 0 : e)); };
// 1つの一覧（pre-mix または Master mix のパターン1つ）の各行の量
function mmCalcList(rowsIn, total, tu, mult, preTotal, tmpl) {
  const toT = (v, u) => v * (VOL_UNITS[u] || VOL_UNITS.uL) / VOL_UNITS[tu];
  const fromT = (v, u) => v * VOL_UNITS[tu] / (VOL_UNITS[u] || VOL_UNITS.uL);
  const k = tmpl ? mmConcFactor(tmpl.final_unit || tmpl.stock_unit, tmpl.stock_unit) : NaN;
  const rows = (rowsIn || []).map(r => {
    const o = { kind: ['rest', 'pre', 'tmpl'].includes(r.kind) ? r.kind : 'calc', per1: NaN, auto: false };
    if (o.kind === 'pre') o.per1 = isNaN(preTotal) ? NaN : fromT(preTotal, r.unit);
    if (o.kind === 'calc' || o.kind === 'tmpl') o.per1 = num(r.per1);
    return o;
  });
  const others = rows.reduce((t, o, j) => o.kind !== 'rest' && !isNaN(o.per1) ? t + toT(o.per1, rowsIn[j].unit) : t, 0);
  rows.forEach((o, j) => {
    if (o.kind === 'rest') o.per1 = isNaN(total) ? NaN : Math.round(fromT(total - others, rowsIn[j].unit) * 1e6) / 1e6;
    o.tot = o.per1 * mult;
    o.neg = o.kind === 'rest' && o.per1 < 0;
  });
  const sum1 = rows.reduce((t, o, j) => isNaN(o.per1) ? t : t + toT(o.per1, rowsIn[j].unit), 0);
  return { rows, sum1, sumN: sum1 * mult, total, mult };
}
function mmCompute(b) {
  mmNorm(b);
  const tu = VOL_UNITS[b.total_unit] ? b.total_unit : 'uL', total = num(b.total);
  const preTotal = b.pre ? num(b.pre.total) : NaN;
  const mixes = b.mixes.map(m => { const n = num(m.n); return Object.assign(mmCalcList(m.rows, total, tu, mmMult(n, b.extra, b.extra_unit), preTotal, b.tmpl), { n }); });
  let pre = null, preN = NaN;
  if (b.pre) {
    // 反応数「自動」＝ Master mix で使う分の合計（各パターンの 反応数＋余剰）
    preN = b.pre.auto_n ? mixes.reduce((t, m) => t + m.mult, 0) : num(b.pre.n);
    pre = mmCalcList(b.pre.rows, preTotal, tu, mmMult(preN, b.pre.extra, b.pre.extra_unit), NaN, null);
  }
  // 1反応に入る Template の量（濃度 × uL。希釈後の単位で数える）＝ Template 液の濃度（希釈後。空欄なら原液）× Template の量（uL）。最初のパターンを使う
  let fin = NaN;
  const t = b.tmpl, fu = t.final_unit || t.stock_unit;
  const work = !isNaN(num(t.final)) ? num(t.final) : num(t.stock) * mmConcFactor(t.stock_unit, fu);
  for (let i = 0; i < b.mixes.length && isNaN(fin); i++) {
    const j = b.mixes[i].rows.findIndex(r => r.kind === 'tmpl');
    if (j >= 0 && !isNaN(mixes[i].rows[j].per1) && total > 0 && !isNaN(work)) fin = work * (mixes[i].rows[j].per1 * VOL_UNITS[b.mixes[i].rows[j].unit || 'uL'] / VOL_UNITS.uL);
  }
  return { tu, total, mixes, pre, preN, fin };
}
// Template の段階希釈：原液（元の濃度）→ Template 液（＝希釈後 × 総容量 ÷ Template の量）まで、自動で薄め方を決める
//   ・1段の倍率は 2・4・5・10・20 を優先し 20倍まで。段の数はできるだけ少なく、端数は最後の1段で合わせる
//   ・量は最後の段から逆算：最後のチューブ ≧ Master mix で使う Template の合計 × 1.2、途中のチューブ ≧ 次の段で取る量 × 1.2
//   ・取る量・希釈液はどちらも 0.5 uL 以上（0.5 uL 刻み）。作製量は 1本 1,000 uL まで
//   ・表で直した段（倍率・取る量）はそのまま使い、残りの段を自動で合わせ直す（b.tmpl.steps[k] = { f, take }、空欄＝自動）
const MM_DIL = { nice: [20, 10, 5, 4, 2], maxF: 20, minV: 0.5, margin: 1.2, maxMake: 1000 };
const mmCeil05 = v => Math.ceil(v / MM_DIL.minV - 1e-9) * MM_DIL.minV;
// 全体の倍率 F を、段ごとの倍率に分ける（fixed[k] があればその段は固定）。見つからなければ null
function mmPlanFactors(F, fixed, nWant) {
  const isNice = v => MM_DIL.nice.some(x => Math.abs(x - v) < 1e-6);
  const lastFixed = fixed.reduce((m, v, k) => (v > 0 ? k : m), -1);
  const nMin = Math.max(1, Math.ceil(Math.log(F) / Math.log(MM_DIL.maxF) - 1e-9), lastFixed + 1);
  for (let n = nWant || nMin; n <= (nWant || nMin + 3); n++) {
    let best = null;
    const walk = (k, acc, seq) => {
      if (k === n - 1) {
        const last = fixed[k] > 0 ? fixed[k] : F / acc;
        if (fixed[k] > 0 && Math.abs(acc * last / F - 1) > 0.005) return;   // 全部固定で、積が合わない
        if (!(last > 1 + 1e-9) || last > MM_DIL.maxF + 1e-9) return;
        const all = [...seq, last];
        const score = (isNice(last) ? 0 : 5) + (last < 2 ? 3 : 0) + all.reduce((t, v) => t + Math.abs(Math.log10(v) - 1), 0);
        if (!best || score < best.score - 1e-9) best = { f: all, score };
        return;
      }
      const opts = fixed[k] > 0 ? [fixed[k]] : MM_DIL.nice;
      for (const v of opts) if (acc * v < F * 1.0001) walk(k + 1, acc * v, [...seq, v]);
    };
    walk(0, 1, []);
    if (best) return best.f;
  }
  return null;
}
function mmTmplDil(b, c) {
  const t = b.tmpl || {}, out = { steps: [], F: NaN, work: NaN, need: NaN, why: '', warn: [] };
  const stock = num(t.stock), fin = num(t.final), total = c.total;
  // Template の量（自分で入れた最初のパターン）と、全パターンで使う Template の合計（uL）
  b.mixes.forEach((m, i) => m.rows.forEach((r, j) => {
    if (r.kind !== 'tmpl') return;
    const o = c.mixes[i].rows[j];
    if (!isNaN(o.tot)) out.need = (isNaN(out.need) ? 0 : out.need) + o.tot * VOL_UNITS[r.unit || 'uL'] / VOL_UNITS.uL;
  }));
  const k = mmConcFactor(t.final_unit || t.stock_unit, t.stock_unit);
  if (isNaN(stock) || isNaN(fin)) { out.why = '元の濃度と希釈後の濃度を入れると、段階希釈の過程が出ます。'; return out; }
  if (isNaN(k)) { out.why = '元の濃度と希釈後の濃度の単位が換算できない組合せです（重さ／体積どうし、モル濃度どうしにしてください）。'; return out; }
  out.work = fin * k;                             // Template 液の濃度（元の濃度の単位）
  out.F = stock / out.work;
  if (!(out.F > 1 + 1e-9)) { out.why = out.F > 0.999 ? '原液をそのまま使えます（薄める必要はありません）。' : '原液の濃度が、希釈後（Template 液）の濃度より低くなっています。'; return out; }
  const man = Array.isArray(t.steps) ? t.steps : [];
  const nWant = num(t.nsteps) > 0 ? Math.round(num(t.nsteps)) : 0;
  const fixedF = man.map(s => (num(s && s.f) > 1 ? num(s.f) : 0));
  let fs = mmPlanFactors(out.F, fixedF, nWant);
  if (!fs) {
    out.why = nWant ? `${nWant}段では、1段20倍までで ${fmtNum(+out.F.toPrecision(4))} 倍にできません。段の数を空欄（自動）にするか、ふやしてください。` : '直した倍率では全体の倍率に合わせられません。直した段を空欄に戻すか、「すべて自動に戻す」を押してください。';
    return out;
  }
  // 量を最後の段から逆算（直した取る量はそのまま）
  const n = fs.length, takes = new Array(n);
  out.target = isNaN(out.need) ? NaN : out.need * MM_DIL.margin;
  for (let i = n - 1; i >= 0; i--) {
    const fixedTake = num(man[i] && man[i].take);
    const want = i === n - 1 ? (isNaN(out.target) ? 0 : out.target) : takes[i + 1] * MM_DIL.margin;
    const auto = mmCeil05(Math.max(MM_DIL.minV, want / fs[i], MM_DIL.minV / (fs[i] - 1)));
    takes[i] = fixedTake > 0 ? fixedTake : auto;
  }
  let conc = stock, acc = 1;
  fs.forEach((f, i) => {
    conc /= f; acc *= f;
    const take = takes[i], make = take * f;
    out.steps.push({ f, acc, conc, take, dil: take * (f - 1), make, fixedF: fixedF[i] > 0, fixedTake: num(man[i] && man[i].take) > 0 });
  });
  // 確かめ：量が足りるか・少なすぎないか・チューブに入るか
  out.steps.forEach((st, i) => {
    const next = out.steps[i + 1], m = mmMark(i);
    if (st.take + 1e-9 < MM_DIL.minV) out.warn.push(`${m} の取る量が ${MM_DIL.minV} uL より少なくなっています。`);
    if (st.dil > 0 && st.dil + 1e-9 < MM_DIL.minV) out.warn.push(`${m} の希釈液の量が ${MM_DIL.minV} uL より少なくなっています。`);
    if (st.make > MM_DIL.maxMake + 1e-9) out.warn.push(`${m} の作製量が ${MM_DIL.maxMake} uL を超えています（1.5 mL チューブに入りません）。`);
    if (next && st.make + 1e-9 < next.take * MM_DIL.margin) out.warn.push(`${m} の作製量（${fmtNum(+st.make.toPrecision(4))} uL）が、次の段で取る量の1.2倍より少なくなっています。`);
  });
  const last = out.steps[n - 1];
  if (!isNaN(out.target) && last.make + 1e-9 < out.target) out.warn.push(`最後のチューブ（${fmtNum(+last.make.toPrecision(4))} uL）が、Master mix で使う Template の合計の1.2倍（${fmtNum(+out.target.toPrecision(4))} uL）より少なくなっています。`);
  return out;
}
const mmConcFmt = (v, unit) => {
  // 重さ／体積の濃度は、読みやすい単位（ug・ng・pg・fg）にそろえる。それ以外は元の単位のまま
  const k = MM_CONC_FAM[0][unit];
  return k != null ? fmtAmt(v * k, '/uL') : `${fmtNum(+v.toPrecision(3))} ${unit}`;
};
const mmMark = k => k < 0 ? '原液' : ('①②③④⑤⑥⑦⑧⑨⑩⑪⑫⑬⑭⑮⑯⑰⑱⑲⑳'[k] || String(k + 1));
const mmV = v => esc(fmtNum(+(+v).toPrecision(4)));
// 段階希釈の表（印刷）／編集画面では各段の倍率・取る量を直せる
function mmTmplDilTable(b, d, forEdit, bp) {
  if (!d.steps.length) return forEdit ? `<p class="mm-dil-why">${esc(d.why)}</p>` : '';
  const t = b.tmpl, su = t.stock_unit || 'ng/uL', dl = esc(t.diluent || '1/10TE');
  const cellF = (st, k) => forEdit ? `<span class="mm-dil-in">1 : <input type="text" data-bind="${bp}.tmpl.steps.${k}.f" data-rerender="1" value="${esc((t.steps && t.steps[k] && t.steps[k].f) || '')}" placeholder="${mmV(st.f)}"${st.fixedF ? ' class="fixed"' : ''}></span>` : `×${mmV(st.f)}`;
  const cellT = (st, k) => forEdit ? `<span class="mm-dil-in"><input type="text" data-bind="${bp}.tmpl.steps.${k}.take" data-rerender="1" value="${esc((t.steps && t.steps[k] && t.steps[k].take) || '')}" placeholder="${mmV(st.take)}"${st.fixedTake ? ' class="fixed"' : ''}> uL</span>` : `${mmV(st.take)} uL`;
  let rows = `<tr><td>${mmMark(-1)}</td><td>—</td>${forEdit ? '<td></td>' : ''}<td class="num">${esc(mmConcFmt(num(t.stock), su))}</td><td></td><td></td><td></td></tr>`;
  d.steps.forEach((st, k) => {
    rows += `<tr><td>${mmMark(k)}</td><td>1/${mmV(st.acc)}</td>${forEdit ? `<td>${cellF(st, k)}</td>` : ''}<td class="num">${esc(mmConcFmt(st.conc, su))}</td>
      <td class="num">${forEdit ? `${mmMark(k - 1)} ${cellT(st, k)}` : `${mmMark(k - 1)} ${cellT(st, k)}`}</td><td class="num">${mmV(st.dil)} uL</td><td class="num">${mmV(st.make)} uL</td></tr>`;
  });
  const need = isNaN(d.need) ? '' : `。Master mix で使う Template は ${mmV(d.need)} uL（余裕を見て ${mmV(d.target)} uL 以上作る）`;
  const head = `Template の希釈（原液 ${esc(mmConcFmt(num(t.stock), su))} → Template 液 ${esc(mmConcFmt(d.work, su))}、全体で ${mmV(d.F)} 倍${forEdit ? need : ''}）`;
  const warn = d.warn.length ? `<div class="${forEdit ? 'mm-warn' : 'red'}">${d.warn.map(esc).join('<br>')}</div>` : '';
  return `<div class="mm-dil${forEdit ? ' ed' : ''}"><div class="mm-dil-h">${head}</div>
    <table class="grid dil-t mm-dil-t"><tr class="hr"><td>No.</td><td>希釈</td>${forEdit ? '<td>1段の倍率</td>' : ''}<td>濃度</td><td>前の液</td><td>${dl}</td><td>作製量</td></tr>${rows}</table>${warn}
    ${forEdit && isNaN(d.need) ? '<p class="mm-dil-why">Master mix の反応数を入れると、使う量に合わせて量を決めます（今は最小の量で計算しています）。</p>' : ''}</div>`;
}
const mmExtraText = (extra, unit) => { const e = num(extra); return isNaN(e) || e === 0 ? '' : (unit === 'pct' ? `余剰${fmtNum(e)}%` : `余剰${fmtNum(e)}反応分`); };
// 濃度 × uL の値を、量として読みやすく（ng/uL → ug・ng・pg・fg、nM → pmol・fmol など、U/uL → U）。量にできない単位は空
function mmAmtFmt(v, unit) {
  const mass = MM_CONC_FAM[0][unit];
  if (mass != null && /\/uL$|\/mL$/.test(unit)) return fmtAmt(v * mass);
  const mol = MM_CONC_FAM[1][unit];
  if (mol != null) {   // nM × uL ＝ fmol
    const fmol = v * mol;
    for (const [u, k] of [['nmol', 1e6], ['pmol', 1e3], ['fmol', 1], ['amol', 1e-3]]) if (Math.abs(fmol) / k >= 1 - 1e-9) return `${+(fmol / k).toPrecision(3)} ${u}`;
    return `${+(fmol / 1e-3).toPrecision(3)} amol`;
  }
  if (unit === 'U/uL') return `${+v.toPrecision(3)} U`;
  return '';
}
function mmTmplText(b, c) {
  const t = b.tmpl || {};
  return { stock: isNaN(num(t.stock)) ? '' : fmtNum(num(t.stock)), su: t.stock_unit || 'ng/uL', fin: isNaN(num(t.final)) ? '' : fmtNum(num(t.final)), fu: t.final_unit || t.stock_unit || 'ng/uL',
    rxn: isNaN(c.fin) ? '' : mmAmtFmt(c.fin, t.final_unit || t.stock_unit || 'ng/uL') };
}
// 印刷：「試薬と量」と同じ一覧の形式
function mmListHtml(label, nHtml, exText, b, comp, rowsIn, ctx) {
  const sub = { ...ctx, mode: ctx.mode === 'fill' ? 'print' : ctx.mode };
  const amt = (v, u) => isNaN(v) ? `<span class="vf blank" style="min-width:3em">&nbsp;</span>${esc(u)}` : `<span class="vf calc">${fmtNum(v)}</span>${esc(u)}`;
  let rows = '';
  (rowsIn || []).forEach((r, j) => {
    const o = comp.rows[j], u = r.unit || 'uL';
    rows += `<tr><td class="nm" style="padding-left:1em">・${inlineFmt(r.name || '', sub)}</td><td>：</td><td class="amt">${amt(o.tot, u)}</td><td>${isNaN(o.per1) ? '' : `（${esc(fmtNum(o.per1))}${esc(u)}）`}</td><td class="note"></td></tr>`;
  });
  rows += `<tr class="total"><td class="nm">　Total</td><td>：</td><td class="amt">${amt(comp.sumN, b.total_unit || 'uL')}</td><td>（${esc(fmtNum(comp.sum1))}${esc(b.total_unit || 'uL')}）</td><td></td></tr>`;
  return `<div class="mat"><div class="mat-h"><span>${inlineFmt(label, sub)}（×${nHtml}サンプル分${exText ? '＋' + esc(exText) : ''}）</span></div>
    <table class="mat-t"><tr class="mh"><td></td><td></td><td></td><td>（×１量）</td><td></td></tr>${rows}</table></div>`;
}
function mmNInput(path, val, ctx) {
  const empty = val === '' || val == null;
  if (ctx.mode === 'fill') return `<input class="vin${empty ? ' empty' : ''}" data-num="1" data-path="${path}" data-key="${path}" value="${esc(val ?? '')}" placeholder="数" style="width:3.5em">`;
  return !empty ? `<span class="vf">${esc(val)}</span>` : '<span class="vf blank" style="min-width:3em">&nbsp;</span>';
}
function renderMasterMix(b, bp, ctx) {
  const c = mmCompute(b);
  let h = '';
  if (b.pre) {
    const nHtml = b.pre.auto_n ? (isNaN(c.preN) ? '<span class="vf blank" style="min-width:3em">&nbsp;</span>' : `<span class="vf calc">${fmtNum(c.preN)}</span>`) : mmNInput(`${bp}.pre.n`, b.pre.n, ctx);
    h += '<div class="keep">' + mmListHtml(b.pre.label || '〇pre-mix', nHtml, mmExtraText(b.pre.extra, b.pre.extra_unit), b, c.pre, b.pre.rows, ctx) + '</div>';
  }
  b.mixes.forEach((m, i) => { h += '<div class="keep">' + mmListHtml(m.label || '〇Master mix', mmNInput(`${bp}.mixes.${i}.n`, m.n, ctx), mmExtraText(b.extra, b.extra_unit), b, c.mixes[i], m.rows, ctx) + '</div>'; });
  const t = mmTmplText(b, c);
  if (b.mixes.some(m => m.rows.some(r => r.kind === 'tmpl')) && (t.stock || t.fin || ctx.mode !== 'print')) {
    const blank = '<span class="vf blank" style="min-width:2.5em">&nbsp;</span>';
    h += `<div class="keep"><div class="mm-tmpl-p">※Template：原液 ${t.stock ? esc(t.stock) : blank}${esc(t.su)} → 希釈後（Template 液）${t.fin ? esc(t.fin) : blank}${esc(t.fu)}${t.rxn ? `（反応液中 ${esc(t.rxn)}）` : ''}</div>`;
    h += mmTmplDilTable(b, mmTmplDil(b, c), false) + '</div>';
  }
  return h;   // pre-mix・Master mix の各パターン・Template の行と表を、それぞれ「まとまり」にする（ページ分けではこの間で切れる）
}
// ---- 編集欄 ----
function mmEdHtml(b, bp) {
  const c = mmCompute(b);
  const box = (bind, val, ph, extra = '') => `<input type="text" data-bind="${bind}" value="${esc(val ?? '')}" placeholder="${esc(ph)}" ${extra}>`;
  const sel = (bind, val, opts, cls = 'dil-u', extra = '') => `<select data-bind="${bind}" class="${cls}" ${extra}>${opts.map(o => { const [v, l] = Array.isArray(o) ? o : [o, o]; return `<option value="${esc(v)}" ${val === v ? 'selected' : ''}>${esc(l)}</option>`; }).join('')}</select>`;
  const fld = (label, body, hint = '', cls = '') => `<div class="dil-f ${cls}"><span class="dil-l">${label}</span><span class="dil-in">${body}</span>${hint ? `<span class="dil-hint">${hint}</span>` : ''}</div>`;
  const extraSel = (p, ex, unit) => box(p + '.extra', ex, '1') + sel(p + '.extra_unit', unit === 'pct' ? 'pct' : 'rxn', [['rxn', '＋反応'], ['pct', '％']]);
  const preset = MM_PRESETS[b.preset] ? b.preset : '';
  // 試薬の一覧（pre-mix または Master mix のパターン1つ）
  const list = (key, rowsIn, comp, rowsPath, isPre) => {
    const kinds = isPre ? [['calc', '量'], ['rest', '全体−他']] : [['calc', '量'], ['rest', '全体−他'], ...(b.pre ? [['pre', 'pre-mix']] : []), ['tmpl', 'Template']];
    const rowsHtml = (rowsIn || []).map((r, j) => {
      const o = comp.rows[j], rp = `${rowsPath}.${j}`, u = r.unit || 'uL';
      const auto = r.kind === 'rest' || (r.kind === 'pre' && b.pre);
      const vol = auto
        ? `<span class="mm-rest" data-mmc="${key}-rest-${j}">${isNaN(o.per1) ? '—' : esc(fmtNum(o.per1))}</span><span class="dil-u">${esc(u)}</span>`
        : box(rp + '.per1', r.per1, o.auto ? fmtNum(o.per1) : '量', r.kind === 'tmpl' ? `data-mmc-ph="${key}-tph-${j}"` : '') + sel(rp + '.unit', u, MM_UNITS);
      const kindVal = r.kind === 'rest' ? 'rest' : r.kind === 'pre' && b.pre ? 'pre' : r.kind === 'tmpl' && !isPre ? 'tmpl' : 'calc';
      return `<div class="mm-row${o.neg ? ' neg' : ''}">
        <div class="mm-c mm-name">${box(rp + '.name', r.name, '試薬名')}</div>
        <div class="mm-c mm-vol"><span class="dil-in">${sel(rp + '.kind', kindVal, kinds, 'mm-kind', 'data-mmkind="1"')}${vol}</span></div>
        <div class="mm-c mm-tot"><b data-mmc="${key}-tot-${j}">${isNaN(o.tot) ? '—' : esc(fmtNum(o.tot)) + ' ' + esc(u)}</b></div>
        <div class="mm-c mm-act"><button type="button" class="mm-ic" data-act="mmdown" data-path="${rowsPath}" data-j="${j}" title="1つ下へ" aria-label="1つ下へ" ${j === rowsIn.length - 1 ? 'disabled' : ''}>↓</button><button type="button" class="mm-ic" data-act="mmdup" data-path="${rowsPath}" data-j="${j}" title="複製" aria-label="複製">⧉</button><button type="button" class="mm-ic del" data-act="mmdel" data-path="${rowsPath}" data-j="${j}" title="削除" aria-label="削除">🗑</button></div>
      </div>`;
    }).join('');
    return `<div class="mm-row mm-head"><div class="mm-c mm-name">試薬</div><div class="mm-c mm-vol">1反応あたりの容量</div><div class="mm-c mm-tot">合計</div><div class="mm-c mm-act"></div></div>
      ${rowsHtml}
      <button type="button" class="mm-add" data-act="mmadd" data-path="${rowsPath}">＋ 試薬を追加</button>
      <div class="mm-row mm-foot"><div class="mm-c mm-name">合計</div><div class="mm-c mm-vol" data-mmc="${key}-sum1">${esc(fmtNum(comp.sum1))} ${esc(c.tu)}</div><div class="mm-c mm-tot" data-mmc="${key}-sumN">${isNaN(comp.sumN) ? '—' : esc(fmtNum(comp.sumN)) + ' ' + esc(c.tu)}</div><div class="mm-c mm-act"></div></div>
      <div class="mm-warn" data-mmc="${key}-warn">${mmWarnHtml(comp, c.tu)}</div>`;
  };
  const preSec = b.pre ? `<div class="mm-sec pre">
      <div class="mm-sech"><span class="mm-step">1</span><b>pre-mix（先にまとめて作る）</b><span class="mm-sub" data-mmc="p-sub">${esc(mmSubText(c.preN, c.pre.mult, mmExtraText(b.pre.extra, b.pre.extra_unit), b.pre.auto_n))}</span></div>
      <div class="mm-secf">
        ${fld('見出し', box(bp + '.pre.label', b.pre.label, '〇pre-mix'))}
        ${fld('反応数', b.pre.auto_n ? `<span class="mm-autoN" data-mmc="p-n">${isNaN(c.preN) ? 'Master mix の反応数を入れると自動' : `${fmtNum(c.preN)}（自動）`}</span>` : box(bp + '.pre.n', b.pre.n, '空欄＝毎回入力'),
          `<label class="mm-chk"><input type="checkbox" data-bind="${bp}.pre.auto_n" data-rerender="1" ${b.pre.auto_n ? 'checked' : ''}> Master mix で使う分の合計にする（自動）</label>`)}
        ${fld('1反応あたりの量', box(bp + '.pre.total', b.pre.total, '8.9') + `<span class="dil-u">${esc(c.tu)}</span>`, 'Master mix の「pre-mix」の行にこの量が入ります')}
        ${fld('余剰分', extraSel(bp + '.pre', b.pre.extra, b.pre.extra_unit))}
      </div>
      ${list('p', b.pre.rows, c.pre, `${bp}.pre.rows`, true)}
    </div>` : '';
  const mixSecs = b.mixes.map((m, i) => `<div class="mm-sec mix">
      <div class="mm-sech"><span class="mm-step">${b.pre ? 2 : 1}</span><b>Master mix ${b.mixes.length > 1 ? (MM_MARK[i] || i + 1) : ''}</b><span class="mm-sub" data-mmc="m${i}-sub">${esc(mmSubText(c.mixes[i].n, c.mixes[i].mult, mmExtraText(b.extra, b.extra_unit)))}</span>
        <span class="spacer"></span><button type="button" class="small" data-act="mmmixdup" data-path="${bp}" data-j="${i}" title="このパターンを複製して、Primer の組合せ違いを作る">⧉ 複製</button>
        ${b.mixes.length > 1 ? `<button type="button" class="small danger" data-act="mmmixdel" data-path="${bp}" data-j="${i}">このパターンを削除</button>` : ''}</div>
      <div class="mm-secf">
        ${fld('見出し', box(`${bp}.mixes.${i}.label`, m.label, '〇Master mix'))}
        ${fld('反応数', box(`${bp}.mixes.${i}.n`, m.n, '空欄＝毎回入力'), '空欄にすると、記録を書くときに毎回入力')}
      </div>
      ${list('m' + i, m.rows, c.mixes[i], `${bp}.mixes.${i}.rows`, false)}
    </div>`).join('');
  const t = mmTmplText(b, c);
  return `<div class="mm-ed" data-mmbp="${bp}">
    <div class="dil-card mm-cond">
      <div class="dil-card-h"><span aria-hidden="true">✏️</span> 反応条件</div>
      <div class="dil-grid">
        ${fld('PCRの種類', sel(bp + '.preset', preset, [['gradient', '温度Gradient PCR'], ['quickchange', 'QuickChange'], ['touchdown', 'Touch down'], ['', '自分で入力']], 'mm-preset', `data-mmpreset="${bp}" data-prev="${preset}"`), '選ぶと、pre-mix と Master mix の量が自動で入ります', 'dil-wide')}
        ${fld('Master mix の1反応あたりの総容量', box(bp + '.total', b.total, '10') + sel(bp + '.total_unit', VOL_UNITS[b.total_unit] ? b.total_unit : 'uL', MM_UNITS))}
        ${fld('Master mix の余剰分', extraSel(bp, b.extra, b.extra_unit), 'すべての Master mix のパターンに共通')}
        <div class="dil-f dil-wide"><label class="dil-switch"><input type="checkbox" data-act="mmpre" data-path="${bp}" ${b.pre ? 'checked' : ''}><span class="dil-sw" aria-hidden="true"></span>pre-mix を分けて作る（stMilliQ・Buffer・dNTP・ポリメラーゼを先にまとめて作る）</label></div>
      </div>
    </div>
    <div class="dil-card mm-table">
      <div class="dil-card-h"><span aria-hidden="true">🧪</span> ピペッティング表<span class="mm-sub">作る順に上から</span></div>
      <div class="mm-list">
        ${preSec}
        ${mixSecs}
        <button type="button" class="mm-addmix" data-act="mmmixadd" data-path="${bp}">＋ Master mix のパターンを追加（Primer の組合せ違いなど）</button>
        <div class="mm-tmpl">
          <div class="mm-sech"><b>Template の濃度</b><span class="mm-sub">このブロックで1か所だけ。印刷ではいちばん下に出ます</span></div>
          <div class="mm-concrow">
            <span class="mm-concf"><span class="mm-cl">元の濃度</span><span class="dil-in">${box(bp + '.tmpl.stock', b.tmpl.stock, '例 10')}${sel(bp + '.tmpl.stock_unit', b.tmpl.stock_unit || 'ng/uL', MM_CONC_UNITS)}</span></span>
            <span class="mm-to" aria-hidden="true">→</span>
            <span class="mm-concf"><span class="mm-cl">希釈後（Template 液）</span><span class="dil-in">${box(bp + '.tmpl.final', b.tmpl.final, '例 100')}${sel(bp + '.tmpl.final_unit', b.tmpl.final_unit || b.tmpl.stock_unit || 'ng/uL', MM_CONC_UNITS)}</span></span>
            <span class="mm-concf mm-rxn"><span class="mm-cl">反応液中の量（自動）</span><b data-mmc="tmpl-rxn">${t.rxn ? esc(t.rxn) : '—'}</b></span>
            <span class="mm-conch">希釈後＝段階希釈で作る Template 液の濃度（下の表の最後の濃度）。反応液中の量（1反応に入る Template の量）は「希釈後 × Template の量」で自動で計算します。</span>
          </div>
          <div class="mm-sech" style="margin-top:10px"><b>段階希釈（原液 → Template 液）</b><span class="mm-sub">原液から希釈後（Template 液）の濃度まで、使う量に合わせて自動で計算します</span></div>
          <div class="mm-secf">
            ${fld('段の数', box(bp + '.tmpl.nsteps', b.tmpl.nsteps, '空欄＝自動', 'data-rerender="1"'), '空欄にすると、できるだけ少ない段で自動')}
            ${fld('希釈液', box(bp + '.tmpl.diluent', b.tmpl.diluent, '1/10TE'))}
            <div class="dil-f"><span class="dil-l">&nbsp;</span><button type="button" class="small" data-act="mmdilauto" data-path="${bp}" title="表で直した倍率・取る量と段の数を消して、すべて自動で決め直す">すべて自動に戻す</button></div>
          </div>
          <p class="mm-dil-why" style="margin-top:0">表の「1段の倍率」「前の液」の欄は、空欄なら自動（薄い数字）。数字を入れた段はそのまま使い、残りの段を自動で合わせ直します。</p>
          <div class="mm-dil-live">${mmTmplDilTable(b, mmTmplDil(b, c), true, bp)}</div>
        </div>
      </div>
    </div>
  </div>`;
}
function mmSubText(n, mult, exText, auto) {
  return `${isNaN(n) ? (auto ? 'Master mix の反応数を入れると自動で決まります' : '反応数は記録を書くときに入力') : fmtNum(n) + (auto ? '反応分（自動）' : '反応')}${exText ? ' · ＋' + exText : ''}${isNaN(mult) ? '' : ' · ×' + fmtNum(mult) + ' で計算'}`;
}
function mmWarnHtml(comp, tu) {
  if (comp.rows.some(o => o.neg)) return '⚠ ほかの試薬の合計が、1反応あたりの量を超えています（「全体−他」がマイナス）。';
  if (!comp.rows.some(o => o.kind === 'rest') && !isNaN(comp.total) && Math.abs(comp.sum1 - comp.total) > 1e-6) return `ℹ 試薬の合計（${fmtNum(comp.sum1)} ${tu}）が1反応あたりの量（${fmtNum(comp.total)} ${tu}）と違います。`;
  return '';
}
// 入力するたびに、計算した所だけ描き直す（入力欄はそのまま）
function refreshMM(root, doc, t) {
  const w = t.closest && t.closest('[data-mmbp]');
  if (!w) return;
  const bp = w.dataset.mmbp, b = getPath(doc, bp);
  if (!b) return;
  const c = mmCompute(b);
  const set = (k, v) => { const e = w.querySelector(`[data-mmc="${k}"]`); if (e) e.textContent = v; };
  const one = (key, rowsIn, comp, rowsPath) => {
    comp.rows.forEach((o, j) => {
      const u = rowsIn[j].unit || 'uL';
      set(`${key}-tot-${j}`, isNaN(o.tot) ? '—' : `${fmtNum(o.tot)} ${u}`);
      set(`${key}-rest-${j}`, isNaN(o.per1) ? '—' : fmtNum(o.per1));
      const pe = w.querySelector(`[data-mmc-ph="${key}-tph-${j}"]`); if (pe) pe.placeholder = '量';
    });
    set(`${key}-sum1`, `${fmtNum(comp.sum1)} ${c.tu}`);
    set(`${key}-sumN`, isNaN(comp.sumN) ? '—' : `${fmtNum(comp.sumN)} ${c.tu}`);
    set(`${key}-warn`, mmWarnHtml(comp, c.tu));
  };
  b.mixes.forEach((m, i) => { one('m' + i, m.rows, c.mixes[i], `${bp}.mixes.${i}.rows`); set(`m${i}-sub`, mmSubText(c.mixes[i].n, c.mixes[i].mult, mmExtraText(b.extra, b.extra_unit))); });
  if (b.pre) {
    one('p', b.pre.rows, c.pre, `${bp}.pre.rows`);
    set('p-sub', mmSubText(c.preN, c.pre.mult, mmExtraText(b.pre.extra, b.pre.extra_unit), b.pre.auto_n));
    if (b.pre.auto_n) set('p-n', isNaN(c.preN) ? 'Master mix の反応数を入れると自動' : `${fmtNum(c.preN)}（自動）`);
  }
  const dl = w.querySelector('.mm-dil-live'); if (dl && !dl.contains(t)) dl.innerHTML = mmTmplDilTable(b, mmTmplDil(b, c), true, bp);   // 表の中を入力中は描き直さない（欄を離れたときに描き直す）
  { const tt = mmTmplText(b, c); set('tmpl-rxn', tt.rxn || '—'); }
}
// ---------- 段階希釈：編集欄（印刷の様式とは別。見やすさ優先） ----------
//   左＝入力、右＝結果（入力するとすぐ変わる）、下＝チューブの並び。段ごとの設定はたたんでおく
const dilSeg = (bind, val, opts) => `<span class="seg">${opts.map(([v, l]) => `<label><input type="radio" name="${bind}" data-bind="${bind}" data-rerender="1" value="${v}" ${val === v ? 'checked' : ''}><span>${l}</span></label>`).join('')}</span>`;
function dilEdHtml(b, bp) {
  const fld = (label, body, hint = '') => `<div class="dil-f"><span class="dil-l">${label}</span><span class="dil-in">${body}</span>${hint ? `<span class="dil-hint">${hint}</span>` : ''}</div>`;
  const box = (bind, val, ph, extra = '') => `<input type="text" data-bind="${bind}" value="${esc(val ?? '')}" placeholder="${esc(ph)}" ${extra}>`;
  const unit = t => `<span class="dil-u">${t}</span>`;
  const n = (b.rows || []).length;
  const custom = (b.rows || []).some(r => r.f !== '' && r.f != null || r.make !== '' && r.make != null || r.take !== '' && r.take != null || r.note);
  return `<div class="dil-ed" data-dilbp="${bp}">
    <div class="dil-cols">
      <div class="dil-card dil-input">
        <div class="dil-card-h"><span aria-hidden="true">✏️</span> 入力</div>
        <div class="dil-grid">
          ${fld('見出し', box(bp + '.label', b.label, '鋳型DNA'))}
          ${fld('名前（任意）', box(bp + '.name', b.name, '例：pUC19'))}
          ${fld('原液の濃度', box(bp + '.conc', b.conc, '空欄＝毎回入力') + `<select data-bind="${bp}.conc_unit" class="dil-u">${['ug/uL', 'ng/uL', 'pg/uL', 'fg/uL'].map(u => `<option ${(b.conc_unit || 'ng/uL') === u ? 'selected' : ''}>${u}</option>`).join('')}</select>`, '空欄にすると、記録を書くときに毎回入力')}
          ${fld('1反応に使う量', box(bp + '.per_rxn', b.per_rxn, '1') + unit('uL'))}
          <div class="dil-f dil-wide"><span class="dil-l">薄め方の決め方</span>${dilSeg(bp + '.by', b.by === 'final' ? 'final' : 'factor', [['factor', '1段あたりの希釈で'], ['final', '最終濃度で']])}</div>
          ${b.by === 'final'
            ? fld('最終濃度（最後の段）', box(bp + '.final', b.final, '例 0.01') + `<select data-bind="${bp}.final_unit" class="dil-u">${['ug/uL', 'ng/uL', 'pg/uL', 'fg/uL'].map(u => `<option ${(b.final_unit || b.conc_unit || 'ng/uL') === u ? 'selected' : ''}>${u}</option>`).join('')}</select>`, '1段あたりの倍率は自動で決まります（右の「結果」）')
            : fld('1段あたりの希釈', unit('1 :') + box(bp + '.factor', b.factor, '10'), '例：10 → 10倍ずつ薄める')}
          ${fld('段数', `<button type="button" class="dil-step" data-dilstep="-1" aria-label="1段へらす">−</button><input type="number" min="0" max="20" data-bind="${bp}.steps" data-num="1" data-resize="1" value="${n}" class="dil-n"><button type="button" class="dil-step" data-dilstep="1" aria-label="1段ふやす">＋</button>`)}
          <div class="dil-f dil-wide"><span class="dil-l">液量の決め方</span>${dilSeg(bp + '.vol_by', b.vol_by === 'take' ? 'take' : 'make', [['make', '各チューブの作製量で'], ['take', '前の液から取る量で']])}</div>
          ${b.vol_by === 'take'
            ? fld('前の液（1段目は原液）から取る量', box(bp + '.take', b.take, '例 2') + unit('uL'), '作製量は「取る量 × 倍率」で自動で決まります')
            : fld('各チューブの作製量', box(bp + '.make', b.make, '100') + unit('uL'))}
          ${fld('希釈液', box(bp + '.diluent', b.diluent, '1/10TE'))}
        </div>
        <div class="dil-opts">
          <span class="dil-l">番号</span><select data-bind="${bp}.marks"><option value="circle" ${b.marks !== 'num' ? 'selected' : ''}>①②③</option><option value="num" ${b.marks === 'num' ? 'selected' : ''}>1 2 3</option></select>
          <label class="dil-switch"><input type="checkbox" data-bind="${bp}.show_stock" ${b.show_stock !== false ? 'checked' : ''}><span class="dil-sw" aria-hidden="true"></span>原液の行も印刷</label>
        </div>
      </div>
      <div class="dil-card dil-result">
        <div class="dil-card-h"><span aria-hidden="true">📋</span> 結果<span class="dil-live-note">入力するとすぐ変わります</span></div>
        <div class="dil-live-sum">${dilSummaryHtml(b)}</div>
      </div>
    </div>
    <div class="dil-card dil-tubes-card"><div class="dil-card-h"><span aria-hidden="true">🧪</span> チューブの並び</div><div class="dil-live-tubes">${dilTubesHtml(b)}</div></div>
    <details class="dil-steps"${custom ? ' open' : ''}><summary>段ごとに変える（倍率・作製量・メモ）<span class="muted">― ふだんは空欄のままでOK（空欄＝上の共通の値）</span></summary>
      <table class="ed dil-st"><tr><th>段</th><th>倍率</th><th>${b.vol_by === 'take' ? '取る量 uL' : '作製量 uL'}</th><th>メモ（レーン番号など）</th></tr>
      ${(() => { const fd = dilCompute(b).fdef, fph = b.by === 'final' ? (isNaN(fd) ? '自動' : fmtNum(fd)) : (b.factor || '10'); return (b.rows || []).map((r, k) => `<tr><td class="dil-no">${dilNo(b, k)}</td><td>${inp(`${bp}.rows.${k}.f`, r.f, fph, '70px')}</td><td>${b.vol_by === 'take' ? inp(`${bp}.rows.${k}.take`, r.take, b.take || '2', '70px') : inp(`${bp}.rows.${k}.make`, r.make, b.make || '100', '70px')}</td><td>${inp(`${bp}.rows.${k}.note`, r.note, '例：レーン2')}</td></tr>`).join(''); })()}</table>
    </details>
  </div>`;
}
const dilNo = (b, k) => k < 0 ? '原液' : (b.marks === 'num' ? String(k + 1) : '①②③④⑤⑥⑦⑧⑨⑩⑪⑫⑬⑭⑮⑯⑰⑱⑲⑳'[k] || String(k + 1));
// 結果のまとめ（最終濃度・1段あたり・希釈液の合計・足りない段）
function dilSummaryHtml(b) {
  const d = dilCompute(b), rows = d.rows, last = rows[rows.length - 1];
  const item = (label, val, sub = '') => `<div class="dil-r"><span>${label}</span><b>${val}</b>${sub ? `<small>${sub}</small>` : ''}</div>`;
  if (!rows.length) return '<p class="dil-empty">段数を 1 以上にすると、ここに結果が出ます。</p>';
  const same = rows.every(r => r.take === rows[0].take && r.dil === rows[0].dil);
  const sumDil = rows.reduce((t, r) => t + (isNaN(r.dil) ? 0 : r.dil), 0);
  const short = rows.filter(r => r.short);
  let h = '';
  h += item('最終濃度', isNaN(d.c0) ? '<span class="dil-wait">原液の濃度を入れると出ます</span>' : esc(fmtAmt(last.c, '/uL')), `原液の 1/${esc(fmtNum(last.total))}（${rows.length}段）`);
  if (!isNaN(d.v) && !isNaN(d.c0)) h += item('1反応あたりの鋳型量（最後の段）', esc(fmtAmt(last.amt)));
  if (b.by === 'final') h += item('1段あたりの希釈（自動）', isNaN(d.fdef) ? '<span class="dil-wait">原液の濃度と最終濃度を入れると出ます</span>' : `1 : ${esc(fmtNum(d.fdef))}`, isNaN(d.fdef) ? '' : 'ちょうど割り切れないときは小数になります');
  if (b.vol_by === 'take' && rows.every(r => r.make === rows[0].make) && !isNaN(rows[0].make)) h += item('各チューブの作製量（自動）', `${esc(fmtNum(rows[0].make))} uL`);
  h += item('1段あたり（前の液 ＋ 希釈液）', same && !isNaN(rows[0].take) ? `${esc(fmtNum(rows[0].take))} ＋ ${esc(fmtNum(rows[0].dil))} uL` : '段ごとに違います', same ? '' : '下の「チューブの並び」で確認');
  h += item(`必要な${esc(b.diluent || '希釈液')}の合計`, `${esc(fmtNum(sumDil))} uL`, '少し多めに用意すると安心');
  h += short.length
    ? `<div class="dil-warn">⚠ ${short.map(r => dilNo(b, r.k)).join('・')} の液が足りません。次の段で取る量と反応に使う量が、作製量より多くなっています（作製量をふやすか、1段あたりの希釈を変えてください）。</div>`
    : '<div class="dil-ok">✓ どの段も液は足ります</div>';
  return h;
}
// チューブの並び（だんだん色が薄くなる）
function dilTubesHtml(b) {
  const d = dilCompute(b), rows = d.rows;
  if (!rows.length) return '<p class="dil-empty">段数を 1 以上にすると、チューブが並びます。</p>';
  const tube = (op, label, conc, sub, warn) => `<div class="dil-tube${warn ? ' short' : ''}"><svg viewBox="0 0 40 92" aria-hidden="true"><rect x="5" y="2" width="30" height="9" rx="3" class="cap"/><path d="M8 13 H32 V50 L22.5 86 Q20 91 17.5 86 L8 50 Z" class="glass"/><path d="M9 34 H31 V50 L22 84 Q20 88 18 84 L9 50 Z" class="liq" style="fill-opacity:${op}"/></svg>
    <b>${label}</b><span>${conc}</span><small>${sub}</small></div>`;
  const arrow = take => `<div class="dil-arrow"><span>${isNaN(take) ? '？' : esc(fmtNum(take)) + ' uL'}</span><svg viewBox="0 0 60 22" aria-hidden="true"><path d="M3 16 Q30 -4 55 14"/><path d="M48 8 L56 14 L47 18"/></svg><small>移す</small></div>`;
  const n = rows.length;
  let h = tube(1, '原液', isNaN(d.c0) ? '濃度？' : esc(fmtAmt(d.c0, '/uL')), b.show_stock !== false ? '' : '（印刷しない）', false);
  rows.forEach((r, k) => {
    h += arrow(r.take);
    h += tube(Math.max(0.1, 0.85 * (1 - (k + 1) / (n + 1)) + 0.1), `${dilNo(b, k)} 1/${esc(fmtNum(r.total))}`, isNaN(r.c) ? '' : esc(fmtAmt(r.c, '/uL')), isNaN(r.dil) ? '' : `${esc(b.diluent || '希釈液')} ${esc(fmtNum(r.dil))} uL${r.short ? '<br><em>液が足りない</em>' : ''}`, r.short);
  });
  return `<div class="dil-tubes">${h}</div>`;
}
// 入力するたびに、結果とチューブの並びだけを描き直す（入力欄はそのまま）
function refreshDil(root, doc, t) {
  const w = t.closest && t.closest('[data-dilbp]');
  if (!w) return;
  const b = getPath(doc, w.dataset.dilbp);
  if (!b) return;
  w.querySelector('.dil-live-sum').innerHTML = dilSummaryHtml(b);
  w.querySelector('.dil-live-tubes').innerHTML = dilTubesHtml(b);
}
// 段数の −／＋：数の欄を書き換えて、ふつうに入力したのと同じ扱いにする
document.addEventListener('click', e => {
  const btn = e.target.closest && e.target.closest('[data-dilstep]');
  if (!btn) return;
  const input = btn.parentElement.querySelector('.dil-n');
  const v = Math.max(0, Math.min(20, (parseInt(input.value, 10) || 0) + +btn.dataset.dilstep));
  input.value = v;
  input.dispatchEvent(new Event('input', { bubbles: true }));
  input.dispatchEvent(new Event('change', { bubbles: true }));
});
// ---------- Gibson assembly（断片量の計算） ----------
//   分子量(g/mol) = 長さ(bp) × 660、モル(pmol) = 質量(ng) ÷ 分子量 × 1000
//   vector は質量を固定（初期値 50ng）、insert は vector のモル × 比率（初期値 1）
//   必要量(uL) = 質量(ng) ÷ 濃度(ng/uL)。合計が上限（初期値 5uL）を超えたら濃縮が必要
//   vector/insert の表は複数作れる（sets）。Master mix と T5 exo の希釈は全体で1つ（まとめ作り）
// Master mix（1倍量で合計 15uL。stMilliQ は残り）。試薬と量の計算（1量 × 倍量）をそのまま使う
const DEFAULT_GIB_MM = () => ({
  type: 'materials', label: '【Master mix】', mode: 'sample', nunit: '倍量', n: '', total: '15', total_unit: 'uL',
  rows: [
    { name: 'stMilliQ', kind: 'rest', per1: '', unit: 'uL', note: '残り量の調製' },
    { name: '5×ISO rxn buffer (-NAD , -dNTP)', kind: 'calc', per1: '4', unit: 'uL', note: '「5×Gibson」の EP' },
    { name: '4×2.5mM dNTPs', kind: 'calc', per1: '1.6', unit: 'uL', note: '' },
    { name: 'T5 exo(0.4U/uL)（1×ISO で 1/25 に希釈する）', kind: 'calc', per1: '0.2', unit: 'uL', note: '' },
    { name: 'Prime Star HS DNA Polymerase(2.5U/uL)', kind: 'calc', per1: '0.2', unit: 'uL', note: '' },
  ],
});
function gibNewSet() {
  return { vec_mass: '50', ratio: '1', max: '5', control: true, label: '', dry: {}, frags: [{ name: '', bp: '', conc: '' }, { name: '', bp: '', conc: '', ratio: '' }] };
}
// 古い形（b.frags など）を新しい形（b.sets）に直す。何度呼んでも安全
function ensureGibson(b) {
  if (!b.mm) b.mm = DEFAULT_GIB_MM();
  if (!b.t5 || typeof b.t5 !== 'object') b.t5 = { show: true };
  if (!Array.isArray(b.sets)) {
    b.sets = [{
      vec_mass: b.vec_mass, ratio: b.ratio, max: b.max, control: b.control, label: '',
      dry: (b.dry && typeof b.dry === 'object') ? b.dry : {},
      frags: Array.isArray(b.frags) ? b.frags : [{ name: '', bp: '', conc: '' }, { name: '', bp: '', conc: '', ratio: '' }],
    }];
    delete b.frags; delete b.vec_mass; delete b.ratio; delete b.max; delete b.control; delete b.dry;
  }
  for (const s of b.sets) {
    if (!Array.isArray(s.frags)) s.frags = [{ name: '', bp: '', conc: '' }, { name: '', bp: '', conc: '', ratio: '' }];
    if (!s.dry || typeof s.dry !== 'object') s.dry = {};
  }
}
function gibCompute(set, b) {
  const fr = set.frags || [];
  const vec = fr[0] || {};
  const vMass = num(set.vec_mass), bpm = num(b.bp_mw) || 660;
  const vMw = num(vec.bp) * bpm;
  const vPmol = vMass / vMw * 1000;
  const defRatio = num(set.ratio) || 1;
  const rows = fr.map((f, k) => {
    const mw = num(f.bp) * bpm;
    const ratio = k === 0 ? 1 : (isNaN(num(f.ratio)) ? defRatio : num(f.ratio));
    const pmol = k === 0 ? vPmol : vPmol * ratio;
    const mass = k === 0 ? vMass : pmol * mw / 1000;
    const vol = mass / num(f.conc);
    return { k, f, mw, ratio, pmol, mass, vol };
  });
  const sum = rows.reduce((a, r) => a + (isNaN(r.vol) ? 0 : r.vol), 0);
  const ready = rows.every(r => !isNaN(r.vol));
  return { rows, sum, ready, max: num(set.max) || 5, vecMass: vMass };
}
// T5 exo の希釈：1×ISO で 1/factor。Master mix に必要な量（1倍量の T5 量 × 倍量）が足りるように作る
function gibT5(b) {
  const idx = (b.mm.rows || []).findIndex(r => /T5/i.test(r.name || ''));
  const per1 = idx >= 0 ? num(b.mm.rows[idx].per1) : NaN;
  const n = num(b.mm.n);
  const needed = (!isNaN(per1) && !isNaN(n)) ? per1 * n : NaN;
  const factor = num(b.t5.factor) || 25;
  let make = num(b.t5.make);
  if (isNaN(make)) make = needed;
  const stock = isNaN(make) ? NaN : make / factor;
  const iso = isNaN(make) ? NaN : make - stock;
  return { per1, n, needed, factor, make, stock, iso };
}
function renderGibson(b, bp, ctx) {
  ensureGibson(b);
  const sub = { ...ctx, mode: ctx.mode === 'fill' ? 'print' : ctx.mode };
  const f2 = x => isNaN(x) || !isFinite(x) ? '' : x.toFixed(2);   // 必要量は小数第2位まで
  const f3 = x => isNaN(x) || !isFinite(x) ? '' : x.toFixed(3);
  const calc = (txt, w = '3em') => txt ? `<span class="vf calc">${esc(txt)}</span>` : `<span class="vf blank" style="min-width:${w}">&nbsp;</span>`;
  const field = (path, val, ph, w) => ctx.mode === 'fill'
    ? `<input class="vin${val === '' || val == null ? ' empty' : ''}" data-num="1" data-path="${path}" data-key="${path}" value="${esc(val ?? '')}" placeholder="${ph}" style="width:${w}">`
    : (val !== '' && val != null ? `<span class="vf">${esc(val)}</span>` : `<span class="vf blank" style="min-width:${w}">&nbsp;</span>`);
  const mult = num(b.mult) || 1, multCol = mult !== 1;
  const multi = b.sets.length > 1;
  const water = esc(b.water || 'stMilliQ');
  const renderSet = (set, si) => {
    const g = gibCompute(set, b);
    const sp = `${bp}.sets.${si}`;
    const trs = g.rows.map(r => `<tr><td class="lft">${r.k === 0 ? 'vector' : 'insert'}</td>
      <td class="lft">${field(`${sp}.frags.${r.k}.name`, r.f.name, '断片名', '6em')}</td>
      <td class="num">${field(`${sp}.frags.${r.k}.bp`, r.f.bp, 'bp', '4em')}</td>
      <td class="num">${calc(isNaN(r.mw) ? '' : Math.round(r.mw).toLocaleString())}</td>
      <td class="num">${r.k === 0 ? esc(fmtNum(g.vecMass)) : calc(isNaN(r.mass) ? '' : r.mass.toFixed(1))}</td>
      <td class="num">${calc(f3(r.pmol))}</td>
      <td class="num">${field(`${sp}.frags.${r.k}.conc`, r.f.conc, 'ng/uL', '4em')}</td>
      <td class="num need">${calc(f2(r.vol))}</td>${multCol ? `<td class="num need">${calc(f2(r.vol * mult))}</td>` : ''}</tr>`).join('');
    const pt = si === 0 ? '' : si;
    const setHead = multi ? `<div class="gib-seth">〈${inlineFmt(set.label || ('反応' + (si + 1)), sub)}〉</div>` : '';
    const table = `<div class="gib-tablewrap" data-part="table${pt}">${setHead}<table class="grid gib-t"><tr class="hr"><td></td><td>断片名</td><td>長さ<br>(bp)</td><td>分子量<br>(g/mol)</td><td>質量<br>(ng)</td><td>モル<br>(pmol)</td><td>濃度<br>(ng/uL)</td><td>必要量<br>(uL)</td>${multCol ? `<td>×${esc(fmtNum(mult))}<br>(uL)</td>` : ''}</tr>${trs}</table></div>`;
    const mix = (title, rows, dryKey, part) => {
      const ready = rows.every(r => !isNaN(r.vol));
      const sumv = rows.reduce((a, r) => a + (isNaN(r.vol) ? 0 : r.vol), 0);
      const over = ready && sumv > g.max + 1e-9;
      const nm = r => `${r.k === 0 ? 'vector' : 'insert'}${r.f.name ? `（${inlineFmt(r.f.name, sub)}）` : ''}`;
      // ピペットで取れる最小量（既定 0.2uL）より少ない量があれば、×N 倍で作って、そこから g.max uL を使う
      const waterAmt = g.max - sumv;
      const pmin = num(b.pmin) || 0.2;
      const amounts = (ready && !over) ? rows.map(r => r.vol).concat([waterAmt]).filter(a => !isNaN(a) && a > 1e-9) : [];
      const mn = amounts.length ? Math.min(...amounts) : Infinity;
      const N = (isFinite(mn) && mn < pmin - 1e-9) ? Math.max(2, Math.ceil(pmin / mn - 1e-9)) : 1;
      const sc = N > 1;
      const amtTd = v => sc
        ? `<td class="amt">${calc(f2(v))}uL</td><td class="amt arr">→</td><td class="amt sc">${calc(f2(v * N))}uL</td>`
        : `<td class="amt">${calc(f2(v))}uL</td>`;
      const blankTd = sc ? `<td class="amt">${calc('')}uL</td><td class="amt arr"></td><td class="amt sc"></td>` : `<td class="amt">${calc('')}uL</td>`;
      const totTd = sc
        ? `<td class="amt">${esc(fmtNum(g.max))}uL</td><td class="amt arr">→</td><td class="amt sc">${esc(fmtNum(g.max * N))}uL</td>`
        : `<td class="amt">${esc(fmtNum(g.max))}uL</td>`;
      const tr = (sc ? `<tr class="mh"><td></td><td></td><td class="amt">1本分</td><td></td><td class="amt sc">×${N} 作る</td></tr>` : '')
        + rows.map(r => `<tr><td class="nm">・${nm(r)}</td><td>：</td>${(ready && !over) ? amtTd(r.vol) : blankTd}</tr>`).join('')
        + `<tr><td class="nm">・${water}</td><td>：</td>${ready && !over ? amtTd(waterAmt) : blankTd}</tr>`
        + `<tr class="total"><td class="nm">　Total</td><td>：</td>${totTd}</tr>`;
      const scNote = sc ? `<div class="gib-note">0.2uL 未満の少ない量があるので、×${N} で作って（→ の量）、${esc(fmtNum(g.max))}uL を使う（残りは余り）。</div>` : '';
      const warn = over ? `<div class="gib-msg red">断片の合計が ${f2(sumv)} uL で ${esc(fmtNum(g.max))} uL を超えるため、減圧乾燥で濃縮します。</div>` : '';
      let dry = '';
      if (over) {
        if (!Array.isArray(set.dry[dryKey])) set.dry[dryKey] = [];
        const dv = rows.map(r => num(set.dry[dryKey][r.k]));
        const dsum = dv.reduce((a, v) => a + (isNaN(v) ? 0 : v), 0);
        const allIn = dv.every(v => !isNaN(v));
        const left = g.max - dsum;
        const bad = allIn && left < -1e-9;
        const what = rows.length > 1 ? 'vector と insert をそれぞれ' : 'vector を';
        dry = `<div class="gib-flow">↓</div><div class="gib-step">・${what}減圧乾燥</div>
          <div class="gib-flow">↓</div>
          <div>〈${title}・減圧乾燥後〉</div><table class="mat-t">
            ${rows.map(r => `<tr><td class="nm">・${nm(r)}</td><td>：</td><td class="amt">${field(`${sp}.dry.${dryKey}.${r.k}`, set.dry[dryKey][r.k], f2(r.vol), '3.5em')}uL</td></tr>`).join('')}
            <tr><td class="nm">・${water}</td><td>：</td><td class="amt">${allIn && !bad ? calc(f2(left)) : calc('')}uL</td></tr>
            <tr class="total"><td class="nm">　Total</td><td>：</td><td class="amt">${esc(fmtNum(g.max))}uL</td></tr></table>
          ${bad ? `<div class="gib-msg red">乾燥後の合計が ${f2(dsum)} uL で ${esc(fmtNum(g.max))} uL を超えています。もう少し乾燥させてください。</div>` : ''}`;
      }
      return `<div class="gib-mix"${part ? ` data-part="${part}"` : ''}><div>〈${title}〉</div><table class="mat-t">${tr}</table>${scNote}${warn}${dry}</div>`;
    };
    const sampleMix = mix('断片（サンプル）', g.rows, 's', 'mix_s' + pt);
    let ctrls = '';
    if (set.control !== false) {
      const hasInsert = g.rows.length > 1;
      const cv = mix(hasInsert ? '断片（Control：vector）' : '断片（Control）', [g.rows[0]], 'c', '');
      const ci = hasInsert ? mix('断片（Control：insert）', g.rows.slice(1), 'ci', '') : '';
      // vector だけ・insert だけの Control を横に並べる（入らなければ次の行へ）
      ctrls = `<div class="gib-ctrls" data-part="mix_c${pt}">${cv}${ci}</div>`;
    }
    const mixes = `<div class="gib-mixes part-row">${sampleMix}${ctrls}</div>`;
    return `<div class="gib-set">${table}${mixes}</div>`;
  };
  const sets = b.sets.map(renderSet).join(multi ? '<div class="gap"></div>' : '');
  const head = `<div class="blk-h" data-part="h">【${inlineFmt(b.label || 'Gibson assembly', sub)}】<span class="extra">${b.note ? inlineFmt(b.note, sub) : ''}</span></div>`;
  // Master mix（まとめ作り。全体で1つ）と、その下の T5 exo 希釈
  const t5 = gibT5(b);
  const t5Html = b.t5.show !== false ? `<div class="gib-t5"><div>〈T5 exo の希釈（1×ISO で 1/${esc(fmtNum(t5.factor))}）〉</div><table class="mat-t">
      <tr><td class="nm">・T5 exo（原液）</td><td>：</td><td class="amt">${calc(f2(t5.stock))}uL</td></tr>
      <tr><td class="nm">・1×ISO</td><td>：</td><td class="amt">${calc(f2(t5.iso))}uL</td></tr>
      <tr class="total"><td class="nm">　作る量</td><td>：</td><td class="amt">${field(`${bp}.t5.make`, b.t5.make, !isNaN(t5.needed) ? f2(t5.needed) : '量', '4em')}uL</td></tr></table>
      <div class="gib-note">${!isNaN(t5.needed) ? `Master mix に必要：${esc(fmtNum(t5.per1))}×${esc(fmtNum(t5.n))}＝${f2(t5.needed)} uL（これに足りる量を作ります）` : 'Master mix の倍量を入れると、必要量から自動で計算します。'}</div></div>` : '';
  const mm = b.mm_show !== false ? `<div class="gib-mm" data-part="mm">${renderMaterials(b.mm, `${bp}.mm`, ctx)}${t5Html}</div>` : '';
  return `<div class="gib">${head}${sets}${mm}</div>` + (ctx.mode === 'fill' ? `<details class="fig-ed no-print"><summary>この表を編集（表の追加・insert の数・比率・Master mix・T5 exo など）</summary>${gibEdHtml(b, bp)}</details>` : '');
}
function gibEdHtml(b, bp) {
  ensureGibson(b);
  const mp = `${bp}.mm`;
  const multi = b.sets.length > 1;
  const setEd = (set, si) => {
    const sp = `${bp}.sets.${si}`;
    const fr = set.frags;
    return `<div class="gib-set-ed"><div class="row">
      ${multi ? `<b>表 ${si + 1}</b> 名前 ${inp(sp + '.label', set.label, '例：反応A', '120px')}` : ''}
      vector の質量 ${inp(sp + '.vec_mass', set.vec_mass, '50', '50px')} ng
      insert の比率（vector=1） ${inp(sp + '.ratio', set.ratio, '1', '40px')}
      断片の合計 ${inp(sp + '.max', set.max, '5', '40px')} uL
      <label><input type="checkbox" data-bind="${sp}.control" ${set.control !== false ? 'checked' : ''}> Control も表示</label>
      ${multi ? `<button type="button" class="small danger" data-fig="set-del" data-path="${bp}" data-si="${si}">この表を削除</button>` : ''}</div>
      <table class="ed"><tr><th></th><th>断片名</th><th>長さ(bp)</th><th>濃度(ng/uL)</th><th>比率（空欄＝共通）</th><th></th></tr>
      ${fr.map((f, k) => `<tr><td>${k === 0 ? 'vector' : 'insert ' + k}</td><td>${inp(`${sp}.frags.${k}.name`, f.name, k === 0 ? '例：pHK197④' : '例：pHK197③')}</td>
        <td>${inp(`${sp}.frags.${k}.bp`, f.bp, '', '70px')}</td><td>${inp(`${sp}.frags.${k}.conc`, f.conc, '', '70px')}</td>
        <td>${k === 0 ? '' : inp(`${sp}.frags.${k}.ratio`, f.ratio, set.ratio || '1', '50px')}</td>
        <td>${k === 0 || fr.length <= 2 ? '' : `<button type="button" class="small" data-fig="gib-del" data-path="${bp}" data-si="${si}" data-k="${k}">×</button>`}</td></tr>`).join('')}</table>
      <button type="button" class="small" data-fig="gib-add" data-path="${bp}" data-si="${si}">＋ insert を追加</button></div>`;
  };
  return `<div class="row">見出し ${inp(bp + '.label', b.label, 'Gibson assembly', '150px')} 続けて ${inp(bp + '.note', b.note, '（任意）', '160px')}
    倍量 × ${inp(bp + '.mult', b.mult, '1', '40px')}
    合わせる液 ${inp(bp + '.water', b.water, 'stMilliQ', '90px')}
    ピペットの最小量 ${inp(bp + '.pmin', b.pmin, '0.2', '44px')} uL（これ未満の量があれば ×N で作る）</div>
    ${b.sets.map(setEd).join('<hr class="ed-hr">')}
    <button type="button" class="small" data-fig="set-add" data-path="${bp}">＋ 反応（表）を追加</button>
    <div class="muted">長さ・濃度・断片名を空欄にしておくと、記録の入力画面で毎回入力する黄色の欄になります。分子量は 長さ × 660 で計算します。表を複数作っても、Master mix と T5 exo はまとめて1つです。</div>
    <div class="row" style="margin-top:10px"><b>Master mix</b>（まとめ作り。1倍量の合計 ${inp(mp + '.total', b.mm.total, '15', '40px')} uL、残りの行は合計から自動）
      既定の倍量 ${inp(mp + '.n', b.mm.n, '空欄＝毎回入力', '90px')}
      <label><input type="checkbox" data-bind="${bp}.mm_show" ${b.mm_show !== false ? 'checked' : ''}> 表示する</label>
      <button type="button" class="small" data-fig="gmm-add" data-path="${bp}">＋ 試薬を追加</button>
      <button type="button" class="small" data-fig="gmm-reset" data-path="${bp}">初期値に戻す</button></div>
    <table class="ed"><tr><th>試薬名</th><th>種類</th><th>1倍量</th><th>単位</th><th>備考（右側）</th><th></th></tr>
    ${b.mm.rows.map((r, j) => `<tr><td>${inp(`${mp}.rows.${j}.name`, r.name)}</td>
      <td><select data-bind="${mp}.rows.${j}.kind" data-rerender="1"><option value="calc" ${r.kind !== 'rest' ? 'selected' : ''}>量</option><option value="rest" ${r.kind === 'rest' ? 'selected' : ''}>残り（合計−他）</option></select></td>
      <td>${r.kind === 'rest' ? '' : inp(`${mp}.rows.${j}.per1`, r.per1, '', '60px')}</td><td>${inp(`${mp}.rows.${j}.unit`, r.unit, 'uL', '44px')}</td>
      <td>${inp(`${mp}.rows.${j}.note`, r.note)}</td><td><button type="button" class="small" data-fig="gmm-del" data-path="${bp}" data-k="${j}">×</button></td></tr>`).join('')}</table>
    <div class="row" style="margin-top:8px"><b>T5 exo の希釈</b>
      <label><input type="checkbox" data-bind="${bp}.t5.show" ${b.t5.show !== false ? 'checked' : ''}> 表示する</label>
      1×ISO で 1/${inp(bp + '.t5.factor', b.t5.factor, '25', '40px')} に希釈　作る量 ${inp(bp + '.t5.make', b.t5.make, '空欄＝自動（必要な量）', '150px')} uL
      <span class="muted">空欄なら、Master mix に必要な量（T5 の1倍量×倍量）を作ります。</span></div>`;
}
function renderTable(b, bp, ctx) {
  let h = `<table class="grid${b.full ? ' full' : ''}">`;
  b.rows.forEach((row, r) => {
    const hr = b.header_row && r === 0;
    h += `<tr class="${hr ? 'hr' : ''}">`;
    row.forEach((cell, ci) => {
      const hc = b.header_col && ci === 0;
      h += `<td class="${hc ? 'hc lft' : ''}">${inlineFmt(cell, { ...ctx, path: `${bp}.rows.${r}.${ci}` })}</td>`;
    });
    h += '</tr>';
  });
  return h + '</table>';
}
function renderPcr(b, bp, ctx) {
  const st = b.steps || [];
  const from = +b.cyc_from, to = +b.cyc_to;
  const hasCyc = b.cyc_from !== '' && b.cyc_to !== '' && !isNaN(from) && !isNaN(to) && from <= to && to < st.length;
  const step = (s, i) => `<div class="ps">${inlineFmt(s.t, { ...ctx, path: `${bp}.steps.${i}.t` })}、${inlineFmt(s.d, { ...ctx, path: `${bp}.steps.${i}.d` })}</div>`;
  const arrow = '<div class="arrow">↓</div>';
  let h = `<div class="pcr">`;
  if (b.label) h += `<div class="ps"><span class="box">${inlineFmt(b.label, { ...ctx, path: `${bp}.label` })}</span></div>`;
  let i = 0, first = true;
  while (i < st.length) {
    if (!first) h += arrow;
    first = false;
    if (hasCyc && i === from) {
      let inner = '';
      for (let j = from; j <= to; j++) { if (j > from) inner += arrow; inner += step(st[j], j); }
      h += `<div class="cyc-wrap"><div class="cyc-steps">${inner}</div><div class="brk"></div><div class="cyc-lbl">${inlineFmt(b.cyc_text || '', { ...ctx, path: `${bp}.cyc_text` })}</div></div>`;
      i = to + 1;
    } else { h += step(st[i], i); i++; }
  }
  return h + '</div>';
}
function renderHeading(b, bp, ctx) {
  const t = inlineFmt(b.text || '', { ...ctx, path: `${bp}.text` });
  const ex = b.extra ? `<span class="extra">${inlineFmt(b.extra, { ...ctx, path: `${bp}.extra` })}</span>` : '';
  const ind = `padding-left:${+b.indent || 0}em`;
  switch (b.style) {
    case '●': return `<div class="h-sub" style="${ind}">●<u>${t}</u>${ex}</div>`;
    case '【】': return `<div class="blk-h" style="${ind}">【${t}】${ex}</div>`;
    case '〈〉': return `<div class="blk-h" style="${ind}">〈${t}〉${ex}</div>`;
    case '[]': return `<div class="blk-h" style="${ind}">[${t}]${ex}</div>`;
    case '〇': return `<div class="blk-h" style="${ind}">〇${t}${ex}</div>`;
    case '★': return `<div class="blk-h" style="${ind}">★${t}${ex}</div>`;
    default: return `<div class="blk-h" style="${ind}">${t}${ex}</div>`;
  }
}
function blockInner(b, i, ctx, link = {}) {
  const bp = `blocks.${i}`;
  switch (b.type) {
    case 'heading': return renderHeading(b, bp, ctx);
    case 'text': return renderText(numberTokens(b.text), { ...ctx, path: `${bp}.text` }, link.mid ? { head: link.head } : null);
    case 'steps': return renderSteps(numberTokens(b.text), { ...ctx, path: `${bp}.text` }, link.out, link.lead);
    case 'materials': return renderMaterials(b, bp, ctx);
    case 'table': return renderTable(b, bp, ctx);
    case 'pcr': return renderPcr(b, bp, ctx);
    case 'image': return b.src ? `<img class="pic" src="${b.src}" style="width:${(+b.width || 100) * 1.64}mm">` : '';
    case 'tubes': return renderTubes(b, bp, ctx);
    case 'pagebreak': return '<div class="pbreak"><span>改ページ（印刷ではここで次のページへ）</span></div>';
    case 'gel': return renderGel(b, bp, ctx);
    case 'dilution': return renderDilution(b, bp, ctx);
    case 'mastermix': return renderMasterMix(b, bp, ctx);
    case 'gibson': return renderGibson(b, bp, ctx);
    case 'culture': return renderCulture(b, bp, ctx);
  }
  return '';
}
// ---------- 印刷の並べ方（レイアウト） ----------
//   印刷プレビュー・印刷イメージでは、ブロックをさらに細かい「部品」に分けて動かせる（編集画面のブロックは変えない）
//   doc.layout = [{ id: ブロックのid, part: 部品名, beside: 直前の右に並べる, w: 幅mm }]（動かしたときに作る）
const BLOCK_PARTS = { gel: ['h', 'recipe', 'mix', 'img'], gibson: ['h', 'table', 'mix_s', 'mix_c', 'mm'], dilution: ['h', 'table'] };
const PART_BESIDE = { gel: ['mix'] };   // 最初から横に並べておく部品
const isGibMixCPart = part => /^mix_c\d*$/.test(part);   // Gibson の Control（サンプルの右に並べる）
// 泳動画像の2枚目以降の部品（img2, img3 …）。1枚ずつ動かせる。最初は前の画像の右に並べる
const isGelImgPart = part => /^img\d*$/.test(part);
const isExtraGelImgPart = part => /^img\d+$/.test(part);
function partsOfBlock(b) {
  if (b.type === 'gibson') {
    if (!Array.isArray(b.sets)) return BLOCK_PARTS.gibson;   // 未移行の古いデータ
    const ps = ['h'];
    b.sets.forEach((_, i) => { const pt = i === 0 ? '' : i; ps.push('table' + pt, 'mix_s' + pt, 'mix_c' + pt); });
    ps.push('mm');
    return ps;
  }
  if (b.type !== 'gel') return BLOCK_PARTS[b.type];
  return [...BLOCK_PARTS.gel, ...(Array.isArray(b.more) ? b.more : []).map((_, k) => 'img' + (k + 2))];
}
// 部品名 → その泳動画像の設定（img＝1枚目＝ブロック自身、imgN＝b.more[N-2]）
function gelImgOfPart(b, part) {
  if (!b || b.type !== 'gel' || !isGelImgPart(part)) return null;
  return part === 'img' ? b : (b.more || [])[+part.slice(3) - 2] || null;
}
const newBlockId = () => 'b' + Math.random().toString(36).slice(2, 10);
function ensureBlockIds(doc) {
  const seen = new Set();
  for (const b of doc.blocks || []) { if (!b.id || seen.has(b.id)) b.id = newBlockId(); seen.add(b.id); }
}
function layoutOf(doc) {
  ensureBlockIds(doc);
  const P = [];
  const hasAll = new Set(Array.isArray(doc.layout) ? doc.layout.filter(it => it.part === 'all').map(it => it.id) : []);
  // 以前に横並び・幅を決めたブロックは、まとめたまま（all）で扱う
  const partsFor = b => (!BLOCK_PARTS[b.type] || hasAll.has(b.id) || (!Array.isArray(doc.layout) && (b.beside || +b.w > 0))) ? ['all'] : partsOfBlock(b);
  (doc.blocks || []).forEach(b => {
    if (b.print === false) return;
    partsFor(b).forEach((part, j) => P.push({ id: b.id, part, type: b.type, beside: j === 0 ? !!b.beside : (PART_BESIDE[b.type] || []).includes(part) || isExtraGelImgPart(part) || (b.type === 'gibson' && isGibMixCPart(part)), w: j === 0 && +b.w > 0 && b.type !== 'gel' && b.type !== 'image' ? +b.w : undefined }));
  });
  if (!Array.isArray(doc.layout)) return P;
  const key = it => it.id + ':' + it.part;
  const want = new Map(P.map(p => [key(p), p]));
  const L = doc.layout.filter(it => want.has(key(it))).map(it => ({ ...it, type: want.get(key(it)).type }));
  // 編集画面で増えたブロック（部品）は、編集画面で直前にあるものの後ろに入れる
  P.forEach((p, k) => {
    if (L.some(it => key(it) === key(p))) return;
    let at = 0;
    for (let j = k - 1; j >= 0; j--) { const ix = L.findIndex(it => key(it) === key(P[j])); if (ix >= 0) { at = ix + 1; break; } }
    L.splice(at, 0, { ...p, beside: (isExtraGelImgPart(p.part) || (p.type === 'gibson' && isGibMixCPart(p.part))) ? p.beside : false });   // 追加した泳動画像・Control は前の右へ
  });
  if (L[0]) L[0].beside = false;
  return L;
}
// 前のブロックから「操作手順」へ矢印でつなぐ。間の「文章」は補足として矢印がその左を通る
//   link_prev：'auto'（前が操作手順のときだけ。以前の true も同じ）／'on'（前がどのブロックでもつなぐ）／'off'
//   seq: [{ type, b, beside }]（並んでいる順）→ 各位置の { out, mid, head, lead }
function stepLinks(seq) {
  const L = seq.map(() => ({}));
  seq.forEach((x, k) => {
    if (x.type !== 'steps' || x.beside) return;
    const mode = x.b.link_prev === 'on' ? 'on' : (x.b.link_prev === false || x.b.link_prev === 'off') ? 'off' : 'auto';
    if (mode === 'off') return;
    const mids = [];
    let j = k - 1;
    while (j >= 0 && seq[j].type === 'text' && !seq[j].beside) { mids.push(j); j--; }
    if (j < 0 || (seq[j + 1] && seq[j + 1].beside)) return;
    const prev = seq[j];
    if (prev.type === 'steps') {
      if (!mids.length && mode !== 'on') return;      // 操作手順が続くだけのときは「つなぐ」を選んだときだけ
      L[j].out = mids.length ? 'line' : 'head';
    } else {
      if (mode !== 'on' || prev.type === 'heading' || prev.type === 'pagebreak') return;
      if (!mids.length) { L[k].lead = true; return; }   // 前のブロックの下から、この操作手順の最初へ
      L[mids[mids.length - 1]].top = true;
    }
    mids.forEach(m => { L[m].mid = true; });
    if (mids.length) L[mids[0]].head = true;   // いちばん下の文章の最後に矢じり
  });
  return L;
}
// ブロックの中身を部品ごとに分ける（data-part の付いた要素。入れ子の外側だけ）
function splitParts(html) {
  const tpl = document.createElement('template');
  tpl.innerHTML = html;
  const parts = {};
  const els = [...tpl.content.querySelectorAll('[data-part]')].filter(el => !el.parentElement || !el.parentElement.closest('[data-part]'));
  for (const el of els) parts[el.dataset.part] = el.outerHTML;
  parts.all = html;
  return parts;
}
function renderDoc(doc, opts = {}) {
  const mode = opts.mode || 'print';
  const ctx = { mode, chem: opts.chem !== false };
  let h = `<div class="sheet${mode === 'fill' ? ' fill' : ''}">`;
  if (opts.date) h += `<div class="date-line">${esc(jpDate(opts.date))}</div>`;
  h += `<h1 class="ptitle">●<u>${inlineFmt(doc.title || '', { ...ctx, path: 'title' })}</u></h1>`;
  const groups = [];
  const push = (html, beside, type) => {
    const prev = groups[groups.length - 1];
    if (beside && prev && type !== 'pagebreak' && prev.type !== 'pagebreak') prev.items.push(html);
    else groups.push({ type, items: [html] });
  };
  const styleOf = (b, w) => {
    const ind = +b.indent || 0;
    const wst = +w > 0 ? `width:${+w}mm;max-width:100%;` : '';   // 右端のドラッグで決めた幅
    const fsz = +b.fs > 0 && +b.fs !== 100 ? `font-size:${+b.fs}%;` : '';   // ブロックごとの文字の大きさ
    return `${wst}${fsz}${b.type !== 'heading' && ind ? `padding-left:${ind}em` : ''}`;
  };
  if (mode === 'fill') {
    // 入力画面：ブロックをそのまま縦に並べる
    const on = (doc.blocks || []).map((b, i) => ({ b, i, type: b.type })).filter(x => x.b.print !== false);
    const lk = stepLinks(on), lkOf = {};
    on.forEach((x, k) => { lkOf[x.i] = lk[k]; });
    (doc.blocks || []).forEach((b, i) => {
      const off = b.print === false;
      const chk = `<label class="pchk no-print" title="チェックを外すと、このブロックは印刷されません"><input type="checkbox" data-bind="blocks.${i}.print" ${off ? '' : 'checked'}></label>`;
      push(`<div class="block${off ? ' off' : ''}" data-bi="${i}" style="${styleOf(b)}">${chk}${blockInner(b, i, ctx, lkOf[i] || {})}</div>`, false, b.type);
    });
  } else {
    // 印刷・印刷イメージ：部品ごとに、並べ方（レイアウト）の順に置く
    const L = layoutOf(doc);
    const idx = new Map((doc.blocks || []).map((b, i) => [b.id, i]));
    const cache = {};
    const lk = stepLinks(L.map(it => ({ type: it.part === 'all' ? it.type : 'part', b: doc.blocks[idx.get(it.id)], beside: it.beside })));
    L.forEach((it, li) => {
      const i = idx.get(it.id);
      const b = doc.blocks[i];
      const key = it.id + (lk[li].out || lk[li].mid || lk[li].lead ? ':' + JSON.stringify(lk[li]) : '');
      if (!cache[key]) cache[key] = splitParts(blockInner(b, i, ctx, lk[li]));
      cache[it.id] = cache[key];
      const html = cache[it.id][it.part];
      if (!html || !html.trim()) return;
      push(`<div class="block" data-bi="${i}" data-li="${li}" data-part="${it.part}" style="${styleOf(b, it.w)}">${html}</div>`, it.beside, b.type);
    });
  }
  for (const g of groups) h += g.items.length > 1 ? `<div class="block-row">${g.items.join('')}</div>` : g.items[0];
  if (opts.memo && doc.memo && doc.memo.text && doc.memo.text.trim()) {
    h += `<div class="memo"><div class="memo-h">【メモ】</div>${renderText(doc.memo.text, { ...ctx, mode: mode === 'fill' ? 'print' : mode, path: 'memo.text' })}</div>`;
  }
  return h + '</div>';
}

// ============================================================
// 体言止めの提案（任意）
// ============================================================
const TG_RULES = [
  [/をしっかり除く$/, 'をしっかり除去'], [/を除く$/, 'を除去'], [/除く$/, '除去'],
  [/を捨てる$/, 'を廃棄'], [/捨てる$/, '廃棄'],
  [/を加える$/, 'を添加'], [/加える$/, '添加'], [/を入れる$/, 'を添加'], [/入れる$/, '添加'],
  [/を混ぜる$/, 'を混合'], [/混ぜる$/, '混合'],
  [/に移す$/, 'に移し替え'], [/を移す$/, 'を移動'],
  [/溶かす$/, '溶解'], [/冷やす$/, '冷却'], [/温める$/, '加温'],
  [/置く$/, '静置'], [/洗う$/, '洗浄'], [/塗り広げる$/, '塗布'], [/まく$/, '播種'],
  [/集める$/, '回収'], [/まとめる$/, '集約'], [/取る$/, '採取'], [/出す$/, '取り出し'],
  [/行う$/, '実施'], [/保存する$/, '保存'], [/繰り返す$/, '反復'], [/待つ$/, '待機'],
  [/([^\sのをにでがはと])する$/, '$1'],
];
function taigen(line) {
  const m = line.match(/^(.*?)(。?)((?:[（(][^（）()]*[）)])*)(。?)$/);
  if (!m) return line;
  let main = m[1];
  for (const [re, rep] of TG_RULES) { if (re.test(main)) { main = main.replace(re, rep); break; } }
  return main + m[3];
}
function openTaigen(text, onApply) {
  const lines = text.split('\n');
  const cands = lines.map((l, i) => ({ i, old: l, neu: taigen(l) })).filter(c => c.neu !== c.old.replace(/。$/, '') || /。$/.test(c.old.trim()) && c.neu !== c.old);
  const bg = document.createElement('div');
  bg.className = 'modal-bg';
  bg.innerHTML = `<div class="modal"><h3>体言止めの提案</h3>
    <p class="muted">文末を体言止めにそろえる案です。使いたい行にチェックを入れて「反映」を押してください（あくまで機械的な提案なので、必ず目で確認してください）。</p>
    ${cands.length ? cands.map(c => `<label class="tg-line"><input type="checkbox" data-i="${c.i}" checked><span>${esc(c.old)}</span><span class="new">${esc(c.neu)}</span></label>`).join('') : '<p>提案はありません。</p>'}
    <div class="row" style="margin-top:12px"><span class="spacer"></span><button data-x>閉じる</button>${cands.length ? '<button class="primary" data-ok>反映</button>' : ''}</div></div>`;
  document.body.appendChild(bg);
  bg.querySelector('[data-x]').onclick = () => bg.remove();
  const ok = bg.querySelector('[data-ok]');
  if (ok) ok.onclick = () => {
    bg.querySelectorAll('input[data-i]:checked').forEach(cb => { const c = cands.find(x => x.i === +cb.dataset.i); lines[c.i] = c.neu; });
    bg.remove(); onApply(lines.join('\n'));
  };
}

// ============================================================
// 本培養（大腸菌）→ IPTG誘導 → 菌体回収
//   サンプルごとに OD が違い、植菌量・サンプリング量・ペレット用体積が計算で決まる。
//   入力した実測値と、そこから出た計算結果の両方を印刷に残す（後から理由を追えるように）。
// ============================================================
const CULT_DEF = {
  vol: 20, od_start: 0.05, od_target: 0.5, samp_const: 900, pellet_base: 15000,
  iptg_stock: 1, iptg_final: 1, ind_temp: 18, ind_rpm: 160, ind_time: 15.5, gr_temp: 37, gr_rpm: 200,
};
const CULT_ABX_DEF = [{ name: 'Amp', stock: 100, final: 100 }, { name: 'Cm', stock: 12.5, final: 12.5 }];
const CULT_COLORS = ['#2f6fd6', '#1f9d57', '#d98324', '#8b5cf6', '#d84a7a', '#0e9f9f', '#b58900', '#5a7d2a'];
function cultNewSample(name = '') { return { name, pre_meas: '', pre_dil: 1, tps: [{ time: '', od: '' }], ind_od: '', har_meas: '', har_dil: 1 }; }
function cultNorm(b) {
  for (const k in CULT_DEF) if (b[k] === undefined || b[k] === null) b[k] = CULT_DEF[k];
  if (!Array.isArray(b.abx)) b.abx = CULT_ABX_DEF.map(a => ({ ...a }));
  if (!Array.isArray(b.samples) || !b.samples.length) b.samples = [1, 2, 3, 4].map(i => cultNewSample('サンプル' + i));
  b.samples.forEach(s => {
    if (!Array.isArray(s.tps) || !s.tps.length) s.tps = [{ time: '', od: '' }];
    if (s.pre_dil === undefined || s.pre_dil === null || s.pre_dil === '') s.pre_dil = 1;
    if (s.har_dil === undefined || s.har_dil === null || s.har_dil === '') s.har_dil = 1;
  });
  return b;
}
const rUL = v => isNaN(v) ? NaN : Math.round(v);              // µL は整数
const rOD = v => isNaN(v) ? NaN : Math.round(v * 1000) / 1000; // OD は小数3桁
function parseHM(s) { const m = String(s || '').trim().match(/^(\d{1,2})[:：](\d{1,2})$/); if (!m) return NaN; const h = +m[1], mi = +m[2]; if (mi > 59) return NaN; return h * 60 + mi; }
function fmtHM(min) { if (isNaN(min)) return '—'; min = Math.round(min); const d = Math.floor(min / 1440); const r = ((min % 1440) + 1440) % 1440; const t = `${Math.floor(r / 60)}:${String(r % 60).padStart(2, '0')}`; return d <= 0 ? t : (d === 1 ? `翌 ${t}` : `+${d}日 ${t}`); }

function cultureCompute(b) {
  cultNorm(b);
  const volUL = num(b.vol) * 1000, odStart = num(b.od_start), odTarget = num(b.od_target), K = num(b.samp_const), pelBase = num(b.pellet_base);
  const n = b.samples.length;
  const abx = b.abx.map(a => { const per = num(a.final) * num(b.vol) / num(a.stock); return { name: a.name, stock: a.stock, final: a.final, per, tot: per * n }; });
  const iptgPer = num(b.iptg_final) * num(b.vol) / num(b.iptg_stock);
  const iptg = { per: iptgPer, tot: iptgPer * n };
  const samples = b.samples.map(s => {
    const preMeas = num(s.pre_meas), preDil = num(s.pre_dil), preReal = preMeas * preDil;
    const jikin = volUL * odStart / preReal;
    const harMeas = num(s.har_meas), harDil = num(s.har_dil), harReal = harMeas * harDil;
    const indOD = num(s.ind_od);
    const sampBefore = K / indOD, sampAfter = K / harReal;
    const resid = volUL - sampBefore - sampAfter;
    const pts = (s.tps || []).map(tp => ({ t: parseHM(tp.time), od: num(tp.od) })).filter(p => !isNaN(p.t) && !isNaN(p.od) && p.od > 0).sort((a, z) => a.t - z.t);
    let dbl2 = NaN, dblReg = NaN, eta2 = NaN, etaReg = NaN, reg = null, last = null;
    if (pts.length >= 2) {
      const p1 = pts[pts.length - 2], p2 = pts[pts.length - 1]; last = p2;
      dbl2 = (p2.t - p1.t) / Math.log2(p2.od / p1.od);
      const xs = pts.map(p => p.t), ys = pts.map(p => Math.log2(p.od));
      const xm = xs.reduce((a, c) => a + c, 0) / xs.length, ym = ys.reduce((a, c) => a + c, 0) / ys.length;
      let sxy = 0, sxx = 0; for (let i = 0; i < xs.length; i++) { sxy += (xs[i] - xm) * (ys[i] - ym); sxx += (xs[i] - xm) ** 2; }
      const slope = sxx ? sxy / sxx : NaN; dblReg = slope ? 1 / slope : NaN;
      reg = { slope, intercept: ym - slope * xm };
      if (last && odTarget > 0) { eta2 = last.t + dbl2 * Math.log2(odTarget / last.od); etaReg = last.t + dblReg * Math.log2(odTarget / last.od); }
    } else if (pts.length === 1) { last = pts[0]; }
    return { name: s.name, preMeas, preDil, preReal, jikin, harMeas, harDil, harReal, indOD, sampBefore, sampAfter, resid, pts, dbl2, dblReg, eta2, etaReg, reg, last };
  });
  const valid = samples.filter(s => !isNaN(s.harReal) && s.harReal > 0);
  const minOD = valid.length ? Math.min(...valid.map(s => s.harReal)) : NaN;
  const minIdx = valid.length ? samples.findIndex(s => s.harReal === minOD) : -1;
  samples.forEach(s => { s.pellet = (!isNaN(minOD) && !isNaN(s.harReal) && s.harReal > 0) ? minOD * pelBase / s.harReal : NaN; });
  return { volUL, odStart, odTarget, K, pelBase, n, abx, iptg, samples, minOD, minIdx };
}
// 入力→計算結果の表示を、全体を描き直さずに差し替えるための「キー→HTML」
function cultureCells(b) {
  const C = cultureCompute(b), o = {};
  const warn = m => `<span class="cul-warn">⚠ ${esc(m)}</span>`;
  const uL = v => isNaN(v) ? '—' : fmtNum(rUL(v));
  const oD = v => isNaN(v) ? '—' : fmtNum(rOD(v));
  const split = amt => { const k = Math.ceil(amt / 1400); return warn(`1.5 mL チューブに入らない。${k} 回に分けて遠心（1回 ${fmtNum(rUL(amt / k))} µL）`); };
  const measWarn = m => m > 0.8 ? ' ' + warn('直線範囲外。希釈して測り直す') : (m > 0 && m < 0.05 ? ' ' + warn('値が小さすぎる。希釈倍率を下げる') : '');
  C.abx.forEach((a, i) => { o[`abx${i}.per`] = uL(a.per); o[`abx${i}.tot`] = uL(a.tot); });
  o['iptg.per'] = uL(C.iptg.per); o['iptg.tot'] = uL(C.iptg.tot);
  C.samples.forEach((s, i) => {
    o[`s${i}.preReal`] = oD(s.preReal) + measWarn(s.preMeas);
    o[`s${i}.jikin`] = uL(s.jikin) + (!isNaN(s.jikin) && s.jikin > C.volUL * 0.05 ? ' ' + warn('前培養が薄い。前培養をやり直すか、追加培養する') : '');
    o[`s${i}.indw`] = s.indOD ? measWarn(s.indOD).trim() : '';
    o[`s${i}.before`] = uL(s.sampBefore) + (!isNaN(s.sampBefore) && s.sampBefore > 1400 ? ' ' + split(s.sampBefore) : '');
    o[`s${i}.harReal`] = oD(s.harReal) + measWarn(s.harMeas);
    o[`s${i}.after`] = uL(s.sampAfter) + (!isNaN(s.sampAfter) && s.sampAfter > 1400 ? ' ' + split(s.sampAfter) : '');
    o[`s${i}.pellet`] = uL(s.pellet) + (!isNaN(s.pellet) && !isNaN(s.resid) && s.pellet > s.resid ? ' ' + warn('残量不足。ペレット基準体積を下げる') : '');
    o[`s${i}.resid`] = uL(s.resid);
    o[`s${i}.dbl2`] = isNaN(s.dbl2) ? '—' : fmtNum(Math.round(s.dbl2));
    o[`s${i}.dblReg`] = isNaN(s.dblReg) ? '—' : fmtNum(Math.round(s.dblReg));
    o[`s${i}.eta2`] = fmtHM(s.eta2);
    o[`s${i}.etaReg`] = fmtHM(s.etaReg);
  });
  o._minIdx = C.minIdx;
  o._graph = cultureGraphSvg(C);
  return o;
}
// 片対数グラフ（縦軸 OD 対数・横軸 経過時間）。点・回帰直線・目標OD線との交点
function cultureGraphSvg(C) {
  const series = C.samples.map((s, i) => ({ s, i })).filter(x => x.s.pts.length >= 1);
  if (!series.length) return '<div class="cul-nog">（時刻と OD を2点以上入れると、片対数グラフと到達予測が出ます）</div>';
  const allT = []; series.forEach(x => x.s.pts.forEach(p => allT.push(p.t)));
  series.forEach(x => { if (!isNaN(x.s.etaReg)) allT.push(x.s.etaReg); });
  const t0 = Math.min(...allT), el = t => (t - t0) / 60;
  const xMax = Math.max(0.5, ...allT.map(el)) * 1.05, odTarget = C.odTarget;
  const odMax = Math.max(odTarget || 0, ...series.flatMap(x => x.s.pts.map(p => p.od)));
  const yTop = Math.max(1, odMax * 1.3), yBot = 0.01;
  const W = 480, H = 300, L = 46, R = 112, T = 12, B = 34, pw = W - L - R, ph = H - T - B;
  const X = t => L + el(t) / xMax * pw, lg = v => Math.log10(v);
  const Y = od => T + ph - (lg(Math.max(yBot, Math.min(yTop, od))) - lg(yBot)) / (lg(yTop) - lg(yBot)) * ph;
  const yticks = [0.01, 0.02, 0.05, 0.1, 0.2, 0.5, 1, 2, 5, 10].filter(v => v >= yBot - 1e-9 && v <= yTop + 1e-9);
  const xstep = xMax <= 4 ? 0.5 : xMax <= 10 ? 1 : 2;
  let g = `<svg viewBox="0 0 ${W} ${H}" class="cul-svg" preserveAspectRatio="xMidYMid meet" role="img" aria-label="片対数グラフ">`;
  g += `<rect x="${L}" y="${T}" width="${pw}" height="${ph}" fill="#fff" stroke="#999"/>`;
  yticks.forEach(v => { const y = Y(v); g += `<line x1="${L}" y1="${y.toFixed(1)}" x2="${L + pw}" y2="${y.toFixed(1)}" stroke="#eee"/><text x="${L - 4}" y="${(y + 3).toFixed(1)}" text-anchor="end" class="cul-ax">${v}</text>`; });
  for (let x = 0; x <= xMax + 1e-9; x += xstep) { const px = L + x / xMax * pw; g += `<line x1="${px.toFixed(1)}" y1="${T}" x2="${px.toFixed(1)}" y2="${T + ph}" stroke="#f3f3f3"/><text x="${px.toFixed(1)}" y="${T + ph + 14}" text-anchor="middle" class="cul-ax">${+x.toFixed(1)}</text>`; }
  g += `<text x="${(L + pw / 2).toFixed(0)}" y="${H - 2}" text-anchor="middle" class="cul-axl">経過時間 (h)</text>`;
  g += `<text transform="translate(12 ${(T + ph / 2).toFixed(0)}) rotate(-90)" text-anchor="middle" class="cul-axl">OD600（対数）</text>`;
  if (odTarget > 0) { const y = Y(odTarget); g += `<line x1="${L}" y1="${y.toFixed(1)}" x2="${L + pw}" y2="${y.toFixed(1)}" stroke="#d00" stroke-dasharray="5 3"/><text x="${L + pw - 2}" y="${(y - 3).toFixed(1)}" text-anchor="end" class="cul-tgt">目標 OD ${odTarget}</text>`; }
  series.forEach(({ s, i }) => {
    const col = CULT_COLORS[i % CULT_COLORS.length];
    if (s.pts.length >= 2) {
      g += `<polyline points="${s.pts.map(p => `${X(p.t).toFixed(1)},${Y(p.od).toFixed(1)}`).join(' ')}" fill="none" stroke="${col}" stroke-width="1.6"/>`;
      if (s.reg && !isNaN(s.etaReg)) {
        const x1 = s.pts[s.pts.length - 1].t, x2 = s.etaReg, y1 = s.reg.slope * x1 + s.reg.intercept, y2 = s.reg.slope * x2 + s.reg.intercept;
        g += `<line x1="${X(x1).toFixed(1)}" y1="${Y(2 ** y1).toFixed(1)}" x2="${X(x2).toFixed(1)}" y2="${Y(2 ** y2).toFixed(1)}" stroke="${col}" stroke-width="1.2" stroke-dasharray="4 3"/>`;
        if (odTarget > 0 && x2 <= t0 + xMax * 60 + 1) g += `<circle cx="${X(x2).toFixed(1)}" cy="${Y(odTarget).toFixed(1)}" r="3.4" fill="#fff" stroke="${col}" stroke-width="1.5"/>`;
      }
    }
    s.pts.forEach(p => { g += `<circle cx="${X(p.t).toFixed(1)}" cy="${Y(p.od).toFixed(1)}" r="2.6" fill="${col}"/>`; });
    const ly = T + 10 + i * 15; g += `<line x1="${L + pw + 10}" y1="${ly}" x2="${L + pw + 26}" y2="${ly}" stroke="${col}" stroke-width="2"/><text x="${L + pw + 30}" y="${ly + 4}" class="cul-lg">${esc((s.name || '＃' + (i + 1)).slice(0, 9))}</text>`;
  });
  return g + '</svg>';
}
// 折りたたみの開閉を覚える（PCごと）
const CUL_CLOSED = (() => { try { return new Set(JSON.parse(localStorage.getItem('jn_cul_closed') || '[]')); } catch (e) { return new Set(); } })();
document.addEventListener('toggle', e => {
  const d = e.target;
  if (!d.classList || !d.classList.contains('cul-sec') || !d.dataset.k) return;
  if (d.open) CUL_CLOSED.delete(d.dataset.k); else CUL_CLOSED.add(d.dataset.k);
  try { localStorage.setItem('jn_cul_closed', JSON.stringify([...CUL_CLOSED])); } catch (e2) { /* 覚えられなくても使える */ }
}, true);
function renderCulture(b, bp, ctx) {
  cultNorm(b);
  const fill = ctx.mode === 'fill';
  const cells = cultureCells(b);
  const fx = s => inlineFmt(s, { ...ctx, mode: fill ? 'print' : ctx.mode });
  const cin = (bind, val, ph, w, numeric) => `<input class="cin" data-bind="${bind}"${numeric === false ? '' : ' data-num="1"'} value="${esc(val ?? '')}" placeholder="${esc(ph || '')}" style="width:${w || '4em'}">`;
  const cval = (val, w) => (val !== '' && val != null && !(typeof val === 'number' && isNaN(val))) ? `<span class="vf">${esc(val)}</span>` : `<span class="vf blank" style="min-width:${w || '2.6em'}">&nbsp;</span>`;
  const mf = (bind, val, ph, w, numeric) => fill ? cin(bind, val, ph, w, numeric) : cval(val, w);
  const co = key => `<span data-cout="${key}">${cells[key] || ''}</span>`;
  const rc = i => cells._minIdx === i ? ' cul-min' : '';
  const sec = (key, title, inner) => fill
    ? `<details class="cul-sec" data-k="${key}" ${CUL_CLOSED.has(key) ? '' : 'open'}><summary>${esc(title)}</summary><div class="cul-secbody">${inner}</div></details>`
    : `<div class="cul-sec"><div class="blk-h">【${esc(title)}】</div>${inner}</div>`;
  const sn = (s, i) => fx(s.name || '＃' + (i + 1));
  // 計算式の表示部品：割り算は分子／分母の2段（分数）で見せ、枠で囲む
  const cfrac = (nu, de) => `<span class="cul-frac"><span class="cfn">${nu}</span><span class="cfd">${de}</span></span>`;
  const clog = (nu, de) => `log<sub>2</sub><span class="cul-par">(</span>${cfrac(nu, de)}<span class="cul-par">)</span>`;
  const f1 = s => `<span class="cul-f1">${s}</span>`;
  const fbox = inner => `<div class="cul-fbox"><span class="cul-fbox-t">計算式</span>${inner}</div>`;
  const FB = {
    rg: fbox(f1(`1本の量 ＝ ${cfrac('終濃度 × 本培養体積', 'ストック濃度')}`)),
    jikin: fbox(f1('実OD ＝ 測定値 × 希釈倍率') + f1(`植菌量 ＝ ${cfrac('本培養体積 × 開始OD', '前培養の実OD')}`)),
    grow: fbox(f1(`倍加時間 ＝ ${cfrac('Δt', clog('OD₂', 'OD₁'))}`) + f1(`到達予測 ＝ 直近時刻 ＋ 倍加時間 × ${clog('目標OD', '直近OD')}`)),
    ind: fbox(f1(`採取量 ＝ ${cfrac('サンプリング定数', '誘導時の実OD')}`)),
    har: fbox(f1(`実OD ＝ 測定値 × 希釈倍率`) + f1(`採取量 ＝ ${cfrac('サンプリング定数', '実OD')}`) + f1(`ペレット用 ＝ ${cfrac('最小OD × ペレット基準体積', '各サンプルの実OD')}`) + f1('残存 ＝ 本培養体積 − 誘導前採取 − 誘導後採取')),
  };
  // --- 条件 ---
  const condRows = [
    ['本培養体積', `${mf(`${bp}.vol`, b.vol, '20', '4em')} mL`],
    ['開始 OD', mf(`${bp}.od_start`, b.od_start, '0.05', '4em')],
    ['目標 OD', mf(`${bp}.od_target`, b.od_target, '0.5', '4em')],
    ['サンプリング定数 (OD×vol)', mf(`${bp}.samp_const`, b.samp_const, '900', '5em')],
    ['ペレット基準体積', `${mf(`${bp}.pellet_base`, b.pellet_base, '15000', '6em')} µL`],
    ['増殖条件', `${mf(`${bp}.gr_temp`, b.gr_temp, '37', '3.5em')} ℃ ／ ${mf(`${bp}.gr_rpm`, b.gr_rpm, '200', '4em')} rpm`],
    ['誘導条件', `${mf(`${bp}.ind_temp`, b.ind_temp, '18', '3.5em')} ℃ ／ ${mf(`${bp}.ind_rpm`, b.ind_rpm, '160', '4em')} rpm ／ ${mf(`${bp}.ind_time`, b.ind_time, '15.5', '4em')} h`],
    ['誘導剤 IPTG', `ストック ${mf(`${bp}.iptg_stock`, b.iptg_stock, '1', '3.5em')} M → 終濃度 ${mf(`${bp}.iptg_final`, b.iptg_final, '1', '3.5em')} mM`],
  ];
  const abxRows = b.abx.map((a, k) => fill
    ? `<tr><td>${inp(`${bp}.abx.${k}.name`, a.name, '名称', '6em')}</td><td class="num">${cin(`${bp}.abx.${k}.stock`, a.stock, '', '4.5em')} mg/mL</td><td class="num">→ ${cin(`${bp}.abx.${k}.final`, a.final, '', '4.5em')} µg/mL</td><td><button type="button" class="small" data-fig="cul-abx-del" data-path="${bp}" data-k="${k}">×</button></td></tr>`
    : `<tr><td>${fx(a.name)}</td><td class="num">${cval(a.stock)} mg/mL</td><td class="num">→ ${cval(a.final)} µg/mL</td></tr>`).join('');
  const condBody = `<table class="grid cul-cond"><tbody>${condRows.map(([l, v]) => `<tr><td class="cul-cl">${l}</td><td>${v}</td></tr>`).join('')}
      <tr><td class="cul-cl">抗生物質</td><td><table class="cul-abx"><tbody>${abxRows}</tbody></table>${fill ? `<button type="button" class="small" data-fig="cul-abx-add" data-path="${bp}">＋ 抗生物質を追加</button>` : ''}</td></tr></tbody></table>`;
  // --- 仕込み（試薬調製・植菌量） ---
  const nf = b.samples.length;
  const rgRows = b.abx.map((a, k) => `<tr><td>${fx(a.name || '抗生物質')}</td><td class="num">${cval(a.final)} µg/mL</td><td class="num">${cval(a.stock)} mg/mL</td><td class="num">${co(`abx${k}.per`)}</td><td class="num">${co(`abx${k}.tot`)}</td></tr>`).join('')
    + `<tr><td>IPTG</td><td class="num">${cval(b.iptg_final)} mM</td><td class="num">${cval(b.iptg_stock)} M</td><td class="num">${co('iptg.per')}</td><td class="num">${co('iptg.tot')}</td></tr>`;
  const rgTable = `<table class="grid cul-t"><tr class="hr"><td>試薬</td><td>終濃度</td><td>ストック</td><td>1本<br>(µL)</td><td>全${nf}本<br>(µL)</td></tr>${rgRows}</table>`;
  const jikinRows = b.samples.map((s, i) => `<tr data-crow="${i}" class="${rc(i)}"><td>${fill ? inp(`${bp}.samples.${i}.name`, s.name, '名前', '7em') : fx(s.name || '＃' + (i + 1))}</td>
      <td class="num">${mf(`${bp}.samples.${i}.pre_meas`, s.pre_meas, '測定', '4em')}</td><td class="num">× ${mf(`${bp}.samples.${i}.pre_dil`, s.pre_dil, '', '4em')}</td>
      <td class="num" data-cout="s${i}.preReal">${cells[`s${i}.preReal`] || ''}</td><td class="num" data-cout="s${i}.jikin">${cells[`s${i}.jikin`] || ''}</td>${fill ? `<td><button type="button" class="small" data-fig="cul-samp-del" data-path="${bp}" data-k="${i}">×</button></td>` : ''}</tr>`).join('');
  const jikinTable = `<table class="grid cul-t"><tr class="hr"><td>サンプル</td><td>前培養<br>測定OD</td><td>希釈</td><td>実OD</td><td>植菌量<br>(µL)</td>${fill ? '<td></td>' : ''}</tr>${jikinRows}${fill ? `<tr class="cul-addrow"><td colspan="6"><button type="button" class="small" data-fig="cul-samp-add" data-path="${bp}">＋ サンプルを追加</button></td></tr>` : ''}</table>`;
  // --- 培養中（倍加時間・到達予測・グラフ） ---
  const cultArr = b.samples.map((s, i) => {
    const tpRows = s.tps.map((tp, k) => `<tr><td class="num">${mf(`${bp}.samples.${i}.tps.${k}.time`, tp.time, '9:30', '4.5em', false)}</td><td class="num">${mf(`${bp}.samples.${i}.tps.${k}.od`, tp.od, 'OD', '4em')}</td>${fill ? `<td><button type="button" class="small" data-fig="cul-tp-del" data-path="${bp}" data-si="${i}" data-k="${k}">×</button></td>` : ''}</tr>`).join('');
    return `<div class="cul-cult${rc(i)}" data-crow="${i}"><div class="cul-cult-h">${sn(s, i)}</div>
      <table class="grid cul-tp"><tr class="hr"><td>時刻</td><td>OD</td>${fill ? '<td></td>' : ''}</tr>${tpRows}${fill ? `<tr class="cul-addrow"><td colspan="3"><button type="button" class="small" data-fig="cul-tp-add" data-path="${bp}" data-si="${i}">＋ 時刻・OD</button></td></tr>` : ''}</table>
      <div class="cul-dbl">倍加時間　直近2点 <b data-cout="s${i}.dbl2">${cells[`s${i}.dbl2`]}</b> min ／ 最小二乗 <b data-cout="s${i}.dblReg">${cells[`s${i}.dblReg`]}</b> min<br>
        到達予測（OD ${esc(String(b.od_target))}）　直近2点 <b data-cout="s${i}.eta2">${cells[`s${i}.eta2`]}</b> ／ 最小二乗 <b data-cout="s${i}.etaReg">${cells[`s${i}.etaReg`]}</b></div></div>`;
  });
  const cultHtml = cultArr.join('');
  const graphBox = `<div class="cul-graph" data-cout="_graph">${cells._graph || ''}</div>`;
  // --- 誘導・回収 ---
  const indRows = b.samples.map((s, i) => `<tr data-crow="${i}" class="${rc(i)}"><td>${sn(s, i)}</td><td class="num">${mf(`${bp}.samples.${i}.ind_od`, s.ind_od, 'OD', '4em')} <span data-cout="s${i}.indw">${cells[`s${i}.indw`] || ''}</span></td><td class="num" data-cout="s${i}.before">${cells[`s${i}.before`] || ''}</td></tr>`).join('');
  const indTable = `<table class="grid cul-t"><tr class="hr"><td>サンプル</td><td>誘導時OD</td><td>採取量(µL)</td></tr>${indRows}</table>`;
  const harRows = b.samples.map((s, i) => `<tr data-crow="${i}" class="${rc(i)}"><td>${sn(s, i)}</td>
      <td class="num">${mf(`${bp}.samples.${i}.har_meas`, s.har_meas, '測定', '4em')}</td><td class="num">× ${mf(`${bp}.samples.${i}.har_dil`, s.har_dil, '', '4em')}</td>
      <td class="num" data-cout="s${i}.harReal">${cells[`s${i}.harReal`] || ''}</td><td class="num" data-cout="s${i}.after">${cells[`s${i}.after`] || ''}</td>
      <td class="num" data-cout="s${i}.pellet">${cells[`s${i}.pellet`] || ''}</td><td class="num" data-cout="s${i}.resid">${cells[`s${i}.resid`] || ''}</td></tr>`).join('');
  const harTable = `<table class="grid cul-t"><tr class="hr"><td>サンプル</td><td>回収<br>測定OD</td><td>希釈</td><td>実OD</td><td>採取量<br>(µL)</td><td>ペレット<br>用(µL)</td><td>残存<br>(µL)</td></tr>${harRows}</table>`;
  if (fill) {
    // 入力画面：折りたためる4ブロック（live再計算のため .cul でまとめる）。計算式は各箇所の横に枠で表示
    return `<div class="cul" data-culbp="${bp}">
      ${sec('cond', '条件', condBody)}
      ${sec('setup', '仕込み（植菌量・試薬）', `<div class="cul-sub">試薬調製（1本＝1フラスコ）</div>${rgTable}${FB.rg}<div class="cul-sub">植菌量</div>${jikinTable}${FB.jikin}`)}
      ${sec('grow', '培養中（倍加時間・到達予測）', FB.grow + cultHtml + graphBox)}
      ${sec('harv', '誘導・回収', `<div class="cul-sub">誘導前サンプリング</div>${indTable}${FB.ind}<div class="cul-sub">回収・ペレット</div>${harTable}${FB.har}`)}
    </div>`;
  }
  // 印刷・印刷イメージ：ページ送りできるよう、仕様の印刷順に「.keep」の小片を平らに並べる。計算式は該当箇所の横に枠で併記
  const K = h => `<div class="keep cul-k">${h}</div>`;
  return [
    K(`<div class="cul-sub">条件一覧</div>${condBody}`),
    K(`<div class="cul-sub">試薬調製（1本＝1フラスコ）</div>${rgTable}${FB.rg}`),
    K(`<div class="cul-sub">サンプル別 植菌量</div>${jikinTable}${FB.jikin}`),
    ...cultArr.map((h, i) => K(`${i === 0 ? '<div class="cul-sub">培養記録・倍加時間・到達予測</div>' + FB.grow : ''}${h}`)),
    K(`<div class="cul-sub">増殖曲線（片対数）</div>${graphBox}`),
    K(`<div class="cul-sub">誘導前サンプリング</div>${indTable}${FB.ind}`),
    K(`<div class="cul-sub">回収・ペレット</div>${harTable}${FB.har}`),
  ].join('');
}
function cultureEdHtml(b, bp) {
  return `<div class="muted" style="margin-bottom:6px">条件の既定値と、サンプルの行を用意します（実測値は「記録を書く」で入力し、植菌量などが自動計算されます）。各ブロックは見出しをクリックで折りたためます。</div>${renderCulture(b, bp, { mode: 'fill', chem: true })}`;
}
function refreshCulture(root, doc, t) {
  const w = t.closest && t.closest('[data-culbp]');
  if (!w) return;
  const b = getPath(doc, w.dataset.culbp);
  if (!b) return;
  const cells = cultureCells(b);
  w.querySelectorAll('[data-cout]').forEach(el => { const k = el.dataset.cout; if (k in cells) el.innerHTML = cells[k]; });
  w.querySelectorAll('[data-crow]').forEach(el => el.classList.toggle('cul-min', +el.dataset.crow === cells._minIdx));
}

// ============================================================
// ブロック編集画面（プロトコル編集・記録の「全体を編集」で共用）
// ============================================================
const BLOCK_TYPES = {
  heading: '見出し', steps: '操作手順（↓自動）', text: '文章', materials: '試薬と量（自動計算）', mastermix: 'Master mix', table: '表', pcr: 'PCR条件', image: '画像', tubes: 'チューブ配置図', gel: '泳動画像（レーン名）', dilution: '鋳型DNA・段階希釈', gibson: 'Gibson', culture: '本培養（OD計算）', pagebreak: '改ページ',
};
// ブロックの種類のまとまり（追加メニューの並び）と、色分け
const BLOCK_GROUPS = [
  ['文字', ['heading', 'text', 'steps']],
  ['試薬・条件', ['materials', 'mastermix', 'pcr', 'dilution', 'gibson', 'culture']],
  ['図・表', ['table', 'image', 'tubes', 'gel']],
  ['その他', ['pagebreak']],
];
const BLOCK_CAT = {};
BLOCK_GROUPS.forEach(([, ks], gi) => ks.forEach(k => { BLOCK_CAT[k] = gi; }));
const BLOCK_DESC = {
  heading: '【準備】のような見出し', text: '説明・試薬と量などを自由に書く', steps: '1行ごとに下向きの矢印でつなぐ手順',
  materials: '試薬と量。作る量を変えると自動で計算', mastermix: '反応数と1反応の量から、まとめて作る量を計算（ピペッティング表）', pcr: 'PCR の温度・時間・サイクル', dilution: '鋳型DNA・段階希釈の表', gibson: 'Gibson Assembly の量の計算', culture: '大腸菌の本培養〜IPTG誘導〜回収。OD から植菌量・採取量・ペレット量を自動計算',
  table: '自由な表', image: '画像を貼る', tubes: 'チューブの並びの図', gel: '電気泳動の画像とレーン名', pagebreak: 'ここで次のページへ',
};
function addMenuHtml(at, first) {
  return `<div class="addwrap${first ? ' first' : ''}"><button type="button" class="addbtn" data-addtoggle="1" aria-expanded="false">＋ ここにブロックを追加</button>
    <div class="addmenu">${BLOCK_GROUPS.map(([g, ks], gi) => `<div class="addgrp cat${gi}"><span class="addgrp-h">${g}</span>${ks.map(k => `<button type="button" class="small" data-act="add" data-type="${k}" data-at="${at}" title="${BLOCK_DESC[k]}">${BLOCK_TYPES[k]}</button>`).join('')}</div>`).join('')}</div></div>`;
}
document.addEventListener('click', e => {
  const t = e.target.closest && e.target.closest('[data-addtoggle]');
  document.querySelectorAll('.addwrap.open').forEach(w => { if (!t || w !== t.parentElement) { w.classList.remove('open'); w.querySelector('.addbtn').setAttribute('aria-expanded', 'false'); } });
  if (!t) return;
  const w = t.parentElement, open = !w.classList.contains('open');
  w.classList.toggle('open', open);
  t.setAttribute('aria-expanded', String(open));
});
function newBlock(type) {
  switch (type) {
    case 'heading': return { type, style: '【】', text: '', extra: '' };
    case 'steps': return { type, text: '' };
    case 'text': return { type, text: '' };
    case 'materials': return { type, label: '〇', mode: 'sample', nunit: 'サンプル', n: '', total: '', total_unit: 'uL', rows: [{ name: '', kind: 'calc', per1: '', unit: 'uL', note: '' }] };
    case 'table': return { type, header_row: true, header_col: true, rows: [['', '', ''], ['', '', ''], ['', '', '']] };
    case 'pcr': return { type, label: 'PCR', steps: [{ t: '98℃', d: '30sec' }, { t: '98℃', d: '10sec' }, { t: '[[アニール温度]]℃', d: '5sec' }, { t: '72℃', d: '[[伸長時間]]' }, { t: '4℃', d: '∞' }], cyc_from: 1, cyc_to: 3, cyc_text: '×[[サイクル数=30]]サイクル' };
    case 'image': return { type, src: '', width: 100 };
    case 'pagebreak': return { type };
    case 'gibson': return { type, label: 'Gibson assembly', note: '', mult: '1', water: 'stMilliQ', pmin: '0.2', mm_show: true, mm: DEFAULT_GIB_MM(), t5: { show: true }, sets: [gibNewSet()] };
    case 'mastermix': return mmNewBlock();
    case 'culture': return cultNorm({ type: 'culture' });
    case 'dilution': return { type, label: '鋳型DNA', name: '', conc: '', conc_unit: 'ng/uL', per_rxn: '1', factor: '10', make: '100', diluent: '1/10TE', marks: 'circle', show_stock: true, rows: Array.from({ length: 5 }, () => ({ f: '', note: '' })) };
    case 'tubes': return { type, label: '8連チューブ', count: 8, strip: true, legend: true, tubes: Array.from({ length: 8 }, (_, k) => ({ mark: String(k + 1), name: '', kind: 's', vol: '' })) };
    case 'gel': return { type, label: '電気泳動', note: '', gel_show: true, gel_size: 'small', gel_big: 2, gel: clone(DEFAULT_GEL_RECIPE), mix_label: '泳動サンプル（1レーンあたり）', mix_show: true, mix: clone(DEFAULT_GEL_MIX), src: '', nw: 0, nh: 0, width: 80, crop: { t: 0, b: 0, l: 0, r: 0 }, rot: 0, zoom: 100, flipx: false, flipy: false, bright: 100, contrast: 100, count: 8, unit: '(bp)', markers: [], lanes: Array.from({ length: 8 }, (_, k) => ({ mark: k === 0 ? 'M' : String(k), name: '', x: (k + 0.5) / 8 })) };
  }
}
let lastField = null;
document.addEventListener('focusin', e => { if (e.target.matches('.blk textarea, .blk input[type=text], .meta input[type=text], .meta textarea')) lastField = e.target; });
// 可変欄は、文字を選ばずに押すと空の欄 [[]] を入れて、カーソルをその中に置く（そのまま続けて打てばラベルになる）
//   vdef（既定値つき可変欄）は、選んだ文字を既定値にする：37 → [[=37]]（選ばずに押すと [[=]] で、= の後ろに打つ）
const MARKS = { var: ['[[', ']]', ''], vdef: ['[[=', ']]', ''], b: ['**', '**', '文字'], hl: ['==', '==', '文字'], red: ['!!', '!!', '文字'], u: ['__', '__', '文字'], box: ['||', '||', '文字'], sup: ['^{', '}', '上'], sub: ['_{', '}', '下'] };
// Word と同じように「もう一度押すと解除」になる
function wrapSel(before, after, placeholder, el = lastField) {
  if (!el) { alert('先に、書式を付けたい欄をクリックしてください。'); return; }
  const v = el.value;
  let s = el.selectionStart ?? v.length, e = el.selectionEnd ?? v.length;
  const sel = v.slice(s, e);
  if (sel.length >= before.length + after.length && sel.startsWith(before) && sel.endsWith(after)) {
    const inner = sel.slice(before.length, sel.length - after.length);
    el.value = v.slice(0, s) + inner + v.slice(e);
    el.selectionStart = s; el.selectionEnd = s + inner.length;
  } else if (v.slice(s - before.length, s) === before && v.slice(e, e + after.length) === after && s - before.length >= 0) {
    el.value = v.slice(0, s - before.length) + sel + v.slice(e + after.length);
    el.selectionStart = s - before.length; el.selectionEnd = e - before.length;
  } else {
    const t = sel || placeholder;
    el.value = v.slice(0, s) + before + t + after + v.slice(e);
    el.selectionStart = s + before.length; el.selectionEnd = s + before.length + t.length;
  }
  el.focus();
  el.dispatchEvent(new Event('input', { bubbles: true }));
}
// キーボードショートカット（編集欄の中で有効）
//   Ctrl+B 太字 / Ctrl+U 下線 / Ctrl+Alt+H 強調(黄) / Ctrl+Alt+R 注意(赤) / Ctrl+Alt+V 可変欄 / Ctrl+Alt+D 既定値つき可変欄
//   Ctrl+Alt+K 枠囲み / Ctrl+Shift+= 上付き / Ctrl+Shift++ 下付き（日本語キーボード）
const SHORTCUTS = { 'ctrl+KeyB': 'b', 'ctrl+KeyU': 'u', 'ctrl+alt+KeyH': 'hl', 'ctrl+alt+KeyR': 'red', 'ctrl+alt+KeyV': 'var', 'ctrl+alt+KeyD': 'vdef', 'ctrl+alt+KeyK': 'box' };
// 日本語入力のまま全角で「［［」と打っても可変欄にする
//   「［［」→ [[]]（カーソルは中）、「［［温度］］」のように閉じまで打ったものは [[温度]] に直す
//   全角も半角も1文字なので、置き換えてもカーソルの位置はずれない
const VAR_FW_FIELDS = '.blk textarea, .blk input[type=text], .meta input[type=text], .meta textarea, textarea[data-f="body"]';
function fwVarConvert(el) {
  if (!el.matches || !el.matches(VAR_FW_FIELDS)) return false;
  const v = el.value;
  if (!v.includes('［［')) return false;
  const pos = el.selectionStart ?? v.length;
  let nv = v.replace(/［［([^［］[\]\n]*)］］/g, '[[$1]]');
  let np = pos;
  if (nv.slice(pos - 2, pos) === '［［') {
    nv = nv.slice(0, pos - 2) + '[[' + (nv.slice(pos, pos + 2) === ']]' ? '' : ']]') + nv.slice(pos);
  }
  if (nv === v) return false;
  el.value = nv;
  el.selectionStart = el.selectionEnd = np;
  return true;
}
// 入力の途中（日本語入力で変換中）は触らず、確定したときに直す
document.addEventListener('input', e => { if (!e.isComposing) fwVarConvert(e.target); }, true);
document.addEventListener('compositionend', e => { if (fwVarConvert(e.target)) e.target.dispatchEvent(new Event('input', { bubbles: true })); });
const SHIFT_SHORTCUTS = { '=': 'sup', '+': 'sub' };
document.addEventListener('keydown', e => {
  if (e.isComposing || !(e.ctrlKey || e.metaKey)) return;
  const el = e.target;
  if (!el.matches || !el.matches('.blk textarea, .blk input[type=text], .meta input[type=text], .meta textarea')) return;
  const k = e.shiftKey ? (!e.altKey && SHIFT_SHORTCUTS[e.key]) : SHORTCUTS[(e.altKey ? 'ctrl+alt+' : 'ctrl+') + e.code];
  if (!k) return;
  e.preventDefault();
  lastField = el;
  wrapSel(...MARKS[k], el);
});
function markupBar() {
  let more = false;
  try { more = localStorage.getItem('jn_mkmore') === '1'; } catch (e) { /* 覚えられなくても使える */ }
  const help = '文字を選んでから押すと、その文字に書式が付きます。可変欄は、文字を選ばずに押すとカーソルの所に空の欄が入ります（全角で「［［」と打っても可変欄）。字下げ・縦をそろえるは、行を選んで（複数行OK）押します。';
  return `<div class="mk mk-main">
    <span class="mk-g"><button type="button" data-mk="var" title="毎回変わる欄。文字を選ばずに押すと、カーソルの所に空の可変欄 [[]] を入れる。選んで押すとその文字がラベル（入力欄の薄い説明）になる。全角で「［［」と打っても可変欄になる（Ctrl+Alt+V）">可変欄</button>
    <button type="button" data-mk="vdef" title="選んだ文字を、可変欄の既定値（最初から入っている値）にする。例：37 を選んで押す → [[=37]]。記録を書くときに書き換えられる（Ctrl+Alt+D）">可変欄（既定値つき）</button></span>
    <span class="mk-g"><button type="button" data-mk="b" title="太字（Ctrl+B）"><b>太字</b></button>
    <button type="button" data-mk="hl" class="mk-hl" title="強調・黄色のマーカー（Ctrl+Alt+H）">強調</button>
    <button type="button" data-mk="red" class="mk-red" title="注意・赤い文字（Ctrl+Alt+R）">注意</button></span>
    <span class="mk-g"><button type="button" data-lo="in" title="選んだ行を1文字分字下げ（行の先頭で Tab）">字下げ →</button>
    <button type="button" data-lo="out" title="字下げを1文字分戻す（Shift+Tab）">← 戻す</button>
    <button type="button" data-lo="tab" title="選んだ行の「：」の位置を縦にそろえる（もう一度押すと元に戻す）。行の途中で Tab キーを押しても、そこが縦にそろう位置になる（Word のタブと同じ）">「：」を縦にそろえる</button></span>
    <span class="spacer"></span>
    <button type="button" class="mk-more" data-mkmore="1" aria-expanded="${more}">その他の書式 ${more ? '▴' : '▾'}</button>
    <span class="mk-help" title="${help}">？</span></div>
    <div class="mk mk-extra"${more ? '' : ' hidden'}>
    <span class="mk-g"><button type="button" data-mk="u" title="下線（Ctrl+U）"><u>下線</u></button>
    <button type="button" data-mk="box" title="枠囲み（Ctrl+Alt+K）">枠囲み</button>
    <button type="button" data-mk="sup" title="上付き（Ctrl+Shift+=）">上付き x<sup>2</sup></button>
    <button type="button" data-mk="sub" title="下付き（Ctrl+Shift++）">下付き x<sub>2</sub></button></span>
    <span class="mk-g lo-w">字下げの幅 <input type="number" class="lo-n" min="0" max="20" step="0.5" value="2" style="width:56px"> 文字に <button type="button" data-lo="set">そろえる</button></span>
    <span class="mk-g"><button type="button" data-lo="br" title="選んだ補足の行を、まとめて角の丸いかっこでくくる（「((」と「))」の行で囲む）">まとめてかっこ （ ）</button>
    <button type="button" data-lo="brace" title="選んだ行の右側に中かっこ「}」を付け、その右にコメントを書く（「>>」と「<< コメント」の行で囲む。「<<」の後ろに書いた文字がコメントになる）">中かっこ ｝＋コメント</button>
    <button type="button" data-lo="box" title="選んだ補足の行を、まとめて角の丸い枠で囲む（「{{」と「}}」の行で囲む）">まとめて枠 ▢</button></span>
    <span class="mk-g"><button type="button" data-acw="1" title="英数字を打ったときに出る候補（例：v → vortex）">予測変換の単語</button></span></div>`;
}
// ---------- 予測変換（「v」→ vortex / vortex & flushing など。全角で打ってもよい） ----------
//   単語は全員で共有（「予測変換の単語」ボタンで追加・削除）
const AC_DEFAULT = ['vortex', 'vortex & flushing', 'spin down', 'pipetting & flushing', 'stMilliQ'];
let acWords = null;
async function loadAcWords() {
  if (acWords) return acWords;
  try { const r = await quietGet('settings/autocomplete'); acWords = Array.isArray(r.value) ? r.value : AC_DEFAULT.slice(); }
  catch (e) { acWords = AC_DEFAULT.slice(); }
  return acWords;
}
const acNorm = t => String(t || '').normalize('NFKC').toLowerCase();
const acPop = document.createElement('div');
acPop.className = 'ac-pop no-print';
let ac = null;   // { el, start, end, list, sel }
function acClose() { ac = null; acPop.remove(); }
function caretXY(el, pos) {
  const cs = getComputedStyle(el), d = document.createElement('div');
  for (const k of ['boxSizing', 'width', 'fontFamily', 'fontSize', 'fontWeight', 'lineHeight', 'letterSpacing', 'paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft', 'borderTopWidth', 'borderRightWidth', 'borderBottomWidth', 'borderLeftWidth', 'textIndent', 'tabSize', 'wordBreak', 'overflowWrap']) d.style[k] = cs[k];
  d.style.cssText += ';position:absolute;visibility:hidden;top:0;left:-9999px;border-style:solid;white-space:' + (el.tagName === 'TEXTAREA' ? 'pre-wrap' : 'pre');
  d.textContent = el.value.slice(0, pos);
  const sp = document.createElement('span'); sp.textContent = '​'; d.appendChild(sp);
  document.body.appendChild(d);
  const r = el.getBoundingClientRect(), dr = d.getBoundingClientRect(), sr = sp.getBoundingClientRect();
  d.remove();
  return { x: r.left + (sr.left - dr.left) - el.scrollLeft, y: r.top + (sr.bottom - dr.top) - el.scrollTop };
}
async function acUpdate(el, typed) {
  const words = await loadAcWords();
  const v = el.value, pos = el.selectionStart;
  if (pos !== el.selectionEnd) return acClose();
  let start, tok;
  if (typed != null) { tok = typed; start = pos; }   // 日本語入力の途中（まだ確定していない文字）
  else {
    const m = v.slice(0, pos).match(/[A-Za-z0-9&＆\-ａ-ｚＡ-Ｚ０-９]+$/);
    if (!m) return acClose();
    tok = m[0]; start = pos - tok.length;
  }
  const t = acNorm(tok);
  const list = t ? words.filter(w => acNorm(w).startsWith(t) && acNorm(w) !== t).slice(0, 8) : [];
  if (!list.length) return acClose();
  ac = { el, start, end: pos, list, sel: 0, composing: typed != null };
  const zf = parseFloat(getComputedStyle(document.documentElement).zoom) || 1;
  const xy = caretXY(el, pos);
  acPop.innerHTML = list.map((w, k) => `<div class="ac-item${k === 0 ? ' on' : ''}" data-k="${k}">${esc(w)}</div>`).join('') + '<div class="ac-hint">↑↓で選ぶ・Enter/Tabで決定・Escで閉じる</div>';
  acPop.style.left = xy.x / zf + 'px'; acPop.style.top = (xy.y + 2) / zf + 'px';
  if (!acPop.parentNode) document.body.appendChild(acPop);
}
function acAccept(k) {
  if (!ac) return;
  const { el, list } = ac;
  const w = list[k];
  if (ac.composing) el.blur();   // 日本語入力の途中なら、いったん確定させてから置き換える
  const v = el.value;
  // 置き換える範囲：カーソルの前の英数字（全角を含む）
  const pos = ac.composing ? (el.selectionStart || v.length) : ac.end;
  const m = v.slice(0, pos).match(/[A-Za-z0-9&＆\-ａ-ｚＡ-Ｚ０-９]+$/);
  const st = m ? pos - m[0].length : pos;
  el.value = v.slice(0, st) + w + v.slice(pos);
  el.focus();
  el.selectionStart = el.selectionEnd = st + w.length;
  acClose();
  acMute = true;   // 決めた直後は候補を出し直さない
  el.dispatchEvent(new Event('input', { bubbles: true }));
  acMute = false;
}
let acMute = false;
const AC_FIELDS = '.blk textarea, .blk input[type=text], .meta input[type=text], .meta textarea';
document.addEventListener('input', e => { if (acMute) return; if (e.target.matches && e.target.matches(AC_FIELDS) && !e.isComposing) acUpdate(e.target); else if (ac && e.target === ac.el && !e.isComposing) acClose(); });
document.addEventListener('compositionupdate', e => { if (e.target.matches && e.target.matches(AC_FIELDS)) { if (/^[a-zA-Zａ-ｚＡ-Ｚ]+$/.test(e.data || '')) acUpdate(e.target, e.data); else acClose(); } });
document.addEventListener('compositionend', e => { if (e.target.matches && e.target.matches(AC_FIELDS)) setTimeout(() => acUpdate(e.target), 0); });
document.addEventListener('keydown', e => {
  if (!ac || e.target !== ac.el || e.isComposing) return;
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { ac.sel = (ac.sel + (e.key === 'ArrowDown' ? 1 : ac.list.length - 1)) % ac.list.length; acPop.querySelectorAll('.ac-item').forEach((x, k) => x.classList.toggle('on', k === ac.sel)); }
  else if (e.key === 'Enter' || e.key === 'Tab') acAccept(ac.sel);
  else if (e.key === 'Escape') acClose();
  else return;
  e.preventDefault(); e.stopImmediatePropagation();
}, true);
acPop.addEventListener('mousedown', e => { const it = e.target.closest('.ac-item'); if (it) { e.preventDefault(); acAccept(+it.dataset.k); } });
document.addEventListener('focusout', e => { if (ac && e.target === ac.el) setTimeout(() => { if (ac && document.activeElement !== ac.el) acClose(); }, 150); });
async function openAcWords() {
  const words = (await loadAcWords()).slice();
  const bg = document.createElement('div');
  bg.className = 'modal-bg';
  bg.innerHTML = `<div class="modal"><h3 style="margin-top:0">予測変換の単語</h3>
    <p class="muted">英数字を打つと、その文字で始まる単語が候補に出ます（全角で打ってもOK）。1行に1つ。全員で共有されます。</p>
    <textarea id="acw" rows="12" style="font-family:var(--ui)">${esc(words.join('\n'))}</textarea>
    <div class="row" style="margin-top:10px"><button data-reset>初期値に戻す</button><span class="spacer"></span><button data-x>閉じる</button><button class="primary" data-ok>保存</button></div></div>`;
  document.body.appendChild(bg);
  bg.querySelector('[data-x]').onclick = () => bg.remove();
  bg.querySelector('[data-reset]').onclick = () => { bg.querySelector('#acw').value = AC_DEFAULT.join('\n'); };
  bg.querySelector('[data-ok]').onclick = async () => {
    const list = [...new Set(bg.querySelector('#acw').value.split('\n').map(x => x.trim()).filter(Boolean))];
    await api.send('POST', 'settings/autocomplete', { value: list });
    acWords = list; bg.remove(); toast('予測変換の単語を保存しました');
  };
}
// 選んだ行（カーソルのある行を含む）をまとめて書き換える
function lineOp(kind, el = lastField, n) {
  if (!el || el.tagName !== 'TEXTAREA') { alert('先に、操作手順や文章の欄で行を選んでください。'); return; }
  const v = el.value;
  const s0 = el.selectionStart, e0 = el.selectionEnd;
  const a = v.lastIndexOf('\n', s0 - 1) + 1;
  let z = v.indexOf('\n', e0 > s0 && v[e0 - 1] === '\n' ? e0 - 1 : e0);
  if (z < 0) z = v.length;
  let lines = v.slice(a, z).split('\n');
  const lead = l => l.match(/^[ 　\t]*/)[0];
  if (kind === 'in') lines = lines.map(l => l.trim() ? '　' + l : l);
  else if (kind === 'out') lines = lines.map(l => l.replace(/^(　|\t| {1,2})/, ''));
  else if (kind === 'set') {
    const w = Math.max(0, Math.min(20, num(n) || 0));
    const pre = '　'.repeat(Math.floor(w)) + (w % 1 ? ' ' : '');
    lines = lines.map(l => l.trim() ? pre + l.slice(lead(l).length) : l);
  } else if (kind === 'tab') {
    // すでに全部そろえてあれば元に戻す。そうでなければ、最初の「：」（または「:」）の前にタブを入れる
    const midTab = l => /\S\t/.test(l);
    const filled = lines.filter(l => l.trim() && !isMarker(l.trim()));
    if (filled.length && filled.every(midTab)) lines = lines.map(l => l.replace(/(\S)\t+/g, '$1'));
    else {
      const hit = lines.map(l => {
        if (!l.trim() || midTab(l) || isMarker(l.trim())) return l;
        const L = lead(l).length, k = l.slice(L).search(/[：:]/);
        return k > 0 ? l.slice(0, L + k) + '\t' + l.slice(L + k) : l;
      });
      if (hit.join('\n') === lines.join('\n')) { alert('「：」のある行を選んでから押してください。\n（「：」のない行は、そろえたい位置で Tab キーを押すと、そこがそろう位置になります）'); return; }
      lines = hit;
    }
  } else if (kind === 'br') lines = ['((', ...lines, '))'];
  else if (kind === 'box') lines = ['{{', ...lines, '}}'];
  else if (kind === 'brace') lines = ['>>', ...lines, '<< '];
  const txt = lines.join('\n');
  el.value = v.slice(0, a) + txt + v.slice(z);
  if (kind === 'br' || kind === 'box' || kind === 'brace') { el.selectionStart = el.selectionEnd = a + txt.length; }   // 「))」の後ろにカーソル（かっこの右の文字を続けて書ける）
  else { el.selectionStart = a; el.selectionEnd = a + txt.length; }
  el.focus();
  el.dispatchEvent(new Event('input', { bubbles: true }));
}
// 操作手順・文章の欄では Tab で字下げ、Shift+Tab で戻す（選んだ行をまとめて）
document.addEventListener('keydown', e => {
  if (e.key !== 'Tab' || e.ctrlKey || e.altKey || e.isComposing) return;
  const el = e.target;
  if (!el.matches || !el.matches('.blk textarea')) return;
  e.preventDefault();
  const v = el.value, p = el.selectionStart, ls = v.lastIndexOf('\n', p - 1) + 1;
  if (!e.shiftKey && p === el.selectionEnd && v.slice(ls, p).trim() !== '') {
    el.setRangeText('\t', p, p, 'end');
    el.dispatchEvent(new Event('input', { bubbles: true }));
    return;
  }
  lineOp(e.shiftKey ? 'out' : 'in', el);
});
function bindMarkupBar(root) {
  root.querySelectorAll('[data-mkmore]').forEach(btn => btn.onclick = () => {
    const ex = btn.closest('.mk-main') && btn.closest('.mk-main').nextElementSibling;
    if (!ex || !ex.classList.contains('mk-extra')) return;
    ex.hidden = !ex.hidden;
    btn.setAttribute('aria-expanded', String(!ex.hidden));
    btn.textContent = 'その他の書式 ' + (ex.hidden ? '▾' : '▴');
    try { localStorage.setItem('jn_mkmore', ex.hidden ? '0' : '1'); } catch (e) { /* 覚えられなくても使える */ }
  });
  root.querySelectorAll('[data-acw]').forEach(btn => btn.onclick = () => openAcWords());
  root.querySelectorAll('[data-lo]').forEach(btn => btn.onmousedown = e => {
    e.preventDefault();
    const nIn = btn.closest('.mk') && btn.closest('.mk').querySelector('.lo-n');
    lineOp(btn.dataset.lo, lastField, nIn ? nIn.value : 0);
  });
  root.querySelectorAll('[data-mk]').forEach(btn => btn.onmousedown = e => {
    e.preventDefault();
    wrapSel(...MARKS[btn.dataset.mk]);
  });
}
// 試薬の行の「種類」の選択欄
function matKindSel(rp, r) {
  return `<select data-bind="${rp}.kind">${[['calc', '計算'], ['rest', '残り(合計−他)'], ['text', '固定・空欄'], ['vol', '作製量と同じ（メスアップ等）'], ['ratio', '作製量 × 割合'], ['formula', '式（自分で決める）']].map(([v, l]) => `<option value="${v}" ${(r.kind || 'calc') === v ? 'selected' : ''}>${l}</option>`).join('')}</select>`;
}
function ta(bind, val, rows) {
  const n = Math.max(rows || 3, String(val || '').split('\n').length + 1);
  return `<textarea data-bind="${bind}" rows="${Math.min(n, 30)}">${esc(val || '')}</textarea>`;
}
const inp = (bind, val, ph = '', w = '') => `<input type="text" data-bind="${bind}" value="${esc(val ?? '')}" placeholder="${esc(ph)}" ${w ? `style="width:${w}"` : ''}>`;
function blockEditorHtml(b, i, n) {
  const bp = `blocks.${i}`;
  let body = '';
  switch (b.type) {
    case 'heading':
      body = `<div class="row"><select data-bind="${bp}.style">${['【】', '〈〉', '[]', '〇', '★', '●', 'なし'].map(s => `<option ${b.style === s ? 'selected' : ''}>${s}</option>`).join('')}</select>
        ${inp(bp + '.text', b.text, '見出しの文字', '220px')} 続けて：${inp(bp + '.extra', b.extra, '（任意）見出しの後ろに続く普通の文字', '300px')}
        字下げ ${inp(bp + '.indent', b.indent, '0', '40px')}</div>`;
      break;
    case 'steps':
      body = `<div class="muted">1行に1ステップ。ステップの間には下向きの矢印が自動で入ります。行頭にスペース（半角・全角どちらでも）がある行と「※」で始まる行は補足になり、矢印は補足（間の空行も含む）を飛び越えて次の行頭から始まる行まで続きます。空行のすぐ後に行頭から始まる行を書くと、そこには矢印が入りません。数行をかっこでくくるときは、行を選んで上の「かっこでくくる」（「((」と「))」の行で囲む。「)) ×3回」のように後ろに書いた文字はかっこの右に出る）。</div>${ta(bp + '.text', b.text, 6)}
        <div class="row"><button type="button" class="small" data-act="taigen" data-i="${i}">体言止めの提案</button> 字下げ ${inp(bp + '.indent', b.indent, '0', '40px')}
        <label title="前のブロックからこの操作手順の最初まで矢印でつなぐ。間に「文章」があれば、補足として矢印がその左を通る">前のブロックから矢印 <select data-bind="${bp}.link_prev">${[['auto', '自動（前が操作手順のとき）'], ['on', 'つなぐ（前がどのブロックでも）'], ['off', 'つながない']].map(([v, l]) => `<option value="${v}" ${(b.link_prev === 'on' ? 'on' : (b.link_prev === false || b.link_prev === 'off') ? 'off' : 'auto') === v ? 'selected' : ''}>${l}</option>`).join('')}</select></label></div>`;
      break;
    case 'text':
      body = `${ta(bp + '.text', b.text, 4)}<div class="row"><button type="button" class="small" data-act="taigen" data-i="${i}">体言止めの提案</button> 字下げ ${inp(bp + '.indent', b.indent, '0', '40px')}</div>`;
      break;
    case 'materials': {
      body = `<div class="row">見出し ${inp(bp + '.label', b.label, '〇PCR pre-mix まとめ作り', '260px')}
        計算 <select data-bind="${bp}.mode"><option value="sample" ${b.mode !== 'volume' ? 'selected' : ''}>1量 × サンプル数</option><option value="volume" ${b.mode === 'volume' ? 'selected' : ''}>基準量あたりの量 → 作りたい量に換算（例：1Lあたり → 440mL分）</option></select>
        ${b.mode === 'volume'
          ? `量の基準 ${inp(bp + '.base', b.base ?? 1, '1', '50px').replace('<input', '<input data-rerender="1"')}<select data-bind="${bp}.base_unit">${Object.keys(VOL_UNITS).map(u => `<option ${(VOL_UNITS[b.base_unit] ? b.base_unit : 'L') === u ? 'selected' : ''}>${u}</option>`).join('')}</select>あたり
             作製量の単位 <select data-bind="${bp}.make_unit">${Object.keys(VOL_UNITS).map(u => `<option ${(VOL_UNITS[b.make_unit] ? b.make_unit : 'mL') === u ? 'selected' : ''}>${u}</option>`).join('')}</select>
             既定の作製量 ${inp(bp + '.n', b.n, '空欄＝毎回入力', '90px')}`
          : `数え方 ${inp(bp + '.nunit', b.nunit, 'サンプル', '70px')}
             既定の数 ${inp(bp + '.n', b.n, '空欄＝毎回入力', '90px')}`}
        合計(${b.mode === 'volume' ? 'あたり' : '1量'}) ${inp(bp + '.total', b.total, '例 10', '60px')} ${inp(bp + '.total_unit', b.total_unit, 'uL', '40px')}
        字下げ ${inp(bp + '.indent', b.indent, '0', '40px')}</div>
        <table class="ed"><tr><th>試薬名</th><th>種類</th><th>${b.mode === 'volume' ? esc(matVolInfo(b).per.slice(1)) + 'あたり' : '1量'}</th><th>単位</th><th>固定の量・( )内の文字</th><th>備考（右側）</th><th>字下げ</th><th></th></tr>
        ${(() => { const am = b.rows.some(r => r.kind === 'formula') ? matAmounts(b) : null; return b.rows.map((r, j) => {
          const rp = `${bp}.rows.${j}`;
          if (r.kind === 'formula') {
            const o = am[j];
            const msg = o.error ? `<div class="mat-err">⚠ ${esc(o.error)}</div>`
              : `<div class="muted">${isNaN(o.v) ? '＝（作製量や毎回入力する欄が空なので、記録を書くときに計算されます）' : `＝ ${fmtNum(o.v)} ${esc(r.unit || '')}（いまの作製量・既定値で計算）`}</div>`;
            return `<tr><td>${inp(rp + '.name', r.name)}</td>
          <td>${matKindSel(rp, r)}</td>
          <td class="muted nowrap">↓ 下の式</td><td>${inp(rp + '.unit', r.unit, '', '44px')}</td>
          <td>${inp(rp + '.ref', r.ref, '（空欄＝自動）')}<label class="muted nowrap"><input type="checkbox" data-bind="${rp}.showf" data-rerender="1" ${r.showf ? 'checked' : ''}> 式を印刷</label></td>
          <td>${inp(rp + '.note', r.note)}</td><td>${inp(rp + '.indent', r.indent, '', '32px')}</td>
          <td style="white-space:nowrap"><button type="button" class="small" data-act="rowup" data-path="${bp}.rows" data-j="${j}">↑</button><button type="button" class="small" data-act="rowdel" data-path="${bp}.rows" data-j="${j}">×</button></td></tr>
          <tr class="fx-row"><td colspan="8"><div class="fx-wrap"><span class="fx" title="式（Excel のように = で始める）">fx</span>${inp(rp + '.formula', r.formula, '例 =N*0.5*1.1　（N＝作製量、{試薬名}＝その行の量、[[原液濃度]]＝毎回入力する欄）', '100%').replace('<input', '<input data-rerender="1" spellcheck="false"')}</div>${msg}</td></tr>`;
          }
          return `<tr><td>${inp(rp + '.name', r.name)}</td>
          <td>${matKindSel(rp, r)}</td>
          <td>${r.kind === 'vol' ? '<span class="muted">作製量</span>' : inp(rp + '.per1', r.per1, r.kind === 'ratio' ? '割合 例 0.5' : '', '60px')}</td><td>${inp(rp + '.unit', r.unit, '', '44px')}</td>
          <td>${(r.kind === 'text') ? inp(rp + '.value', r.value, '[[ ]] で空欄') : ''}${(r.kind === 'text' || r.kind === 'vol' || r.kind === 'ratio') ? inp(rp + '.ref', r.ref, r.kind === 'text' ? '（例）目安：…' : '（例）までメスアップ') : ''}</td>
          <td>${inp(rp + '.note', r.note)}</td><td>${inp(rp + '.indent', r.indent, '', '32px')}</td>
          <td style="white-space:nowrap"><button type="button" class="small" data-act="rowup" data-path="${bp}.rows" data-j="${j}">↑</button><button type="button" class="small" data-act="rowdel" data-path="${bp}.rows" data-j="${j}">×</button></td></tr>`;
        }).join(''); })()}</table>
        <button type="button" class="small" data-act="rowadd" data-path="${bp}.rows">＋ 試薬を追加</button>
        ${b.rows.some(r => r.kind === 'formula') ? '<div class="muted fx-help">式の書き方：<b>N</b>＝作製量（サンプル数）、<b>{試薬名}</b>＝その行の量、<b>[[原液濃度]]</b>＝記録を書くときに毎回入力する欄。+ − * / ^ ( ) と % が使え、関数は ROUND・ROUNDUP・ROUNDDOWN・MAX・MIN・ABS・SQRT。くわしくは「書き方のヘルプ」の「試薬の式」。</div>' : ''}`;
      break;
    }
    case 'table':
      body = `<div class="row"><label><input type="checkbox" data-bind="${bp}.header_row" ${b.header_row ? 'checked' : ''}> 1行目を見出し(太字)</label>
        <label><input type="checkbox" data-bind="${bp}.header_col" ${b.header_col ? 'checked' : ''}> 1列目を見出し(太字)</label>
        <label><input type="checkbox" data-bind="${bp}.full" ${b.full ? 'checked' : ''}> 横幅いっぱい</label>
        <button type="button" class="small" data-act="tr+" data-i="${i}">＋行</button><button type="button" class="small" data-act="tr-" data-i="${i}">−行</button>
        <button type="button" class="small" data-act="tc+" data-i="${i}">＋列</button><button type="button" class="small" data-act="tc-" data-i="${i}">−列</button>
        字下げ ${inp(bp + '.indent', b.indent, '0', '40px')}</div>
        <table class="ed grid-ed">${b.rows.map((row, r) => `<tr>${row.map((c, ci) => `<td>${inp(`${bp}.rows.${r}.${ci}`, c)}</td>`).join('')}</tr>`).join('')}</table>`;
      break;
    case 'pcr':
      body = `<div class="row">枠の文字 ${inp(bp + '.label', b.label, 'PCR', '80px')}
        くり返し：<select data-bind="${bp}.cyc_from" data-num="1"><option value="">なし</option>${b.steps.map((s, j) => `<option value="${j}" ${+b.cyc_from === j && b.cyc_from !== '' ? 'selected' : ''}>${j + 1}行目</option>`).join('')}</select>
        〜 <select data-bind="${bp}.cyc_to" data-num="1"><option value="">なし</option>${b.steps.map((s, j) => `<option value="${j}" ${+b.cyc_to === j && b.cyc_to !== '' ? 'selected' : ''}>${j + 1}行目</option>`).join('')}</select>
        表示 ${inp(bp + '.cyc_text', b.cyc_text, '×30サイクル', '200px')}</div>
        <table class="ed"><tr><th></th><th>温度</th><th>時間</th><th></th></tr>${b.steps.map((s, j) => `<tr><td>${j + 1}</td><td>${inp(`${bp}.steps.${j}.t`, s.t)}</td><td>${inp(`${bp}.steps.${j}.d`, s.d)}</td>
        <td><button type="button" class="small" data-act="rowup" data-path="${bp}.steps" data-j="${j}">↑</button><button type="button" class="small" data-act="rowdel" data-path="${bp}.steps" data-j="${j}">×</button></td></tr>`).join('')}</table>
        <button type="button" class="small" data-act="pcradd" data-path="${bp}.steps">＋ 段階を追加</button>`;
      break;
    case 'tubes': body = tubesEdHtml(b, bp); break;
    case 'pagebreak': body = '<div class="muted">印刷するとき、ここで必ず次のページに送ります。それ以外の場所は、項目や画像の途中で切れないように自動で分けます。</div>'; break;
    case 'gel': body = gelEdHtml(b, bp); break;
    case 'dilution': body = dilEdHtml(b, bp); break;
    case 'mastermix': body = mmEdHtml(b, bp); break;
    case 'gibson': body = gibEdHtml(b, bp); break;
    case 'culture': body = cultureEdHtml(b, bp); break;
    case 'image':
      body = `<div class="imgdrop" data-imgdrop="${i}">${b.src ? `<img src="${b.src}" alt="">` : ''}<span>ここに画像をドラッグ＆ドロップ（TIFF・PNG・JPEG など）</span></div>
        <div class="row"><input type="file" accept="image/*,.tif,.tiff" data-act="img" data-i="${i}"> 幅 ${inp(bp + '.width', b.width, '100', '50px')} %
        ${b.src ? '<span class="muted">画像あり</span>' : '<span class="muted">画像なし</span>'}</div>`;
      break;
  }
  return `<div class="blk cat${BLOCK_CAT[b.type] ?? 3}${b.print === false ? ' off' : ''}" data-btype="${b.type}" data-face="${charaFaceOf(b, i)}"><div class="blk-head"><span class="type">${BLOCK_TYPES[b.type]}</span><label class="pchk-ed" title="チェックを外すと、このブロックは印刷されません"><input type="checkbox" data-bind="${bp}.print" data-rerender="1" ${b.print === false ? '' : 'checked'}> 印刷</label>
    ${b.type === 'pagebreak' ? '' : `<label class="fs-ed" title="このブロックの文字の大きさ">文字 <select data-bind="${bp}.fs" data-num="1">${[60, 70, 80, 90, 100, 110, 120, 130, 150].map(v => `<option value="${v}" ${(+b.fs || 100) === v ? 'selected' : ''}>${v}%</option>`).join('')}</select></label>`}
    ${b.beside ? `<span class="badge">前のブロックの右に並べる <button type="button" class="small" data-act="unbeside" data-i="${i}">解除</button></span>` : ''}
    ${+b.w > 0 && b.type !== 'gel' && b.type !== 'image' ? `<span class="badge">幅 ${+b.w}mm <button type="button" class="small" data-act="unw" data-i="${i}">元に戻す</button></span>` : ''}<span class="spacer"></span>
    <span class="blk-tools"><button type="button" class="small ghost" data-act="up" data-i="${i}" ${i === 0 ? 'disabled' : ''} title="1つ上へ" aria-label="1つ上へ">↑</button><button type="button" class="small ghost" data-act="down" data-i="${i}" ${i === n - 1 ? 'disabled' : ''} title="1つ下へ" aria-label="1つ下へ">↓</button><button type="button" class="small ghost" data-act="dup" data-i="${i}">複製</button><button type="button" class="small ghost danger" data-act="del" data-i="${i}">削除</button></span></div>${body}</div>
    ${addMenuHtml(i + 1)}`;
}
function mountEditor(el, doc, onChange, { withMeta = true, onTags = null } = {}) {
  const render = () => {
    el.innerHTML = `
      ${withMeta ? `<div class="card meta"><div class="row">一覧での名前 ${inp('name', doc.name, '例：PCR（温度Gradient）', '260px')}
        よみがな ${inp('kana', doc.kana, '名前を日本語入力で打つと自動で入る（英語は自分で入力）', '240px')}
        フォルダ <select data-bind="folder">${FOLDERS.map(f => `<option ${doc.folder === f ? 'selected' : ''}>${f}</option>`).join('')}${FOLDERS.includes(doc.folder) ? '' : '<option value="" selected>未分類</option>'}</select></div></div>` : ''}
      <div class="card meta"><div class="row" style="width:100%">印刷タイトル ${inp('title', doc.title, '●の後ろに入る題名', '360px')}</div>
        ${withMeta ? `<div class="row" style="margin-top:8px">タグ <span id="pe-tags">${tagBoxHtml(doc.tags || [])}</span></div>
        <div class="muted">同じタグの注意点が、このプロトコルで記録を書くときに自動で表示されます（例：PCR、無菌操作、DMSO）。</div>` : ''}</div>
      <div class="card"><div class="mk-sticky">${markupBar()}</div>
        ${Array.isArray(doc.layout) ? `<div class="layout-note">印刷の並べ方（印刷イメージでのドラッグ・横並び・幅）を変えてあります。ブロックの順番を↑↓で変えても、印刷は変えた並べ方のままです。 <button type="button" class="small" data-act="resetlayout">並べ方をリセット（この編集画面の順にする）</button></div>` : ''}
        ${addMenuHtml(0, true)}
        ${doc.blocks.map((b, i) => blockEditorHtml(b, i, doc.blocks.length)).join('')}
      </div>
      <div class="card meta"><h3 style="margin-top:0">メモ（解説・注意点など）</h3>
        <div class="muted">印刷するかどうかは記録の画面で選べます。</div>
        ${ta('memo.text', (doc.memo || {}).text, 4)}
        ${withMeta ? '<button type="button" class="small" data-act="memo2notes">このメモを「注意点・考え方」に移す</button>' : ''}
        <label><input type="checkbox" data-bind="memo.print" ${(doc.memo || {}).print ? 'checked' : ''}> 最初から「メモも印刷」にしておく</label></div>`;
    bindMarkupBar(el);
    // 書式ボタンは、下にスクロールしても画面の上（ツールバーのすぐ下）に残す
    const tb = document.querySelector('.toolbar');
    el.style.setProperty('--stick-top', (tb ? 46 + tb.offsetHeight : 46) + 'px');
    bindGelDrag(el, doc, () => { render(); onChange(); });
    bindTagBox(el.querySelector('#pe-tags .tagbox'), () => doc.tags || [], t => { doc.tags = t; }, () => { onChange(); if (onTags) onTags(doc.tags); });
    const nameEl = el.querySelector('input[data-bind="name"]');
    if (nameEl) bindKanaCapture(nameEl, doc, k => { const ki = el.querySelector('input[data-bind="kana"]'); if (ki) ki.value = k; onChange(); });
  };
  if (!doc.memo) doc.memo = { text: '', print: false };
  render();
  el.oninput = el.onchange = e => {
    const t = e.target;
    if (!t.dataset.bind) return;
    applyBind(doc, t);
    if (e.type === 'change' && t.dataset.mmpreset) {
      const mb = getPath(doc, t.dataset.mmpreset), name = (MM_PRESETS[t.value] || {}).name;
      if (name && !confirm(`PCRの種類を「${name}」にすると、pre-mix と Master mix の試薬と量を「${name}」の値に入れ替えます。よろしいですか？（反応数と見出しはそのまま）`)) { mb.preset = t.dataset.prev || ''; render(); return; }
      if (name) mmApplyPreset(mb, t.value);
    }
    if (e.type === 'change' && t.dataset.mmkind) mmRestTop(getPath(doc, t.dataset.bind.replace(/\.\d+\.kind$/, '')));
    refreshDil(el, doc, t);
    refreshMM(el, doc, t);
    refreshCulture(el, doc, t);
    if (t.dataset.bind === 'kana' && e.type === 'input') doc.kana_manual = !!t.value.trim();   // 自分で直したら自動で上書きしない（空にすると自動に戻る）
    if (t.dataset.live) { refreshGelPreview(el, doc, t); bindGelDrag(el, doc, () => { render(); onChange(); }); }
    if (e.type === 'change' && (t.tagName === 'SELECT' || t.dataset.resize || t.dataset.live || t.dataset.rerender)) render();
    onChange();
  };
  el.onclick = e => {
    const f = e.target.closest('[data-fig]');
    if (f) { if (figAction(doc, f)) { render(); onChange(); } return; }
    const t = e.target.closest('[data-act]');
    if (!t || t.type === 'file') return;
    const a = t.dataset.act, i = +t.dataset.i;
    const B = doc.blocks;
    if (a === 'add') B.splice(+t.dataset.at, 0, newBlock(t.dataset.type));
    else if (a === 'up' && i > 0) [B[i - 1], B[i]] = [B[i], B[i - 1]];
    else if (a === 'down' && i < B.length - 1) [B[i + 1], B[i]] = [B[i], B[i + 1]];
    else if (a === 'dup') { const c = clone(B[i]); c.id = newBlockId(); B.splice(i + 1, 0, c); }
    else if (a === 'del') { if (!confirm('このブロックを削除しますか？')) return; B.splice(i, 1); }
    else if (a === 'resetlayout') { delete doc.layout; B.forEach(b => { delete b.beside; delete b.w; }); }
    else if (a === 'unbeside') delete B[i].beside;
    else if (a === 'unw') delete B[i].w;
    else if (a === 'rowadd') getPath(doc, t.dataset.path).push({ name: '', kind: 'calc', per1: '', unit: 'uL', note: '' });
    else if (a === 'mmadd') { const arr = getPath(doc, t.dataset.path); arr.push({ name: '', kind: 'calc', per1: '', unit: 'uL' }); mmRestTop(arr); }   // 下に足す（「全体−他」の行は一番上のまま）
    else if (a === 'mmdel') { const arr = getPath(doc, t.dataset.path); if (!confirm(`「${arr[+t.dataset.j].name || 'この試薬'}」の行を消しますか？`)) return; arr.splice(+t.dataset.j, 1); }
    else if (a === 'mmdown') { const arr = getPath(doc, t.dataset.path), j = +t.dataset.j; if (j < arr.length - 1) [arr[j + 1], arr[j]] = [arr[j], arr[j + 1]]; mmRestTop(arr); }
    else if (a === 'mmdup') { const arr = getPath(doc, t.dataset.path), j = +t.dataset.j; const cp = clone(arr[j]); if (cp.kind === 'rest' || cp.kind === 'pre') cp.kind = 'calc'; arr.splice(j + 1, 0, cp); mmRestTop(arr); }
    else if (a === 'mmpre') {
      const mb = mmNorm(getPath(doc, t.dataset.path));
      if (mb.pre) {
        if (!confirm('pre-mix を分けずに、Master mix だけにしますか？（pre-mix の試薬と量は消えます）')) { render(); return; }
        delete mb.pre; mb.preset = '';
        for (const m of mb.mixes) { m.rows = m.rows.filter(r => r.kind !== 'pre'); if (!m.rows.some(r => r.kind === 'rest')) m.rows.unshift({ name: 'stMilliQ', kind: 'rest', per1: '', unit: 'uL' }); }
      } else {
        const p = MM_PRESETS[mb.preset] || MM_PRESETS.gradient;
        mb.pre = { label: '〇pre-mix', n: '', auto_n: true, total: p.pre.total, extra: '1', extra_unit: 'rxn', rows: mmPreRows(p) };
        for (const m of mb.mixes) { m.rows = m.rows.filter(r => r.kind !== 'rest' && r.kind !== 'pre'); m.rows.unshift({ name: 'pre-mix', kind: 'pre', per1: '', unit: 'uL' }); }
      }
    }
    else if (a === 'mmmixadd' || a === 'mmmixdup') {
      const mb = mmNorm(getPath(doc, t.dataset.path));
      const src = mb.mixes[a === 'mmmixdup' ? +t.dataset.j : mb.mixes.length - 1];
      const cp = clone(src); cp.n = '';
      cp.label = `〇Master mix ${MM_MARK[mb.mixes.length] || mb.mixes.length + 1}`;
      if (mb.mixes.length === 1 && /^〇?Master mix$/.test(mb.mixes[0].label || '')) mb.mixes[0].label = '〇Master mix ①';
      mb.mixes.splice(a === 'mmmixdup' ? +t.dataset.j + 1 : mb.mixes.length, 0, cp);
    }
    else if (a === 'mmdilauto') { const mb = mmNorm(getPath(doc, t.dataset.path)); mb.tmpl.nsteps = ''; mb.tmpl.steps = []; mmNorm(mb); }
    else if (a === 'mmmixdel') {
      const mb = mmNorm(getPath(doc, t.dataset.path)), m = mb.mixes[+t.dataset.j];
      if (mb.mixes.length < 2 || !confirm(`「${m.label || 'Master mix'}」のパターンを削除しますか？`)) return;
      mb.mixes.splice(+t.dataset.j, 1);
    }
    else if (a === 'mmconc') { const r = getPath(doc, t.dataset.path)[+t.dataset.j]; r.conc = !r.conc; if (r.conc) { r.stock_unit = r.stock_unit || 'ng/uL'; r.final_unit = r.final_unit || r.stock_unit; } }
    else if (a === 'pcradd') getPath(doc, t.dataset.path).push({ t: '', d: '' });
    else if (a === 'rowdel') getPath(doc, t.dataset.path).splice(+t.dataset.j, 1);
    else if (a === 'rowup') { const arr = getPath(doc, t.dataset.path), j = +t.dataset.j; if (j > 0) [arr[j - 1], arr[j]] = [arr[j], arr[j - 1]]; }
    else if (a === 'tr+') B[i].rows.push(B[i].rows[0].map(() => ''));
    else if (a === 'tr-') { if (B[i].rows.length > 1) B[i].rows.pop(); }
    else if (a === 'tc+') B[i].rows.forEach(r => r.push(''));
    else if (a === 'tc-') { if (B[i].rows[0].length > 1) B[i].rows.forEach(r => r.pop()); }
    else if (a === 'taigen') { openTaigen(B[i].text || '', v => { B[i].text = v; render(); onChange(); }); return; }
    else if (a === 'memo2notes') { openMemoToNotes(doc, clear => { if (clear) { doc.memo.text = ''; render(); onChange(); } }); return; }
    else return;
    render(); onChange();
  };
  const setImage = makeImageSetter(doc, () => { render(); onChange(); });
  imageDropHandler = setImage;
  el.addEventListener('change', e => {
    const t = e.target;
    if (t.dataset.act !== 'img' || !t.files[0]) return;
    setImage(t.dataset.i, t.files[0]);
  });
  return { render };
}


// ============================================================
// Word・PDF からの取り込み（大まかな形を自動で作る → あとで編集）
// ============================================================
function loadScript(src) {
  return new Promise((ok, ng) => {
    if (document.querySelector(`script[src="${src}"]`)) return ok();
    const sc = document.createElement('script'); sc.src = src; sc.onload = ok; sc.onerror = () => ng(new Error('読み込み失敗: ' + src));
    document.head.appendChild(sc);
  });
}
function fileToBase64(file) {
  return new Promise((ok, ng) => { const fr = new FileReader(); fr.onload = () => ok(String(fr.result).split(',')[1]); fr.onerror = ng; fr.readAsDataURL(file); });
}
async function pdfToItems(file) {
  await loadScript('/vendor/pdfjs/pdf.min.js');
  pdfjsLib.GlobalWorkerOptions.workerSrc = '/vendor/pdfjs/pdf.worker.min.js';
  const pdf = await pdfjsLib.getDocument({ data: new Uint8Array(await file.arrayBuffer()), cMapUrl: '/vendor/pdfjs/cmaps/', cMapPacked: true }).promise;
  const items = [];
  for (let n = 1; n <= pdf.numPages; n++) {
    const page = await pdf.getPage(n);
    const tc = await page.getTextContent();
    const rows = [];
    for (const it of tc.items) {
      if (!it.str) continue;
      const x = it.transform[4], y = it.transform[5], fs = Math.abs(it.transform[3]) || it.height || 10;
      let row = rows.find(r => Math.abs(r.y - y) < fs * 0.4);
      if (!row) { row = { y, fs, parts: [] }; rows.push(row); }
      row.parts.push({ x, w: it.width, s: it.str });
    }
    rows.sort((a, b) => b.y - a.y);
    const minX = Math.min(...rows.map(r => Math.min(...r.parts.map(p => p.x))));
    let prevY = null;
    for (const r of rows) {
      r.parts.sort((a, b) => a.x - b.x);
      let text = '', end = null;
      for (const pt of r.parts) {
        if (end !== null && pt.x - end > r.fs * 1.2) text += '　';
        text += pt.s; end = pt.x + pt.w;
      }
      if (prevY !== null && prevY - r.y > r.fs * 2.4) items.push({ type: 'p', text: '', plain: '', ind: 0 });
      prevY = r.y;
      const ind = Math.max(0, Math.min(12, Math.round((r.parts[0].x - minX) / r.fs)));
      items.push({ type: 'p', text, plain: text, ind, all_bold: false, any_underline: false, level: null, pdf: true });
    }
    items.push({ type: 'p', text: '', plain: '', ind: 0 });
  }
  return items;
}
// ---------- 画像（スクリーンショット）からの取り込み：文字認識（OCR） ----------
//   1) ツールを起動している Windows の文字認識（日本語）を使う
//   2) 使えないときは、ブラウザの中で Tesseract（同梱）を使う
async function imageToOcrCanvas(file) {
  let cv;
  if (isTiff(file)) cv = await tiffToCanvas(file);
  else {
    const url = await new Promise((ok, ng) => { const fr = new FileReader(); fr.onload = () => ok(fr.result); fr.onerror = ng; fr.readAsDataURL(file); });
    const im = await loadImg(url);
    cv = document.createElement('canvas'); cv.width = im.naturalWidth; cv.height = im.naturalHeight;
    cv.getContext('2d').drawImage(im, 0, 0);
  }
  // 文字が小さいと読み間違えるので、小さい画像は拡大する（長い辺 最大 4000px）
  const long = Math.max(cv.width, cv.height);
  const r = Math.min(4000 / long, long < 1600 ? 2 : 1);
  if (r !== 1) {
    const c2 = document.createElement('canvas');
    c2.width = Math.round(cv.width * r); c2.height = Math.round(cv.height * r);
    const g = c2.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, c2.width, c2.height);
    g.imageSmoothingQuality = 'high'; g.drawImage(cv, 0, 0, c2.width, c2.height);
    cv = c2;
  }
  return cv;
}
async function ocrImage(file) {
  const cv = await imageToOcrCanvas(file);
  try {
    const r = await fetch('/api/ocr', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ data: cv.toDataURL('image/png').split(',')[1] }) });
    const j = await r.json();
    if (j && j.lines) return j.lines;
  } catch (e) { /* ブラウザ側で読む */ }
  toast('文字を読み取り中…（初回は少し時間がかかります）');
  await loadScript('/vendor/tesseract/tesseract.min.js');
  const worker = await Tesseract.createWorker(['jpn', 'eng'], 1, {
    workerPath: '/vendor/tesseract/worker.min.js', corePath: '/vendor/tesseract/core', langPath: '/vendor/tesseract/lang', gzip: true,
    logger: m => { if (m.status === 'recognizing text' && m.progress) toast(`文字を読み取り中… ${Math.round(m.progress * 100)}%`); },
  });
  try {
    await worker.setParameters({ preserve_interword_spaces: '1' });
    const { data } = await worker.recognize(cv);
    return (data.lines || []).map(l => ({ words: (l.words || []).map(w => ({ t: w.text, x: w.bbox.x0, y: w.bbox.y0, w: w.bbox.x1 - w.bbox.x0, h: w.bbox.y1 - w.bbox.y0 })) }));
  } finally { await worker.terminate(); }
}
// 文字認識のよくある読み違いを直す
function ocrFix(t) {
  t = t.replace(/\s+$/, '');
  if (/^[|!lI1↓丨｜]$/.test(t.trim())) return '↓';                     // 矢印だけの行
  t = t.replace(/^[@◎⑨®©]\s*/, '●')                                   // 行頭の ●
    .replace(/^\[([^\[\]]{1,30})\]/, '【$1】')                          // 行頭の [見出し] → 【見出し】
    .replace(/(\d)\s*[°º]\s*C\b/g, '$1℃').replace(/(\d)C(?=[、,，\s)）]|$)/g, '$1℃')
    .replace(/(\d)\s*[xX]\s*(?=[\dA-Z(（])/g, '$1×')                     // 5x → 5×
    .replace(/[µμ]\s*[lL]\b/g, 'uL').replace(/\b0K\b/g, 'OK');
  return t;
}
// 認識した単語の並び → 取り込み用の行（字下げ・空行も再現）
function ocrToItems(lines) {
  const isAsc = ch => /[A-Za-z0-9.,%()\-+/:;=°]/.test(ch || '');
  const rows = lines.map(l => {
    let ws = (l.words || []).filter(w => w.t && w.t.trim()).sort((a, b) => a.x - b.x);
    // 矢印の縦線（| ! など）が文字の行にくっついて読まれたものは外す
    const bar = w => /^[|!lI丨｜]$/.test(w.t.trim());
    if (ws.some(w => !bar(w))) ws = ws.filter(w => !bar(w));
    if (!ws.length) return null;
    const hs = ws.map(w => w.h).sort((a, b) => a - b);
    const h = hs[Math.floor(hs.length / 2)] || 10;
    let text = '', end = null, prev = '';
    for (const w of ws) {
      const t = w.t.trim();
      if (end !== null) {
        const gap = w.x - end;
        if (gap > h * 1.6) text += '　';
        else if (gap > h * 0.25 && isAsc(prev.slice(-1)) && isAsc(t[0])) text += ' ';
      }
      text += t; end = w.x + w.w; prev = t;
    }
    // よくある読み違いを直す
    text = ocrFix(text);
    return { x: ws[0].x, y: Math.min(...ws.map(w => w.y)), h, text };
  }).filter(Boolean).sort((a, b) => a.y - b.y);
  if (!rows.length) return [];
  const hMed = rows.map(r => r.h).sort((a, b) => a - b)[Math.floor(rows.length / 2)];
  const minX = Math.min(...rows.map(r => r.x));
  const items = [];
  let prevBottom = null, titled = false;
  for (const r of rows) {
    if (prevBottom !== null && r.y - prevBottom > hMed * 1.4) items.push({ type: 'p', text: '', plain: '', ind: 0 });
    prevBottom = r.y + r.h;
    const ind = Math.max(0, Math.min(12, Math.round((r.x - minX) / hMed)));
    // 最初の「●」の行をプロトコルの題名にする
    const title = !titled && /^●/.test(r.text);
    if (title) titled = true;
    items.push({ type: 'p', text: r.text, plain: r.text, ind: title ? 0 : ind, all_bold: false, any_underline: false, level: title ? 1 : null, pdf: true });
  }
  items.push({ type: 'p', text: '', plain: '', ind: 0 });
  return items;
}
function balanceMarks(t) {
  for (const m of ['**', '__', '==', '!!']) {
    const n = t.split(m).length - 1;
    if (n % 2) { const i = t.indexOf(m); t = t.slice(0, i) + t.slice(i + m.length); }
  }
  return t.trim();
}
const stripMarks = t => String(t).replace(/\*\*|__|==|!!/g, '');
function importLines(items) {
  // 段落 → 1行ずつ（字下げは全角スペースで表す）
  const out = [];
  for (const it of items) {
    if (it.type !== 'p') { out.push(it); continue; }
    const rawLines = String(it.text).split('\n');
    const plainLines = String(it.plain).split('\n');
    rawLines.forEach((raw, k) => {
      let lead = 0;
      const m = raw.match(/^[\t 　]*/)[0];
      for (const ch of m) lead += ch === '\t' ? 2 : ch === '　' ? 1 : 0.5;
      let body = raw.slice(m.length).replace(/\t+/g, '　');
      const plain = (plainLines[k] || '').replace(/\t+/g, '　').trim();
      if (it.numbered && k === 0 && body && !/^[・●〇※★①-⑳\-]/.test(plain)) body = '・' + body;
      out.push({ type: 'line', ind: Math.round((it.ind || 0) + lead), text: body, plain, bold: it.all_bold, under: it.any_underline, level: it.level, pdf: it.pdf });
    });
  }
  return out;
}
function isImportTitle(l) {
  if (l.type !== 'line') return false;
  if (l.level === 1) return true;
  return l.ind === 0 && /^●/.test(l.plain) && (l.pdf || l.bold || l.under);
}
const PCR_RE = /^(.{0,40}?℃\)?)\s*[、,，]\s*(.+?)$/;
function pcrLine(plain) {
  const m = plain.match(PCR_RE);
  if (!m || plain.length > 60) return null;
  let rest = m[2], cyc = '';
  const c = rest.match(/^(.*?)[\s　]*([×xX]\s*\d+\s*(サイクル|cycles?|回))\s*$/);
  if (c) { rest = c[1]; cyc = c[2].replace(/\s+/g, ''); }
  if (!/(sec|min|秒|分|h|hr|∞|O\/N)/i.test(rest)) return null;
  return { t: m[1].trim(), d: rest.trim(), cyc };
}
function linesToBlocks(lines) {
  const blocks = [];
  let run = [];
  const isArrow = l => l.type === 'line' && /^[↓⇓]+$/.test(l.plain);
  const flush = () => {
    while (run.length && run[0].plain === '') run.shift();
    while (run.length && run[run.length - 1].plain === '') run.pop();
    if (!run.length) return;
    const hasArrow = run.some(l => isArrow(l) || /^[↓⇓]/.test(l.plain));
    const txt = [];
    if (hasArrow) {
      let prevStep = false, arrow = false;
      for (const l of run) {
        if (l.plain === '') continue;
        if (isArrow(l)) { arrow = true; continue; }
        let text = l.text, ind = l.ind;
        if (/^[↓⇓]/.test(l.plain)) { arrow = true; text = balanceMarks(text.replace(/^(\*\*)?[↓⇓]+(\*\*)?[\s　]*/, '')); ind = Math.max(ind, 1); if (!text) continue; }
        const isStep = ind === 0 && !/^[※＊*]/.test(stripMarks(text));
        if (isStep) { if (prevStep && !arrow) txt.push(''); prevStep = true; arrow = false; }
        txt.push('　'.repeat(ind) + text);
      }
      blocks.push({ type: 'steps', text: txt.join('\n') });
    } else {
      let blank = false;
      for (const l of run) {
        if (l.plain === '') { if (!blank) txt.push(''); blank = true; continue; }
        blank = false; txt.push('　'.repeat(l.ind) + l.text);
      }
      blocks.push({ type: 'text', text: txt.join('\n') });
    }
    run = [];
  };
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (l.type === 'table') {
      flush();
      let rows = l.rows.map(r => r.map(c => c || ''));
      const wrapped = c => !c || /^\*\*[^*].*\*\*$/.test(c);
      const hr = rows.length > 1 && rows[0].every(wrapped);
      const hc = rows.length > 1 && rows.slice(hr ? 1 : 0).every(r => wrapped(r[0]));
      rows = rows.map((r, ri) => r.map((c, ci) => ((hr && ri === 0) || (hc && ci === 0)) ? c.replace(/^\*\*(.*)\*\*$/, '$1') : c));
      blocks.push({ type: 'table', header_row: hr, header_col: hc, full: rows[0].length >= 5, rows });
      continue;
    }
    if (l.type === 'image') { flush(); blocks.push({ type: 'image', src: l.src, width: 80 }); continue; }
    const pl = l.plain;
    // PCR条件（「98℃、10sec」のような行が3つ以上続く）
    if (pcrLine(pl)) {
      const steps = []; let j = i, cycAt = -1, cycText = '';
      while (j < lines.length) {
        const x = lines[j];
        if (x.type !== 'line') break;
        if (x.plain === '' || isArrow(x)) { j++; continue; }
        const pc = pcrLine(x.plain);
        if (!pc) break;
        if (pc.cyc) { cycAt = steps.length; cycText = pc.cyc; }
        steps.push({ t: pc.t, d: pc.d }); j++;
      }
      if (steps.length >= 3) {
        let label = '';
        const last = run.filter(x => x.plain !== '' && !isArrow(x)).pop();
        if (last && /^[\s　]*PCR[\s　]*$/i.test(last.plain)) { run.splice(run.lastIndexOf(last), 1); label = 'PCR'; }
        flush();
        const from = cycAt < 0 ? '' : Math.max(0, cycAt - 1), to = cycAt < 0 ? '' : Math.min(steps.length - 1, cycAt + 1);
        blocks.push({ type: 'pcr', label: label || 'PCR', steps, cyc_from: from, cyc_to: to, cyc_text: cycText });
        i = j - 1;
        continue;
      }
    }
    // 見出し
    let h = null;
    const short = pl.length <= 40;
    if (short && /^【[^】]+】/.test(pl)) h = ['【】', '【', '】'];
    else if (short && /^〈[^〉]+〉/.test(pl)) h = ['〈〉', '〈', '〉'];
    else if (short && /^<[^>]+>/.test(pl)) h = ['〈〉', '<', '>'];
    else if (short && /^［[^］]+］|^\[[^\]]+\]/.test(pl)) h = ['[]', pl[0], pl[0] === '［' ? '］' : ']'];
    else if (/^●/.test(pl) && l.ind <= 1) h = ['●', '●', null];
    else if (short && /^★/.test(pl) && l.bold) h = ['★', '★', null];
    else if (l.level && l.level >= 2 && short) h = ['なし', null, null];
    if (h) {
      flush();
      let text, extra = '';
      if (h[2]) {
        const close = pl.indexOf(h[2]);
        text = pl.slice(1, close);
        const ci = l.text.indexOf(h[2]);
        extra = ci >= 0 ? balanceMarks(l.text.slice(ci + 1)) : pl.slice(close + 1);
      } else text = h[1] ? pl.slice(1) : pl;
      blocks.push({ type: 'heading', style: h[0], text: text.trim(), extra, indent: l.ind || 0 });
      continue;
    }
    run.push(l);
  }
  flush();
  return blocks;
}
function structureImport(items, fname) {
  const lines = importLines(items);
  const stem = fname.replace(/\.[^.]+$/, '');
  const starts = [];
  lines.forEach((l, i) => { if (isImportTitle(l)) starts.push(i); });
  const make = (title, ls) => ({ name: title, title, blocks: linesToBlocks(ls), memo: { text: '', print: false } });
  if (!starts.length) return [make(stem, lines)].filter(p => p.blocks.length);
  const out = [];
  const pre = lines.slice(0, starts[0]);
  const preText = pre.filter(l => l.type !== 'line' || l.plain).map(l => l.plain || '').join('');
  if (preText.length > 30 && !/目次/.test(preText.slice(0, 10))) out.push(make(stem, pre));
  starts.forEach((st, k) => {
    const title = lines[st].plain.replace(/^●\s*/, '').trim() || stem;
    out.push(make(title, lines.slice(st + 1, k + 1 < starts.length ? starts[k + 1] : lines.length)));
  });
  return out;
}
let pendingImport = null;
async function readImportFile(file) {
  const name = file.name || '';
  const low = name.toLowerCase();
  let items;
  try {
    if (low.endsWith('.docx')) items = (await api.send('POST', 'import', { name, data: await fileToBase64(file) })).items;
    else if (low.endsWith('.pdf')) items = await pdfToItems(file);
    else if (low.endsWith('.txt')) items = (await file.text()).split(/\r?\n/).map(t => ({ type: 'p', text: t, plain: t, ind: 0, pdf: true }));
    else if (isImageFile(file)) items = ocrToItems(await ocrImage(file));
    else if (low.endsWith('.doc')) { alert(`「${name}」は古い Word 形式（.doc）なので読めません。Word で開いて「名前を付けて保存」→「Word 文書 (*.docx)」で保存してから取り込んでください。`); return []; }
    else { alert(`「${name}」は取り込めません。取り込めるのは Word（.docx）・PDF・テキスト（.txt）・画像（PNG・JPEG など）です。`); return []; }
  } catch (e) { if (!/保存・読み込み/.test(String(e))) alert(`「${name}」を読み取れませんでした: ` + e.message); return []; }
  const protos = structureImport(items, name);
  if (!protos.length) alert(`「${name}」から文字を読み取れませんでした。` + (isImageFile(file) ? '（文字が小さすぎる・薄い画像は読み取れないことがあります。拡大してからスクリーンショットを撮り直してください）' : '（画像だけのPDF＝スキャンした紙などは、ページをスクリーンショット（PNG）にすると取り込めます）'));
  if (protos.length && isImageFile(file)) protos.forEach(p => { p.fromImage = true; });
  return protos;
}
async function importFile(file) { return importFiles([file]); }
async function importFiles(files) {
  files = [...files];
  if (!files.length) return;
  toast(files.length > 1 ? `${files.length} 個のファイルを読み取り中…` : '読み取り中…');
  let protos = [];
  for (const f of files) protos = protos.concat(await readImportFile(f));
  if (!protos.length) return;
  if (protos.length === 1) { pendingImport = protos[0]; go('#/protocol/new'); return; }
  const bg = document.createElement('div');
  bg.className = 'modal-bg';
  bg.innerHTML = `<div class="modal"><h3 style="margin-top:0">${protos.length} 件のプロトコルが見つかりました</h3>
    <p class="muted">「●」で始まる太字・下線の行を題名とみなして分けました。登録するものにチェックを入れ、名前を確認してください。登録後に「編集」でいつでも直せます。</p>
    <table class="list">${protos.map((p, i) => `<tr><td><input type="checkbox" data-i="${i}" checked></td><td><input type="text" data-n="${i}" value="${esc(p.name)}" style="width:100%"></td><td class="muted">${p.blocks.length} ブロック</td><td><button class="small" data-open="${i}">これだけ編集画面で開く</button></td></tr>`).join('')}</table>
    <div class="row" style="margin-top:12px"><span class="spacer"></span><button data-x>やめる</button><button class="primary" data-ok>チェックしたものを登録</button></div></div>`;
  document.body.appendChild(bg);
  const nameOf = i => bg.querySelector(`[data-n="${i}"]`).value.trim() || protos[i].name;
  bg.onclick = async e => {
    const t = e.target;
    if (t.dataset.x !== undefined) bg.remove();
    else if (t.dataset.open !== undefined) { const p = protos[+t.dataset.open]; p.name = nameOf(+t.dataset.open); pendingImport = p; bg.remove(); go('#/protocol/new'); }
    else if (t.dataset.ok !== undefined) {
      const sel = [...bg.querySelectorAll('input[data-i]:checked')].map(c => +c.dataset.i);
      if (!sel.length) return;
      for (const i of sel) { const p = protos[i]; p.name = nameOf(i); delete p.fromImage; await api.send('POST', 'protocols', { data: p }); }
      bg.remove(); toast(`${sel.length} 件を登録しました`);
      if (location.hash === '#/protocols') viewProtocols(); else go('#/protocols');
    }
  };
}
function importCardHtml() {
  return `<div class="card drop" id="drop"><div class="row"><b>Word・PDF・画像（PNG）から取り込む</b>
    <label class="btn primary">ファイルを選ぶ<input type="file" id="impfile" accept=".docx,.pdf,.txt,.doc,.png,.jpg,.jpeg,.bmp,.gif,.webp,.tif,.tiff,image/*" multiple hidden></label>
    <span class="muted">またはファイルを画面のどこかにドラッグ＆ドロップ（複数ファイルもまとめて取り込めます）。スクリーンショットは、撮った後にこの画面で <b>Ctrl+V</b>（貼り付け）でも取り込めます。今までのプロトコルから大まかな形を自動で作ります（取り込んだ後に自由に直せます。画像は文字を読み取るので、読み間違いがないか確認してください）。</span></div></div>`;
}
function bindImportCard() {
  const inpEl = document.getElementById('impfile'), drop = document.getElementById('drop');
  inpEl.onchange = () => { if (inpEl.files.length) importFiles(inpEl.files); inpEl.value = ''; };
}

// ---------- 貼り付け（Ctrl+V）：プロトコルの管理画面でスクリーンショットを取り込む ----------
document.addEventListener('paste', e => {
  if (location.hash !== '#/protocols') return;
  if (e.target && e.target.closest && e.target.closest('input,textarea,[contenteditable]')) return;
  const files = [...((e.clipboardData && e.clipboardData.items) || [])].filter(it => it.kind === 'file' && /^image\//.test(it.type)).map(it => it.getAsFile()).filter(Boolean);
  if (!files.length) return;
  e.preventDefault();
  importFiles(files.map((f, k) => new File([f], `スクリーンショット${files.length > 1 ? k + 1 : ''}.png`, { type: f.type || 'image/png' })));
});
// ---------- ドラッグ＆ドロップ（画面のどこに落としても取り込む） ----------
let imageDropHandler = null;
(() => {
  const ov = document.createElement('div');
  ov.id = 'dropov'; ov.className = 'no-print';
  document.body.appendChild(ov);
  let depth = 0;
  const hasFiles = e => e.dataTransfer && [...(e.dataTransfer.types || [])].includes('Files');
  const zoneOf = e => (e.target && e.target.closest) ? e.target.closest('[data-imgdrop]') : null;
  const hide = () => { depth = 0; ov.classList.remove('on'); document.querySelectorAll('.imgdrop.over').forEach(z => z.classList.remove('over')); };
  document.addEventListener('dragenter', e => { if (!hasFiles(e)) return; e.preventDefault(); depth++; ov.classList.add('on'); });
  document.addEventListener('dragover', e => {
    if (!hasFiles(e)) return;
    e.preventDefault(); e.dataTransfer.dropEffect = 'copy';
    const z = zoneOf(e);
    document.querySelectorAll('.imgdrop.over').forEach(x => { if (x !== z) x.classList.remove('over'); });
    if (z) z.classList.add('over');
    ov.textContent = z ? 'ここで離すと、この画像ブロックに画像を入れます' : 'ここで離すと取り込みます（Word・PDF・テキスト。複数ファイルもOK）';
    ov.classList.toggle('img', !!z);
  });
  document.addEventListener('dragleave', e => { if (!hasFiles(e)) return; depth = Math.max(0, depth - 1); if (!depth) hide(); });
  document.addEventListener('drop', e => {
    if (!hasFiles(e)) return;
    e.preventDefault();   // ブラウザがファイルを開いてしまうのを防ぐ
    const z = zoneOf(e);
    hide();
    const files = [...e.dataTransfer.files];
    if (!files.length) return;
    if (z && imageDropHandler && document.body.contains(z)) { imageDropHandler(z.dataset.imgdrop, files[0]); return; }
    // プロトコルの管理画面では、画像（スクリーンショット）も文字を読み取って取り込む
    const onList = location.hash === '#/protocols';
    const docs = files.filter(f => onList || !isImageFile(f));
    if (!docs.length) { alert('画像を「画像」ブロックに入れるときは、その枠にドロップしてください。\nスクリーンショットからプロトコルを作るときは、「プロトコルの管理」画面にドロップしてください。'); return; }
    importFiles(docs);
  });
})();


// ============================================================
// 図：チューブ配置図（PCRの8連チューブなど）・泳動画像（レーン名つき）
// ============================================================
const TUBE_KINDS = { s: ['サンプル', '#ffffff'], p: ['陽性対照', '#9fd3a0'], n: ['陰性対照', '#f4b6b6'], e: ['空き', ''] };
function textWidthEm(raw) {
  // 斜めに書く名前の長さの目安（全角=1、半角=0.55）
  let w = 0;
  for (const ch of stripMarks(String(raw || '').replace(TOKEN_RE, (m, inner) => parseToken(inner).value || parseToken(inner).label || '　　'))) w += /[ -~]/.test(ch) ? 0.55 : 1;
  return w;
}
function resizeFig(b) {
  if (b.type === 'tubes') {
    const n = Math.max(1, Math.min(24, parseInt(b.count) || 1));
    b.count = n;
    while (b.tubes.length < n) b.tubes.push({ mark: String(b.tubes.length + 1), name: '', kind: 's', vol: '' });
    b.tubes.length = n;
  } else if (b.type === 'gel' || (b.type === undefined && Array.isArray(b.lanes))) {   // 2枚目以降の泳動画像も
    const n = Math.max(1, Math.min(30, parseInt(b.count) || 1));
    const changed = n !== b.lanes.length;
    b.count = n;
    while (b.lanes.length < n) b.lanes.push({ mark: String(b.lanes.length), name: '', x: 0 });
    b.lanes.length = n;
    if (changed) b.lanes.forEach((l, k) => { l.x = (k + 0.5) / n; });
  } else if (b.type === 'dilution') {
    const n = Math.max(0, Math.min(20, parseInt(b.steps) || 0));
    b.rows = b.rows || [];
    while (b.rows.length < n) b.rows.push({ f: '', note: '' });
    b.rows.length = n;
    delete b.steps;
  }
}
function equalizeLanes(b) {
  const n = b.lanes.length;
  if (n < 2) { if (n) b.lanes[0].x = 0.5; return; }
  const a = b.lanes[0].x, z = b.lanes[n - 1].x;
  b.lanes.forEach((l, k) => { l.x = a + (z - a) * k / (n - 1); });
}
// サンプル名の向き：setting = 'auto'（文字数と間隔から選ぶ）/ '0'（横）/ '45' / '60'（斜め）/ '90'（縦）
//   maxW：いちばん長い名前（全角=1）、spacingMm：レーン（チューブ）の間隔、fontMm：文字の大きさ
function nameAngle(setting, maxW, spacingMm, fontMm) {
  if (['0', '45', '60', '90'].includes(String(setting))) return +setting;
  if (maxW * fontMm <= spacingMm * 0.92) return 0;   // 横に書いても隣と重ならない
  return maxW <= 7 ? 45 : 90;                        // 長い名前は縦書きにして右へのはみ出しを防ぐ
}
function rotatedNames(items, ctx, maxW, angle = 45) {
  // items: [{left:'css位置', html}]
  const a = +angle;
  const h = a === 0 ? 1.35 : a === 90 ? Math.min(16, maxW * 1.0 + 0.5) : Math.min(14, maxW * Math.sin(a * Math.PI / 180) + 0.6);
  return `<div class="rot-names a${a}" style="height:${h.toFixed(2)}em">${items.map(it => `<div class="rot" style="left:${it.left}"><span style="${a !== 0 && a !== 90 ? `transform:rotate(-${a}deg)` : ''}">${it.html}</span></div>`).join('')}</div>`;
}
function renderTubes(b, bp, ctx) {
  const n = b.tubes.length;
  const cw = Math.min(12, 164 / n);   // 1本の幅(mm)（図全体の大きさ。本数が少ないときはこの上限で決まる）
  const maxW = Math.max(0, ...b.tubes.map(t => textWidthEm(t.name)));
  const uid = 'tb' + Math.random().toString(36).slice(2, 8);
  const ang = nameAngle(b.name_rot || 'auto', maxW, cw, 3.53);
  const names = maxW ? rotatedNames(b.tubes.map((t, k) => ({ left: `${cw * (k + 0.5)}mm`, html: inlineFmt(t.name, { ...ctx, mode: ctx.mode === 'fill' ? 'print' : ctx.mode }) })), ctx, maxW, ang) : '';
  const fs = Math.min(11, cw * 0.95);   // 印の文字サイズ(pt)
  const tubes = b.tubes.map((t, k) => {
    const kind = TUBE_KINDS[t.kind] ? t.kind : 's';
    const fill = kind === 'e' ? `url(#${uid}h)` : TUBE_KINDS[kind][1];
    return `<div class="tube" style="width:${cw}mm">
      <svg viewBox="0 0 40 84" preserveAspectRatio="none" class="tube-svg">
        <defs><pattern id="${uid}h" width="5" height="5" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect width="5" height="5" fill="#fff"/><line x1="0" y1="0" x2="0" y2="5" stroke="#999" stroke-width="1.6"/></pattern></defs>
        <rect x="3" y="1" width="34" height="7" fill="#fff" stroke="#000" stroke-width="1.3"/>
        <path d="M6 8 h28 v40 l-9 33 h-10 l-9 -33 z" fill="${fill}" stroke="#000" stroke-width="1.3"/>
      </svg>
      <div class="tube-mark" style="font-size:${(fs / 10.5).toFixed(3)}em">${inlineFmt(t.mark, { ...ctx, mode: 'print' })}</div>
      ${t.vol ? `<div class="tube-vol" style="font-size:${(Math.min(8, fs * 0.7) / 10.5).toFixed(3)}em">${inlineFmt(t.vol, { ...ctx, mode: 'print' })}</div>` : ''}
    </div>`;
  }).join('');
  const used = [...new Set(b.tubes.map(t => TUBE_KINDS[t.kind] ? t.kind : 's'))];
  const legend = b.legend && used.length > 1 ? `<div class="tube-legend">${used.map(k => `<span class="sw ${k === 'e' ? 'hatch' : ''}" style="background:${TUBE_KINDS[k][1] || ''}"></span>${TUBE_KINDS[k][0]}`).join('　')}</div>` : '';
  const head = b.label ? `<div class="blk-h">【${inlineFmt(b.label, { ...ctx, mode: 'print' })}】</div>` : '';
  const html = `<div class="tubes" style="width:${cw * n}mm">${head}${names}${b.strip ? `<div class="tube-strip"></div>` : ''}<div class="tube-row">${tubes}</div>${legend}</div>`;
  return html + (ctx.mode === 'fill' ? `<details class="fig-ed no-print" open><summary>この図を編集（サンプル名・印・本数など）</summary>${tubesEdHtml(b, bp)}</details>` : '');
}
function gelImgBox(b, extra = '') {
  const c = b.crop || { t: 0, b: 0, l: 0, r: 0 };
  const fw = Math.max(0.05, 1 - (c.l + c.r) / 100), fh = Math.max(0.05, 1 - (c.t + c.b) / 100);
  const ar = (b.nw && b.nh) ? (b.nw * fw) / (b.nh * fh) : 1.4;
  // 傾き・ズーム・反転は画像だけに掛ける（中心は切り抜き後の中央）。切り抜きは位置で表す
  const rot = num(b.rot) || 0, zoom = (num(b.zoom) || 100) / 100;
  const sx = (b.flipx ? -1 : 1) * zoom, sy = (b.flipy ? -1 : 1) * zoom;
  const needT = rot || b.flipx || b.flipy || Math.abs(zoom - 1) > 1e-6;
  const tr = needT ? `transform:rotate(${rot}deg) scale(${sx.toFixed(3)},${sy.toFixed(3)});transform-origin:${(c.l + fw * 50).toFixed(2)}% ${(c.t + fh * 50).toFixed(2)}%;` : '';
  return `<div class="g-img" style="aspect-ratio:${ar}"><img src="${b.src}" alt="" style="width:${100 / fw}%;left:${-c.l / fw}%;top:${-c.t / fh}%;${tr}filter:brightness(${b.bright || 100}%) contrast(${b.contrast || 100}%)">${extra}</div>`;
}
// ゲルの作り方（小ゲルの量。大ゲルは自動で2倍）
//   kind: 'pct' の行（Agarose）は「%(w/v) × 最初の mL の行の量」で g を計算する
const DEFAULT_GEL_RECIPE = [{ name: '1×TAE', amt: '20', unit: 'mL', ref: '' }, { name: 'Agarose', kind: 'pct', pct: '0.7', unit: 'g', ref: '' }, { name: 'EtBr', amt: '1', unit: 'uL', ref: '' }];
function gelRows(b) {
  // 以前の形（Agarose を g で直接書いていた）は % の行として扱う
  return (b.gel || DEFAULT_GEL_RECIPE).map(r => {
    if (r.kind === undefined && /agarose/i.test(r.name || '')) {
      const m = String(r.ref || '').match(/([\d.]+)\s*%/);
      return { ...r, kind: 'pct', pct: m ? m[1] : '0.7', ref: '' };
    }
    return r;
  });
}
function gelRecipeHtml(b, bp, ctx) {
  if (b.gel_show === false) return '';
  const rows = gelRows(b).map((r, j) => ({ ...r, j })).filter(r => r.name || r.amt || r.kind === 'pct');
  const baseRow = rows.find(r => r.kind !== 'pct' && /^ml$/i.test(String(r.unit || '').trim()) && !isNaN(num(r.amt)));
  if (!rows.length) return '';
  const big = b.gel_size === 'large', k = big ? (num(b.gel_big) || 2) : 1;
  const sub = { ...ctx, mode: 'print' };
  const title = ctx.mode === 'fill'
    ? `<select class="no-print-sel" data-bind="${bp}.gel_size"><option value="small" ${big ? '' : 'selected'}>小ゲル</option><option value="large" ${big ? 'selected' : ''}>大ゲル</option></select>`
    : (big ? '大ゲル' : '小ゲル');
  const tr = rows.map(r => {
    let a, ref = r.ref ? inlineFmt(r.ref, sub) : '';
    if (r.kind === 'pct') {
      const pc = num(r.pct);
      const g = baseRow ? pc / 100 * num(baseRow.amt) * k : NaN;
      a = isNaN(g) ? '<span class="vf blank" style="min-width:2.5em">&nbsp;</span>' : fmtNum(g);
      const pin = ctx.mode === 'fill'
        ? `<input class="vin" data-num="1" data-path="${bp}.gel.${r.j}.pct" data-key="${bp}.gel.${r.j}.pct" value="${esc(r.pct ?? '')}" style="width:3em">`
        : (isNaN(pc) ? '<span class="vf blank" style="min-width:2em">&nbsp;</span>' : fmtNum(pc));
      ref = `(${pin}%)` + (ref ? ' ' + ref : '');
    } else {
      const v = num(r.amt);
      a = isNaN(v) ? inlineFmt(r.amt || '', sub) : fmtNum(v * k);
    }
    return `<tr><td class="nm">・${inlineFmt(r.name, sub)}</td><td>：</td><td class="amt">${a}${esc(r.unit || '')}</td><td>${ref}</td></tr>`;
  }).join('');
  return `<div class="gel-mix gel-recipe" data-part="recipe"><div>〈${title}〉</div><table class="mat-t">${tr}</table></div>`;
}
const DEFAULT_GEL_MIX = [{ name: 'DNA', amt: '1uL' }, { name: '6×LD', amt: '2uL' }, { name: '1/10TE', amt: '9uL' }];
function gelMixHtml(b, ctx) {
  if (b.mix_show === false) return '';
  const mix = (b.mix || DEFAULT_GEL_MIX).filter(m => m.name || m.amt);
  if (!mix.length) return '';
  const sub = { ...ctx, mode: 'print' };
  // 量が同じ単位の数字なら合計も出す
  let total = null, unit = null;
  for (const m of mix) {
    const mm = stripMarks(m.amt || '').normalize('NFKC').match(/^\s*([\d.]+)\s*([a-zA-Zµμ]+)\s*$/);
    if (!mm || (unit && unit !== mm[2])) { total = null; break; }
    unit = mm[2]; total = (total || 0) + parseFloat(mm[1]);
  }
  const rows = mix.map(m => `<tr><td class="nm">・${inlineFmt(m.name, sub)}</td><td>：</td><td class="amt">${inlineFmt(m.amt, sub)}</td></tr>`).join('');
  const tot = total !== null && mix.length > 1 ? `<tr class="total"><td class="nm">　合計</td><td>：</td><td class="amt">${fmtNum(total)}${esc(unit)}</td></tr>` : '';
  return `<div class="gel-mix" data-part="mix">${b.mix_label !== '' ? `<div>〈${inlineFmt(b.mix_label ?? '泳動サンプル（1レーンあたり）', sub)}〉</div>` : ''}<table class="mat-t">${rows}${tot}</table></div>`;
}
// 泳動画像ブロックは画像を複数持てる。1枚目はブロック自身に、2枚目以降は b.more[] に入れる
//   画像ごとの設定（画像・切り抜き・明るさ・レーン・目盛り・上のラベル・文字の大きさなど）
const GEL_IMG_KEYS = ['src', 'nw', 'nh', 'width', 'crop', 'rot', 'zoom', 'flipx', 'flipy', 'bright', 'contrast', 'count', 'unit', 'unit_pos', 'mk_side', 'markers', 'arrows', 'lanes', 'groups', 'grp_caps', 'cap_names', 'cap_marks', 'mk_fs', 'lane_fs', 'name_fs', 'grp_fs', 'name_rot'];
const newGelImg = (width = 48) => ({ src: '', nw: 0, nh: 0, width, crop: { t: 0, b: 0, l: 0, r: 0 }, rot: 0, zoom: 100, flipx: false, flipy: false, bright: 100, contrast: 100, count: 8, unit: '(bp)', markers: [], lanes: Array.from({ length: 8 }, (_, k) => ({ mark: k === 0 ? 'M' : String(k), name: '', x: (k + 0.5) / 8 })) });
// ラダー（マーカー）のプリセット。bands は大きい順の bp、bright は太字にする代表バンド
const LADDER_PRESETS = {
  DM3200: { name: 'DM3200（SMOBIO ExcelBand 1KB Plus, 0.1〜10 kb）', unit: '(bp)',
    bands: [10000, 8000, 6000, 5000, 4000, 3000, 2500, 2000, 1500, 1000, 900, 800, 700, 600, 500, 400, 300, 200, 100],
    bright: [3000, 1500, 500] },
};
function ladLabel(v) { return v >= 1000 ? (v / 1000).toString().replace(/\.0$/, '') + 'k' : String(v); }
// プリセットから目盛りを作る。y はおよその位置（移動距離 ∝ -log(bp)）。あとで線をドラッグして合わせる
function ladderMarkers(p) {
  const logs = p.bands.map(v => Math.log10(v)), hi = Math.max(...logs), lo = Math.min(...logs), span = (hi - lo) || 1;
  return p.bands.map(v => ({ label: ladLabel(v), y: Math.round((6 + 88 * (hi - Math.log10(v)) / span) * 10) / 10, bold: p.bright.includes(v) }));
}
// [{ g: 画像の設定, p: そのパス }]（1枚目はブロック自身）
function gelImages(b, bp) {
  return [{ g: b, p: bp }, ...(Array.isArray(b.more) ? b.more : []).map((g, k) => ({ g, p: `${bp}.more.${k}` }))];
}
// 画像の並びを配列として書き換える（追加・削除・入れ替え）
function editGelImages(b, fn) {
  const list = [Object.fromEntries(GEL_IMG_KEYS.filter(k => b[k] !== undefined).map(k => [k, b[k]])), ...(Array.isArray(b.more) ? b.more : [])];
  fn(list);
  if (!list.length) list.push(newGelImg(80));
  GEL_IMG_KEYS.forEach(k => { delete b[k]; });
  Object.assign(b, list[0]);
  if (list.length > 1) b.more = list.slice(1); else delete b.more;
}
function renderGel(b, bp, ctx) {
  const recipes = gelRecipeHtml(b, bp, ctx) + gelMixHtml(b, ctx);
  const head = (b.label ? `<div class="blk-h" data-part="h">【${inlineFmt(b.label, { ...ctx, mode: 'print' })}】${b.note ? `<span class="extra">${inlineFmt(b.note, { ...ctx, mode: 'print' })}</span>` : ''}</div>` : '') + (recipes ? `<div class="gel-recipes part-row">${recipes}</div>` : '');
  const ed = ctx.mode === 'fill' ? `<details class="fig-ed no-print" open><summary>この図を編集（画像・レーン名など）</summary>${gelEdHtml(b, bp)}</details>` : '';
  // 画像ごとに部品名（img, img2, img3 …）を付ける。印刷イメージでは1枚ずつ動かせる
  const figs = gelImages(b, bp).map((x, j) => ({ ...x, part: j === 0 ? 'img' : 'img' + (j + 1) })).filter(x => x.g.src);
  if (!figs.length) return head + `<div class="gel-empty" data-part="img">（泳動画像なし）</div>` + ed;
  if (figs.length === 1) return head + gelFigHtml(figs[0].g, ctx, ` data-part="${figs[0].part}"`) + ed;
  // 2枚以上：入力画面などでは、入るだけ横に並べ、入らなければ次の行へ
  return head + `<div class="gel-multi">${figs.map(x => gelFigHtml(x.g, ctx, ` data-part="${x.part}"`)).join('')}</div>` + ed;
}
// 泳動画像1枚分（レーン名・目盛り・上のラベル付き）
function gelFigHtml(b, ctx, attr = '') {
  const pc = v => Math.max(40, Math.min(250, num(v) || 100)) / 100;   // 文字の大きさ（%）
  const mks = (b.markers || []).filter(m => m.label);
  // 目盛りの列：ラベル＋目盛り線が入る幅（目盛りの文字の大きさに合わせて広がる）。単位は同じ列の上（または下）
  const mkW = mks.length ? Math.max(2.2, ...mks.map(m => textWidthEm(m.label) * 1.1 + 1)) : 0;
  const unitPos = b.unit_pos === 'bottom' ? 'bottom' : 'top';
  const maxW = Math.max(0, ...b.lanes.map(l => textWidthEm(l.name)));
  const sub = { ...ctx, mode: ctx.mode === 'fill' ? 'print' : ctx.mode };
  // サンプル名の向き（自動のときは、レーンの間隔に横書きで入るかで決める）
  const gap = b.lanes.length > 1 ? Math.min(...b.lanes.slice(1).map((l, k) => Math.abs(l.x - b.lanes[k].x))) : 1;
  const ang = nameAngle(b.name_rot || 'auto', maxW, gap * (b.width || 80) * 1.64 * 0.88, 3.53 * pc(b.name_fs));
  const cap = t => t ? `<div class="g-uc cap">${inlineFmt(t, sub)}</div>` : '<div></div>';
  const names = maxW ? `<div style="font-size:${pc(b.name_fs)}em">${rotatedNames(b.lanes.map(l => ({ left: `${l.x * 100}%`, html: inlineFmt(l.name, sub) })), ctx, maxW, ang)}</div>` : '';
  const marks = `<div class="g-marks" style="font-size:${pc(b.lane_fs)}em">${b.lanes.map(l => `<div style="left:${l.x * 100}%">${inlineFmt(l.mark, sub)}</div>`).join('')}</div>`;
  const unit = mks.length && b.unit ? `<div class="g-unit">${esc(b.unit)}</div>` : '';
  // 単位（bp）を上に置くときは、文字の上端を画像の上端にそろえて目盛りの列の一番上に書く
  const unitTop = unitPos === 'top' && unit ? `<div class="g-unit-top">${unit}</div>` : '';
  // 目盛りの列（左・右どちらも作れる）
  const mkColHtml = side => mks.length ? `<div class="g-mkcol ${side}">${unitTop}<div class="g-mk ${side}" style="min-width:${mkW}em;font-size:${(0.857 * pc(b.mk_fs)).toFixed(3)}em">${mks.map(m => `<div class="g-tick${m.bold ? ' bold' : ''}" style="top:${m.y}%">${m.bold ? `<b>${inlineFmt(m.label, sub)}</b>` : inlineFmt(m.label, sub)}</div>`).join('')}</div></div>` : '<div></div>';
  const leftSide = b.mk_side !== 'right', rightSide = b.mk_side === 'both' || b.mk_side === 'right';
  const leftCol = leftSide ? mkColHtml('left') : '<div></div>';
  const rightCol = rightSide ? mkColHtml('right') : '';
  const cols = rightSide ? 'auto minmax(0,1fr) auto' : 'auto minmax(0,1fr)';
  const rt = rightSide ? '<div></div>' : '';   // 3列のときの右端の空セル
  // バンドに付ける矢印＋ラベル（画像の上に重ねる。位置は画像に対する%）
  const arrowH = (b.arrows || []).filter(a => a.label || a.dir).map(a => {
    const d = a.dir || 'left', tip = { left: '◀', right: '▶', up: '▲', down: '▼' }[d] || '◀';
    const lbl = `<span class="g-arr-lbl">${inlineFmt(a.label || '', sub)}</span>`, tipS = `<span class="g-arr-tip">${tip}</span>`;
    return `<div class="g-arr d-${d}" style="left:${a.x}%;top:${a.y}%;font-size:${(0.82 * pc(b.mk_fs)).toFixed(3)}em">${(d === 'left' || d === 'up') ? tipS + lbl : lbl + tipS}</div>`;
  }).join('');
  // 上のラベル（複数レーンをまとめて横線＋文字）。段ごとに1行、段1がレーン名のすぐ上
  const xs = b.lanes.map(l => l.x), n = xs.length;
  const edge = (k, side) => {   // k: 0始まりのレーン、side: -1 左端 / +1 右端
    const nb = xs[k + side] !== undefined ? xs[k + side] : xs[k - side] !== undefined ? 2 * xs[k] - xs[k - side] : xs[k] + side * 0.5 / Math.max(1, n);
    return xs[k] + (nb - xs[k]) * 0.42;
  };
  const groups = (b.groups || []).filter(g => g.text || g.bar !== false);
  const levels = [...new Set(groups.map(g => +g.level || 1))].sort((a, z) => z - a);
  const grpRows = levels.map(lv => {
    const items = groups.filter(g => (+g.level || 1) === lv).map(g => {
      let a = Math.max(1, Math.min(n, parseInt(g.from) || 1)) - 1, z = Math.max(1, Math.min(n, parseInt(g.to) || n)) - 1;
      if (a > z) [a, z] = [z, a];
      const L = edge(a, -1) * 100, R = edge(z, 1) * 100;
      return `<div class="g-grp${g.bar === false ? '' : ' bar'}" style="left:${L}%;width:${R - L}%"><span>${inlineFmt(g.text || '', sub)}</span></div>`;
    }).join('');
    return `${cap((b.grp_caps || {})[lv])}<div class="g-main g-grprow" style="font-size:${pc(b.grp_fs)}em">${items}</div>${rt}`;
  }).join('');
  return `<div class="gel"${attr} style="width:${(b.width || 80) * 1.64}mm">
    <div class="g-grid" style="grid-template-columns:${cols}">
      ${grpRows}
      ${names ? `${cap(b.cap_names)}<div class="g-main">${names}</div>${rt}` : ''}
      ${cap(b.cap_marks)}<div class="g-main">${marks}</div>${rt}
      ${leftCol}<div class="g-main">${gelImgBox(b, arrowH)}</div>${rightCol}
      ${unitPos === 'bottom' && unit ? `<div class="g-uc bottom">${leftSide ? unit : ''}</div><div></div>${rightSide ? `<div class="g-uc bottom right">${unit}</div>` : rt}` : ''}
    </div></div>`;
}

// ---------- 図の編集パネル（プロトコル編集・記録の入力の両方で使う） ----------
function nameRotSel(bp, b) {
  return `<select data-bind="${bp}.name_rot" data-rerender="1">${[['auto', '自動（文字数で選ぶ）'], ['0', '横'], ['45', '斜め 45°'], ['60', '斜め 60°'], ['90', '縦']].map(([v, l]) => `<option value="${v}" ${(b.name_rot || 'auto') === v ? 'selected' : ''}>${l}</option>`).join('')}</select>`;
}
function tubesEdHtml(b, bp) {
  return `<div class="row">見出し ${inp(bp + '.label', b.label, '8連チューブ', '160px')}
    本数 <input type="number" min="1" max="24" data-bind="${bp}.count" data-num="1" data-resize="1" value="${b.tubes.length}" style="width:60px">
    <label><input type="checkbox" data-bind="${bp}.strip" ${b.strip ? 'checked' : ''}> 連結（8連など）</label>
    <label><input type="checkbox" data-bind="${bp}.legend" ${b.legend ? 'checked' : ''}> 凡例を表示</label>
    サンプル名の向き ${nameRotSel(bp, b)}
    <button type="button" class="small" data-fig="marks-num" data-path="${bp}">印を番号に戻す</button></div>
    <table class="ed"><tr><th>No.</th><th>チューブの印</th><th>サンプル名（上に斜めに表示）</th><th>種類</th><th>液量など</th></tr>
    ${b.tubes.map((t, k) => `<tr><td>${k + 1}</td><td>${inp(`${bp}.tubes.${k}.mark`, t.mark, '', '70px')}</td><td>${inp(`${bp}.tubes.${k}.name`, t.name, '例：His12-Orc2')}</td>
      <td><select data-bind="${bp}.tubes.${k}.kind" data-rerender="1">${Object.entries(TUBE_KINDS).map(([v, [l]]) => `<option value="${v}" ${t.kind === v ? 'selected' : ''}>${l}</option>`).join('')}</select></td>
      <td>${inp(`${bp}.tubes.${k}.vol`, t.vol, '例：19uL', '80px')}</td></tr>`).join('')}</table>`;
}
// 画像の調整（切り抜き・移動・ズーム）用のプレビュー：元の画像の上で枠をドラッグ
function gelCropPreviewHtml(b, bp) {
  if (!b.src) return '';
  const c = b.crop || { t: 0, b: 0, l: 0, r: 0 };
  const ar = (b.nw && b.nh) ? b.nw / b.nh : 1.4;
  const hs = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'];
  return `<div class="gel-crop" data-path="${bp}">
    <div class="g-img cropedit" style="aspect-ratio:${ar}"><img src="${b.src}" alt="" style="width:100%;left:0;top:0;filter:brightness(${b.bright || 100}%) contrast(${b.contrast || 100}%)">
      <div class="crop-rect" data-crop="move" data-path="${bp}" style="left:${c.l}%;top:${c.t}%;width:${100 - c.l - c.r}%;height:${100 - c.t - c.b}%">${hs.map(k => `<i class="ch ch-${k}" data-crop="${k}" data-path="${bp}"></i>`).join('')}</div></div>
    <div class="muted">白い枠＝残す範囲。枠の中をドラッグ＝動かす／角・辺をドラッグ＝広さを変える（狭くすると拡大）。暗い所は切り落とされます。</div>`;
}
function gelPreviewHtml(b, bp) {
  if (!b.src) return '';
  const lanes = b.lanes.map((l, k) => `<div class="lh" data-drag="lane" data-path="${bp}" data-k="${k}" style="left:${l.x * 100}%"><span>${esc(stripMarks(l.mark) || k + 1)}</span></div>`).join('');
  const mks = (b.markers || []).map((m, k) => `<div class="mh" data-drag="marker" data-path="${bp}" data-k="${k}" style="top:${m.y}%"><span>${esc(m.label || '目盛り')}</span></div>`).join('');
  const arr = (b.arrows || []).map((a, k) => `<div class="ah d-${a.dir || 'left'}" data-drag="arrow" data-path="${bp}" data-k="${k}" style="left:${num(a.x) || 50}%;top:${num(a.y) || 50}%"><span>${esc(stripMarks(a.label) || '矢印')}</span></div>`).join('');
  return `<div class="gel-prev" data-path="${bp}">${gelImgBox(b, lanes + mks + arr)}</div>
    <div class="muted">青い縦線＝レーンの位置、オレンジの横線＝マーカーの目盛り、赤い印＝バンドの矢印。ドラッグして合わせてください。</div>`;
}
function gelEdHtml(b, bp) {
  if (!b.mix) b.mix = clone(DEFAULT_GEL_MIX);
  b.gel = gelRows(b).map(r => ({ ...r }));
  if (!b.grp_caps || typeof b.grp_caps !== 'object') b.grp_caps = {};
  if (b.mix_label === undefined) b.mix_label = '泳動サンプル（1レーンあたり）';
  const idx = bp.split('.')[1];
  const imgs = gelImages(b, bp), many = imgs.length > 1;
  return `<div class="row">見出し ${inp(bp + '.label', b.label, '電気泳動', '120px')} 続けて ${inp(bp + '.note', b.note, '例：1% アガロースゲル', '200px')}</div>
    <div class="row" style="margin-top:6px"><b>ゲル</b>
      <select data-bind="${bp}.gel_size"><option value="small" ${b.gel_size !== 'large' ? 'selected' : ''}>小ゲル</option><option value="large" ${b.gel_size === 'large' ? 'selected' : ''}>大ゲル</option></select>
      大ゲルは小ゲルの ${inp(bp + '.gel_big', b.gel_big ?? 2, '2', '40px')} 倍
      <label><input type="checkbox" data-bind="${bp}.gel_show" ${b.gel_show !== false ? 'checked' : ''}> 表示する</label>
      <button type="button" class="small" data-fig="gel-add" data-path="${bp}">＋ 材料を追加</button>
      <button type="button" class="small" data-fig="gel-reset" data-path="${bp}">初期値（1×TAE 20mL・Agarose 0.7%・EtBr 1uL）に戻す</button></div>
    <table class="ed"><tr><th>材料</th><th>量の決め方</th><th>小ゲルの量 ／ 濃度</th><th>単位</th><th>( )内など</th><th></th></tr>${b.gel.map((m, k) => `<tr><td>${inp(`${bp}.gel.${k}.name`, m.name, '例：1×TAE')}</td>
      <td><select data-bind="${bp}.gel.${k}.kind" data-rerender="1"><option value="amt" ${m.kind !== 'pct' ? 'selected' : ''}>量を書く</option><option value="pct" ${m.kind === 'pct' ? 'selected' : ''}>%(w/v)から計算</option></select></td>
      <td>${m.kind === 'pct' ? `${inp(`${bp}.gel.${k}.pct`, m.pct, '0.7', '50px')} %（× 最初の mL の行）` : inp(`${bp}.gel.${k}.amt`, m.amt, '20', '70px')}</td><td>${inp(`${bp}.gel.${k}.unit`, m.unit, 'mL', '50px')}</td><td>${inp(`${bp}.gel.${k}.ref`, m.ref, '', '90px')}</td>
      <td><button type="button" class="small" data-fig="gel-del" data-path="${bp}" data-k="${k}">×</button></td></tr>`).join('')}</table>
    <div class="row" style="margin-top:6px"><b>泳動サンプルの試薬</b> 見出し ${inp(bp + '.mix_label', b.mix_label, '空欄なら見出しなし', '200px')}
      <label><input type="checkbox" data-bind="${bp}.mix_show" ${b.mix_show !== false ? 'checked' : ''}> 表示する</label>
      <button type="button" class="small" data-fig="mix-add" data-path="${bp}">＋ 試薬を追加</button>
      <button type="button" class="small" data-fig="mix-reset" data-path="${bp}">初期値（DNA 1uL・6×LD 2uL・1/10TE 9uL）に戻す</button></div>
    <table class="ed"><tr><th>試薬</th><th>量</th><th></th></tr>${b.mix.map((m, k) => `<tr><td>${inp(`${bp}.mix.${k}.name`, m.name, '例：DNA')}</td><td>${inp(`${bp}.mix.${k}.amt`, m.amt, '例：1uL', '90px')}</td>
      <td><button type="button" class="small" data-fig="mix-del" data-path="${bp}" data-k="${k}">×</button></td></tr>`).join('')}</table>
    ${imgs.map((x, j) => gelImgEdHtml(x.g, x.p, `${idx}:${j}`, many ? { j, n: imgs.length, bp } : null)).join('')}
    <div class="row" style="margin-top:8px"><button type="button" class="small primary" data-fig="gimg-add" data-path="${bp}">＋ 泳動画像を追加</button>
      <span class="muted">${many ? '印刷では、入るだけ横に並べます（入らないときは次の行へ）。横に並べるには各画像の「表示の幅」を小さくしてください（2枚なら 48% くらい）。' : '1つのブロックに複数の泳動画像を入れられます。画像ごとにレーン名・目盛りを付けられます。'}</span></div>
`;
}
// 泳動画像1枚分の編集（画像・切り抜き・レーン・目盛り・上のラベルなど）
//   key: 画像を入れる先（"ブロック番号:画像番号"）、multi: 複数あるときの { j: 何枚目(0〜), n: 枚数, bp: ブロックのパス }
function gelImgEdHtml(b, bp, key, multi) {
  if (!Array.isArray(b.lanes)) { b.lanes = []; b.count = b.count || 8; resizeFig(b); }
  if (!b.grp_caps || typeof b.grp_caps !== 'object') b.grp_caps = {};
  const c = b.crop || { t: 0, b: 0, l: 0, r: 0 };
  const sl = (key, label, val, min, max) => `<label class="sl">${label}<input type="range" min="${min}" max="${max}" step="1" data-bind="${bp}.${key}" data-num="1" data-live="1" value="${val}"><span>${val}</span></label>`;
  const head = multi ? `<div class="gimg-h"><b>泳動画像 ${multi.j + 1}</b>
      <button type="button" class="small" data-fig="gimg-up" data-path="${multi.bp}" data-k="${multi.j}" ${multi.j === 0 ? 'disabled' : ''}>↑ 前へ</button>
      <button type="button" class="small" data-fig="gimg-down" data-path="${multi.bp}" data-k="${multi.j}" ${multi.j === multi.n - 1 ? 'disabled' : ''}>↓ 後へ</button>
      <button type="button" class="small danger" data-fig="gimg-del" data-path="${multi.bp}" data-k="${multi.j}">この画像を削除</button></div>` : '';
  return `<div class="${multi ? 'gimg-ed' : ''}">${head}
    <div class="row" style="margin-top:6px">表示の幅 ${inp(bp + '.width', b.width, '80', '44px')} %</div>
    <div class="imgdrop" data-imgdrop="${key}">${b.src ? '<span>別の画像に替えるときは、ここにドラッグ＆ドロップ</span>' : '<span>ここに泳動画像をドラッグ＆ドロップ（TIFF・PNG・JPEG など）</span>'}</div>
    <div class="row"><input type="file" accept="image/*,.tif,.tiff" data-act="img" data-i="${key}"></div>
    ${b.src ? `<div class="sliders">
      <b>傾き</b><label class="sl">回転<input type="range" min="-15" max="15" step="0.5" data-bind="${bp}.rot" data-num="1" data-live="1" value="${num(b.rot) || 0}"><span>${num(b.rot) || 0}</span></label>°
      　<b>拡大</b><label class="sl">ズーム<input type="range" min="100" max="300" step="10" data-bind="${bp}.zoom" data-num="1" data-live="1" value="${num(b.zoom) || 100}"><span>${num(b.zoom) || 100}</span></label>%
      　<b>反転</b><button type="button" class="small${b.flipx ? ' on' : ''}" data-fig="flipx" data-path="${bp}">左右</button> <button type="button" class="small${b.flipy ? ' on' : ''}" data-fig="flipy" data-path="${bp}">上下</button>
      <br><b>切り抜き</b>${sl('crop.t', '上', c.t, 0, 45)}${sl('crop.b', '下', c.b, 0, 45)}${sl('crop.l', '左', c.l, 0, 45)}${sl('crop.r', '右', c.r, 0, 45)}
      <br><b>明るさ</b>${sl('bright', '明るさ', b.bright || 100, 30, 300)}${sl('contrast', 'コントラスト', b.contrast || 100, 30, 300)}
      <button type="button" class="small" data-fig="reset-img" data-path="${bp}">傾き・ズーム・反転・切り抜き・明るさを元に戻す</button></div>
      ${gelCropPreviewHtml(b, bp)}
      ${gelPreviewHtml(b, bp)}` : ''}
    <div class="row" style="margin-top:6px">レーン数 <input type="number" min="1" max="30" data-bind="${bp}.count" data-num="1" data-resize="1" value="${b.lanes.length}" style="width:60px">
      <button type="button" class="small" data-fig="equalize" data-path="${bp}">最初と最後の間を等間隔にそろえる</button>
      <button type="button" class="small primary" data-fig="from-tubes" data-path="${bp}">チューブ図から名前を引き継ぐ</button></div>
    <table class="ed"><tr><th>レーン</th><th>上の記号（M, 1, 2…）</th><th>サンプル名（斜めに表示）</th></tr>
    ${b.lanes.map((l, k) => `<tr><td>${k + 1}</td><td>${inp(`${bp}.lanes.${k}.mark`, l.mark, '', '70px')}</td><td>${inp(`${bp}.lanes.${k}.name`, l.name, '例：1kb ladder')}</td></tr>`).join('')}</table>
    <div class="row" style="margin-top:6px"><b>マーカーの目盛り</b> 位置 <select data-bind="${bp}.mk_side" data-rerender="1"><option value="left" ${(b.mk_side || 'left') === 'left' ? 'selected' : ''}>左だけ</option><option value="both" ${b.mk_side === 'both' ? 'selected' : ''}>左右の両方</option><option value="right" ${b.mk_side === 'right' ? 'selected' : ''}>右だけ</option></select>
      単位 ${inp(bp + '.unit', b.unit, '(bp)', '60px')} を目盛りの <select data-bind="${bp}.unit_pos" data-rerender="1"><option value="top" ${b.unit_pos !== 'bottom' ? 'selected' : ''}>上</option><option value="bottom" ${b.unit_pos === 'bottom' ? 'selected' : ''}>下</option></select> に表示
      <button type="button" class="small" data-fig="mk-add" data-path="${bp}">＋ 目盛りを追加</button></div>
    <div class="row" style="margin-top:4px">ラダーのプリセット
      <select data-ladsel>${Object.entries(LADDER_PRESETS).map(([k, p]) => `<option value="${k}">${esc(p.name)}</option>`).join('')}</select>
      <button type="button" class="small primary" data-fig="mk-preset" data-path="${bp}">この目盛りをまとめて入れる</button>
      <span class="muted">入れたあと、オレンジの横線をドラッグして自分のゲルのバンド位置に合わせてください（太字＝目印バンド）</span></div>
    <table class="ed">${(b.markers || []).map((m, k) => `<tr><td>${inp(`${bp}.markers.${k}.label`, m.label, '例：1k', '80px')}</td><td>上から ${inp(`${bp}.markers.${k}.y`, m.y, '', '50px')} %</td>
      <td><button type="button" class="small" data-fig="mk-del" data-path="${bp}" data-k="${k}">×</button></td></tr>`).join('')}</table>
    <div class="row" style="margin-top:8px"><b>バンドの矢印＋ラベル</b>
      <button type="button" class="small" data-fig="arr-add" data-path="${bp}">＋ 矢印を追加</button>
      <span class="muted">上のプレビューで赤い印をドラッグして、目的のバンドに合わせてください</span></div>
    ${(b.arrows || []).length ? `<table class="ed"><tr><th>向き</th><th>ラベル</th><th></th></tr>
    ${b.arrows.map((a, k) => `<tr><td><select data-bind="${bp}.arrows.${k}.dir" data-rerender="1">${[['left', '◀ 左向き'], ['right', '右向き ▶'], ['up', '▲ 上向き'], ['down', '▼ 下向き']].map(([v, l]) => `<option value="${v}" ${(a.dir || 'left') === v ? 'selected' : ''}>${l}</option>`).join('')}</select></td>
      <td>${inp(`${bp}.arrows.${k}.label`, a.label, '例：目的バンド', '180px')}</td>
      <td><button type="button" class="small" data-fig="arr-del" data-path="${bp}" data-k="${k}">×</button></td></tr>`).join('')}</table>` : ''}
    <div class="row" style="margin-top:8px"><b>文字の大きさ（%）</b>
      目盛りの数字 ${inp(bp + '.mk_fs', b.mk_fs, '100', '50px')}
      レーンの記号 ${inp(bp + '.lane_fs', b.lane_fs, '100', '50px')}
      サンプル名 ${inp(bp + '.name_fs', b.name_fs, '100', '50px')}
      上のラベル ${inp(bp + '.grp_fs', b.grp_fs, '100', '50px')}
      サンプル名の向き ${nameRotSel(bp, b)}
      <span class="muted">目盛りの数字が重なるときは 70〜80 くらいに</span></div>
    <div class="row" style="margin-top:8px"><b>上のラベル（複数レーンをまとめて横線＋文字）</b>
      <button type="button" class="small" data-fig="grp-add" data-path="${bp}">＋ ラベルを追加</button>
      <span class="muted">例：1〜8 レーンの上に横線を引いて「サンプル名」、「℃」「濃度」など</span></div>
    ${(b.groups || []).length ? `<table class="ed"><tr><th>段（1＝いちばん下）</th><th>レーン</th><th>文字</th><th>横線</th><th></th></tr>
    ${b.groups.map((g, k) => `<tr><td><select data-bind="${bp}.groups.${k}.level" data-rerender="1">${[1, 2, 3].map(v => `<option value="${v}" ${(+g.level || 1) === v ? 'selected' : ''}>${v}</option>`).join('')}</select></td>
      <td><input type="number" min="1" max="${b.lanes.length}" data-bind="${bp}.groups.${k}.from" value="${esc(g.from ?? 1)}" style="width:52px"> 〜 <input type="number" min="1" max="${b.lanes.length}" data-bind="${bp}.groups.${k}.to" value="${esc(g.to ?? b.lanes.length)}" style="width:52px"></td>
      <td>${inp(`${bp}.groups.${k}.text`, g.text, '例：サンプル名、37℃、10 ng/uL')}</td>
      <td><input type="checkbox" data-bind="${bp}.groups.${k}.bar" ${g.bar !== false ? 'checked' : ''}></td>
      <td><button type="button" class="small" data-fig="grp-del" data-path="${bp}" data-k="${k}">×</button></td></tr>`).join('')}</table>` : ''}
    <div class="row" style="margin-top:6px"><b>左側の見出し</b>（「bp」のように、行の左に付ける文字）
      サンプル名の行 ${inp(bp + '.cap_names', b.cap_names, '例：サンプル', '100px')}
      レーン記号の行 ${inp(bp + '.cap_marks', b.cap_marks, '例：Lane', '80px')}
      ${[...new Set((b.groups || []).map(g => +g.level || 1))].sort().map(lv => `上のラベル段${lv} ${inp(`${bp}.grp_caps.${lv}`, (b.grp_caps || {})[lv], '例：濃度(uL)', '100px')}`).join(' ')}</div>
  </div>`;
}
// 図のボタン操作。true を返したら描き直す
function figAction(doc, t) {
  const b = getPath(doc, t.dataset.path);
  if (!b) return false;
  switch (t.dataset.fig) {
    case 'marks-num': b.tubes.forEach((x, k) => { x.mark = String(k + 1); }); return true;
    case 'equalize': equalizeLanes(b); return true;
    case 'reset-img': b.crop = { t: 0, b: 0, l: 0, r: 0 }; b.rot = 0; b.zoom = 100; b.flipx = false; b.flipy = false; b.bright = 100; b.contrast = 100; return true;
    case 'flipx': b.flipx = !b.flipx; return true;
    case 'flipy': b.flipy = !b.flipy; return true;
    case 'mk-add': (b.markers = b.markers || []).push({ label: '', y: 50 }); return true;
    case 'mk-preset': {
      const sel = t.closest('.row') && t.closest('.row').querySelector('select[data-ladsel]');
      const p = LADDER_PRESETS[sel ? sel.value : 'DM3200'];
      if (!p) return false;
      if ((b.markers || []).filter(m => m.label).length && !confirm(`今の目盛りを、${p.name.split('（')[0]} の目盛り（${p.bands.length}本）に置き換えますか？`)) return false;
      b.unit = p.unit;
      b.markers = ladderMarkers(p);
      toast(`${p.name.split('（')[0]} の目盛り（${p.bands.length}本）を入れました。線をドラッグしてゲルに合わせてください`);
      return true;
    }
    case 'mix-add': (b.mix = b.mix || clone(DEFAULT_GEL_MIX)).push({ name: '', amt: '' }); return true;
    case 'mix-del': b.mix.splice(+t.dataset.k, 1); return true;
    case 'mix-reset': b.mix = clone(DEFAULT_GEL_MIX); return true;
    case 'gel-add': (b.gel = b.gel || clone(DEFAULT_GEL_RECIPE)).push({ name: '', amt: '', unit: '', ref: '' }); return true;
    case 'gel-del': b.gel.splice(+t.dataset.k, 1); return true;
    case 'gel-reset': b.gel = clone(DEFAULT_GEL_RECIPE); return true;
    case 'gib-add': ensureGibson(b); b.sets[+t.dataset.si].frags.push({ name: '', bp: '', conc: '', ratio: '' }); return true;
    case 'gib-del': ensureGibson(b); b.sets[+t.dataset.si].frags.splice(+t.dataset.k, 1); return true;
    case 'set-add': ensureGibson(b); b.sets.push(gibNewSet()); return true;
    case 'set-del': ensureGibson(b); if (b.sets.length > 1) b.sets.splice(+t.dataset.si, 1); return true;
    case 'gmm-add': (b.mm = b.mm || DEFAULT_GIB_MM()).rows.push({ name: '', kind: 'calc', per1: '', unit: 'uL', note: '' }); return true;
    case 'gmm-del': b.mm.rows.splice(+t.dataset.k, 1); return true;
    case 'gmm-reset': b.mm = DEFAULT_GIB_MM(); return true;
    case 'cul-samp-add': cultNorm(b); b.samples.push(cultNewSample('サンプル' + (b.samples.length + 1))); return true;
    case 'cul-samp-del': b.samples.splice(+t.dataset.k, 1); if (!b.samples.length) b.samples.push(cultNewSample('サンプル1')); return true;
    case 'cul-tp-add': b.samples[+t.dataset.si].tps.push({ time: '', od: '' }); return true;
    case 'cul-tp-del': { const s = b.samples[+t.dataset.si]; s.tps.splice(+t.dataset.k, 1); if (!s.tps.length) s.tps.push({ time: '', od: '' }); return true; }
    case 'cul-abx-add': cultNorm(b); b.abx.push({ name: '', stock: '', final: '' }); return true;
    case 'cul-abx-del': b.abx.splice(+t.dataset.k, 1); return true;
    case 'mk-del': b.markers.splice(+t.dataset.k, 1); return true;
    case 'arr-add': (b.arrows = b.arrows || []).push({ x: 60, y: 45, dir: 'left', label: '' }); return true;
    case 'arr-del': b.arrows.splice(+t.dataset.k, 1); return true;
    case 'grp-add': (b.groups = b.groups || []).push({ level: 1, from: 1, to: b.lanes.length, text: '', bar: true }); return true;
    case 'grp-del': b.groups.splice(+t.dataset.k, 1); return true;
    case 'gimg-add': editGelImages(b, L => L.push(newGelImg())); return true;
    case 'gimg-del': {
      const k = +t.dataset.k;
      const g = k === 0 ? b : (b.more || [])[k - 1];
      if (g && g.src && !confirm(`泳動画像 ${k + 1} を削除しますか？（この画像のレーン名・目盛りも消えます）`)) return false;
      editGelImages(b, L => L.splice(k, 1)); return true;
    }
    case 'gimg-up': case 'gimg-down': {
      const k = +t.dataset.k, k2 = t.dataset.fig === 'gimg-up' ? k - 1 : k + 1;
      editGelImages(b, L => { if (L[k2]) [L[k], L[k2]] = [L[k2], L[k]]; }); return true;
    }
    case 'from-tubes': {
      const gi = doc.blocks.indexOf(b);
      const before = doc.blocks.slice(0, gi).filter(x => x.type === 'tubes');
      const tb = before.length ? before[before.length - 1] : doc.blocks.find(x => x.type === 'tubes');
      if (!tb) { alert('この書面にチューブ配置図がありません。先にチューブ配置図ブロックを作ってください。'); return false; }
      const src = tb.tubes.filter(x => x.kind !== 'e').map(x => x.name || x.mark);
      const isM = l => /^(M|マーカー|marker|ladder)$/i.test(stripMarks(l.mark).trim());
      let targets = b.lanes.filter(l => !isM(l));
      if (targets.length < src.length) {
        const need = b.lanes.length + (src.length - targets.length);
        if (!confirm(`チューブ ${src.length} 本分の名前を入れるには、レーンが ${need} 本必要です。レーン数を ${need} にしますか？`)) return false;
        b.count = need; resizeFig(b); targets = b.lanes.filter(l => !isM(l));
      }
      src.forEach((nm, k) => { targets[k].name = nm; });
      toast(`チューブ図から ${src.length} 本分の名前を引き継ぎました`);
      return true;
    }
  }
  return false;
}
// 泳動画像のレーン線・目盛り線のドラッグ
function bindGelDrag(root, doc, onDone) {
  root.querySelectorAll('[data-drag]').forEach(h => {
    h.onpointerdown = e => {
      e.preventDefault();
      const box = h.closest('.g-img').getBoundingClientRect();
      const b = getPath(doc, h.dataset.path), k = +h.dataset.k;
      h.setPointerCapture(e.pointerId);
      h.onpointermove = ev => {
        if (h.dataset.drag === 'lane') { const x = Math.min(1, Math.max(0, (ev.clientX - box.left) / box.width)); b.lanes[k].x = Math.round(x * 1000) / 1000; h.style.left = x * 100 + '%'; }
        else if (h.dataset.drag === 'arrow') { const x = Math.min(100, Math.max(0, (ev.clientX - box.left) / box.width * 100)), y = Math.min(100, Math.max(0, (ev.clientY - box.top) / box.height * 100)); b.arrows[k].x = Math.round(x * 10) / 10; b.arrows[k].y = Math.round(y * 10) / 10; h.style.left = x + '%'; h.style.top = y + '%'; }
        else { const y = Math.min(100, Math.max(0, (ev.clientY - box.top) / box.height * 100)); b.markers[k].y = Math.round(y * 10) / 10; h.style.top = y + '%'; }
      };
      h.onpointerup = () => { h.onpointermove = null; h.onpointerup = null; onDone(); };
    };
  });
  bindCropDrag(root, doc, onDone);
}
// 切り抜き枠（白い枠）のドラッグ：中＝移動、角・辺＝範囲変更
function bindCropDrag(root, doc, onDone) {
  const cl = v => Math.max(0, Math.min(95, Math.round(v * 10) / 10));
  root.querySelectorAll('[data-crop]').forEach(h => {
    h.onpointerdown = e => {
      e.preventDefault(); e.stopPropagation();
      const box = h.closest('.g-img').getBoundingClientRect();
      const b = getPath(doc, h.dataset.path), kind = h.dataset.crop;
      const s0 = { ...(b.crop || { t: 0, b: 0, l: 0, r: 0 }) }, sx = e.clientX, sy = e.clientY;
      const rect = h.classList.contains('crop-rect') ? h : h.closest('.crop-rect');
      h.setPointerCapture(e.pointerId);
      h.onpointermove = ev => {
        const px = (ev.clientX - box.left) / box.width * 100, py = (ev.clientY - box.top) / box.height * 100;
        const dx = (ev.clientX - sx) / box.width * 100, dy = (ev.clientY - sy) / box.height * 100;
        const c = { ...s0 };
        if (kind === 'move') {
          let l = cl(s0.l + dx), r = cl(s0.r - dx), t = cl(s0.t + dy), bo = cl(s0.b - dy);
          if (l + r > 98 || Math.abs((l + r) - (s0.l + s0.r)) > 0.6) { l = s0.l; r = s0.r; }   // 幅は保つ
          if (t + bo > 98 || Math.abs((t + bo) - (s0.t + s0.b)) > 0.6) { t = s0.t; bo = s0.b; }
          c.l = l; c.r = r; c.t = t; c.b = bo;
        } else {
          if (kind.includes('w')) c.l = cl(Math.min(px, 100 - s0.r - 3));
          if (kind.includes('e')) c.r = cl(Math.min(100 - px, 100 - s0.l - 3));
          if (kind.includes('n')) c.t = cl(Math.min(py, 100 - s0.b - 3));
          if (kind.includes('s')) c.b = cl(Math.min(100 - py, 100 - s0.t - 3));
        }
        b.crop = c;
        if (rect) { rect.style.left = c.l + '%'; rect.style.top = c.t + '%'; rect.style.width = (100 - c.l - c.r) + '%'; rect.style.height = (100 - c.t - c.b) + '%'; }
      };
      h.onpointerup = () => { h.onpointermove = null; h.onpointerup = null; onDone(); };
    };
  });
}
// 画像ファイルかどうか（TIFF は種類が空で来ることがあるので拡張子でも判断）
const IMG_EXT = /\.(tiff?|png|jpe?g|gif|bmp|webp)$/i;
const isImageFile = f => /^image\//.test(f.type || '') || IMG_EXT.test(f.name || '');
const isTiff = f => /tiff/i.test(f.type || '') || /\.tiff?$/i.test(f.name || '');
const IMG_MAX = 2400;   // 長い辺がこれより大きい画像は縮めて保存（データが重くならないように）
function canvasToUrl(cv, preferPng) {
  const png = cv.toDataURL('image/png');
  if (preferPng && png.length < 4.5e6) return png;
  return cv.toDataURL('image/jpeg', 0.92);
}
// TIFF を読み取って PNG にする（16ビットの白黒は明るさを自動で整える）
async function tiffToCanvas(file) {
  await loadScript('/vendor/utif/pako_inflate.min.js');
  await loadScript('/vendor/utif/UTIF.js');
  const buf = await file.arrayBuffer();
  const ifds = UTIF.decode(buf);
  let best = null;
  for (const ifd of ifds) {
    try { UTIF.decodeImage(buf, ifd, ifds); } catch (e) { continue; }
    if (ifd.width && (!best || ifd.width * ifd.height > best.width * best.height)) best = ifd;
  }
  if (!best) throw new Error('TIFF の中に画像が見つかりませんでした');
  const w = best.width, h = best.height;
  const bps = best.t258 ? best.t258[0] : 1, spp = best.t277 ? best.t277[0] : 1, intp = best.t262 ? best.t262[0] : 2;
  let rgba;
  if (bps === 16 && (spp === 1 || spp === 3 || spp === 4)) {
    // 16ビット：少し外れた明るさ（上下0.1%）を除いて 0〜255 に広げる
    const d = best.data, n = w * h, hist = new Uint32Array(65536);
    const val = (pix, c) => d[(pix * spp + c) * 2] | (d[(pix * spp + c) * 2 + 1] << 8);
    for (let k = 0; k < n; k++) hist[val(k, 0)]++;
    let lo = 0, hi = 65535, acc = 0;
    for (; lo < 65535; lo++) { acc += hist[lo]; if (acc > n * 0.001) break; }
    acc = 0;
    for (; hi > 0; hi--) { acc += hist[hi]; if (acc > n * 0.001) break; }
    if (hi <= lo) { lo = 0; hi = 65535; }
    const scale = 255 / (hi - lo);
    rgba = new Uint8ClampedArray(n * 4);
    for (let k = 0; k < n; k++) {
      for (let c = 0; c < 3; c++) {
        let v = (val(k, spp === 1 ? 0 : c) - lo) * scale;
        if (intp === 0) v = 255 - v;
        rgba[k * 4 + c] = v;
      }
      rgba[k * 4 + 3] = 255;
    }
  } else {
    rgba = new Uint8ClampedArray(UTIF.toRGBA8(best).buffer);
  }
  const cv = document.createElement('canvas');
  cv.width = w; cv.height = h;
  cv.getContext('2d').putImageData(new ImageData(rgba, w, h), 0, 0);
  return cv;
}
function loadImg(src) { return new Promise((ok, ng) => { const im = new Image(); im.onload = () => ok(im); im.onerror = () => ng(new Error('画像を表示できませんでした')); im.src = src; }); }
// 画像ファイル → 保存用のデータ（必要なら縮小）
async function fileToImage(file) {
  let cv;
  if (isTiff(file)) cv = await tiffToCanvas(file);
  else {
    const url = await new Promise((ok, ng) => { const fr = new FileReader(); fr.onload = () => ok(fr.result); fr.onerror = ng; fr.readAsDataURL(file); });
    const im = await loadImg(url);
    if (Math.max(im.naturalWidth, im.naturalHeight) <= IMG_MAX) return { src: url, w: im.naturalWidth, h: im.naturalHeight };
    cv = document.createElement('canvas'); cv.width = im.naturalWidth; cv.height = im.naturalHeight;
    cv.getContext('2d').drawImage(im, 0, 0);
  }
  const r = Math.min(1, IMG_MAX / Math.max(cv.width, cv.height));
  if (r < 1) {
    const c2 = document.createElement('canvas');
    c2.width = Math.round(cv.width * r); c2.height = Math.round(cv.height * r);
    const g = c2.getContext('2d'); g.imageSmoothingQuality = 'high'; g.drawImage(cv, 0, 0, c2.width, c2.height);
    cv = c2;
  }
  return { src: canvasToUrl(cv, isTiff(file) || /png/i.test(file.type || '')), w: cv.width, h: cv.height };
}
// 画像を入れる（画像ブロック・泳動画像ブロック共通）
function makeImageSetter(doc, after) {
  return async (i, file) => {
    if (!isImageFile(file)) { alert('画像ファイル（TIFF・PNG・JPEG など）を選んでください。'); return; }
    let r;
    try { if (isTiff(file)) toast('TIFF を読み取り中…'); r = await fileToImage(file); }
    catch (e) { alert('画像を読み取れませんでした: ' + e.message); return; }
    // i：ブロック番号、または泳動画像なら "ブロック番号:画像番号"（0＝1枚目）
    const [bi, gi] = String(i).split(':');
    const blk = doc.blocks[+bi];
    const b = blk && +gi > 0 ? (blk.more || [])[+gi - 1] : blk;
    if (!b) return;
    b.src = r.src;
    if (blk.type === 'gel' && b !== blk) { b.nw = r.w; b.nh = r.h; b.crop = { t: 0, b: 0, l: 0, r: 0 }; }
    if (b.type === 'gel') { b.nw = r.w; b.nh = r.h; b.crop = { t: 0, b: 0, l: 0, r: 0 }; }
    after();
  };
}
// data-bind の入力を反映（図の編集パネル用。プロトコル編集・記録の入力で共通）
function applyBind(doc, t) {
  let v = t.type === 'checkbox' ? t.checked : t.value;
  if (t.dataset.num && v !== '') v = +v;
  setPath(doc, t.dataset.bind, v);
  if (t.dataset.live) { const s = t.parentNode.querySelector('span'); if (s) s.textContent = t.value; }
  if (t.dataset.resize) resizeFig(getPath(doc, figPathOf(t.dataset.bind)));
}
// 入力欄のパス → 図（ブロック、または2枚目以降の泳動画像 blocks.N.more.K）のパス
function figPathOf(bind) {
  const m = String(bind).match(/^blocks\.\d+(?:\.more\.\d+)?/);
  return m ? m[0] : bind.split('.').slice(0, 2).join('.');
}
function refreshGelPreview(root, doc, t) {
  const bp = figPathOf(t.dataset.bind);
  const b = getPath(doc, bp);
  // 切り抜きのスライダーを動かしたら、調整プレビューの白い枠も合わせる
  const rect = root.querySelector(`.gel-crop[data-path="${bp}"] .crop-rect`);
  if (rect && b && b.crop) { const c = b.crop; rect.style.left = c.l + '%'; rect.style.top = c.t + '%'; rect.style.width = (100 - c.l - c.r) + '%'; rect.style.height = (100 - c.t - c.b) + '%'; }
  const pv = root.querySelector(`.gel-prev[data-path="${bp}"]`);
  if (!pv) return;
  pv.outerHTML = gelPreviewHtml(b, bp).replace(/<div class="muted">[\s\S]*$/, '');
  return true;
}


// ============================================================
// 注意点・考え方（タグで分類・検索。プロトコルのタグと連動して自動表示）
// ============================================================
const normSearch = s => String(s || '').normalize('NFKC').toLowerCase();
const normTag = t => String(t || '').normalize('NFKC').trim().replace(/^[#＃]+/, '').trim();
async function refreshTagList() {
  let dl = document.getElementById('taglist-dl');
  if (!dl) { dl = document.createElement('datalist'); dl.id = 'taglist-dl'; document.body.appendChild(dl); }
  try { const tags = await quietGet('tags'); dl.innerHTML = tags.map(t => `<option value="${esc(t.tag)}">`).join(''); } catch (e) { /* 無視 */ }
}
function tagChip(t, extra = '') { return `<span class="tagchip" ${extra}>#${esc(t)}</span>`; }
function tagBoxHtml(tags) {
  return `<span class="tagbox">${(tags || []).map((t, k) => `<span class="tagchip">#${esc(t)}<button type="button" class="tx" data-tagdel="${k}" title="このタグを外す">×</button></span>`).join('')}<input type="text" class="taginp" list="taglist-dl" placeholder="タグを入力して Enter"></span>`;
}
// タグ入力欄の動き。getTags()/setTags(arr) でデータとつなぐ
function bindTagBox(box, getTags, setTags, onChange) {
  if (!box) return;
  const redraw = () => {
    if (!box.isConnected) return;
    const nb = document.createElement('span'); nb.innerHTML = tagBoxHtml(getTags());
    const fresh = nb.firstChild; box.replaceWith(fresh); bindTagBox(fresh, getTags, setTags, onChange); fresh.querySelector('.taginp').focus();
  };
  const inpEl = box.querySelector('.taginp');
  const add = () => {
    if (!box.isConnected) return false;
    const parts = inpEl.value.split(/[,、，\s]+/).map(normTag).filter(Boolean);
    inpEl.value = '';
    if (!parts.length) return false;
    const tags = getTags().slice();
    for (const t of parts) if (!tags.includes(t)) tags.push(t);
    setTags(tags); onChange(); redraw();
    return true;
  };
  inpEl.addEventListener('keydown', e => {
    if (e.isComposing) return;
    if (e.key === 'Enter' || e.key === ',' || e.key === '、') { e.preventDefault(); add(); }
    else if (e.key === 'Backspace' && !inpEl.value && getTags().length) { setTags(getTags().slice(0, -1)); onChange(); redraw(); }
  });
  inpEl.addEventListener('change', () => { if (inpEl.value.trim()) add(); });
  box.querySelectorAll('[data-tagdel]').forEach(b => b.onclick = () => { const t = getTags().slice(); t.splice(+b.dataset.tagdel, 1); setTags(t); onChange(); redraw(); });
}
function noteBodyHtml(n) { return `<div class="sheet notebody">${renderText(n.data.body || '', { mode: 'print', chem: true })}</div>`; }
function noteCardHtml(n, { actions = true, pick = false, open = true } = {}) {
  const d = n.data;
  return `<div class="notecard${d.important ? ' imp' : ''}" data-note="${n.id}">
    <div class="nc-head">${pick ? `<input type="checkbox" class="nc-pick" data-pick="${n.id}" title="書面に追加するものを選ぶ">` : ''}
      ${d.important ? '<span class="nc-star">★重要</span>' : ''}<span class="nc-title">${inlineFmt(d.title || '（題名なし）', { mode: 'print', chem: true })}</span>
      <span class="nc-tags">${(d.tags || []).map(t => tagChip(t, `data-tagfilter="${esc(t)}"`)).join('')}</span>
      ${actions ? `<span class="spacer"></span><button class="small" data-nedit="${n.id}">編集</button><button class="small danger" data-ndel="${n.id}">削除</button>` : ''}</div>
    ${open ? noteBodyHtml(n) : ''}</div>`;
}
function openNoteEditor(note, onSaved) {
  const isNew = !note;
  const d = note ? clone(note.data) : { title: '', body: '', tags: [], important: false };
  let base = note ? note.updated : null;
  const bg = document.createElement('div');
  bg.className = 'modal-bg';
  bg.innerHTML = `<div class="modal meta" style="width:min(1000px,calc(96vw / var(--z)))"><h3 style="margin-top:0">${isNew ? '新しい注意点' : '注意点の編集'}</h3>
    <div class="row">題名 <input type="text" data-f="title" value="${esc(d.title)}" placeholder="例：DMSOは一気に入れない" style="flex:1;min-width:260px">
      <label><input type="checkbox" data-f="important" ${d.important ? 'checked' : ''}> ★重要</label></div>
    <div class="row" style="margin-top:8px">タグ <span id="ne-tags">${tagBoxHtml(d.tags)}</span></div>
    <div class="ne-grid"><div>${markupBar()}<textarea data-f="body" rows="12" placeholder="注意点や考え方の本文。書式（太字・赤字・可変欄など）も使えます。">${esc(d.body)}</textarea></div>
      <div><div class="muted">表示イメージ</div><div id="ne-pv"></div></div></div>
    <div class="row" style="margin-top:12px"><span class="spacer"></span><button data-x>閉じる</button><button class="primary" data-ok>保存</button></div></div>`;
  document.body.appendChild(bg);
  bindMarkupBar(bg);
  const pv = bg.querySelector('#ne-pv');
  const draw = () => { pv.innerHTML = noteBodyHtml({ data: d }); };
  draw();
  let changed = false;
  bg.addEventListener('input', e => {
    const f = e.target.dataset.f;
    if (!f) return;
    d[f] = e.target.type === 'checkbox' ? e.target.checked : e.target.value;
    changed = true; if (f === 'body') draw();
  });
  bg.addEventListener('change', e => { if (e.target.dataset.f === 'important') { d.important = e.target.checked; changed = true; } });
  bindTagBox(bg.querySelector('#ne-tags .tagbox'), () => d.tags, t => { d.tags = t; }, () => { changed = true; });
  bg.querySelector('[data-x]').onclick = () => { if (!changed || confirm('保存していない変更があります。閉じますか？')) bg.remove(); };
  bg.querySelector('[data-ok]').onclick = async () => {
    const pending = bg.querySelector('.taginp');
    if (pending && pending.value.trim()) { for (const t of pending.value.split(/[,、，\s]+/).map(normTag).filter(Boolean)) if (!d.tags.includes(t)) d.tags.push(t); }
    if (!d.title.trim()) { alert('題名を入力してください。'); return; }
    if (isNew) await api.send('POST', 'notes', { data: d });
    else { const u = await putWithCheck('notes/' + note.id, d, base); if (!u) return; base = u; }
    bg.remove(); toast('注意点を保存しました'); refreshTagList(); onSaved && onSaved();
  };
}
function openTagManager(onDone) {
  const bg = document.createElement('div');
  bg.className = 'modal-bg';
  const draw = async () => {
    const tags = await api.get('tags');
    bg.innerHTML = `<div class="modal"><h3 style="margin-top:0">タグの整理</h3>
      <p class="muted">タグの名前を変えると、そのタグが付いた注意点・プロトコル・記録のすべてが一緒に変わります。同じ名前のタグに変えると1つにまとまります。削除すると、すべてからそのタグが外れます（注意点やプロトコル自体は消えません）。<br>新しいタグは、注意点やプロトコルの「タグ」欄に入力すると作られます。</p>
      ${tags.length ? `<table class="list"><tr><th>タグ</th><th>注意点</th><th>プロトコル</th><th>新しい名前</th><th></th></tr>
      ${tags.map((t, k) => `<tr><td>${tagChip(t.tag)}</td><td>${t.notes}件</td><td>${t.protocols}件</td>
        <td><input type="text" data-rn="${k}" value="${esc(t.tag)}" style="width:160px"></td>
        <td style="white-space:nowrap"><button class="small" data-rename="${k}">名前を変える</button> <button class="small danger" data-del="${k}">削除</button></td></tr>`).join('')}</table>` : '<p>まだタグはありません。</p>'}
      <div class="row" style="margin-top:12px"><span class="spacer"></span><button data-x>閉じる</button></div></div>`;
    bg.onclick = async e => {
      const t = e.target;
      if (t.dataset.x !== undefined) { bg.remove(); onDone && onDone(); return; }
      const k = t.dataset.rename ?? t.dataset.del;
      if (k === undefined) return;
      const from = tags[+k].tag;
      let to = '';
      if (t.dataset.rename !== undefined) {
        to = normTag(bg.querySelector(`[data-rn="${k}"]`).value);
        if (!to || to === from) return;
      } else if (!confirm(`タグ「#${from}」を、すべての注意点・プロトコル・記録から外しますか？`)) return;
      const r = await api.send('POST', 'tags/rename', { from, to });
      toast(to ? `「#${from}」→「#${to}」（${r.changed}件）` : `「#${from}」を外しました（${r.changed}件）`);
      refreshTagList(); draw();
    };
  };
  document.body.appendChild(bg);
  draw();
}
function matchNotes(notes, tags) {
  const set = new Set((tags || []).map(normSearch));
  return notes.filter(n => (n.data.tags || []).some(t => set.has(normSearch(t))))
    .sort((a, b) => (b.data.important ? 1 : 0) - (a.data.important ? 1 : 0));
}
// 選んだ注意点を書面の末尾に「【注意点】」として追加
function insertNotesIntoDoc(doc, notes) {
  if (!notes.length) return;
  const has = doc.blocks.some(b => b.type === 'heading' && stripMarks(b.text) === '注意点');
  if (!has) doc.blocks.push({ type: 'heading', style: '【】', text: '注意点', extra: '' });
  const lines = [];
  notes.forEach((n, i) => {
    if (i) lines.push('');
    lines.push(`${n.data.important ? '!!★!!' : '・'}**${n.data.title}**`);
    for (const l of String(n.data.body || '').split('\n')) lines.push(l.trim() ? '　' + l : '');
  });
  doc.blocks.push({ type: 'text', text: lines.join('\n') });
}
// 記録・プロトコル編集の上に出す「この実験の注意点」
async function notesPanel(el, tags, onInsert, { label = 'この実験の注意点', target = '書面' } = {}) {
  if (!el) return;
  let notes;
  try { notes = await quietGet('notes'); } catch (e) { el.innerHTML = ''; return; }
  const hit = matchNotes(notes, tags);
  const tagTxt = (tags || []).length ? tags.map(t => tagChip(t)).join(' ') : '';
  if (!(tags || []).length) {
    el.innerHTML = `<div class="notes-panel empty no-print">プロトコルにタグ（例：PCR、無菌操作）を付けると、同じタグの注意点がここに自動で出ます。<a href="#/notes">注意点・考え方を見る</a></div>`;
    return;
  }
  if (!hit.length) {
    el.innerHTML = `<div class="notes-panel empty no-print">${tagTxt} のタグが付いた注意点はまだありません。<a href="#/notes">注意点を書く</a></div>`;
    return;
  }
  const imp = hit.filter(n => n.data.important).length;
  el.innerHTML = `<details class="notes-panel no-print" open><summary>${esc(label)}（${hit.length}件${imp ? `・★重要 ${imp}件` : ''}）　${tagTxt}</summary>
    <div class="np-list">${hit.map(n => noteCardHtml(n, { actions: false, pick: true })).join('')}</div>
    <div class="row"><button class="small primary" data-np-insert>選んだ注意点を${esc(target)}の末尾に追加</button>
      <span class="muted">チェックを入れたものが「【注意点】」として${esc(target)}に追加されます。追加した後は自由に直せます。</span></div></details>`;
  el.querySelector('[data-np-insert]').onclick = () => {
    const ids = [...el.querySelectorAll('[data-pick]:checked')].map(c => +c.dataset.pick);
    if (!ids.length) { alert('追加する注意点にチェックを入れてください。'); return; }
    onInsert(hit.filter(n => ids.includes(n.id)));
    el.querySelectorAll('[data-pick]:checked').forEach(c => { c.checked = false; });
    toast(`${ids.length} 件を${target}に追加しました`);
  };
}
// プロトコルのメモ欄 → 注意点
function splitMemo(text) {
  const segs = [];
  let cur = null;
  for (const raw of String(text || '').split('\n')) {
    const pl = stripMarks(raw).trim();
    const m = pl.length <= 60 && pl.match(/^(?:〈([^〉]+)〉|【([^】]+)】|<([^>]+)>|●\s*(.+))(.*)$/);
    if (m) {
      cur = { title: (m[1] || m[2] || m[3] || m[4] || '').replace(/__|\*\*/g, '').trim(), lines: [] };
      const rest = (m[5] || '').trim();
      if (rest) cur.lines.push(rest);
      segs.push(cur);
    } else {
      if (!cur) { cur = { title: '', lines: [] }; segs.push(cur); }
      cur.lines.push(raw);
    }
  }
  return segs.map(s => ({ title: s.title, body: s.lines.join('\n').replace(/^\n+|\n+$/g, '') })).filter(s => s.title || s.body.trim());
}
function openMemoToNotes(doc, onDone) {
  const memo = (doc.memo || {}).text || '';
  if (!memo.trim()) { alert('メモ欄が空です。'); return; }
  const tags0 = (doc.tags && doc.tags.length) ? doc.tags.slice() : (doc.name ? [normTag(doc.name)] : []);
  const segs = splitMemo(memo);
  const bg = document.createElement('div');
  bg.className = 'modal-bg';
  bg.innerHTML = `<div class="modal meta"><h3 style="margin-top:0">メモを注意点に移す</h3>
    <div class="row"><label><input type="radio" name="mm" value="split" ${segs.length > 1 ? 'checked' : ''}> 見出しごとに分ける（${segs.length}件）</label>
      <label><input type="radio" name="mm" value="one" ${segs.length > 1 ? '' : 'checked'}> 1件にまとめる</label></div>
    <div class="row" style="margin-top:8px">付けるタグ <span id="mm-tags">${tagBoxHtml(tags0)}</span></div>
    <p class="muted">見出しは〈 〉【 】● で始まる行を使います。登録した後に、注意点のページでいつでも直せます。</p>
    <div class="np-list" id="mm-pv"></div>
    <div class="row" style="margin-top:12px"><label><input type="checkbox" id="mm-clear"> 登録したらメモ欄を空にする</label><span class="spacer"></span><button data-x>やめる</button><button class="primary" data-ok>注意点として登録</button></div></div>`;
  document.body.appendChild(bg);
  let tags = tags0;
  const list = () => {
    const mode = bg.querySelector('input[name=mm]:checked').value;
    const base = doc.name || doc.title || 'メモ';
    return mode === 'one' ? [{ title: `${base}のメモ`, body: memo }] : segs.map((s, i) => ({ title: s.title || `${base}のメモ${i ? i + 1 : ''}`, body: s.body }));
  };
  const draw = () => { bg.querySelector('#mm-pv').innerHTML = list().map((x, i) => noteCardHtml({ id: i, data: { ...x, tags } }, { actions: false, open: false })).join(''); };
  draw();
  bg.querySelectorAll('input[name=mm]').forEach(r => r.onchange = draw);
  bindTagBox(bg.querySelector('#mm-tags .tagbox'), () => tags, t => { tags = t; }, draw);
  bg.querySelector('[data-x]').onclick = () => bg.remove();
  bg.querySelector('[data-ok]').onclick = async () => {
    const items = list();
    for (const x of items) await api.send('POST', 'notes', { data: { title: x.title, body: x.body, tags, important: false } });
    const clear = bg.querySelector('#mm-clear').checked;
    bg.remove();
    toast(`${items.length} 件を注意点に登録しました`);
    refreshTagList();
    onDone(clear);
  };
}
// 注意点のページ
let notesState = { q: '', tags: [], imp: false };
async function viewNotes() {
  $app.onclick = null;
  const notes = await api.get('notes');
  refreshTagList();
  const counts = {};
  notes.forEach(n => (n.data.tags || []).forEach(t => { counts[t] = (counts[t] || 0) + 1; }));
  const tagNames = Object.keys(counts).sort((a, b) => a.localeCompare(b, 'ja'));
  notesState.tags = notesState.tags.filter(t => counts[t]);
  const q = normSearch(notesState.q).split(/\s+/).filter(Boolean);
  const shown = notes.filter(n => {
    const d = n.data;
    if (notesState.imp && !d.important) return false;
    if (notesState.tags.some(t => !(d.tags || []).includes(t))) return false;
    const hay = normSearch([d.title, stripMarks(d.body || ''), (d.tags || []).join(' ')].join(' '));
    return q.every(w => hay.includes(w));
  }).sort((a, b) => (b.data.important ? 1 : 0) - (a.data.important ? 1 : 0));
  $app.innerHTML = `<div class="row"><h2>注意点・考え方</h2><span class="spacer"></span>
      <button id="tagman">タグの整理</button> <button class="primary" id="newnote">＋ 新しい注意点</button></div>
    <div class="card"><div class="row"><input type="text" id="nq" value="${esc(notesState.q)}" placeholder="検索（題名・本文・タグ。スペースで区切ると全部を含むものだけ）" style="flex:1;min-width:280px;font-size:15px;padding:8px">
      <label><input type="checkbox" id="nimp" ${notesState.imp ? 'checked' : ''}> ★重要だけ</label></div>
      <div class="tagrow">${tagNames.length ? tagNames.map(t => `<span class="tagchip big${notesState.tags.includes(t) ? ' on' : ''}" data-tagfilter="${esc(t)}">#${esc(t)} <small>${counts[t]}</small></span>`).join('') : '<span class="muted">タグはまだありません。注意点にタグを付けるとここに並び、クリックで絞り込めます。</span>'}
      ${notesState.tags.length ? '<button class="small" id="tagclear">絞り込みを解除</button>' : ''}</div></div>
    <div class="muted" style="margin:0 0 8px">${shown.length} 件${notes.length !== shown.length ? `（全 ${notes.length} 件中）` : ''}</div>
    <div id="nlist">${shown.length ? shown.map(n => noteCardHtml(n)).join('') : `<div class="card muted">${notes.length ? '条件に合う注意点はありません。' : 'まだ注意点はありません。「＋ 新しい注意点」から書くか、プロトコル編集画面のメモ欄から移せます。'}</div>`}</div>`;
  const nq = document.getElementById('nq');
  onSearchInput(nq, () => { notesState.q = nq.value; const pos = nq.selectionStart; viewNotes().then(() => { const n2 = document.getElementById('nq'); n2.focus(); n2.setSelectionRange(pos, pos); }); }, 300);
  document.getElementById('nimp').onchange = e => { notesState.imp = e.target.checked; viewNotes(); };
  document.getElementById('newnote').onclick = () => openNoteEditor(null, viewNotes);
  document.getElementById('tagman').onclick = () => openTagManager(viewNotes);
  const tc = document.getElementById('tagclear'); if (tc) tc.onclick = () => { notesState.tags = []; viewNotes(); };
  $app.onclick = async e => {
    const el = e.target.closest('[data-tagfilter],[data-nedit],[data-ndel]');
    if (!el) return;
    if (el.dataset.tagfilter) {
      const tg = el.dataset.tagfilter;
      notesState.tags = notesState.tags.includes(tg) ? notesState.tags.filter(x => x !== tg) : [...notesState.tags, tg];
      viewNotes();
    } else if (el.dataset.nedit) {
      const n = await api.get('notes/' + el.dataset.nedit); openNoteEditor(n, viewNotes);
    } else if (el.dataset.ndel) {
      const n = notes.find(x => x.id === +el.dataset.ndel);
      if (confirm(`注意点「${n ? n.data.title : ''}」を削除しますか？（元に戻せません）`)) { await api.send('DELETE', 'notes/' + el.dataset.ndel); viewNotes(); }
    }
  };
  const sig = JSON.stringify(notes.map(n => [n.id, n.updated]));
  pollFn = sameView(async () => {
    if (document.querySelector('.modal-bg')) return;
    const n2 = await quietGet('notes');
    if (JSON.stringify(n2.map(n => [n.id, n.updated])) !== sig) await rerenderKeepScroll(viewNotes);
  });
}


// ============================================================
// ご要望ボード（他の人がツールへの要望を書き、管理者が反映したらチェック）
// ============================================================
function fbItemHtml(f) {
  const body = esc(f.body).replace(/\n/g, '<br>');
  const when = esc((f.created || '').slice(0, 16));
  const who = f.author ? esc(f.author) : '名前なし';
  return `<div class="card fb-item${f.done ? ' done' : ''}">
    <label class="fb-check"><input type="checkbox" data-fbdone="${f.id}" ${f.done ? 'checked' : ''}> 対応済み</label>
    <div class="fb-body">${body}</div>
    <div class="fb-meta muted">${who} ・ ${when}</div>
    <div class="fb-reply"><label class="muted">返信・メモ（みんなに見えます）</label>
      <textarea data-fbreply="${f.id}" rows="2" placeholder="例：次の更新で対応します／〇〇の理由で難しいです">${esc(f.reply || '')}</textarea></div>
    <button class="fb-del" data-fbdel="${f.id}" title="このご要望を削除">×</button>
  </div>`;
}
async function viewFeedback() {
  $app.onclick = null;
  const list = await api.get('feedback');
  await refreshFbBadge();
  const open = list.filter(f => !f.done);
  const done = list.filter(f => f.done);
  let savedName = '';
  try { savedName = localStorage.getItem('jn_fb_name') || ''; } catch (e) { /* 覚えられなくても使える */ }
  $app.innerHTML = `<div class="row"><h2>ご要望・気づいたこと</h2></div>
    <div class="card fb-intro muted">このツールへの「こうしてほしい」「ここが使いにくい」を自由に書いてください。<br>
      管理している人が見て、反映したら「対応済み」に印を付けます。</div>
    <div class="card fb-form">
      <div class="row"><label style="min-width:4em">お名前</label>
        <input type="text" id="fbname" value="${esc(savedName)}" placeholder="（任意）だれの要望か分かるように" style="flex:1;max-width:240px;font-size:15px;padding:8px"></div>
      <textarea id="fbbody" rows="3" placeholder="例：Gibsonの表をもう1つ増やせるように／文字をもう少し大きく…（Ctrl+Enter でも送信）" style="width:100%;box-sizing:border-box;font-size:15px;padding:8px;margin-top:6px"></textarea>
      <div class="row" style="margin-top:6px"><span class="spacer"></span><button class="primary" id="fbsend">送信する</button></div>
    </div>
    <h3 class="fb-h">未対応 <span class="muted">(${open.length})</span></h3>
    <div id="fbopen">${open.length ? open.map(fbItemHtml).join('') : '<div class="card muted">未対応のご要望はありません。</div>'}</div>
    ${done.length ? `<h3 class="fb-h fb-h-done">対応済み <span class="muted">(${done.length})</span></h3>
      <div id="fbdone">${done.map(fbItemHtml).join('')}</div>` : ''}`;
  const send = async () => {
    const body = document.getElementById('fbbody').value.trim();
    const author = document.getElementById('fbname').value.trim();
    if (!body) { toast('内容を入力してください'); return; }
    try { localStorage.setItem('jn_fb_name', author); } catch (e) { /* 無視 */ }
    await api.send('POST', 'feedback', { author, body });
    toast('送信しました。ありがとうございます！');
    viewFeedback();
  };
  document.getElementById('fbsend').onclick = send;
  document.getElementById('fbbody').addEventListener('keydown', e => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); send(); } });
  $app.onclick = async e => {
    const t = e.target.closest('[data-fbdone],[data-fbdel]');
    if (!t) return;
    if (t.dataset.fbdone !== undefined) {
      await api.send('POST', `feedback/${t.dataset.fbdone}/done`, { done: t.checked });
      await refreshFbBadge();
      viewFeedback();
    } else if (t.dataset.fbdel !== undefined) {
      if (confirm('このご要望を削除しますか？（元に戻せません）')) {
        await api.send('DELETE', 'feedback/' + t.dataset.fbdel);
        await refreshFbBadge();
        viewFeedback();
      }
    }
  };
  // 返信・メモは入力が終わったら（フォーカスが外れたら）保存
  $app.querySelectorAll('[data-fbreply]').forEach(ta => {
    ta.onchange = async () => {
      await api.send('POST', `feedback/${ta.dataset.fbreply}/reply`, { reply: ta.value });
      toast('返信を保存しました');
    };
  });
  const sig = JSON.stringify(list.map(f => [f.id, f.done, f.updated]));
  pollFn = sameView(async () => {
    const a = document.activeElement;
    if (a && a.closest && a.closest('.fb-form, [data-fbreply]')) return;   // 入力中は描き直さない
    const l2 = await quietGet('feedback');
    if (JSON.stringify(l2.map(f => [f.id, f.done, f.updated])) !== sig) await rerenderKeepScroll(viewFeedback);
  });
}

// ============================================================
// 印刷のページ分け（ツールが切れ目を計算して、1ページずつ組み立てる）
//   ・「改ページ」ブロックでは必ず次のページへ
//   ・それ以外は、まとまり（項目＋補足＋矢印、段落、表、画像、図）の途中では切らない
//   ・見出しは次のまとまりと同じページに置く
//   ・少し縮めればページ数が減るときは 85% まで縮める
//   ・1ページより大きいまとまり（大きな画像など）は1ページに収まるよう縮める
// ============================================================
const PAGE = { w: 170, h: 269.5, padX: 3, padY: 2.5, minScale: 0.8, safety: 1.5 };   // mm
function mmToPx(mm) {
  const d = document.createElement('div');
  d.style.cssText = `position:absolute;visibility:hidden;height:${mm}mm;width:1px`;
  document.body.appendChild(d);
  const px = d.getBoundingClientRect().height;
  d.remove();
  return px;
}
async function waitAssets(root) {
  try { if (document.fonts && document.fonts.ready) await document.fonts.ready; } catch (e) { /* 無視 */ }
  const imgs = [...root.querySelectorAll('img')];
  await Promise.all(imgs.map(im => (im.complete && im.naturalWidth) ? 0 : new Promise(r => { im.onload = im.onerror = r; })));
}
// 書面を「まとまり」の並びに分ける
function collectUnits(sheet) {
  const units = [];
  const wrapOpen = el => { const c = el.cloneNode(false); return c.outerHTML.replace(/<\/[a-z0-9]+>$/i, ''); };
  const wrapClose = el => `</${el.tagName.toLowerCase()}>`;
  for (const el of [...sheet.children]) {
    if (el.classList.contains('date-line')) { units.push({ html: el.outerHTML }); continue; }
    if (el.matches('h1.ptitle')) { units.push({ html: el.outerHTML, glue: true }); continue; }
    if (el.classList.contains('block')) {
      if (el.querySelector(':scope > .pbreak')) { units.push({ brk: true }); continue; }
      if (el.querySelector(':scope > .blk-h, :scope > .h-sub') || el.dataset.part === 'h') { units.push({ html: el.outerHTML, glue: true }); continue; }
      const kids = [...el.children];
      if (kids.length && kids.every(k => k.classList.contains('keep') || k.classList.contains('gap'))) {
        const o = wrapOpen(el), c = wrapClose(el);
        for (const k of kids) units.push({ html: o + k.outerHTML + c, gap: k.classList.contains('gap') });
        continue;
      }
      if (!el.innerHTML.trim()) continue;
      units.push({ html: el.outerHTML });
      continue;
    }
    if (el.classList.contains('memo')) {
      const kids = [...el.children];
      kids.forEach((k, i) => {
        if (k.classList.contains('memo-h')) units.push({ html: `<div class="memo">${k.outerHTML}</div>`, glue: true });
        else units.push({ html: `<div class="memo-cont">${k.outerHTML}</div>`, gap: k.classList.contains('gap') });
      });
      continue;
    }
    units.push({ html: el.outerHTML });
  }
  return units;
}
// まとまりの高さを測る（実際と同じ幅・同じ文字・同じ倍率で並べて測る）
// 倍率 s では、まとまりごとに zoom をかける（横幅いっぱいの画像は縮まないので、倍率ごとに測り直す）
async function measureAt(units, s) {
  const box = document.createElement('div');
  box.className = 'sheet measure';
  box.style.cssText = `position:absolute;left:-10000px;top:0;width:${PAGE.w - PAGE.padX * 2}mm;padding:0;box-shadow:none;background:none;min-height:0`;
  box.innerHTML = units.map(u => `<i class="mk"></i><div class="mu" style="zoom:${s}">${u.html}</div>`).join('') + '<i class="mk"></i>';
  document.body.appendChild(box);
  await waitAssets(box);
  const tops = [...box.querySelectorAll(':scope > .mk')].map(m => m.getBoundingClientRect().top);
  box.remove();
  return units.map((u, i) => tops[i + 1] - tops[i]);
}
// 決められた高さ cap（px）でページに詰める（hs: それぞれの高さ）
//   見出し（glue）は、次のまとまりと必ず同じページに置く（見出しだけのページを作らない）
//   1ページより大きいまとまりは、そのページの残りに収まるよう、組み立てるときに縮める
function packPages(units, hs, cap, tol) {
  tol = tol || 0;   // わずかなはみ出し（tol px まで）は同じページに許す。空白が無駄に増えるのを防ぐ
  const pages = [[]];
  let h = 0, i = 0;
  while (i < units.length) {
    const u = units[i];
    if (u.gap && !pages[pages.length - 1].length) { i++; continue; }   // ページの先頭の空行は捨てる
    let j = i;
    while (units[j].glue && j + 1 < units.length) j++;                  // 見出し ＋ 次のまとまり を1組に
    const giant = (j === i) && hs[i] > cap;                             // 1ページより大きい単体ブロック
    let need = 0;
    for (let k = i; k <= j; k++) need += Math.min(hs[k], cap);
    need = Math.min(need, cap);
    if (h > 0 && h + need > cap + tol) { pages.push([]); h = 0; if (u.gap) { i = j + 1; continue; } }
    for (let k = i; k <= j; k++) pages[pages.length - 1].push(k);
    h += need;
    if (giant) { pages.push([]); h = 0; }                               // 大きいブロックは1ページを独り占め（次は新しいページ）
    i = j + 1;
  }
  if (!pages[pages.length - 1].length && pages.length > 1) pages.pop();
  return pages;
}
async function paginateHtml(doc, opts) {
  try { if (document.fonts && document.fonts.ready) await document.fonts.ready; } catch (e) { /* 無視 */ }
  await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));   // レイアウトが落ち着いてから測る
  const tmp = document.createElement('div');
  tmp.innerHTML = renderDoc(doc, opts);
  const units = collectUnits(tmp.firstElementChild);
  const cap = mmToPx(PAGE.h - PAGE.padY * 2 - PAGE.safety);
  const tol = mmToPx(1.5);   // 1.5mm 以内のはみ出しは詰める（本来の余白に収まる範囲）
  // 「改ページ」ごとの区切りに分け、それぞれで「縮めるとページが減るか」を調べる
  const segs = [[]];
  for (const u of units) { if (u.brk) segs.push([]); else segs[segs.length - 1].push(u); }
  const out = [];
  for (const seg of segs) {
    if (!seg.length) continue;
    const hs1 = await measureAt(seg, 1);
    let best = { s: 1, hs: hs1, pages: packPages(seg, hs1, cap, tol) };
    if (opts.fit === 'pages' && best.pages.length > 1) {
      // ページ数優先のときだけ：少し縮めてページが減るなら縮める
      const hsMin = await measureAt(seg, PAGE.minScale);
      const target = packPages(seg, hsMin, cap, tol).length;
      if (target < best.pages.length) {
        for (let k = 99; k >= PAGE.minScale * 100; k--) {
          const sc = k / 100;
          const hs = sc === PAGE.minScale ? hsMin : await measureAt(seg, sc);
          const pg = packPages(seg, hs, cap, tol);
          if (pg.length === target) { best = { s: sc, hs, pages: pg }; break; }
        }
      }
    }
    for (const pg of best.pages) out.push({ s: best.s, items: pg.map(i => ({ u: seg[i], h: best.hs[i] })) });
  }
  return out.map((p, i) => {
    // 1ページより大きいもの（大きな画像・長い表など）は、そのページのほかのまとまりを除いた残りに収まるように縮める
    const small = p.items.reduce((t, it) => t + (it.h > cap ? 0 : it.h), 0);
    const big = p.items.reduce((t, it) => t + (it.h > cap ? it.h : 0), 0);
    const room = Math.max(cap * 0.3, cap - small);
    const inner = p.items.map(({ u, h }) => {
      const z = h > cap ? Math.max(0.3, Math.floor(p.s * room / big * 100) / 100) : p.s;
      return `<div class="mu" ${z < 1 ? `style="zoom:${z}"` : ''}>${u.html}</div>`;
    }).join('');
    return `<div class="page-label no-print">${i + 1} / ${out.length} ページ${p.s < 1 ? `（${Math.round(p.s * 100)}% に縮小）` : ''}</div>
      <div class="page${opts.cut ? ' cut' : ''}"><div class="sheet page-in">${inner}</div></div>`;
  }).join('');
}

// ============================================================
// 実験ログ（人ごとのフォルダ・エクセルのようなシート）
// ============================================================
const LOG_OWNERS = ['浅田', '大山', '須賀'];
const LOG_COLORS = ['#2f6fd6', '#1f9d57', '#d98324', '#8b5cf6', '#d84a7a', '#0e9f9f', '#b58900', '#5a7d2a'];
const mdOf = s => { if (!s) return ''; const p = String(s).split('-'); return p.length === 3 ? `${+p[1]}/${+p[2]}` : s; };
const ymdOf = s => s ? String(s).replace(/-/g, '/') : '';
// 「続き」の鎖をたどって、同じまとまりに色を割り当てる
function logChainInfo(entries) {
  const byId = {}; entries.forEach(e => { byId[e.id] = e; });
  const rootOf = {};
  entries.forEach(e => { let cur = e, g = 0; while (cur.prev && byId[cur.prev] && g++ < 2000) cur = byId[cur.prev]; rootOf[e.id] = cur.id; });
  const cnt = {}; entries.forEach(e => { cnt[rootOf[e.id]] = (cnt[rootOf[e.id]] || 0) + 1; });
  const ordered = entries.slice().sort((a, b) => (a.date || '').localeCompare(b.date || '') || a.id - b.id);
  const colorOf = {}; let ci = 0;
  ordered.forEach(e => { const r = rootOf[e.id]; if (cnt[r] >= 2 && !(r in colorOf)) { colorOf[r] = LOG_COLORS[ci % LOG_COLORS.length]; ci++; } });
  return { byId, rootOf, cnt, colorOf };
}
// フォルダ一覧（浅田・大山・須賀）
async function viewLog() {
  $app.onclick = null;
  const lists = await Promise.all(LOG_OWNERS.map(o => api.get('logs?owner=' + encodeURIComponent(o))));
  const cards = LOG_OWNERS.map((o, i) => {
    const n = lists[i].length;
    const last = lists[i].reduce((m, e) => (e.date > m ? e.date : m), '');
    return `<a class="folder-card" href="#/log/${encodeURIComponent(o)}">
      <div class="fc-ico">📒</div>
      <div class="fc-main"><div class="fc-name">${esc(o)}</div>
        <div class="fc-sub">${n} 件${last ? `　最終 ${esc(jpDate(last))}` : ''}</div></div></a>`;
  }).join('');
  $app.innerHTML = `<div class="toolbar"><h2 style="margin:0">実験ログ</h2></div>
    <div class="muted" style="margin:-4px 0 14px">いつ・どの実験をして、実験ノートの何ページにあるかを残すメモ帳です。人ごとのフォルダに分かれています。開いて行を書き込み、関連する実験は「続き」でつなげます。</div>
    <div class="folder-grid">${cards}</div>`;
}
// 1人分のシート（その場で編集）
async function viewLogSheet(ownerRaw) {
  const owner = decodeURIComponent(ownerRaw);
  if (!LOG_OWNERS.includes(owner)) { go('#/log'); return; }
  $app.onclick = null;
  const url = 'logs?owner=' + encodeURIComponent(owner);
  let entries = await api.get(url);
  let asc = (localStorage.getItem('jn_log_order') || 'asc') !== 'desc';

  const saveRow = async (id, patch) => {
    const e = entries.find(x => x.id === id); if (!e) return;
    Object.assign(e, patch);
    const u = await putWithCheck('logs/' + id, { date: e.date, title: e.title, page: e.page, prev: e.prev }, e.updated);
    if (!u) { entries = await api.get(url); draw(); return; }
    e.updated = u;
  };

  const draw = () => {
    const info = logChainInfo(entries);
    const sorted = entries.slice().sort((a, b) => (a.date || '').localeCompare(b.date || '') || a.id - b.id);
    const disp = asc ? sorted : sorted.slice().reverse();
    const rowHtml = e => {
      const col = info.colorOf[info.rootOf[e.id]];
      const cands = sorted.filter(c => c.id !== e.id && ((c.date || '') < (e.date || '') || ((c.date || '') === (e.date || '') && c.id < e.id)));
      const opts = `<option value="">―</option>` + cands.map(c => `<option value="${c.id}" ${e.prev === c.id ? 'selected' : ''}>${esc(mdOf(c.date))} ${esc((c.title || '（無題）').slice(0, 16))}</option>`).join('');
      const prevE = e.prev && info.byId[e.prev];
      const badge = prevE ? `<div class="lg-cont" style="color:${col || '#888'}">↳ 続き（前回 ${esc(mdOf(prevE.date))}）</div>` : '';
      return `<tr data-id="${e.id}" class="${col ? 'lg-chain' : ''}"${col ? ` style="--chain:${col}"` : ''}>
        <td class="lg-stripe"></td>
        <td class="lg-c-date"><input type="date" data-f="date" value="${esc(e.date)}"></td>
        <td class="lg-c-title"><input type="text" data-f="title" value="${esc(e.title)}" placeholder="例：Gibson 1回目">${badge}</td>
        <td class="lg-c-page"><input type="text" data-f="page" value="${esc(e.page)}" placeholder="例：p.12"></td>
        <td class="lg-c-prev"><select data-f="prev">${opts}</select></td>
        <td class="lg-c-del"><button class="small" data-del="${e.id}" title="この行を削除">×</button></td></tr>`;
    };
    $app.innerHTML = `<div class="toolbar no-print"><div class="row">
        <a class="btn" href="#/log">← フォルダ</a>
        <h2 style="margin:0">実験ログ：${esc(owner)}</h2><span class="spacer"></span>
        <button id="ord">${asc ? '古い順 ↑' : '新しい順 ↓'}</button>
        <a class="btn" href="#/log/${encodeURIComponent(owner)}/print">印刷</a></div>
        <div class="muted" style="margin-top:6px">行をその場で書き込めます。関連する実験は「続き」で前の回を選ぶと、同じ色の帯でつながり「続き（前回◯/◯）」と出ます（とびとびでも追えます）。行は日付順に並びます。</div></div>
      <table class="lg-table"><thead><tr><th class="lg-stripe"></th><th>日付</th><th>実験内容</th><th>ページ</th><th>続き（前の実験）</th><th></th></tr></thead>
        <tbody>${disp.map(rowHtml).join('') || '<tr><td></td><td colspan="5" class="muted" style="padding:10px 4px">「＋ 行を追加」で書き始めてください。</td></tr>'}</tbody></table>
      <div class="addbar"><button class="primary" id="addrow">＋ 行を追加</button></div>`;
    bind();
  };

  function bind() {
    document.getElementById('ord').onclick = () => { asc = !asc; localStorage.setItem('jn_log_order', asc ? 'asc' : 'desc'); draw(); };
    document.getElementById('addrow').onclick = async () => {
      const d = today();
      const r = await api.send('POST', 'logs', { owner, date: d, title: '', page: '', prev: null });
      entries.push({ id: r.id, owner, date: d, title: '', page: '', prev: null, updated: r.updated });
      draw();
      const el = $app.querySelector(`tr[data-id="${r.id}"] input[data-f="title"]`); if (el) el.focus();
    };
    $app.querySelectorAll('tr[data-id]').forEach(tr => {
      const id = +tr.dataset.id;
      tr.querySelectorAll('input[data-f]').forEach(inp => {
        let t;
        inp.oninput = () => { clearTimeout(t); t = setTimeout(() => saveRow(id, { [inp.dataset.f]: inp.value }), 500); };
        inp.onchange = () => { clearTimeout(t); const f = inp.dataset.f; saveRow(id, { [f]: inp.value }).then(() => { if (f === 'date') draw(); }); };
      });
      const sel = tr.querySelector('select[data-f="prev"]');
      sel.onchange = () => { const v = sel.value ? +sel.value : null; saveRow(id, { prev: v }).then(() => draw()); };
      tr.querySelector('button[data-del]').onclick = async () => {
        const e = entries.find(x => x.id === id);
        if (e && (e.title || e.page) && !confirm('この行を削除しますか？（この行を「続き」にしている行は、1つ前の実験につなぎ直します）')) return;
        await api.send('DELETE', 'logs/' + id);
        entries = await api.get(url);
        draw();
      };
    });
  }

  draw();
  pollFn = sameView(async () => {
    const fresh = await quietGet(url);
    const changed = fresh.length !== entries.length || fresh.some(f => { const o = entries.find(x => x.id === f.id); return !o || o.updated !== f.updated; });
    const editing = document.activeElement && document.activeElement.closest && document.activeElement.closest('.lg-table');
    if (changed && !editing) { entries = fresh; draw(); }
  });
}
// 1人分のシートを印刷（プロトコルと同じ用紙サイズ）
async function viewLogPrint(ownerRaw) {
  const owner = decodeURIComponent(ownerRaw);
  if (!LOG_OWNERS.includes(owner)) { go('#/log'); return; }
  $app.onclick = null;
  const entries = await api.get('logs?owner=' + encodeURIComponent(owner));
  const info = logChainInfo(entries);
  const sorted = entries.slice().sort((a, b) => (a.date || '').localeCompare(b.date || '') || a.id - b.id);
  const rows = sorted.map(e => {
    const col = info.colorOf[info.rootOf[e.id]];
    const prevE = e.prev && info.byId[e.prev];
    const cont = prevE ? `<span class="lp-cont">［続き←${esc(mdOf(prevE.date))}］</span> ` : '';
    return `<tr>
      <td class="lp-stripe"><span style="background:${col || 'transparent'}"></span></td>
      <td class="lp-date">${esc(ymdOf(e.date))}</td>
      <td class="lp-title">${cont}${esc(e.title)}</td>
      <td class="lp-page">${esc(e.page)}</td></tr>`;
  }).join('');
  $app.innerHTML = `<div class="toolbar no-print"><div class="row"><h2 style="margin:0">印刷プレビュー</h2>
      <span class="muted">実験ログ：${esc(owner)}</span><span class="spacer"></span>
      <a class="btn" href="#/log/${encodeURIComponent(owner)}">← 戻る</a>
      <button class="primary big" id="pr">印刷する</button></div>
      <div class="muted" style="margin-top:6px">印刷画面では「用紙サイズ：A4」「倍率：100%（既定）」「余白：既定」にし、「ヘッダーとフッター」のチェックを外してください（プロトコルと同じ設定です）。</div></div>
    <div class="pages"><div class="sheet log-sheet">
      <div class="date-line">${esc(jpDate(today()))} 現在</div>
      <h1 class="ptitle">実験ログ　${esc(owner)}</h1>
      <table class="lp-table"><thead><tr><th class="lp-stripe"></th><th>日付</th><th>実験内容</th><th>ページ</th></tr></thead>
      <tbody>${rows || '<tr><td></td><td colspan="3" style="text-align:center;color:#888;padding:6mm 0">まだ記録がありません</td></tr>'}</tbody></table>
    </div></div>`;
  document.getElementById('pr').onclick = () => window.print();
}
// ============================================================
// 各画面
// ============================================================
const routes = [
  [/^#?\/?$/, viewHome],
  [/^#\/protocols$/, viewProtocols],
  [/^#\/protocol\/(new|\d+)$/, viewProtocolEdit],
  [/^#\/new\/(\d+)$/, viewNewRecord],
  [/^#\/record\/(\d+)$/, viewRecord],
  [/^#\/records$/, viewRecords],
  [/^#\/print\/(\d+)$/, viewPrint],
  [/^#\/log$/, viewLog],
  [/^#\/log\/([^/]+)\/print$/, viewLogPrint],
  [/^#\/log\/([^/]+)$/, viewLogSheet],
  [/^#\/help$/, viewHelp],
  [/^#\/notes$/, viewNotes],
  [/^#\/feedback$/, viewFeedback],
];
let currentHash = location.hash;
// 開いている画面を8秒ごとに確認し、他の人の保存やツールの更新を反映する
let pollFn = null, appVersion = null;
async function quietGet(u) { const r = await fetch('/api/' + u, { cache: 'no-store' }); if (!r.ok) throw new Error(r.status); return r.json(); }
const banners = {};
function showBanner(kind, msg, btnLabel, onClick) {
  if (banners[kind]) return;
  const d = document.createElement('div');
  d.className = 'banner no-print';
  d.innerHTML = `<span>${esc(msg)}</span>${btnLabel ? `<button>${esc(btnLabel)}</button>` : ''}`;
  if (btnLabel) d.querySelector('button').onclick = onClick;
  document.querySelector('.topbar').insertAdjacentElement('afterend', d);
  banners[kind] = d;
}
function hideBanner(kind) { if (banners[kind]) { banners[kind].remove(); delete banners[kind]; } }
// 検索欄：入力が止まったら fn を呼ぶ。日本語入力の変換中（未確定）は呼ばない
// （画面を描き直すと変換中の文字が確定してしまうため。変換を確定したときに呼ぶ）
function onSearchInput(el, fn, ms) {
  let t, composing = false;
  const fire = () => { clearTimeout(t); t = setTimeout(() => { if (!composing) fn(); }, ms); };
  el.addEventListener('compositionstart', () => { composing = true; clearTimeout(t); });
  el.addEventListener('compositionend', () => { composing = false; fire(); });
  el.addEventListener('input', e => { if (!e.isComposing && !composing) fire(); });
}
function sameView(fn) { const h = location.hash; return async () => { if (location.hash === h) await fn(); }; }
async function rerenderKeepScroll(fn) { const y = window.scrollY; await fn(); window.scrollTo(0, y); }
setInterval(async () => {
  if (document.hidden) return;
  try {
    const info = await quietGet('info');
    if (appVersion && info.version !== appVersion) {
      showBanner('ver', 'ツールが新しくなりました。最新の画面にするには再読み込みしてください。', '再読み込み', () => { if (leaveOk()) location.reload(); });
    }
    if (!appVersion) appVersion = info.version;
    await refreshFbBadge();
    if (pollFn) await pollFn();
  } catch (e) { /* つながらない間は何もしない */ }
}, 8000);
quietGet('info').then(i => { appVersion = i.version; }).catch(() => {});
// 「ご要望」の未対応件数を上のメニューに赤いバッジで出す
async function refreshFbBadge() {
  const b = document.getElementById('fbbadge');
  if (!b) return;
  try {
    const c = await quietGet('feedback/count');
    const n = c && c.open || 0;
    b.textContent = n > 99 ? '99+' : String(n);
    b.hidden = !n;
  } catch (e) { /* つながらない間はそのまま */ }
}
refreshFbBadge();
// 画面の文字の大きさ（PCごとに覚える。印刷には影響しない）
function setZoom(z) {
  document.documentElement.style.setProperty('--z', z);
  try { localStorage.setItem('jn_zoom', z); } catch (e) { /* 覚えられなくても使える */ }
  document.querySelectorAll('[data-zoom]').forEach(b => b.classList.toggle('on', b.dataset.zoom === String(z)));
}
document.querySelectorAll('[data-zoom]').forEach(b => b.onclick = () => setZoom(b.dataset.zoom));
setZoom(getComputedStyle(document.documentElement).getPropertyValue('--z').trim() || '1.2');
async function router() {
  if (location.hash !== currentHash && !leaveOk()) { history.replaceState(null, '', currentHash); return; }
  currentHash = location.hash;
  pollFn = null;
  hideBanner('data');
  document.body.classList.toggle('printmode', location.hash.startsWith('#/print/'));
  window.scrollTo(0, 0);
  for (const [re, fn] of routes) { const m = location.hash.match(re); if (m) return fn(...m.slice(1)); }
  viewHome();
}
window.addEventListener('hashchange', router);
function go(h) { location.hash = h; }

async function viewHome() {
  const [ps, rs, info] = await Promise.all([api.get('protocols'), api.get('records'), api.get('info')]);
  // 他のPCから開く：研究室のネットワーク（LAN）と、研究室の外（Tailscale）
  const ts = info.tailscale || [];
  const onTs = ts.some(u => { try { return new URL(u).host === info.host; } catch (e) { return false; } });
  const pwNote = info.password ? '開くと「合言葉を入力してください」という画面が出るので、合言葉を入れて「開く」。一度入れたPCでは、次から入力不要です' : '合言葉なし';
  const shareCard = info.share ? `<div class="card share-card"><h3 style="margin-top:0">他のPCから開く（共有モードで起動中）</h3>
      ${info.local ? `
        <div class="share-grid">
          <div class="share-box"><b>🏫 研究室のネットワークから</b><p class="muted">同じWiFi・LANにつながったPCのブラウザで、次のどれかを開く</p>
            <ul>${info.addresses.map(u => `<li><code>${esc(u)}</code></li>`).join('')}</ul></div>
          <div class="share-box${ts.length ? ' ok' : ''}"><b>🌏 研究室の外から（Tailscale）</b>
            ${ts.length ? `<p class="muted">Tailscale を起動したPCなら、自宅や学外からでも次のアドレスで開けます（研究室の中でも使えます）。<b>アイコンはこのアドレスで作るのがおすすめ</b>です。</p>
              <ul>${ts.map(u => `<li><code>${esc(u)}</code></li>`).join('')}</ul>`
            : '<p class="muted">このPCに Tailscale を入れてサインインすると、ここに研究室の外からも開けるアドレスが出ます（手順は README の「研究室の外から使う」）。</p>'}</div>
        </div>
        <p class="muted">合言葉：${pwNote}。<b>このPC（ツールを動かしているPC）の電源とツールが動いている間だけ</b>、他のPCから使えます。</p>`
      : `<p>このPCは、ツールを起動しているPCに接続しています。</p>
        ${ts.length && !onTs ? `<div class="share-box">🌏 <b>研究室の外からも使うには</b>：このPCに Tailscale を入れて起動し、次のアドレスを開いてから、そこで下の「アイコンをダウンロード」をやり直してください。
          <ul>${ts.map(u => `<li><a href="${esc(u)}">${esc(u)}</a></li>`).join('')}</ul></div>` : ''}
        ${onTs ? '<p class="share-ok">✓ いまは Tailscale のアドレスで開いています。ここでダウンロードしたアイコンは、研究室の外でも使えます（Tailscale を起動しておいてください）。</p>' : ''}`}
      <p><a class="btn" href="/shortcut.url" download>このPC用のアイコン（ショートカット）をダウンロード</a>
      <span class="muted">ダウンロードした「実験ノート印刷.url」をデスクトップに移すと、ダブルクリックで開けます。</span></p></div>` : '';
  $app.innerHTML = `<div class="home">
    <h2>実験ノート印刷</h2>
    <div id="quiz-box" class="no-print"></div>
    ${info.warn ? `<div class="card" style="background:#fff4ce;border-color:#e0c060"><b>置き場所の注意：</b>${esc(info.warn)}<div class="muted">移すときはツールを終了してから jikken-note フォルダごと移動し、「デスクトップにアイコンを作る.bat」をもう一度実行してください。</div></div>` : ''}
    <div class="card"><h3 style="margin-top:0">新しい記録を書く</h3>
      <div class="row"><select id="psel" class="psel">${protocolOptions(ps)}</select>
      <button class="primary big" id="start">このプロトコルで書く</button></div>
      <p class="muted">プロトコルを選ぶと内容がそのまま入ります。黄色の欄（可変欄）だけ入力すれば印刷できます。</p></div>
    <div class="card"><div class="row"><h3 style="margin:0">最近の記録</h3><span class="spacer"></span><a href="#/records">すべて見る →</a></div>
      ${rs.length ? `<div class="tablewrap"><table class="list"><tr><th>実験日</th><th>プロトコル</th><th>印刷</th><th></th></tr>${rs.slice(0, 8).map(r => `<tr><td class="nowrap">${esc(r.exp_date)}</td><td>${esc(r.protocol_name)}</td><td class="muted nowrap">${r.printed ? esc(r.printed.slice(0, 16)) : '未印刷'}</td><td class="nowrap"><a href="#/record/${r.id}">開く</a> ・ <a href="#/print/${r.id}">印刷</a></td></tr>`).join('')}</table></div>` : '<p class="muted">まだ記録はありません。</p>'}</div>
    ${shareCard}
    ${info.local ? `<div class="card"><div class="row"><h3 style="margin:0">バックアップ</h3><span class="spacer"></span><button id="bk">今すぐバックアップ</button></div>
      <p class="muted">データはすべて <code>data\\notebook.db</code> の1ファイルに入っています。このボタンを押すと <code>backup</code> フォルダに日時つきのコピーを作ります（起動時にも1日1回、自動でコピーします）。</p></div>` : ''}</div>`;
  document.getElementById('start').onclick = () => go('#/new/' + document.getElementById('psel').value);
  mountQuiz();
  if (info.local) document.getElementById('bk').onclick = async () => { const r = await api.send('POST', 'backup'); toast('バックアップしました'); alert('バックアップを作成しました：\n' + r.path); };
  const sig = JSON.stringify([ps, rs]);
  pollFn = sameView(async () => {
    const [a, b] = await Promise.all([quietGet('protocols'), quietGet('records')]);
    if (JSON.stringify([a, b]) === sig) return;
    const sel = document.getElementById('psel').value;
    await rerenderKeepScroll(viewHome);
    const ps2 = document.getElementById('psel'); if (ps2 && [...ps2.options].some(o => o.value === sel)) ps2.value = sel;
  });
}

// プロトコルの大きな分類（フォルダ）
const FOLDERS = ['培地', '試薬', '実験操作'];
let pendingFolder = '';
function folderGroups(ps) {
  const groups = FOLDERS.map(f => ({ name: f, items: ps.filter(p => p.folder === f) }));
  const other = ps.filter(p => !FOLDERS.includes(p.folder));
  if (other.length) groups.push({ name: '', items: other });
  return groups;
}
// ホームの「新しい記録を書く」：分類（培地・試薬・実験操作）の順はそのまま、各分類の中は50音順（よみがながあればそれで）
function protocolOptions(ps) {
  return folderGroups(ps).filter(g => g.items.length)
    .map(g => `<optgroup label="${esc(g.name || '未分類')}">${g.items.slice().sort(PSORTS.name[1]).map(p => `<option value="${p.id}">${esc(p.name)}</option>`).join('')}</optgroup>`).join('');
}
function loadFolderOpen() { try { return JSON.parse(localStorage.getItem('jn_folders_closed') || '[]'); } catch (e) { return []; } }
function saveFolderOpen(closed) { try { localStorage.setItem('jn_folders_closed', JSON.stringify(closed)); } catch (e) { /* 保存できなくても使える */ } }
// ---------- よみがな：名前を日本語入力（IME）で打ったときの「変換前のひらがな」をそのまま使う ----------
const toHira = t => String(t).replace(/[ァ-ヶ]/g, c => String.fromCharCode(c.charCodeAt(0) - 0x60));
const isKanaOnly = t => /^[ぁ-ゖァ-ヺー・\s]+$/.test(t || '');
function bindKanaCapture(nameEl, doc, onKana) {
  let comp = '';
  nameEl.addEventListener('compositionstart', () => { comp = ''; });
  nameEl.addEventListener('compositionupdate', e => { if (isKanaOnly(e.data)) comp = e.data; });   // 変換する前のひらがなを覚えておく
  nameEl.addEventListener('compositionend', e => {
    if (doc.kana_manual) return;
    const piece = comp || (isKanaOnly(e.data) ? e.data : '');
    if (piece) { doc.kana = toHira((doc.kana || '') + piece).replace(/\s+/g, ''); onKana(doc.kana); }
    comp = '';
  });
  nameEl.addEventListener('input', () => {
    if (!doc.kana_manual && !nameEl.value.trim()) { doc.kana = ''; onKana(''); }   // 名前を消したら読みも消す
  });
}
// プロトコルの並べ替え（PCごとに覚える）
const PSORTS = {
  manual: ['自分で決めた順（↑↓で並べ替え）', null],
  name: ['名前（50音順。よみがながあればそれで）', (a, b) => JA_COLL.compare(a.kana || a.name, b.kana || b.name)],
  created_new: ['作成日（新しい順）', (a, b) => (b.created || '').localeCompare(a.created || '')],
  created_old: ['作成日（古い順）', (a, b) => (a.created || '').localeCompare(b.created || '')],
  updated: ['更新日（新しい順）', (a, b) => (b.updated || '').localeCompare(a.updated || '')],
  last_used: ['最近使った順（記録の実験日）', (a, b) => (b.last_used || '').localeCompare(a.last_used || '') || JA_COLL.compare(a.name, b.name)],
  uses: ['よく使う順（記録の数）', (a, b) => (b.uses || 0) - (a.uses || 0) || JA_COLL.compare(a.name, b.name)],
};
const JA_COLL = new Intl.Collator('ja', { numeric: true, sensitivity: 'base' });
let protoQuery = '';
function loadPSort() { try { const v = localStorage.getItem('jn_psort'); return PSORTS[v] ? v : 'manual'; } catch (e) { return 'manual'; } }
function savePSort(v) { try { localStorage.setItem('jn_psort', v); } catch (e) { /* 覚えられなくても使える */ } }
const normQ = t => String(t || '').normalize('NFKC').toLowerCase().replace(/[ァ-ヶ]/g, c => String.fromCharCode(c.charCodeAt(0) - 0x60));
async function viewProtocols() {
  const all = await api.get('protocols');
  const sortKey = loadPSort();
  const q = normQ(protoQuery.trim());
  let ps = q ? all.filter(p => q.split(/\s+/).every(w => normQ(p.name).includes(w) || normQ(p.kana).includes(w) || normQ(p.folder).includes(w))) : all.slice();
  if (PSORTS[sortKey][1]) ps.sort(PSORTS[sortKey][1]);
  const manual = sortKey === 'manual' && !q;
  const closed = loadFolderOpen();
  const sel = p => `<select class="small-sel" data-folder="${p.id}" title="フォルダを移す">${FOLDERS.map(f => `<option ${p.folder === f ? 'selected' : ''}>${f}</option>`).join('')}${FOLDERS.includes(p.folder) ? '' : '<option value="" selected>未分類</option>'}</select>`;
  const section = g => `<details class="card folder" data-name="${esc(g.name)}" ${closed.includes(g.name) ? '' : 'open'}>
      <summary><span class="ftitle">📁 ${esc(g.name || '未分類')}</span><span class="muted">${g.items.length} 件</span><span class="spacer"></span>
        ${g.name ? `<button class="small" data-newin="${esc(g.name)}">＋ ここに新しいプロトコル</button>` : ''}</summary>
      ${g.items.length ? `<table class="list"><tr>${manual ? '<th style="width:80px">順番</th>' : ''}<th>名前</th><th style="width:120px">フォルダ</th><th>作成</th><th>更新</th><th>使用</th><th></th></tr>
      ${g.items.map((p, i) => `<tr>${manual ? `<td><button class="small" data-mv="-1" data-id="${p.id}" ${i === 0 ? 'disabled' : ''}>↑</button><button class="small" data-mv="1" data-id="${p.id}" ${i === g.items.length - 1 ? 'disabled' : ''}>↓</button></td>` : ''}
        <td><a href="#/protocol/${p.id}">${esc(p.name)}</a></td><td>${sel(p)}</td><td class="muted nowrap">${esc((p.created || '').slice(0, 10))}</td><td class="muted nowrap">${esc(p.updated.slice(0, 16))}</td>
        <td class="muted nowrap">${p.uses ? `${p.uses}回・最後 ${esc(p.last_used)}` : '未使用'}</td>
        <td style="white-space:nowrap"><a class="btn small" href="#/new/${p.id}">記録を書く</a> <a class="btn small" href="#/protocol/${p.id}">編集</a>
        <button class="small" data-dup="${p.id}">複製</button> <button class="small danger" data-del="${p.id}" data-name="${esc(p.name)}">削除</button></td></tr>`).join('')}</table>`
      : '<p class="muted" style="margin:8px 0 0">まだありません。「＋ ここに新しいプロトコル」で作るか、ほかのフォルダの行の「フォルダ」欄で移してください。</p>'}</details>`;
  const groups = folderGroups(ps).filter(g => !q || g.items.length);
  $app.innerHTML = `<div class="row"><h2>プロトコルの管理</h2><span class="spacer"></span><button class="primary" id="newp">＋ 新しいプロトコル</button></div>
    ${importCardHtml()}
    <div class="row psort"><input type="text" id="pq" value="${esc(protoQuery)}" placeholder="名前で検索（スペースで区切ると全部を含むもの）" style="flex:1;min-width:240px">
      並び順 <select id="psort">${Object.entries(PSORTS).map(([k, [l]]) => `<option value="${k}" ${k === sortKey ? 'selected' : ''}>${l}</option>`).join('')}</select>
      ${q ? `<span class="muted">${ps.length} 件</span>` : ''}</div>
    ${!manual ? '<p class="muted" style="margin:-6px 0 10px">↑↓で順番を変えるときは、並び順を「自分で決めた順」にして、検索を空にしてください。</p>' : ''}
    ${q && !ps.length ? '<div class="card"><p class="muted">見つかりませんでした。</p></div>' : ''}
    ${groups.some(g => !g.name) ? '<p class="muted">「未分類」のプロトコルは、行の「フォルダ」欄で 培地・試薬・実験操作 のどれかに移せます。</p>' : ''}
    ${groups.map(section).join('')}`;
  document.getElementById('newp').onclick = () => { pendingFolder = ''; go('#/protocol/new'); };
  document.getElementById('psort').onchange = e => { savePSort(e.target.value); viewProtocols(); };
  const pq = document.getElementById('pq');
  onSearchInput(pq, async () => { protoQuery = pq.value; const pos = pq.selectionStart; await viewProtocols(); const el = document.getElementById('pq'); el.focus(); el.setSelectionRange(pos, pos); }, 250);
  bindImportCard();
  const sig = JSON.stringify(all);
  pollFn = sameView(async () => { if (document.activeElement && document.activeElement.id === 'pq') return; if (JSON.stringify(await quietGet('protocols')) !== sig) await rerenderKeepScroll(viewProtocols); });
  $app.querySelectorAll('details.folder').forEach(d => d.ontoggle = () => {
    const c = loadFolderOpen().filter(n => n !== d.dataset.name);
    if (!d.open) c.push(d.dataset.name);
    saveFolderOpen(c);
  });
  $app.onchange = async e => {
    const t = e.target;
    if (t.dataset.folder) { await api.send('POST', `protocols/${t.dataset.folder}/folder`, { folder: t.value }); toast(`「${t.value || '未分類'}」に移しました`); viewProtocols(); }
  };
  $app.onclick = async e => {
    const t = e.target;
    if (t.dataset.newin) { e.preventDefault(); pendingFolder = t.dataset.newin; go('#/protocol/new'); }
    else if (t.dataset.mv) { await api.send('POST', `protocols/${t.dataset.id}/move`, { dir: +t.dataset.mv }); viewProtocols(); }
    else if (t.dataset.dup) { await api.send('POST', `protocols/${t.dataset.dup}/duplicate`); toast('複製しました'); viewProtocols(); }
    else if (t.dataset.del) { if (confirm(`「${t.dataset.name}」を削除しますか？\n（これまでの記録は消えません）`)) { await api.send('DELETE', `protocols/${t.dataset.del}`); viewProtocols(); } }
  };
}

async function viewProtocolEdit(id) {
  $app.onclick = null;
  let base = null, doc;
  const imported = id === 'new' && pendingImport;
  if (imported) { doc = pendingImport; pendingImport = null; }
  else if (id === 'new') doc = { name: '', title: '', blocks: [newBlock('heading'), newBlock('steps')], memo: { text: '', print: false } };
  else { const pr = await api.get('protocols/' + id); doc = pr.data; base = pr.updated; }
  if (id === 'new' && !imported) { doc.blocks[0].text = '材料'; }
  if (id === 'new') { if (pendingFolder && !doc.folder) doc.folder = pendingFolder; pendingFolder = ''; }
  $app.innerHTML = `<div class="toolbar"><div class="row"><h2 style="margin:0">${id === 'new' ? '新しいプロトコル' : 'プロトコルの編集'}</h2><span class="spacer"></span>
      <label><input type="checkbox" id="chem" checked> 化学式の数字を下付き</label>
      <a class="btn" href="#/protocols">一覧へ戻る</a> <button class="primary" id="save">保存</button></div></div>
    <div class="split"><div><div id="np"></div><div id="ed"></div></div><div class="preview-wrap"><div class="legend">印刷イメージ（幅17cm）　<span class="sw" style="background:#d9d9d9">灰色</span>＝可変欄　※ページの分かれ方は「印刷プレビュー」で確認できます<br>ブロックをドラッグで移動・横に並べる／右端をドラッグで幅を変える</div><div id="pv"></div></div></div>`;
  const pv = document.getElementById('pv');
  const chem = document.getElementById('chem');
  const draw = () => { pv.innerHTML = renderDoc(doc, { mode: 'preview', memo: true, chem: chem.checked }); };
  let t;
  const onCh = () => { dirty = true; clearTimeout(t); t = setTimeout(draw, 250); };
  const np = document.getElementById('np');
  let ed;
  const panel = tags => notesPanel(np, tags, ns => { insertNotesIntoDoc(doc, ns); ed.render(); onCh(); }, { label: 'このプロトコルのタグに合う注意点', target: 'このプロトコル' });
  ed = mountEditor(document.getElementById('ed'), doc, onCh, { onTags: panel });
  bindPreviewDrag(pv, () => doc, () => ({ mode: 'preview', memo: true, chem: chem.checked }), () => { dirty = true; ed.render(); draw(); });
  panel(doc.tags || []);
  refreshTagList();
  chem.onchange = draw;
  draw();
  if (imported) { dirty = true; showBanner('data', doc.fromImage ? '画像から文字を読み取った内容です。読み間違い（数字・単位・記号など）がないか確認しながら直して、最後に「保存」を押してください（まだ保存されていません）。' : '取り込んだ内容です。右の印刷イメージを見ながら直して、最後に「保存」を押してください（まだ保存されていません）。'); delete doc.fromImage; }
  document.getElementById('save').onclick = async () => {
    if (!doc.name) doc.name = doc.title || '無題';
    if (id === 'new') { const r = await api.send('POST', 'protocols', { data: doc }); dirty = false; toast('保存しました'); go('#/protocol/' + r.id); }
    else { const u = await putWithCheck('protocols/' + id, doc, base); if (u) { base = u; dirty = false; hideBanner('data'); toast('保存しました'); } }
  };
  if (id !== 'new') pollFn = sameView(async () => {
    const pr = await quietGet('protocols/' + id);
    if (!(pr.updated > base)) return;
    if (!dirty) { await rerenderKeepScroll(() => viewProtocolEdit(id)); toast('他の人の更新を反映しました'); }
    else showBanner('data', '他の人がこのプロトコルを更新しました。このまま保存すると確認が出ます。', '相手の内容を読み込む（自分の変更は捨てる）', () => { dirty = false; hideBanner('data'); viewProtocolEdit(id); });
  });
}

async function viewNewRecord(pid) {
  const p = await api.get('protocols/' + pid);
  const pd = p.data;
  const rec = {
    protocol_id: p.id, protocol_name: pd.name, exp_date: today(), tags: clone(pd.tags || []),
    doc: { title: pd.title, blocks: clone(pd.blocks), memo: clone(pd.memo || { text: '', print: false }), ...(pd.layout ? { layout: clone(pd.layout) } : {}) },
    opts: { chem: true, memo: !!(pd.memo && pd.memo.print), date: true, cut: true },
  };
  recordEditor(rec, null, null);
}
async function viewRecord(id) {
  const r = await api.get('records/' + id);
  recordEditor(r.data, +id, r.updated);
}
function recordEditor(rec, id, base) {
  $app.onclick = null;
  let tab = 'fill';
  $app.innerHTML = `<div class="toolbar">
      <div class="row"><h2 style="margin:0">${esc(rec.protocol_name)}</h2><span class="muted">${id ? `記録 No.${id}` : '新しい記録（まだ保存していません）'}</span><span class="spacer"></span>
        <a class="btn" href="#/records">一覧へ</a>
        <button id="save">保存</button>
        <button class="primary" id="toPrint">保存して印刷プレビュー</button></div>
      <div class="row" style="margin-top:8px">実験日 <input type="date" id="date" value="${esc(rec.exp_date)}">
        <label><input type="checkbox" id="o-date" ${rec.opts.date ? 'checked' : ''}> 日付を印字</label>
        <label><input type="checkbox" id="o-chem" ${rec.opts.chem !== false ? 'checked' : ''}> 化学式の数字を下付き</label>
        <label><input type="checkbox" id="o-memo" ${rec.opts.memo ? 'checked' : ''}> メモも印刷</label>
        <label><input type="checkbox" id="o-cut" ${rec.opts.cut ? 'checked' : ''}> 切り取り線（17×27cm）</label>
        <span class="muted" id="blanks"></span></div>
      <div class="tabs"><button data-tab="fill" class="on">入力（黄色の欄だけ）</button><button data-tab="edit">全体を編集</button></div></div>
    <div id="np"></div><div id="body"></div>`;
  const body = document.getElementById('body');
  const doc = rec.doc;
  (async () => {
    let tags = rec.tags;
    if (!tags && rec.protocol_id) { try { tags = ((await quietGet('protocols/' + rec.protocol_id)).data.tags) || []; } catch (e) { tags = []; } }
    notesPanel(document.getElementById('np'), tags || [], ns => { insertNotesIntoDoc(doc, ns); dirty = true; redraw(); upd(); });
  })();
  const upd = () => { const n = countBlanks(doc); document.getElementById('blanks').textContent = n ? `未入力の可変欄：${n}個` : '可変欄はすべて入力済み'; };
  const drawFill = () => {
    body.innerHTML = `<div class="legend">黄色の欄に入力してください（Tabキーで次の欄へ）。空欄のまま印刷すると、手書き用の灰色の空欄になります。</div>${renderDoc(doc, { mode: 'fill', date: rec.opts.date ? rec.exp_date : '', memo: rec.opts.memo, chem: rec.opts.chem !== false })}`;
    imageDropHandler = makeImageSetter(doc, () => { dirty = true; drawFill(); });
    bindGelDrag(body, doc, () => { dirty = true; drawFill(); });
    upd();
  };
  const drawEdit = () => {
    body.innerHTML = `<div class="split"><div id="ed"></div><div class="preview-wrap"><div class="legend">印刷イメージ（ブロックをドラッグで移動・横に並べる／右端をドラッグで幅を変える）</div><div id="pv"></div></div></div>`;
    const pv = document.getElementById('pv');
    const draw = () => { pv.innerHTML = renderDoc(doc, { mode: 'preview', date: rec.opts.date ? rec.exp_date : '', memo: rec.opts.memo, chem: rec.opts.chem !== false }); upd(); };
    let t;
    const ed = mountEditor(document.getElementById('ed'), doc, () => { dirty = true; clearTimeout(t); t = setTimeout(draw, 250); }, { withMeta: false });
    bindPreviewDrag(pv, () => doc, () => ({ mode: 'preview', date: rec.opts.date ? rec.exp_date : '', memo: rec.opts.memo, chem: rec.opts.chem !== false }), () => { dirty = true; ed.render(); draw(); });
    draw();
  };
  const redraw = () => (tab === 'fill' ? drawFill() : drawEdit());
  redraw();
  body.addEventListener('input', e => {
    const t = e.target;
    if (tab === 'fill' && t.dataset.bind) {
      applyBind(doc, t); dirty = true; upd();
      refreshDil(body, doc, t);
      refreshCulture(body, doc, t);
      if (t.dataset.live) { refreshGelPreview(body, doc, t); bindGelDrag(body, doc, () => { dirty = true; drawFill(); }); }
      return;
    }
    if (!t.classList.contains('vin')) return;
    dirty = true;
    if (t.dataset.num) setPath(doc, t.dataset.path, t.value);
    else setPath(doc, t.dataset.path, setToken(getPath(doc, t.dataset.path), +t.dataset.k, t.value));
    t.classList.toggle('empty', !t.value);
    t.style.width = Math.max(3, Math.min(30, (t.value || t.placeholder || '').length * 0.75 + 1.5)) + 'em';
    upd();
  });
  body.addEventListener('change', e => {
    const t = e.target;
    if (tab !== 'fill') return;
    if (t.dataset.act === 'img' && t.files && t.files[0]) { imageDropHandler(t.dataset.i, t.files[0]); return; }
    if (t.dataset.bind) applyBind(doc, t);
    if (!t.classList.contains('vin') && !t.dataset.bind) return;
    setTimeout(() => {
      const a = document.activeElement && document.activeElement.dataset ? document.activeElement.dataset : {};
      const key = a.key ? ['key', a.key] : a.bind ? ['bind', a.bind] : null;
      const y = window.scrollY;
      drawFill();
      window.scrollTo(0, y);
      if (key) { const el = body.querySelector(`[data-${key[0]}="${CSS.escape(key[1])}"]`); if (el) el.focus(); }
    }, 0);
  });
  body.addEventListener('click', e => {
    const f = e.target.closest('[data-fig]');
    if (!f || tab !== 'fill') return;
    if (figAction(doc, f)) { dirty = true; const y = window.scrollY; drawFill(); window.scrollTo(0, y); }
  });
  document.querySelectorAll('[data-tab]').forEach(b => b.onclick = () => {
    tab = b.dataset.tab;
    document.querySelectorAll('[data-tab]').forEach(x => x.classList.toggle('on', x === b));
    redraw();
  });
  const optBind = (elId, key) => document.getElementById(elId).onchange = e => { rec.opts[key] = e.target.checked; dirty = true; redraw(); };
  optBind('o-date', 'date'); optBind('o-chem', 'chem'); optBind('o-memo', 'memo'); optBind('o-cut', 'cut');
  document.getElementById('date').onchange = e => { rec.exp_date = e.target.value; dirty = true; redraw(); };
  const save = async () => {
    if (id) { const u = await putWithCheck('records/' + id, rec, base); if (!u) return null; base = u; }
    else { const r = await api.send('POST', 'records', { data: rec }); id = r.id; base = (await api.get('records/' + id)).updated; }
    dirty = false;
    hideBanner('data');
    return id;
  };
  document.getElementById('save').onclick = async () => {
    const wasNew = !id;
    if (!(await save())) return;
    toast('保存しました');
    if (wasNew) { currentHash = '#/record/' + id; history.replaceState(null, '', currentHash); document.querySelector('.toolbar .muted').textContent = `記録 No.${id}`; }
  };
  document.getElementById('toPrint').onclick = async () => {
    const n = countBlanks(doc);
    if (n && !confirm(`未入力の可変欄が ${n} 個あります。\n空欄のまま進むと、手書き用の灰色の空欄として印刷されます。進みますか？`)) return;
    if (!(await save())) return;
    go('#/print/' + id);
  };
  pollFn = sameView(async () => {
    if (!id) return;
    const r = await quietGet('records/' + id);
    if (!(r.updated > base)) return;
    if (!dirty) { await rerenderKeepScroll(() => viewRecord(id)); toast('他の人の更新を反映しました'); }
    else showBanner('data', '他の人がこの記録を更新しました。このまま保存すると確認が出ます。', '相手の内容を読み込む（自分の変更は捨てる）', () => { dirty = false; hideBanner('data'); viewRecord(id); });
  });
}

async function viewRecords() {
  $app.onclick = null;
  $app.innerHTML = `<div class="row"><h2>記録の一覧</h2><span class="spacer"></span><input type="text" id="q" placeholder="検索（プロトコル名・日付・中身の文字）" style="width:320px"></div><div class="card" id="list">読み込み中…</div>`;
  const list = document.getElementById('list');
  let sig = '';
  pollFn = sameView(async () => {
    const q = document.getElementById('q').value.trim();
    if (JSON.stringify(await quietGet('records' + (q ? '?q=' + encodeURIComponent(q) : ''))) !== sig) await load();
  });
  const load = async () => {
    const q = document.getElementById('q').value.trim();
    const rs = await api.get('records' + (q ? '?q=' + encodeURIComponent(q) : ''));
    sig = JSON.stringify(rs);
    list.innerHTML = rs.length ? `<table class="list"><tr><th>No.</th><th>実験日</th><th>プロトコル</th><th>保存</th><th>印刷</th><th></th></tr>
      ${rs.map(r => `<tr><td>${r.id}</td><td>${esc(r.exp_date)}</td><td><a href="#/record/${r.id}">${esc(r.protocol_name)}</a></td>
        <td class="muted">${esc(r.updated.slice(0, 16))}</td><td class="muted">${r.printed ? esc(r.printed.slice(0, 16)) : '未印刷'}</td>
        <td style="white-space:nowrap"><a class="btn small" href="#/record/${r.id}">開く</a> <a class="btn small" href="#/print/${r.id}">もう一度印刷</a>
        <button class="small" data-dup="${r.id}">複製して次の実験へ</button> <button class="small danger" data-del="${r.id}">削除</button></td></tr>`).join('')}</table>` : '<p class="muted">記録はありません。</p>';
  };
  onSearchInput(document.getElementById('q'), load, 250);
  list.onclick = async e => {
    const tg = e.target;
    if (tg.dataset.dup) { const r = await api.send('POST', `records/${tg.dataset.dup}/duplicate`); toast('複製しました（実験日は今日になっています）'); go('#/record/' + r.id); }
    else if (tg.dataset.del) { if (confirm(`記録 No.${tg.dataset.del} を削除しますか？（元に戻せません）`)) { await api.send('DELETE', `records/${tg.dataset.del}`); load(); } }
  };
  load();
}

// ============================================================
// 印刷プレビューでブロックをドラッグして動かす（横に並べる・順番を変える）
//   横に並べるのは、中身の幅の合計が印刷幅（164mm）に収まるときだけ
// ============================================================
const ROW_W = 164, ROW_GAP = 4, PX_MM = 96 / 25.4;   // mm（CSS では 1mm = 96/25.4 px）
function visibleRows(B) {
  const rows = [];
  B.forEach((b, i) => {
    if (b.print === false) return;
    const last = rows[rows.length - 1];
    if (b.beside && last && b.type !== 'pagebreak' && B[last[0]].type !== 'pagebreak') last.push(i); else rows.push([i]);
  });
  return rows;
}
function moveBlock(B, from, to, zone) {
  const X = B[from];
  // 動かすブロックが横並びの先頭なら、次のブロックを新しい先頭にする
  if (!X.beside) { for (let k = from + 1; k < B.length; k++) { if (B[k].print === false) continue; if (B[k].beside) B[k].beside = false; break; } }
  B.splice(from, 1);
  const t = to > from ? to - 1 : to;
  const row = visibleRows(B).find(r => r.includes(t)) || [t];
  if (zone === 'right') { X.beside = true; B.splice(t + 1, 0, X); }
  else if (zone === 'left') { X.beside = !!B[t].beside; B[t].beside = true; B.splice(t, 0, X); }
  else if (zone === 'top') { X.beside = false; B.splice(row[0], 0, X); }
  else { X.beside = false; B.splice(row[row.length - 1] + 1, 0, X); }
  if (!X.beside) delete X.beside;
}
// 各ブロックの中身の幅（mm）を測る
async function measureNatural(doc, opts) {
  const box = document.createElement('div');
  box.style.cssText = 'position:absolute;left:-10000px;top:0;visibility:hidden';
  box.innerHTML = renderDoc(doc, opts).replace('<div class="sheet', `<div style="width:${ROW_W}mm;padding:0;box-shadow:none;min-height:0" class="sheet natmeasure`);
  document.body.appendChild(box);
  await waitAssets(box);
  const w = {};
  box.querySelectorAll('[data-li]').forEach(el => { w[el.dataset.li] = el.offsetWidth / PX_MM; });
  box.remove();
  return w;
}
// 印刷イメージ（印刷プレビュー・編集画面の右側）でブロックを動かす・大きさを変える
//   root: 印刷イメージを入れている要素 / getDoc: 書面 / getOpts: renderDoc の設定
//   onChange(kind): 書面を書き換えた後に呼ぶ（保存・描き直し）
const RESIZE_EDGE = 8;   // 右端からこの px 以内をつかむと大きさを変える
function blockWidthMm(b, nat) {
  if (b.type === 'gel' || b.type === 'image') return (+b.width || (b.type === 'gel' ? 80 : 100)) * 1.64;
  return nat;
}
function bindPreviewDrag(root, getDoc, getOpts, onChange) {
  let nat = {}, drag = null;
  const tip = document.createElement('div');
  tip.className = 'drag-tip no-print';
  const blockEl = t => { const el = t && t.closest && t.closest('[data-li]'); return el && root.contains(el) ? el : null; };
  // 並べ方（部品の並び）を書き換えるときは、書面に持たせる
  const items = () => { const d = getDoc(); if (!Array.isArray(d.layout)) { d.layout = layoutOf(d); d.blocks.forEach(b => { delete b.beside; delete b.w; }); } return d.layout; };
  const blockOf = it => getDoc().blocks.find(b => b.id === it.id);
  const clear = () => root.querySelectorAll('.drop-top,.drop-bottom,.drop-left,.drop-right,.drop-bad').forEach(e => e.classList.remove('drop-top', 'drop-bottom', 'drop-left', 'drop-right', 'drop-bad'));
  const sameBlock = i => root.querySelectorAll(`[data-li="${i}"]`);
  const nearRight = (el, x) => { const r = el.getBoundingClientRect(); return x > r.right - RESIZE_EDGE && x < r.right + 3; };
  const showTip = (e, text, bad) => {
    const zf = parseFloat(getComputedStyle(document.documentElement).zoom) || 1;
    tip.className = 'drag-tip no-print' + (bad ? ' bad' : '');
    tip.textContent = text;
    tip.style.left = (e.clientX + 14) / zf + 'px'; tip.style.top = (e.clientY + 14) / zf + 'px';
    if (!tip.parentNode) document.body.appendChild(tip);
  };
  const zoneAt = (x, y) => {
    const el = blockEl(document.elementFromPoint(x, y));
    if (!el) return null;
    const ti = +el.dataset.li;
    if (ti === drag.i) return null;
    const B = layoutOf(getDoc());
    const r = el.getBoundingClientRect();
    const fx = (x - r.left) / r.width, fy = (y - r.top) / r.height;
    const contentFrac = Math.min(1, (nat[ti] || ROW_W) / (el.offsetWidth / PX_MM || ROW_W));
    let zone;
    if (fx > Math.min(contentFrac + 0.02, 0.85)) zone = 'right';
    else if (fx < 0.08) zone = 'left';
    else zone = fy < 0.5 ? 'top' : 'bottom';
    let ok = true, why = '';
    if (zone === 'left' || zone === 'right') {
      if (B[ti].type === 'pagebreak' || B[drag.i].type === 'pagebreak') { ok = false; why = '改ページは横に並べられません'; }
      else {
        const row = (visibleRows(B).find(rr => rr.includes(ti)) || [ti]).filter(k => k !== drag.i);
        const need = row.reduce((a, k) => a + (nat[k] || ROW_W), 0) + (nat[drag.i] || ROW_W) + ROW_GAP * row.length;
        if (need > ROW_W + 0.5) { ok = false; why = `横に入りません（あと ${Math.ceil(need - ROW_W)}mm 足りない。右端をドラッグして小さくすると入ることがあります）`; }
      }
    }
    return { el, ti, zone, ok, why };
  };
  root.addEventListener('mousemove', e => {
    if (drag) return;
    const el = blockEl(e.target);
    root.classList.toggle('rz-hot', !!(el && nearRight(el, e.clientX)));
  });
  root.addEventListener('mousedown', e => {
    if (e.button !== 0) return;
    const el = blockEl(e.target);
    if (!el || e.target.closest('input,select,textarea,button,a,summary')) return;
    e.preventDefault();
    const i = +el.dataset.li;
    const it = layoutOf(getDoc())[i];
    if (!it) return;
    if (nearRight(el, e.clientX) && it.type !== 'pagebreak') {
      // 大きさを変える：画像・泳動画像は表示の幅（%）、それ以外は部品の幅（mm）
      const r = el.getBoundingClientRect();
      const target = it.type === 'gel' && isGelImgPart(it.part) ? el.querySelector('.gel') : it.type === 'image' ? el.querySelector('img.pic') : el;
      if (!target) return;
      const scale = target.offsetWidth / target.getBoundingClientRect().width;   // 画面の px → 書面の px
      drag = { mode: 'resize', i, el, target, x0: e.clientX, w0: target.offsetWidth, scale, r };
      return;
    }
    drag = { mode: 'move', i, x: e.clientX, y: e.clientY, on: false };
    measureNatural(getDoc(), getOpts()).then(w => { nat = w; });
  });
  const onMoveEv = e => {
    if (!drag) return;
    if (drag.mode === 'resize') {
      const w = Math.max(15 * PX_MM, Math.min(ROW_W * PX_MM, drag.w0 + (e.clientX - drag.x0) * drag.scale));
      drag.mm = Math.round(w / PX_MM);
      drag.target.style.width = drag.mm + 'mm';
      drag.target.style.maxWidth = 'none';
      showTip(e, `幅 ${drag.mm}mm（ダブルクリックで元の大きさ）`);
      return;
    }
    if (!drag.on) {
      if (Math.abs(e.clientX - drag.x) + Math.abs(e.clientY - drag.y) < 6) return;
      drag.on = true; sameBlock(drag.i).forEach(x => x.classList.add('dragging'));
    }
    clear();
    const z = zoneAt(e.clientX, e.clientY);
    drag.z = z;
    if (!z) showTip(e, '動かしたい場所まで持っていく');
    else if (!z.ok) { z.el.classList.add('drop-bad'); showTip(e, z.why, true); }
    else {
      sameBlock(z.ti).forEach(x => x.classList.add('drop-' + z.zone));
      showTip(e, { top: 'この上へ移動', bottom: 'この下へ移動', left: '左に並べる', right: '右に並べる' }[z.zone]);
    }
    // 端まで来たら自動でスクロール（画面全体と、編集画面の右側の枠）
    const sc = root.closest('.preview-wrap');
    const dy = e.clientY < 90 ? -18 : e.clientY > window.innerHeight - 50 ? 18 : 0;
    if (dy) { window.scrollBy(0, dy); if (sc) sc.scrollTop += dy; }
  };
  const onUpEv = () => {
    if (!drag) return;
    const d = drag; drag = null;
    clear(); tip.remove(); root.querySelectorAll('.dragging').forEach(x => x.classList.remove('dragging'));
    if (d.mode === 'resize') {
      if (!d.mm) return;
      const L = items(), it = L[d.i], b = blockOf(it);
      const gi = gelImgOfPart(b, it.part);
      if (gi) gi.width = Math.round(d.mm / 1.64);
      else if (it.type === 'image') b.width = Math.round(d.mm / 1.64);
      else it.w = d.mm;
      onChange('resize');
      return;
    }
    if (d.on && d.z && d.z.ok) { moveBlock(items(), d.i, d.z.ti, d.z.zone); onChange('move'); }
  };
  root.addEventListener('dblclick', e => {
    const el = blockEl(e.target);
    if (!el || !nearRight(el, e.clientX)) return;
    const L = items(), it = L[+el.dataset.li], b = blockOf(it);
    const gi = gelImgOfPart(b, it.part);
    if (gi) gi.width = it.part === 'img' ? 80 : 48; else if (it.type === 'image') b.width = 100; else delete it.w;
    onChange('resize');
  });
  // 画面を開き直しても、前の画面の分が残らないように付け替える
  const key = root.id || 'pv';
  bindPreviewDrag.prev = bindPreviewDrag.prev || {};
  const old = bindPreviewDrag.prev[key];
  if (old) { document.removeEventListener('mousemove', old[0]); document.removeEventListener('mouseup', old[1]); }
  bindPreviewDrag.prev[key] = [onMoveEv, onUpEv];
  document.addEventListener('mousemove', onMoveEv);
  document.addEventListener('mouseup', onUpEv);
}

async function viewPrint(id) {
  $app.onclick = null;
  const r = await api.get('records/' + id);
  const rec = r.data;
  $app.innerHTML = `<div class="toolbar no-print"><div class="row"><h2 style="margin:0">印刷プレビュー</h2><span class="muted">${esc(rec.protocol_name)}　記録 No.${id}</span><span class="spacer"></span>
      <span class="colorsel">色 <label><input type="radio" name="pcolor" value="color" ${rec.opts.mono ? '' : 'checked'}> カラー</label><label><input type="radio" name="pcolor" value="mono" ${rec.opts.mono ? 'checked' : ''}> 白黒向け</label></span>
      <span class="colorsel">詰め方 <label title="文字の大きさはそのまま（ページが増えることがあります）"><input type="radio" name="pfit" value="size" ${rec.opts.fit === 'pages' ? '' : 'checked'}> 文字優先</label><label title="少し縮めてページ数を減らします"><input type="radio" name="pfit" value="pages" ${rec.opts.fit === 'pages' ? 'checked' : ''}> ページ優先</label></span>
      <button id="undo" disabled>元に戻す</button> <button id="unrow" title="ドラッグで変えた並び・横並び・幅をすべて元に戻す">並べ方をリセット</button>
      <a class="btn" href="#/record/${id}">← 入力に戻る</a> <button class="primary big" id="pr">印刷する</button></div>
      <div class="muted" style="margin-top:6px">ブロックをドラッグすると動かせます：ほかのブロックの<b>右側の空き</b>に落とすと横に並び（幅が入るときだけ）、<b>上半分・下半分</b>に落とすとその上・下へ移ります。ブロックの<b>右端</b>をドラッグすると幅（画像は大きさ）を変えられます（右端をダブルクリックで元に戻す）。並べ方はこの記録に保存されます。<br>
      印刷画面では「用紙サイズ：A4」「倍率：100%（既定）」「余白：既定」にし、「ヘッダーとフッター」のチェックを外してください。切りたい場所を変えたいときは「改ページ」ブロックを入れてください。</div></div>
    <div class="color-help no-print" id="colorhelp"></div>
    <div class="pages dragmode${rec.opts.mono ? ' mono' : ''}" id="pages"><div class="muted">ページを組み立て中…</div></div>`;
  const pagesEl = document.getElementById('pages');
  const opts = () => ({ mode: 'print', date: rec.opts.date ? rec.exp_date : '', memo: rec.opts.memo, chem: rec.opts.chem !== false, cut: !!rec.opts.cut, fit: rec.opts.fit === 'pages' ? 'pages' : 'size' });
  const undo = [];   // 動かす前の並び
  const undoBtn = document.getElementById('undo');
  const snap = () => clone({ blocks: rec.doc.blocks, layout: rec.doc.layout });
  let before = snap();
  bindPreviewDrag(pagesEl, () => rec.doc, opts, async () => { undo.push(before); await saveAndDraw(); });
  const draw = async () => {
    const y = window.scrollY;
    pagesEl.innerHTML = await paginateHtml(rec.doc, opts());
    before = snap();
    window.scrollTo(0, y);
    undoBtn.disabled = !undo.length;
    document.getElementById('unrow').disabled = !rec.doc.layout && !rec.doc.blocks.some(b => b.beside || b.w);
  };
  const saveAndDraw = async () => {
    const u = await putWithCheck('records/' + id, rec, r.updated);
    if (!u) { await viewPrint(id); return; }
    r.updated = u;
    await draw();
  };
  undoBtn.onclick = async () => { if (!undo.length) return; const u = undo.pop(); rec.doc.blocks = u.blocks; if (u.layout) rec.doc.layout = u.layout; else delete rec.doc.layout; await saveAndDraw(); toast('元に戻しました'); };
  document.getElementById('unrow').onclick = async () => { undo.push(snap()); delete rec.doc.layout; rec.doc.blocks.forEach(b => { delete b.beside; delete b.w; }); await saveAndDraw(); toast('並べ方を元に戻しました（編集画面の順・横並びなし）'); };
  // 色：カラーで印刷するときは印刷画面の設定を案内。白黒向けは、黄色の強調を灰色・赤字を太字＋下線にする
  const colorHelp = () => {
    document.getElementById('colorhelp').innerHTML = rec.opts.mono
      ? '<b>白黒向け</b>：黄色の強調は灰色の網かけ、赤字は黒の太字＋波線で印刷します（白黒プリンターでも区別できます）。'
      : '<b>カラーで印刷するには</b>：印刷画面で <b>「カラー」を「カラー」</b> にしてください（見当たらないときは「詳細設定」を開く。「白黒」になっていると色が付きません）。プリンターによっては「プリンターのプロパティ（システムダイアログを使用して印刷）」の中で「カラー」を選びます。';
  };
  colorHelp();
  document.querySelectorAll('input[name=pfit]').forEach(rb => rb.onchange = async () => {
    if (!rb.checked) return;
    rec.opts.fit = rb.value === 'pages' ? 'pages' : 'size';
    const u = await putWithCheck('records/' + id, rec, r.updated); if (u) r.updated = u;
    await draw();
  });
  document.querySelectorAll('input[name=pcolor]').forEach(rb => rb.onchange = async () => {
    rec.opts.mono = rb.value === 'mono' && rb.checked;
    pagesEl.classList.toggle('mono', !!rec.opts.mono);
    colorHelp();
    const u = await putWithCheck('records/' + id, rec, r.updated);
    if (u) r.updated = u;
  });
  await draw();
  document.getElementById('pr').onclick = () => window.print();
  pollFn = sameView(async () => { const r2 = await quietGet('records/' + id); if (r2.updated !== r.updated) await rerenderKeepScroll(() => viewPrint(id)); });
  window.onafterprint = async () => { if (location.hash === '#/print/' + id) { await api.send('POST', `records/${id}/printed`); toast('印刷日時を記録しました'); } };
}

function viewHelp() {
  $app.onclick = null;
  const P = { mode: 'preview', chem: true };
  // 印刷での見た目（用紙と同じ明朝・同じ描き方）
  const ex = s => `<span class="sheet hx-inline">${inlineFmt(s, P)}</span>`;
  const sheet = html => `<div class="sheet hx-sheet">${html}</div>`;
  const code = s => `<code class="hx-code">${esc(s)}</code>`;
  const kbd = s => s.split(/\+(?!$)/).map(k => `<kbd>${esc(k)}</kbd>`).join('<span class="hx-plus">+</span>');
  // 「書く」と「印刷では」を左右に並べた見本
  const pair = (src, html) => `<div class="hx-pair"><div><div class="hx-cap">編集欄に書く</div><pre class="hx-src">${esc(src)}</pre></div>
    <div class="hx-arrow" aria-hidden="true">→</div><div><div class="hx-cap">印刷では</div>${sheet(html)}</div></div>`;
  const sec = (id, icon, title, lead, body) => `<section class="card hx-sec" id="hx-${id}" data-hx><h3><span class="hx-ico" aria-hidden="true">${icon}</span>${title}</h3>${lead ? `<p class="hx-lead">${lead}</p>` : ''}${body}</section>`;

  const fmtRows = [
    ['太字', '**Buffer P1**', 'Ctrl+B', '試薬名・大事な数字'],
    ['強調（黄色のマーカー）', '==37℃==', 'Ctrl+Alt+H', '見落としたくない条件'],
    ['注意（赤い字）', '!!無菌操作!!', 'Ctrl+Alt+R', '危険・失敗しやすい所'],
    ['下線', '__50mLファルコン__', 'Ctrl+U', '器具・チューブの指定'],
    ['枠囲み', '||PCR||', 'Ctrl+Alt+K', 'ラベル・略号'],
  ];
  const autoRows = [
    ['MgCl2, (NH4)2SO4, H2O', '化学式の数字 → 下付き', '自動'],
    ['His12, His6-Orc2', 'タグの個数 → 下付き', '自動'],
    ['Orc2(1-236)', 'タンパク質名の直後の残基範囲 → 上付き', '自動'],
    ['Mg^{2+}', '上付き（手で指定）', 'Ctrl+Shift+='],
    ['K_{d}', '下付き（手で指定）', 'Ctrl+Shift++'],
  ];
  const keys = [
    ['Ctrl+Alt+V', '可変欄'], ['Ctrl+Alt+D', '可変欄（選んだ文字を既定値に）'], ['Ctrl+B', '太字'], ['Ctrl+Alt+H', '強調（黄）'],
    ['Ctrl+Alt+R', '注意（赤）'], ['Ctrl+U', '下線'], ['Ctrl+Alt+K', '枠囲み'], ['Ctrl+Shift+=', '上付き'], ['Ctrl+Shift++', '下付き'],
    ['Tab', '行の先頭：字下げ／行の途中：縦をそろえる位置'], ['Shift+Tab', '字下げを戻す'], ['Tab', '記録を書く画面：次の黄色の欄へ'],
  ];
  const faq = [
    ['化学式でない文字まで下付きになった（例：プライマー名 KO1）', '記録の画面の「化学式の数字を下付き」のチェックを外します。一部だけ直したいときは、自動に頼らず ^{ } と _{ } で手で書きます。'],
    ['記号（[[ や ** ）が印刷にそのまま出る', '前と後ろの記号がそろっているか確かめてください（例：**太字** の後ろの ** を忘れていないか）。ボタンで付けると、記号を打ち間違えません。'],
    ['ページの途中で、見出しや手順が切れる', '「印刷プレビュー」でブロックをドラッグして並べ替えるか、編集画面で「＋ ここにブロックを追加」→「改ページ」を入れます。'],
    ['カラーで印刷したのに白黒になる', '印刷画面の「カラー」を「カラー」にします（見当たらないときは「詳細設定」の中）。白黒プリンターなら、印刷プレビューの「色」で「白黒向け」を選ぶと、黄色は灰色、赤字は太字＋波線になります。'],
    ['Word や PDF の手順書を使いたい', '「プロトコルの管理」の「ファイルを選ぶ」で取り込めます（画面にドラッグ＆ドロップでも可）。取り込んだ後に自由に直せます。'],
    ['画面の文字が小さい・大きい', '画面右上の「文字 小・中・大・特大」で変えられます。印刷の大きさは変わりません。'],
  ];

  $app.innerHTML = `<div class="help">
  <div class="hx-hero">
    <div><h2>書き方のヘルプ</h2><p class="hx-sub">はじめての人は <b>①「3ステップ」</b> → <b>②「練習帳」</b> の順に見ると、すぐ使えます。</p></div>
    <input type="text" id="hxq" placeholder="やりたいことで探す（例：太字、赤、矢印、そろえる）" aria-label="ヘルプを探す">
  </div>
  <nav class="hx-toc" aria-label="目次">${[['flow', '3ステップ'], ['try', '練習帳'], ['var', '可変欄'], ['fmt', '文字の飾り'], ['align', '縦をそろえる'], ['steps', '操作手順の矢印'], ['group', 'かっこ・まとめ'], ['sub', '上付き・下付き'], ['fx', '試薬の式'], ['keys', 'ショートカット'], ['faq', '困ったとき']]
    .map(([id, t]) => `<button type="button" class="hx-chip" data-jump="hx-${id}">${t}</button>`).join('')}</nav>
  <p class="hx-none muted" hidden>見つかりませんでした。別の言葉で探すか、目次から選んでください。</p>

  ${sec('flow', '🧭', 'このツールの使い方は3ステップ', '', `<ol class="hx-flow">
    <li><span class="hx-num">1</span><b>プロトコルを作る</b><span>手順書を1回だけ作ります。毎回変わる数字は「可変欄」にしておきます。</span><a class="btn small" href="#/protocols">プロトコルの管理へ</a></li>
    <li><span class="hx-num">2</span><b>記録を書く</b><span>実験のたびに、黄色の欄（可変欄）だけを埋めます。ほかは自動で入ります。</span><a class="btn small" href="#/">ホームへ</a></li>
    <li><span class="hx-num">3</span><b>印刷する</b><span>「保存して印刷プレビュー」→「印刷する」。ノートに貼れる大きさで出ます。</span><a class="btn small" href="#/records">記録の一覧へ</a></li></ol>`)}

  ${sec('try', '✏️', '練習帳：書いてすぐ試せる', '下の欄に書くと、右に印刷での見た目が出ます。上のボタンも本物と同じように使えます。ここで書いた内容は保存されません。', `
    <div class="hx-try blk">
      <div class="hx-try-bar">${markupBar()}</div>
      <div class="row hx-try-opt">ブロックの種類 <label><input type="radio" name="hxk" value="text" checked> 文章</label><label><input type="radio" name="hxk" value="steps"> 操作手順（↓自動）</label>
        <span class="spacer"></span><span class="muted">見本を入れる：</span>
        <button type="button" class="small" data-hxs="mat">試薬と量</button><button type="button" class="small" data-hxs="steps">操作手順</button><button type="button" class="small" data-hxs="fmt">文字の飾り</button><button type="button" class="small" data-hxs="clear">空にする</button></div>
      <div class="hx-try-grid"><textarea id="hxta" rows="9" spellcheck="false"></textarea><div class="hx-try-out" id="hxout" aria-live="polite"></div></div>
    </div>`)}

  ${sec('var', '🟨', '可変欄：毎回変わる所を、あとで埋める欄にする', 'サンプル数・温度・日付のように<b>実験のたびに変わる所</b>に使います。記録を書く画面では黄色の入力欄になり、空のまま印刷すると手書き用の灰色の欄になります。', `
    <div class="hx-3">
      <div><div class="hx-cap">① プロトコルに書く</div><pre class="hx-src">インキュベート [[温度=37]]℃
サンプル [[サンプル数]] 本</pre></div>
      <div><div class="hx-cap">② 記録を書く画面</div>${sheet('<div class="ln">インキュベート <input class="vin" value="37" readonly tabindex="-1" style="width:3em">℃</div><div class="ln">サンプル <input class="vin empty" value="" placeholder="サンプル数" readonly tabindex="-1" style="width:6.5em"> 本</div>')}</div>
      <div><div class="hx-cap">③ 印刷では</div>${sheet(`<div class="ln">${inlineFmt('インキュベート [[温度=37]]℃', { mode: 'print', chem: true })}</div><div class="ln">${inlineFmt('サンプル [[サンプル数]] 本', { mode: 'print', chem: true })}</div>`)}</div>
    </div>
    <table class="hx-table"><tr><th>作り方</th><th>書き方</th><th>こんなときに</th></tr>
      <tr data-hx><td>文字を選ばずに「可変欄」ボタン（${kbd('Ctrl+Alt+V')}）</td><td>${code('[[]]')}</td><td>とりあえず空の欄を入れたい</td></tr>
      <tr data-hx><td>文字を選んで「可変欄」ボタン</td><td>${code('[[サンプル数]]')}</td><td>何を書く欄か、薄い字で説明を出したい</td></tr>
      <tr data-hx><td>数字を選んで「可変欄（既定値つき）」（${kbd('Ctrl+Alt+D')}）</td><td>${code('[[=37]]')}</td><td>いつもの値を最初から入れておきたい</td></tr>
      <tr data-hx><td>説明と既定値の両方</td><td>${code('[[温度=37]]')}</td><td>いつもは37だが、変えることもある</td></tr>
      <tr data-hx><td>日本語入力のまま全角で打つ</td><td>${code('［［温度］］')}</td><td>入力の切り替えが面倒（自動で [[温度]] に直る）</td></tr></table>`)}

  ${sec('fmt', '🖍️', '文字の飾り：太字・強調・注意など', '文字を<b>選んでからボタン</b>を押します（またはショートカット）。同じボタンをもう一度押すと外れます。', `
    <table class="hx-table"><tr><th>飾り</th><th>書き方</th><th>印刷では</th><th>ショートカット</th><th>使いどころ</th></tr>
    ${fmtRows.map(([n, s, k, u]) => `<tr data-hx><td><b>${n}</b></td><td>${code(s)}</td><td>${ex(s)}</td><td class="nowrap">${kbd(k)}</td><td class="muted">${u}</td></tr>`).join('')}</table>`)}

  ${sec('align', '📐', '「：」を縦にそろえる（文章ブロック）', '試薬と量のように「名前：量」が続くときに、<b>「：」の位置をそろえて読みやすく</b>します。Word のタブと同じ考え方です。', `
    ${pair('Agarose［Tab］：0.14g\nTAE buffer［Tab］：14 mL\nEtBr（10 mg/mL）［Tab］：1 µL', renderText('Agarose\t：0.14g\nTAE buffer\t：14 mL\nEtBr（10 mg/mL）\t：1 µL', P))}
    <ul class="hx-list"><li data-hx><b>ボタンで：</b>行を選んで「「：」を縦にそろえる」→ 各行の最初の「：」がそろいます（もう一度押すと元に戻る）。</li>
      <li data-hx><b>キーで：</b>行の途中で ${kbd('Tab')} を押すと、そこがそろえる位置になります（「：」がなくても、1行に何か所でも可）。</li>
      <li data-hx><b>そろう範囲：</b>続いた行（字下げが同じ）がまとめてそろいます。空行で区切れます。</li>
      <li data-hx><b>行の先頭</b>で ${kbd('Tab')} を押したときは、字下げになります。</li></ul>`)}

  ${sec('steps', '⬇️', '操作手順ブロック：矢印は自動で入る', '<b>1行に1つの操作</b>を書くだけで、操作の間に下向きの矢印が入ります。補足は字下げするか「※」で始めます。', `
    ${pair('・遠心（14,000rpm、1min、25℃）\n・上清をピペットで除く\n　・字下げした行は補足（矢印は入らない）\n※「※」で始まる行も補足\n\n・空行の後は、矢印なしで始まる', renderSteps('・遠心（14,000rpm、1min、25℃）\n・上清をピペットで除く\n　・字下げした行は補足（矢印は入らない）\n※「※」で始まる行も補足\n\n・空行の後は、矢印なしで始まる', P))}`)}

  ${sec('group', '🗂️', 'かっこ・まとめ：何行かをひとまとまりにする', '行を選んで「その他の書式」のボタンを押すと、前後に印の行が入ります。', `
    <div class="hx-grid3">
      <div data-hx><div class="hx-cap">まとめてかっこ（ ）</div>${pair('((\n　Buffer P1 を加える\n　vortex\n))', renderText('((\n　Buffer P1 を加える\n　vortex\n))', P))}</div>
      <div data-hx><div class="hx-cap">中かっこ ｝＋コメント</div>${pair('>>\n・スイングローター：4℃\n・RNase：常温に溶かす\n<< 両方とも30分かかる', renderText('>>\n・スイングローター：4℃\n・RNase：常温に溶かす\n<< 両方とも30分かかる', P))}</div>
      <div data-hx><div class="hx-cap">まとめて枠 ▢</div>${pair('{{\n　※ここは無菌操作\n　※手袋を替える\n}}', renderText('{{\n　※ここは無菌操作\n　※手袋を替える\n}}', P))}</div>
    </div>`)}

  ${sec('sub', '🧪', '上付き・下付き：化学式は自動', 'よく使う形は自動で直ります。思いどおりにならないときだけ、手で指定します。', `
    <table class="hx-table"><tr><th>書き方</th><th>印刷では</th><th>どうなる</th><th>手で付けるとき</th></tr>
    ${autoRows.map(([s, m, k]) => `<tr data-hx><td>${code(s)}</td><td>${ex(s)}</td><td>${m}</td><td class="nowrap">${k === '自動' ? '<span class="hx-badge">自動</span>' : kbd(k)}</td></tr>`).join('')}</table>`)}

  ${sec('fx', '🧮', '試薬の式：計算のしかたを自分で決める（Excel のように）', '「試薬と量（自動計算）」ブロックで、試薬の行の「種類」を<b>「式（自分で決める）」</b>にすると、Excel のように <b>=</b> で始まる式で量を決められます。印刷には計算した数字だけが出ます。', `
    <div class="hx-pair"><div><div class="hx-cap">編集欄（作製量 440 mL、1Lあたりで計算）</div><table class="hx-table hx-fxt"><tr><th>試薬名</th><th>種類</th><th>1Lあたり／式</th></tr>
      <tr><td>1M Tris-HCl</td><td>計算</td><td>50 mL</td></tr><tr><td>5M NaCl</td><td>計算</td><td>20 mL</td></tr>
      <tr><td>EtBr</td><td>式</td><td>${code('=[[終濃度=0.5]]*N/[[原液濃度=10]]')} µL</td></tr>
      <tr><td>水</td><td>式</td><td>${code('=N-{1M Tris-HCl}-{5M NaCl}')} mL</td></tr></table></div>
      <div class="hx-arrow" aria-hidden="true">→</div><div><div class="hx-cap">印刷では</div>${sheet(renderMaterials({ type: 'materials', label: '〇バッファー', mode: 'volume', base: 1, base_unit: 'L', make_unit: 'mL', n: '440', rows: [
        { name: '1M Tris-HCl', kind: 'calc', per1: '50', unit: 'mL' }, { name: '5M NaCl', kind: 'calc', per1: '20', unit: 'mL' },
        { name: 'EtBr', kind: 'formula', formula: '=[[終濃度=0.5]]*N/[[原液濃度=10]]', unit: 'µL' }, { name: '水', kind: 'formula', formula: '=N-{1M Tris-HCl}-{5M NaCl}', unit: 'mL' }] }, 'hx', { mode: 'print', chem: true }))}</div></div>
    <table class="hx-table"><tr><th>書けるもの</th><th>例</th><th>意味</th></tr>
      <tr data-hx><td><b>N</b></td><td>${code('=N*0.5')}</td><td>作製量（「1量 × サンプル数」のときはサンプル数）</td></tr>
      <tr data-hx><td><b>{試薬名}</b></td><td>${code('=N-{Tris}-{NaCl}')}</td><td>同じブロックのほかの行の量（その行の単位のまま）。試薬名を変えたら式も直す</td></tr>
      <tr data-hx><td><b>[[ ]]</b></td><td>${code('=[[終濃度=10]]*N/[[原液濃度]]')}</td><td>記録を書くときに毎回入力する黄色の欄。= の後ろはいつもの値</td></tr>
      <tr data-hx><td>+ − * / ^ ( )</td><td>${code('=(N+2)*1.1')}</td><td>足す・引く・掛ける・割る・累乗・かっこ（× ÷ と全角でも可）</td></tr>
      <tr data-hx><td>%</td><td>${code('=N*10%')}</td><td>10% は 0.1</td></tr>
      <tr data-hx><td>ROUNDUP(数, 桁)</td><td>${code('=ROUNDUP(N*0.37, 1)')}</td><td>切り上げ（桁を省くと整数）。ROUND＝四捨五入、ROUNDDOWN＝切り捨て</td></tr>
      <tr data-hx><td>MAX(…)・MIN(…)</td><td>${code('=MAX(N*0.01, 1)')}</td><td>いちばん大きい・小さい数（例：最低でも 1）</td></tr>
      <tr data-hx><td>ABS・SQRT</td><td>${code('=SQRT(N)')}</td><td>絶対値・平方根</td></tr></table>
    <ul class="hx-list"><li data-hx>式の欄の下に、いまの作製量で計算した結果が出ます。書き間違いがあると、どこがおかしいかが<b>赤字</b>で出ます（印刷には出ません）。</li>
      <li data-hx>「式を印刷」にチェックを入れると、量の右に（10×作製量÷原液濃度）のように式も印刷されます。</li>
      <li data-hx>[[ ]] を使った式は、記録を書く画面で量の右に黄色の欄が出ます。入れると量がすぐ計算し直されます。</li></ul>`)}

  ${sec('keys', '⌨️', 'ショートカット', 'ボタンにマウスを乗せても、同じ説明とショートカットが出ます。', `
    <div class="hx-keys">${keys.map(([k, t]) => `<div class="hx-key" data-hx><span class="nowrap">${kbd(k)}</span><span>${t}</span></div>`).join('')}</div>`)}

  ${sec('faq', '🛟', '困ったとき', '', faq.map(([q, a]) => `<details class="hx-faq" data-hx><summary>${q}</summary><p>${a}</p></details>`).join(''))}
  </div>`;

  // ---- 目次：押すとその場所へ ----
  $app.querySelectorAll('[data-jump]').forEach(b => b.onclick = () => {
    const t = document.getElementById(b.dataset.jump);
    if (t) t.scrollIntoView({ behavior: 'smooth', block: 'start' });
  });
  // ---- 探す：言葉を含む項目・まとまりだけ残す（日本語入力の変換中は待つ） ----
  const q = document.getElementById('hxq');
  onSearchInput(q, () => {
    const w = normQ(q.value.trim());
    let any = false;
    $app.querySelectorAll('.hx-sec').forEach(s => {
      const hitSec = !w || normQ(s.querySelector('h3').textContent + (s.querySelector('.hx-lead') || { textContent: '' }).textContent).includes(w);
      let hitItem = false;
      s.querySelectorAll('[data-hx]').forEach(it => {
        const ok = !w || hitSec || normQ(it.textContent).includes(w);
        it.classList.toggle('hx-hide', !ok);
        if (ok && w) hitItem = true;
        // 探して見つかった「困ったとき」は開いて見せ、探すのをやめたら閉じる
        if (it.tagName === 'DETAILS') { if (ok && w && !hitSec) { it.open = true; it.dataset.auto = '1'; } else if (!w && it.dataset.auto) { it.open = false; delete it.dataset.auto; } }
      });
      const show = !w || hitSec || hitItem;
      s.hidden = !show;
      if (show) any = true;
    });
    $app.querySelector('.hx-none').hidden = any;
  }, 200);
  // ---- 練習帳：書くとすぐ右に印刷の見た目 ----
  const SAMPLES = {
    mat: ['text', '【材料】\nAgarose\t：0.14g\nTAE buffer\t：14 mL\nEtBr（10 mg/mL）\t：[[量=1]] µL\n　※よく混ぜてから電子レンジへ'],
    steps: ['steps', '・菌液を [[量=1.5]] mL 取る\n・遠心（14,000rpm、1min、25℃）\n　※ローターのバランスを取る\n・上清を除く\n・==Buffer P1== を 250 µL 加える'],
    fmt: ['text', '**太字**　==強調（黄）==　!!注意（赤）!!\n__下線__　||枠囲み||\nMgCl2　H2O　Mg^{2+}'],
  };
  const ta = document.getElementById('hxta'), out = document.getElementById('hxout');
  const kind = () => ($app.querySelector('input[name="hxk"]:checked') || {}).value || 'text';
  const draw = () => {
    const v = ta.value;
    out.innerHTML = v.trim() ? sheet(kind() === 'steps' ? renderSteps(v, P) : renderText(v, P)) : '<p class="muted hx-empty">ここに印刷での見た目が出ます。左の欄に書くか、「見本を入れる」を押してください。</p>';
  };
  ta.addEventListener('input', draw);
  $app.querySelectorAll('input[name="hxk"]').forEach(r => r.onchange = draw);
  $app.querySelectorAll('[data-hxs]').forEach(b => b.onclick = () => {
    const s = SAMPLES[b.dataset.hxs];
    if (s) { $app.querySelector(`input[name="hxk"][value="${s[0]}"]`).checked = true; ta.value = s[1]; } else ta.value = '';
    draw(); ta.focus();
  });
  ta.value = SAMPLES.mat[1];
  bindMarkupBar($app.querySelector('.hx-try'));
  draw();
}

router();

// ===== 画面の見た目の補助（上のメニュー・言葉の途中で改行しない） =====
// 上のメニューで今いる画面を濃く表示し、せまい画面ではアイコンだけにする
(function () {
  function mark() {
    var h = location.hash || '#/';
    document.querySelectorAll('.topbar nav a').forEach(function (a) {
      var t = a.getAttribute('href');
      var on = t === '#/' ? (h === '#/' || h === '#' || h === '')
        : h.indexOf(t) === 0 || (t === '#/protocols' && h.indexOf('#/protocol/') === 0) || (t === '#/records' && /^#\/(record|new|print)\//.test(h));
      a.classList.toggle('on', !!on);
    });
  }
  document.querySelectorAll('.topbar nav a').forEach(function (a) { a.title = a.textContent.trim(); });
  // 画面の実際の広さ（文字の大きさ「小〜特大」も考える）がせまいときは、上のメニューをアイコンだけにする
  function fitSide() {
    var z = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--z')) || 1;
    document.documentElement.classList.toggle('nav-mini', innerWidth / z < 1180);
  }
  window.addEventListener('resize', fitSide);
  new MutationObserver(fitSide).observe(document.documentElement, { attributes: true, attributeFilter: ['style'] });
  fitSide();
  window.addEventListener('hashchange', mark);
  mark();
  // 横並びの行の中の短い文字（「実験日」「並び順」など）を、途中で折り返さないまとまりにする
  function wrapLabels(root) {
    root.querySelectorAll('.row, .blk-head').forEach(function (row) {
      Array.prototype.slice.call(row.childNodes).forEach(function (n) {
        if (n.nodeType !== 3) return;
        var t = n.textContent.trim();
        if (!t || t.length > 16) return;
        var sp = document.createElement('span'); sp.className = 'nw'; sp.textContent = n.textContent;
        row.replaceChild(sp, n);
      });
    });
  }
  // 一覧の日付（2026-12-01）や時刻（20:11）は、途中で折り返さない
  var DT = /\d{4}-\d{2}-\d{2}|\d{1,2}:\d{2}/g;
  function wrapDates(root) {
    root.querySelectorAll('table.list td, .notecard, .muted').forEach(function (cell) {
      if (cell.closest('.sheet, .page, #pv')) return;
      Array.prototype.slice.call(cell.childNodes).forEach(function (n) {
        if (n.nodeType !== 3 || !DT.test(n.textContent)) return;
        DT.lastIndex = 0;
        var frag = document.createDocumentFragment(), t = n.textContent, last = 0, m;
        while ((m = DT.exec(t))) {
          frag.appendChild(document.createTextNode(t.slice(last, m.index)));
          var sp = document.createElement('span'); sp.className = 'nw'; sp.textContent = m[0]; frag.appendChild(sp);
          last = m.index + m[0].length;
        }
        frag.appendChild(document.createTextNode(t.slice(last)));
        cell.replaceChild(frag, n);
      });
    });
  }
  var app = document.getElementById('app');
  new MutationObserver(function () { wrapLabels(app); wrapDates(app); }).observe(app, { childList: true, subtree: true });
  wrapLabels(app); wrapDates(app);
})();

// ===== テーマ（色・文字の形）を選ぶ。PCごとに覚える（印刷には効かない） =====
(function () {
  const THEMES = [['', 'ラベンダー', '#cdb6fa'], ['mint', 'ミント', '#9fe1cb'], ['sky', 'スカイ', '#b5d4f4'], ['peach', 'ピーチ', '#f5c4b3'], ['night', 'ナイト（暗い）', '#2c2950']];
  const FONTS = [['', 'BIZ UDPゴシック', '"BIZ UDPGothic","BIZ UDPゴシック",sans-serif'], ['noto', 'Noto Sans JP', '"Noto Sans JP",sans-serif'],
    ['kyokasho', 'UDデジタル教科書体', '"UD Digi Kyokasho NP-R","UD デジタル 教科書体 NP-R","UD Digi Kyokasho N-R",sans-serif'], ['meiryo', 'メイリオ', '"Meiryo UI","Meiryo",sans-serif'], ['yu', '游ゴシック', '"Yu Gothic UI","Yu Gothic",sans-serif']];
  const get = k => { try { return localStorage.getItem(k) || ''; } catch (e) { return ''; } };
  const put = (k, v) => { try { if (v) localStorage.setItem(k, v); else localStorage.removeItem(k); } catch (e) { /* 覚えられなくても使える */ } };
  const apply = () => {
    const t = get('jn_theme'), f = get('jn_font'), h = document.documentElement;
    if (t) h.dataset.theme = t; else delete h.dataset.theme;
    if (f) h.dataset.font = f; else delete h.dataset.font;
    if (get('jn_chara') === 'off') h.dataset.chara = 'off'; else delete h.dataset.chara;
  };
  apply();
  const bar = document.querySelector('.topbar');
  if (!bar) return;
  const wrap = document.createElement('span');
  wrap.className = 'theme-wrap no-print';
  wrap.innerHTML = `<button type="button" class="theme-btn" aria-haspopup="true" aria-expanded="false" title="画面の色と文字の形を変える（このPCだけ。印刷は変わりません）"><i aria-hidden="true"></i><span>テーマ</span></button>
    <div class="theme-pop" hidden role="dialog" aria-label="テーマ">
      <h4>色</h4><div class="theme-row">${THEMES.map(([v, l, c]) => `<button type="button" class="theme-opt" data-theme-v="${v}"><span class="sw" style="background:${c}"></span>${l}</button>`).join('')}</div>
      <h4>文字の形</h4><div class="theme-row">${FONTS.map(([v, l, ff]) => `<button type="button" class="theme-opt font" data-font-v="${v}" style="font-family:${ff.replace(/"/g, '&quot;')}"><b>遠心 1min</b>${l}</button>`).join('')}</div>
      <h4>キャラクター</h4><div class="theme-row"><button type="button" class="theme-opt" data-chara-v=""><span class="sw" style="background:#f4a3c0"></span>表示する</button><button type="button" class="theme-opt" data-chara-v="off"><span class="sw" style="background:#d4d2da"></span>表示しない</button></div>
      <p class="theme-note">このPCだけに覚えます（ほかの人の画面は変わりません）。印刷の文字（明朝体）と用紙の見た目は変わりません。</p>
    </div>`;
  const zoom = bar.querySelector('.zoomctl');
  if (zoom) bar.insertBefore(wrap, zoom); else bar.appendChild(wrap);
  if (zoom) zoom.style.marginLeft = '0';
  wrap.style.marginLeft = 'auto';
  const btn = wrap.querySelector('.theme-btn'), pop = wrap.querySelector('.theme-pop');
  const mark = () => {
    pop.querySelectorAll('[data-theme-v]').forEach(b => b.classList.toggle('on', b.dataset.themeV === get('jn_theme')));
    pop.querySelectorAll('[data-font-v]').forEach(b => b.classList.toggle('on', b.dataset.fontV === get('jn_font')));
    pop.querySelectorAll('[data-chara-v]').forEach(b => b.classList.toggle('on', b.dataset.charaV === get('jn_chara')));
  };
  const open = v => { pop.hidden = !v; btn.setAttribute('aria-expanded', String(v)); if (v) mark(); };
  btn.onclick = e => { e.stopPropagation(); open(pop.hidden); };
  pop.onclick = e => {
    e.stopPropagation();
    const b = e.target.closest('[data-theme-v],[data-font-v],[data-chara-v]');
    if (!b) return;
    if (b.dataset.themeV !== undefined) put('jn_theme', b.dataset.themeV);
    else if (b.dataset.fontV !== undefined) put('jn_font', b.dataset.fontV);
    else { put('jn_chara', b.dataset.charaV); apply(); window.dispatchEvent(new Event('jn-chara')); }
    apply(); mark();
  };
  document.addEventListener('click', () => open(false));
  document.addEventListener('keydown', e => { if (e.key === 'Escape') open(false); });
})();

// ===== キャラクター（オリジナル。ブロックの種類ごとに1人ずつ。表情はブロックごとに変わる） =====
//   テーマの窓の「キャラクター」で、あり／なしを選べる（PCごとに覚える。印刷には出ない）
function charaFaceOf(b, i) {
  const t = String(b.id || i);
  let h = 0;
  for (let k = 0; k < t.length; k++) h = (h * 31 + t.charCodeAt(k)) >>> 0;
  return h % 4;
}
const CHARA = (() => {
  // 顔：0 にっこり／1 ウインク／2 わあ（口を開ける）／3 すやすや
  const face = (cx, cy, s, e) => {
    const k = n => +(n * s).toFixed(2), E = '#2b2233';
    const eye = (x, wink) => wink ? `<path d="M${x - k(3)} ${cy} q${k(3)} ${k(-3)} ${k(6)} 0" stroke="${E}" stroke-width="${k(1.8)}" fill="none" stroke-linecap="round"/>`
      : `<circle cx="${x}" cy="${cy}" r="${k(2.6)}" fill="${E}"/><circle cx="${x + k(0.9)}" cy="${cy - k(1)}" r="${k(0.9)}" fill="#fff"/>`;
    const sleepy = x => `<path d="M${x - k(3)} ${cy} q${k(3)} ${k(3)} ${k(6)} 0" stroke="${E}" stroke-width="${k(1.8)}" fill="none" stroke-linecap="round"/>`;
    const eyes = e === 1 ? eye(cx - k(7), true) + eye(cx + k(7)) : e === 3 ? sleepy(cx - k(7)) + sleepy(cx + k(7)) : eye(cx - k(7)) + eye(cx + k(7));
    const mouth = e === 2 ? `<ellipse cx="${cx}" cy="${cy + k(6)}" rx="${k(2.8)}" ry="${k(3.2)}" fill="${E}"/><ellipse cx="${cx}" cy="${cy + k(7.5)}" rx="${k(1.8)}" ry="${k(1.3)}" fill="#ff8aa5"/>`
      : e === 3 ? `<path d="M${cx - k(2)} ${cy + k(6)} h${k(4)}" stroke="${E}" stroke-width="${k(1.8)}" stroke-linecap="round"/>`
      : `<path d="M${cx - k(3.5)} ${cy + k(4)} Q${cx} ${cy + k(8)} ${cx + k(3.5)} ${cy + k(4)}" stroke="${E}" stroke-width="${k(1.8)}" fill="none" stroke-linecap="round"/>`;
    const cheeks = `<ellipse cx="${cx - k(12)}" cy="${cy + k(5)}" rx="${k(3.4)}" ry="${k(2.2)}" fill="#ff9db5" opacity=".75"/><ellipse cx="${cx + k(12)}" cy="${cy + k(5)}" rx="${k(3.4)}" ry="${k(2.2)}" fill="#ff9db5" opacity=".75"/>`;
    const zz = e === 3 ? `<text x="${cx + k(13)}" y="${cy - k(9)}" font-size="${k(9)}" font-family="sans-serif" font-weight="700" fill="#7b8ab8">z</text>` : '';
    return eyes + mouth + cheeks + zz;
  };
  const L = 'stroke-width="2.5" stroke-linejoin="round" stroke-linecap="round"';
  // 名前：[ブロックの種類, 名前, 体（顔の位置 cx, cy, 大きさ）]
  const BODY = {
    heading: ['しけんかん', (e) => `<rect x="21" y="3" width="22" height="7" rx="3" fill="#ffd6e4" stroke="#8a2850" ${L}/><path d="M23 10h18v40a9 9 0 0 1-18 0z" fill="#fff5f9" stroke="#8a2850" ${L}/><path d="M24.3 30h15.4v20a7.7 7.7 0 0 1-15.4 0z" fill="#f4a3c0"/>${face(32, 40, 0.62, e)}`],
    text: ['ビーカー', (e) => `<path d="M13 8h38l-3 4v40c0 4-3 6-6 6H22c-3 0-6-2-6-6V12z" fill="#eef4ff" stroke="#0c447c" ${L}/><path d="M16.5 30h31v22c0 2.5-2 4-4 4h-23c-2 0-4-1.5-4-4z" fill="#85b7eb"/><path d="M41 16h5M41 22h5" stroke="#0c447c" stroke-width="2"/>${face(32, 41, 0.85, e)}`],
    steps: ['ピペット', (e) => `<path d="M28 34h8v14l-2.5 13h-3L28 48z" fill="#f7f7fb" stroke="#4a3d6b" ${L}/><path d="M29.3 44h5.4v4l-1.8 10h-1.8l-1.8-10z" fill="#b99cf5"/><circle cx="32" cy="19" r="16" fill="#ff8f8f" stroke="#8a2020" ${L}/><ellipse cx="25" cy="12" rx="4" ry="2.5" fill="#fff" opacity=".55"/>${face(32, 19, 0.75, e)}`],
    materials: ['フラスコ', (e) => `<path d="M24 6h16v4h-2v12l14 26c3 6-1 12-8 12H20c-7 0-11-6-8-12l14-26V10h-2z" fill="#f4efff" stroke="#4a3d6b" ${L}/><path d="M17 40h30l5 9c2 5-1 9-7 9H19c-6 0-9-4-7-9z" fill="#b99cf5"/><circle cx="27" cy="31" r="2" fill="#d9c9fb"/><circle cx="36" cy="27" r="1.5" fill="#d9c9fb"/>${face(32, 45, 0.85, e)}`],
    mastermix: ['チューブ', (e) => `<rect x="18" y="5" width="28" height="9" rx="3" fill="#bfe9db" stroke="#0b5a4b" ${L}/><path d="M46 8c5 0 8 3 8 7" stroke="#0b5a4b" stroke-width="2.5" fill="none"/><path d="M19 16h26v20L34 58c-1 3-3 3-4 0L19 36z" fill="#f2fbf8" stroke="#0b5a4b" ${L}/><path d="M20.5 27h23v9L33.5 55c-.8 1.8-2.2 1.8-3 0L20.5 36z" fill="#5dcaa5"/>${face(32, 32, 0.8, e)}`],
    pcr: ['おんどけい', (e) => `<rect x="26" y="3" width="12" height="38" rx="6" fill="#fff" stroke="#8a2020" ${L}/><path d="M29.5 16h5v26h-5z" fill="#ff6b6b"/><path d="M38 12h4M38 20h4M38 28h4" stroke="#8a2020" stroke-width="2"/><circle cx="32" cy="47" r="14" fill="#ff6b6b" stroke="#8a2020" ${L}/>${face(32, 47, 0.68, e)}`],
    dilution: ['チップ', (e) => `<path d="M12 8h40l-3 6H15z" fill="#cfe3fb" stroke="#0c447c" ${L}/><path d="M15 14h34L35 58c-1 3-5 3-6 0z" fill="#eaf3fd" stroke="#0c447c" ${L}/><path d="M22 36h20l-7 22c-1 3-5 3-6 0z" fill="#85b7eb" opacity=".8"/>${face(32, 25, 0.8, e)}`],
    gibson: ['ディーエヌエー', (e) => `<circle cx="32" cy="36" r="22" fill="#e9e3fb" stroke="#4a3d6b" ${L}/><path d="M22 4c8 4 12 8 20 12M42 4c-8 4-12 8-20 12" stroke="#7f77dd" stroke-width="3" fill="none" stroke-linecap="round"/><path d="M27 7.5h10M26 12.5h12" stroke="#f0997b" stroke-width="2.5" stroke-linecap="round"/>${face(32, 36, 0.9, e)}`],
    table: ['しやくびん', (e) => `<rect x="24" y="3" width="16" height="9" rx="2" fill="#4a3d6b"/><path d="M26 12h12v5l8 6v32c0 3-2 5-5 5H23c-3 0-5-2-5-5V23l8-6z" fill="#c98a4b" stroke="#6b3a12" ${L}/><rect x="21" y="30" width="22" height="20" rx="3" fill="#fffaf2" stroke="#6b3a12" stroke-width="2"/>${face(32, 39, 0.62, e)}`],
    image: ['だいちょうきん', (e) => `<path d="M8 40c-6 2-8 6-6 9M56 40c6 2 8 6 6 9M14 26c-4-3-5-7-3-10M50 26c4-3 5-7 3-10" stroke="#3b6d11" stroke-width="2" fill="none" stroke-linecap="round"/><rect x="7" y="18" width="50" height="32" rx="16" fill="#c0dd97" stroke="#3b6d11" ${L}/><circle cx="16" cy="28" r="2" fill="#97c459"/><circle cx="48" cy="41" r="2.5" fill="#97c459"/>${face(32, 33, 0.85, e)}`],
    tubes: ['こうぼ', (e) => `<circle cx="49" cy="17" r="10" fill="#faeeda" stroke="#854f0b" ${L}/><circle cx="29" cy="38" r="22" fill="#fac775" stroke="#854f0b" ${L}/><circle cx="20" cy="26" r="2.5" fill="#fff" opacity=".6"/>${face(29, 38, 0.9, e)}`],
    gel: ['ゲル', (e) => `<rect x="6" y="12" width="52" height="42" rx="6" fill="#e6f1fb" stroke="#0c447c" ${L}/><path d="M13 18h6M24 18h6M35 18h6M46 18h6" stroke="#0c447c" stroke-width="2.5" stroke-linecap="round"/><path d="M13 26h6M24 30h6M35 28h6M46 32h6M13 46h6M46 47h6" stroke="#378add" stroke-width="2.5" stroke-linecap="round"/>${face(32, 40, 0.75, e)}`],
    pagebreak: ['シャーレ', (e) => `<ellipse cx="32" cy="40" rx="27" ry="15" fill="#fff4ea" stroke="#a14a0c" ${L}/><ellipse cx="32" cy="36" rx="23" ry="11" fill="#ffd9bd"/><circle cx="20" cy="33" r="3" fill="#f0997b"/><circle cx="45" cy="38" r="2.4" fill="#f0997b"/>${face(32, 37, 0.85, e)}`],
  };
  const svg = body => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">${body}</svg>`;
  const uri = s => `url("data:image/svg+xml,${encodeURIComponent(s)}")`;
  const get = (type, e = 0) => svg((BODY[type] || BODY.text)[1](e));
  return { BODY, get, uri, name: t => (BODY[t] || BODY.text)[0] };
})();
// キャラクターの CSS を作って入れる（ブロックの右上からのぞく／種類名の左に小さな顔）
(function () {
  let css = '';
  for (const t of Object.keys(CHARA.BODY)) for (let e = 0; e < 4; e++) {
    css += `html:not([data-chara="off"]) .blk[data-btype="${t}"][data-face="${e}"]::after { background-image: ${CHARA.uri(CHARA.get(t, e))}; }\n`;
  }
  for (const t of Object.keys(CHARA.BODY)) css += `html:not([data-chara="off"]) .blk[data-btype="${t}"] .blk-head .type::before { background-image: ${CHARA.uri(CHARA.get(t, 0))}; }\n`;
  const st = document.createElement('style');
  st.textContent = css;
  document.head.appendChild(st);
})();
// 画面の上の吹き出し（ホーム・プロトコルの編集・記録を書く）。ことばは毎回少しずつ変わる
(function () {
  const TALK = {
    home: [['text', 'おつかれさま！今日はどの実験をする？', 'プロトコルを選んで「このプロトコルで書く」を押してね'], ['pcr', 'PCR の前は、氷の準備も忘れずに！', '書いた記録は「記録の一覧」からいつでも開けるよ'],
      ['tubes', 'ふわぁ…今日もいっしょにがんばろう', 'Tailscale を入れると、研究室の外からも開けるよ'], ['image', 'ぼくたち、今日もすくすく増殖中！', '画面右上の「テーマ」で、色や文字の形を変えられるよ']],
    protocol: [['materials', 'ブロックの間の「＋」から、見出しや手順を足せるよ', 'わたしたちが、ブロックの種類ごとに見張ってるね'], ['steps', '手順は1行に1つ書くと、矢印が自動で入るよ', '毎回変わる数字は「可変欄」にしておくと便利！'],
      ['mastermix', 'Master mix は「全体−他」で水の量を自動で合わせられるよ', '式（自分で決める）も使えるよ'], ['dilution', '段階希釈は、最終濃度からも決められるよ', '結果の欄で、液が足りるかすぐ分かるよ']],
    record: [['mastermix', '黄色の欄だけ埋めれば、印刷できるよ', '空のまま印刷すると、手書き用の灰色の欄になるよ'], ['heading', 'Tab キーで、次の黄色の欄に進めるよ', '注意点にチェックすると、書面の最後に追加できるよ'],
      ['gel', '泳動の画像は、図の下の「この図を編集」で直せるよ', '保存して印刷プレビューで、並べ方も変えられるよ']],
  };
  function add() {
    if (document.documentElement.dataset.chara === 'off') return;
    const h = location.hash || '#/';
    const key = h.startsWith('#/protocol/') ? 'protocol' : /^#\/(record|new)\//.test(h) ? 'record' : null;
    const app = document.getElementById('app');
    if (!key || !app || app.querySelector('.chara-talk')) return;
    const anchor = app.querySelector('.home > h2') || app.querySelector('.toolbar') || app.querySelector('h2');
    if (!anchor) return;
    const list = TALK[key], [t, msg, sub] = list[Math.floor(Math.random() * list.length)];
    const d = document.createElement('div');
    d.className = 'chara-talk no-print';
    d.innerHTML = `<i style="background-image:url('data:image/svg+xml,${encodeURIComponent(CHARA.get(t, Math.floor(Math.random() * 3)))}')" title="${CHARA.name(t)}"></i><div class="bub">${msg}<small>${sub}</small><button type="button" class="chara-x" title="この吹き出しを閉じる" aria-label="吹き出しを閉じる">×</button></div>`;
    d.querySelector('.chara-x').onclick = () => d.remove();
    anchor.insertAdjacentElement('afterend', d);
  }
  const app = document.getElementById('app');
  if (app) new MutationObserver(add).observe(app, { childList: true });
  window.addEventListener('jn-chara', () => { document.querySelectorAll('.chara-talk').forEach(e => e.remove()); add(); });
  add();
})();

// ===== ホームの「今日の必須問題」（薬剤師国家試験の必須レベル。5択。日替わり） =====
//   日付で決まるので、同じ日は3人とも同じ問題。正解すると解説と「まとめて覚える」（同じテーマの周辺知識）が出る
//   「別の問題」で、ほかの問題も解ける。今日の問題に正解したかはPCごとに覚える
const QUIZ_CHARA = { '物理': 'pcr', '化学': 'materials', '生物': 'image', '衛生': 'pagebreak', '薬理': 'mastermix', '薬剤': 'dilution', '病態・薬物治療': 'heading', '法規・制度・倫理': 'table', '実務': 'text' };
const quizDay = () => { const d = new Date(); return Math.floor(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / 86400000); };
const quizBold = t => esc(t).replace(/\*\*(.+?)\*\*/g, '<b>$1</b>');
function quizLoad() {
  if (window.HISSU_QUIZ) return Promise.resolve(window.HISSU_QUIZ);
  return new Promise((ok, ng) => { const sc = document.createElement('script'); sc.src = '/hissu_quiz.js'; sc.onload = () => ok(window.HISSU_QUIZ || []); sc.onerror = ng; document.head.appendChild(sc); });
}
function quizGet(k) { try { return localStorage.getItem(k); } catch (e) { return null; } }
function quizPut(k, v) { try { localStorage.setItem(k, v); } catch (e) { /* 覚えられなくても使える */ } }
async function mountQuiz(index) {
  const box = document.getElementById('quiz-box');
  if (!box) return;
  let list;
  try { list = await quizLoad(); } catch (e) { box.innerHTML = ''; return; }
  if (!list.length) return;
  const day = quizDay();
  const todayIdx = ((day * 29) % list.length + list.length) % list.length;   // 29 ずつ進めて、科目がばらけるように
  const idx = index == null ? todayIdx : index;
  const q = list[idx], isToday = idx === todayIdx;
  const doneKey = `jn_quiz_${day}_${q.id}`;
  const charaOn = document.documentElement.dataset.chara !== 'off' && typeof CHARA !== 'undefined';
  const ch = QUIZ_CHARA[q.subj] || 'text';
  const d = new Date();
  box.innerHTML = `<div class="quiz card" data-idx="${idx}">
    <div class="quiz-h">${charaOn ? `<i class="quiz-ch" style="background-image:url('data:image/svg+xml,${encodeURIComponent(CHARA.get(ch, day % 3))}')" title="${CHARA.name(ch)}"></i>` : ''}
      <div class="quiz-ht"><b>${isToday ? `今日の必須問題（${d.getMonth() + 1}月${d.getDate()}日）` : 'ほかの必須問題'}</b>
        <span class="quiz-tags"><span class="quiz-tag">${esc(q.subj)}</span><span class="quiz-tag sub">${esc(q.theme)}</span></span></div>
      <span class="spacer"></span><button type="button" class="small quiz-other" title="別の問題を出す（今日の問題は変わりません）">別の問題 ↻</button>
      ${isToday ? '' : '<button type="button" class="small quiz-today">今日の問題に戻る</button>'}</div>
    <p class="quiz-q">${esc(q.q)}</p>
    <div class="quiz-cs">${q.c.map((c, k) => `<button type="button" class="quiz-c" data-k="${k + 1}"><span class="quiz-no">${k + 1}</span><span>${esc(c)}</span></button>`).join('')}</div>
    <div class="quiz-fb" aria-live="polite"></div>
    <p class="quiz-src">自作の確認問題（過去問の再録ではありません）。テーマ別のまとめは「--claude-nifty-dirac-rvenjq」の docs/03・04 から。</p>
  </div>`;
  const card = box.querySelector('.quiz'), fb = card.querySelector('.quiz-fb');
  let miss = 0;
  const showAnswer = (right) => {
    card.classList.add('done');
    card.querySelectorAll('.quiz-c').forEach(b => { b.disabled = true; if (+b.dataset.k === q.a) b.classList.add('ok'); });
    fb.innerHTML = `<div class="quiz-res ${right ? 'ok' : 'show'}">${right ? (miss ? `✓ 正解！（${miss + 1}回目で正解）` : '✓ 正解！') : `正解は <b>${q.a}</b> です`}</div>
      <div class="quiz-exp"><div class="quiz-exp-h">解説</div><p>${quizBold(q.exp)}</p></div>
      ${q.core ? `<div class="quiz-core"><div class="quiz-exp-h">まとめて覚える：${esc(q.core_theme)}</div><p>${quizBold(q.core)}</p>${q.how ? `<p class="quiz-how">よく出る問われ方：${quizBold(q.how)}</p>` : ''}</div>` : ''}`;
    if (right && isToday) quizPut(doneKey, '1');
  };
  card.querySelectorAll('.quiz-c').forEach(b => b.onclick = () => {
    if (card.classList.contains('done')) return;
    if (+b.dataset.k === q.a) { b.classList.add('ok'); showAnswer(true); return; }
    miss++;
    b.classList.add('ng'); b.disabled = true;
    fb.innerHTML = `<div class="quiz-res ng">✗ ちがいます。もう一度選んでみてください。</div>${miss >= 2 ? '<button type="button" class="small quiz-reveal">答えと解説を見る</button>' : ''}`;
    const rv = fb.querySelector('.quiz-reveal'); if (rv) rv.onclick = () => showAnswer(false);
  });
  card.querySelector('.quiz-other').onclick = () => { let k; do { k = Math.floor(Math.random() * list.length); } while (list.length > 1 && (k === idx)); mountQuiz(k); };
  const back = card.querySelector('.quiz-today'); if (back) back.onclick = () => mountQuiz();
  if (isToday && quizGet(doneKey)) { card.querySelector(`.quiz-c[data-k="${q.a}"]`).classList.add('ok'); showAnswer(true); fb.querySelector('.quiz-res').textContent = '✓ 今日の問題は正解済みです'; }
}
window.addEventListener('jn-chara', () => { const c = document.querySelector('#quiz-box .quiz'); if (c) mountQuiz(+c.dataset.idx); });
