// 間取りに付ける印とメモ
// - 設備の印（project.points）：コンセント・TV端子・照明の位置 { id, kind, x, y, label }
// - 実測メモ（project.measures）：測った2点と長さ { id, x1, y1, x2, y2, value, note }。value が null なら、まだ測っていない所
// どちらも間取りに付くもので、レイアウト（家具の配置）を切り替えても変わらない
import { escapeHtml, corners, pointInPolygon } from './geometry.js';
import { layerOf, groupOf } from './data/furniture-library.js';
import { OPENING_LABELS } from './floorplan.js';

export const POINT_KINDS = {
  outlet: { label: 'コンセント', color: '#0f766e' },
  tv: { label: 'TV端子', color: '#7c3aed' },
  light: { label: '照明', color: '#b45309' },
};
export const pointName = pt => pt.label || POINT_KINDS[pt.kind].label;

const MATCH_CM = 2; // 実測と図の差がこの長さまでなら「合っている」とみなす
const COLORS = { ok: '#15803d', diff: '#dc2626', todo: '#c2570c' };

export const drawnLength = m => Math.hypot(m.x2 - m.x1, m.y2 - m.y1);

/** 実測メモの状態：'ok' 実測と図が合っている / 'diff' 図とずれている / 'todo' まだ測っていない */
export function measureStatus(m) {
  if (!(m.value > 0)) return 'todo';
  return Math.abs(m.value - drawnLength(m)) <= MATCH_CM ? 'ok' : 'diff';
}
export const measureColor = m => COLORS[measureStatus(m)];

export function measureText(m) {
  const drawn = Math.round(drawnLength(m));
  const st = measureStatus(m);
  if (st === 'todo') return `未実測（図 ${drawn}）`;
  const v = Math.round(m.value * 10) / 10;
  return st === 'ok' ? `${v}` : `実測 ${v}（図 ${drawn}）`;
}

/** 幅をまだ測っていないドア・窓・収納扉 */
export const unmeasuredOpenings = project => (project.openings || []).filter(o => !o.measured);

/** 保存したファイルの中身を確かめ、使えないものを除く */
export function cleanMarks(p) {
  const nums = (o, keys) => o && typeof o === 'object' && keys.every(k => Number.isFinite(o[k]));
  p.points = (Array.isArray(p.points) ? p.points : []).filter(o => nums(o, ['x', 'y']) && o.id && Object.hasOwn(POINT_KINDS, o.kind));
  p.measures = (Array.isArray(p.measures) ? p.measures : []).filter(o => nums(o, ['x1', 'y1', 'x2', 'y2']) && o.id)
    .map(o => ({ ...o, value: Number(o.value) > 0 ? Number(o.value) : null }));
}

// ---------------------------------------------------------------------------
// 位置合わせ
// ---------------------------------------------------------------------------
/** コンセント・TV端子を、いちばん近い壁の面（クリックした側）に付ける。近くに壁がなければそのまま */
export function snapToWallFace(project, pt, tol = 30) {
  const r = project.room;
  const cand = [];
  if (pt.x >= r.x - tol && pt.x <= r.x + r.width + tol && pt.y >= r.y - tol && pt.y <= r.y + r.depth + tol) {
    const cx = Math.min(Math.max(pt.x, r.x), r.x + r.width), cy = Math.min(Math.max(pt.y, r.y), r.y + r.depth);
    cand.push({ x: cx, y: r.y }, { x: cx, y: r.y + r.depth }, { x: r.x, y: cy }, { x: r.x + r.width, y: cy });
  }
  for (const w of project.walls || []) {
    const cx = Math.min(Math.max(pt.x, w.x), w.x + w.w), cy = Math.min(Math.max(pt.y, w.y), w.y + w.h);
    // 長い面だけに付ける（壁の切り口には付けない）
    if (w.w >= w.h) cand.push({ x: cx, y: w.y }, { x: cx, y: w.y + w.h });
    else cand.push({ x: w.x, y: cy }, { x: w.x + w.w, y: cy });
  }
  let best = null, bestD = tol;
  for (const c of cand) {
    const d = Math.hypot(c.x - pt.x, c.y - pt.y);
    if (d < bestD) { best = c; bestD = d; }
  }
  const q = best || pt;
  return { x: Math.round(q.x * 2) / 2, y: Math.round(q.y * 2) / 2 };
}

/** 実測メモの端を、近くの壁の面にそろえる。start があれば、ほぼ縦・横の線をまっすぐにする */
export function snapMeasureEnd(project, pt, tol, start = null) {
  const r = project.room;
  const xs = [r.x, r.x + r.width], ys = [r.y, r.y + r.depth];
  for (const w of project.walls || []) {
    if (pt.y >= w.y - tol && pt.y <= w.y + w.h + tol) xs.push(w.x, w.x + w.w);
    if (pt.x >= w.x - tol && pt.x <= w.x + w.w + tol) ys.push(w.y, w.y + w.h);
  }
  const near = (v, list) => {
    const b = list.reduce((a, c) => (Math.abs(c - v) < Math.abs(a - v) ? c : a));
    return Math.abs(b - v) <= tol ? b : Math.round(v);
  };
  const q = { x: near(pt.x, xs), y: near(pt.y, ys) };
  if (start) {
    const dx = Math.abs(pt.x - start.x), dy = Math.abs(pt.y - start.y);
    if (dy < dx * 0.2) q.y = start.y; else if (dx < dy * 0.2) q.x = start.x;
  }
  return q;
}

// ---------------------------------------------------------------------------
// 描画
// ---------------------------------------------------------------------------
const NS = 'vector-effect="non-scaling-stroke"';

function measureSVG(m, px, sel, interactive) {
  const len = drawnLength(m) || 1;
  const ux = (m.x2 - m.x1) / len, uy = (m.y2 - m.y1) / len;
  const color = measureColor(m), todo = measureStatus(m) === 'todo';
  const a = Math.min(7 * px, len / 3);
  const head = (x, y, d) => `<path d="M${x + d * a * ux - a * 0.5 * uy},${y + d * a * uy + a * 0.5 * ux} L${x},${y} L${x + d * a * ux + a * 0.5 * uy},${y + d * a * uy - a * 0.5 * ux}" fill="none" stroke="${color}" stroke-width="1.6" ${NS}/>`;
  const ends = `x1="${m.x1}" y1="${m.y1}" x2="${m.x2}" y2="${m.y2}"`;
  const fs = 11 * px;
  // 文字は線に沿わせ、逆さにならないようにする
  let ang = Math.atan2(uy, ux) * 180 / Math.PI;
  if (ang > 90) ang -= 180; else if (ang <= -90) ang += 180;
  const mx = (m.x1 + m.x2) / 2, my = (m.y1 + m.y2) / 2;
  // 線より長い文字は短くする（詳しくは選ぶと右パネルに出る）
  let text = measureText(m);
  if (!sel && text.length * fs * 0.8 > len) text = todo ? `?${Math.round(len)}` : `${Math.round(m.value * 10) / 10}`;
  let s = `<g ${interactive ? `class="measure-memo" data-measure-id="${m.id}"` : ''}>`;
  if (interactive) s += `<line ${ends} stroke="transparent" stroke-width="${12 * px}"/>`;
  s += `<line ${ends} stroke="${color}" stroke-width="${sel ? 3 : 1.4}" ${todo ? 'stroke-dasharray="6 4"' : ''} ${NS}/>`;
  s += head(m.x1, m.y1, 1) + head(m.x2, m.y2, -1);
  s += `<text x="${mx}" y="${my}" transform="rotate(${ang} ${mx} ${my})" font-size="${fs}" font-weight="600" text-anchor="middle" dominant-baseline="central" fill="${color}" stroke="#fff" stroke-width="${fs * 0.4}" paint-order="stroke">${escapeHtml(text)}</text>`;
  if (sel && interactive) {
    for (const k of [1, 2]) s += `<circle data-measure-end="${k}" cx="${m[`x${k}`]}" cy="${m[`y${k}`]}" r="${7 * px}" fill="#fff" stroke="#1f6feb" stroke-width="2" ${NS}/>`;
  }
  return s + '</g>';
}

function pointSVG(pt, px, sel, interactive) {
  const { color } = POINT_KINDS[pt.kind];
  const r = 8 * px;
  let s = `<g ${interactive ? `class="plan-point" data-point-id="${pt.id}"` : ''} transform="translate(${pt.x} ${pt.y})">`;
  s += `<title>${escapeHtml(pointName(pt))}</title>`;
  if (interactive) s += `<circle r="${14 * px}" fill="transparent"/>`; // 指でも押せる大きさ
  if (sel) s += `<circle r="${r * 1.5}" fill="rgba(31,111,235,0.15)" stroke="#1f6feb" stroke-width="2" ${NS}/>`;
  s += `<circle r="${r}" fill="#fff" stroke="${color}" stroke-width="1.8" ${NS}/>`;
  if (pt.kind === 'tv') {
    s += `<text font-size="${9 * px}" font-weight="700" text-anchor="middle" dominant-baseline="central" fill="${color}">TV</text>`;
  } else {
    const d = pt.kind === 'light'
      ? `M${-r * 0.7},${-r * 0.7} L${r * 0.7},${r * 0.7} M${r * 0.7},${-r * 0.7} L${-r * 0.7},${r * 0.7}`
      : `M${-r * 0.32},${-r * 0.45} V${r * 0.45} M${r * 0.32},${-r * 0.45} V${r * 0.45}`;
    s += `<path d="${d}" stroke="${color}" stroke-width="1.8" ${NS}/>`;
  }
  return s + '</g>';
}

/** 設備の印と実測メモの SVG（画面・PNG・印刷で共通） */
export function marksSVG(project, { px = 1, points = true, measures = true, interactive = false, selection = null } = {}) {
  const isSel = (kind, o) => selection?.kind === kind && selection.id === o.id;
  let s = '';
  if (measures) for (const m of project.measures || []) s += measureSVG(m, px, isSel('measure', m), interactive);
  if (points) for (const pt of project.points || []) s += pointSVG(pt, px, isSel('point', pt), interactive);
  return s;
}

// ---------------------------------------------------------------------------
// チェック
// ---------------------------------------------------------------------------
const OUTLET_HEIGHT = 25; // 一般的なコンセントの高さ（cm）。これより低い家具ではふさがれない
const TV_REACH = 200; // TV端子からこの距離までなら、ふつうのアンテナ線で届くとみなす
// 自分がコンセントを使う家具（近くにあるほうがよい）
const USES_POWER = ['tv', 'tvboard', 'fridge', 'washer', 'lamp', 'robot', 'robot-dock', 'kitchen', 'desk'];

function distToRect(p, a) {
  return Math.hypot(Math.max(a.x - p.x, 0, p.x - a.x - a.width), Math.max(a.y - p.y, 0, p.y - a.y - a.depth));
}
/** その点がある部屋（壁の面の上の点は、いちばん近い部屋） */
function areaOf(project, p) {
  let best = null, bestD = 20;
  for (const a of project.areas || []) {
    const d = distToRect(p, a);
    if (d < bestD) { best = a; bestD = d; }
  }
  return best;
}
/** 点から多角形（家具の外形）までの距離。中なら 0 */
function distToPoly(p, poly) {
  if (pointInPolygon(p, poly)) return 0;
  let best = Infinity;
  poly.forEach((a, i) => {
    const b = poly[(i + 1) % poly.length];
    const dx = b.x - a.x, dy = b.y - a.y;
    const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy || 1)));
    best = Math.min(best, Math.hypot(p.x - a.x - t * dx, p.y - a.y - t * dy));
  });
  return best;
}

/** 設備の印と家具の関係：[{ level, type, message, itemIds }] */
export function pointIssues(project, furniture) {
  const out = [];
  const points = project.points || [];
  const outlets = points.filter(o => o.kind === 'outlet'), tvs = points.filter(o => o.kind === 'tv');
  if (!outlets.length && !tvs.length) return out;
  const placed = furniture.filter(f => layerOf(f) === 'normal').map(f => ({ f, poly: corners(f), g: groupOf(f), area: areaOf(project, f) }));
  const outletAreas = outlets.map(o => areaOf(project, o));

  // コンセントが家具の裏に隠れる（壁の向こう側の部屋の家具は除く）
  for (const { f, poly, g, area } of placed) {
    if (f.autoFixture || USES_POWER.includes(g) || (f.height || 0) <= OUTLET_HEIGHT) continue;
    outlets.forEach((o, i) => {
      if (outletAreas[i] !== area || distToPoly(o, poly) > 5) return;
      out.push({ level: 'info', type: 'outlet', message: `「${f.name}」が${pointName(o)}をふさいでいます（延長コードを先に挿しておくなどの工夫が必要です）`, itemIds: [f.id] });
    });
  }

  // テレビと TV端子の距離（テレビを置いていなければテレビボードで見る）
  if (!tvs.length) return out;
  const screens = placed.filter(o => o.g === 'tv');
  const boards = placed.filter(o => o.g === 'tvboard' && !screens.some(s => distToPoly(s.f, o.poly) < 30));
  for (const { f, poly, area } of [...screens, ...boards]) {
    const same = tvs.filter(o => areaOf(project, o) === area);
    if (!same.length) {
      out.push({ level: 'warn', type: 'tv', message: `「${f.name}」を置いた${area ? `「${area.label}」` : '場所'}に TV端子がありません`, itemIds: [f.id] });
      continue;
    }
    const d = Math.min(...same.map(o => distToPoly(o, poly)));
    if (d > TV_REACH) out.push({ level: 'warn', type: 'tv', message: `「${f.name}」が TV端子から約${Math.round(d)}cm 離れています（長いアンテナ線が必要です）`, itemIds: [f.id] });
  }
  return out;
}

// ---------------------------------------------------------------------------
// 右パネル
// ---------------------------------------------------------------------------
/** 右パネルの「設備の印」「実測メモ」の一覧 */
export function marksPanelHTML(project, mode) {
  const points = project.points || [], measures = project.measures || [];
  const modeBtn = (m, label, cls = '') => `<button data-act="mode" data-arg="${m}" class="${cls} ${mode === m ? 'active' : ''}">${label}</button>`;
  const row = (act, id, color, name, sub) => `<button class="list-item" data-act="${act}" data-arg="${id}"><span class="dot" style="background:${color}"></span><span class="grow">${escapeHtml(name)}</span><span class="muted">${escapeHtml(sub)}</span></button>`;
  const todo = measures.filter(m => measureStatus(m) === 'todo');
  const done = measures.filter(m => measureStatus(m) !== 'todo');
  const diff = done.filter(m => measureStatus(m) === 'diff').length;
  const ops = unmeasuredOpenings(project);
  const memoRow = m => row('select-measure', m.id, measureColor(m), m.note || '（メモなし）', measureStatus(m) === 'todo' ? `図 ${Math.round(drawnLength(m))}cm` : `${measureText(m)}cm`.replace('）cm', '）'));
  return `
  <div class="section">
    <h3>コンセント・TV端子・照明</h3>
    <div class="btn-row">${Object.entries(POINT_KINDS).map(([k, v]) => modeBtn(`point-${k}`, `＋ ${v.label}`)).join('')}</div>
    ${points.length ? `<details><summary>置いた印 ${points.length}個</summary><div class="list">${points.map(o => row('select-point', o.id, POINT_KINDS[o.kind].color, pointName(o), areaOf(project, o)?.label || '')).join('')}</div></details>`
      : '<p class="muted" style="margin:0">置いておくと、家具がコンセントをふさぐ・テレビが TV端子から遠いときに「チェック」で知らせます。</p>'}
  </div>
  <div class="section">
    <h3>実測メモ</h3>
    <div class="btn-row">${modeBtn('add-memo', '📐 実測メモを付ける', 'accent-outline')}</div>
    <p class="muted" style="margin:0"><span style="color:${COLORS.ok}">緑</span>＝実測済み、<span style="color:${COLORS.diff}">赤</span>＝実測と図がずれている、<span style="color:${COLORS.todo}">オレンジの点線</span>＝まだ測っていない</p>
    ${measures.length ? `<details><summary>実測済み ${done.length}件${diff ? `（うち図とずれ ${diff}件）` : ''}</summary><div class="list">${done.map(memoRow).join('')}</div></details>` : ''}
    ${todo.length || ops.length ? `<details ${measures.length ? 'open' : ''}><summary>まだ測っていない所 ${todo.length + ops.length}件</summary><div class="list">
      ${todo.map(memoRow).join('')}${ops.map(o => row('select-opening', o.id, COLORS.todo, `${o.label || OPENING_LABELS[o.type]}の幅`, `図 ${Math.round(o.width)}cm`)).join('')}</div></details>` : ''}
  </div>`;
}

export function pointPropsHTML(pt, field) {
  return `
  <div class="section">
    <div class="section-title"><h3>${POINT_KINDS[pt.kind].label}の設定</h3><button class="icon-btn" data-act="deselect" title="選択を解除">✕</button></div>
    <label class="field">種類<select data-bind="point.kind">${Object.entries(POINT_KINDS).map(([k, v]) => `<option value="${k}">${v.label}</option>`).join('')}</select></label>
    ${field('名前・メモ（2口、エアコン用など）', 'point.label', { type: 'text', attrs: `maxlength="30" placeholder="${POINT_KINDS[pt.kind].label}"` })}
    <div class="grid2">${field('X', 'point.x', { unit: 'cm' })}${field('Y', 'point.y', { unit: 'cm' })}</div>
    <p class="muted">ドラッグで動かせます。${pt.kind === 'light' ? '' : '近くの壁の面に吸い付きます（Alt を押しながらで解除）。'}</p>
    <div class="btn-row"><button data-act="delete" class="danger">この印を削除</button></div>
  </div>`;
}

export function measurePropsHTML(field) {
  return `
  <div class="section">
    <div class="section-title"><h3>実測メモ</h3><button class="icon-btn" data-act="deselect" title="選択を解除">✕</button></div>
    ${field('実際に測った長さ（空欄＝まだ測っていない）', 'memo.value', { unit: 'cm', min: 0, step: 0.1 })}
    <div class="note" id="memo-state"></div>
    ${field('メモ（測った場所など）', 'memo.note', { type: 'text', attrs: 'maxlength="40"' })}
    <p class="muted">線をドラッグで移動、両端の○をドラッグで測った場所に合わせられます。メモを付けても間取りの大きさは変わりません。間取り全体を直すときは「📐 実寸で合わせる」を使ってください。</p>
    <div class="btn-row"><button data-act="calibrate-plan">📐 実寸で合わせる</button><button data-act="delete" class="danger">このメモを削除</button></div>
  </div>`;
}

export function measureStateText(m) {
  const drawn = Math.round(drawnLength(m) * 10) / 10;
  const st = measureStatus(m);
  if (st === 'todo') return `図の上では約${drawn}cm です。測ったら上の欄に入れてください。`;
  if (st === 'ok') return `図の長さ（${drawn}cm）と合っています。`;
  const d = Math.round((m.value - drawn) * 10) / 10;
  return `図は ${drawn}cm で、実測のほうが ${Math.abs(d)}cm ${d > 0 ? '長い' : '短い'}です。壁の位置か、メモの両端の位置を直してください。`;
}
