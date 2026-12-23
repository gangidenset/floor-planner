// 間取り全体を90°回す（部屋・壁・区切り・ドア・窓・家具・設備の印・実測メモ・下絵の画像）。寸法は変えない
import { state, commit } from './state.js';
import { normAngle } from './geometry.js';
import { fitToView } from './canvas.js';
import { cancelPreview, endMode } from './actions.js';
import { toast } from './ui.js';

const NEXT_WALL = { top: 'right', right: 'bottom', bottom: 'left', left: 'top' };

/** ドア・窓を右に90°回す。rect は付いている部屋（回す前）、R は点を回す関数 */
function turnOpening(op, rect, R) {
  let reversed; // 壁に沿った向き（左→右、上→下）が回すと逆になるか
  if (op.wall === 'free') {
    reversed = op.orient === 'v';
    Object.assign(op, R(op.x, op.y));
    op.orient = reversed ? 'h' : 'v';
    if (!reversed) op.side = op.side === -1 ? 1 : -1;
  } else {
    reversed = op.wall === 'left' || op.wall === 'right';
    if (reversed) op.offset = rect.depth - op.offset - op.width;
    op.wall = NEXT_WALL[op.wall];
  }
  if (reversed && (op.hinge || op.type === 'door')) op.hinge = op.hinge === 'end' ? 'start' : 'end';
}

/** 間取りのデータを右に90°回す（部屋の左上の位置はそのまま） */
export function rotateProject(p) {
  const room = { ...p.room };
  const R = (x, y) => ({ x: room.x + room.depth - (y - room.y), y: room.y + (x - room.x) });
  // 長方形：回したあとの左上は、元の左下の角
  const turnRect = (o, w, h) => { Object.assign(o, R(o.x, o.y + o[h])); [o[w], o[h]] = [o[h], o[w]]; };
  for (const op of p.openings) turnOpening(op, room, R);
  for (const a of p.areas || []) {
    for (const op of a.openings || []) turnOpening(op, a, R);
    turnRect(a, 'width', 'depth');
  }
  for (const w of p.walls || []) turnRect(w, 'w', 'h');
  for (const o of p.points || []) Object.assign(o, R(o.x, o.y));
  for (const m of p.measures || []) {
    const a = R(m.x1, m.y1), b = R(m.x2, m.y2);
    Object.assign(m, { x1: a.x, y1: a.y, x2: b.x, y2: b.y });
  }
  for (const l of p.layouts) for (const f of l.furniture) {
    Object.assign(f, R(f.x, f.y));
    f.rotation = normAngle((f.rotation || 0) + 90);
  }
  const bg = p.background;
  if (bg) {
    turnRect(bg, 'width', 'height');
    [bg.naturalWidth, bg.naturalHeight] = [bg.naturalHeight, bg.naturalWidth];
  }
  p.room.width = room.depth;
  p.room.depth = room.width;
}

/** 画像そのものを右に turns×90° 回した dataURL */
async function rotateImage(src, turns) {
  const img = new Image();
  img.src = src;
  await img.decode();
  const w = img.naturalWidth, h = img.naturalHeight;
  const canvas = document.createElement('canvas');
  [canvas.width, canvas.height] = turns % 2 ? [h, w] : [w, h];
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.translate(canvas.width / 2, canvas.height / 2);
  ctx.rotate(turns * Math.PI / 2);
  ctx.drawImage(img, -w / 2, -h / 2);
  return canvas.toDataURL('image/jpeg', 0.92);
}

let busy = false;

/** 間取り全体を回す。turns は右に90°の回数（右 = 1、左 = 3） */
export async function rotatePlan(turns) {
  if (busy) return;
  busy = true;
  try {
    const project = state.project;
    const bg = project.background;
    const src = bg && project.assets?.[bg.assetId];
    let assetId = bg?.assetId;
    if (src) {
      // 向きごとに画像を分けて持つ（元に戻すで前の画像に戻れるように。一度作った向きは使い回す）
      const [, base, deg] = /^(.*?)(?:@(\d+))?$/.exec(bg.assetId);
      const next = (Number(deg || 0) + turns * 90) % 360;
      assetId = next ? `${base}@${next}` : base;
      if (!project.assets[assetId]) {
        const url = await rotateImage(src, turns);
        if (state.project.id !== project.id) return; // 待つ間に別の間取りを開いた
        state.project.assets[assetId] = url;
      }
    }
    if (state.preview) cancelPreview();
    if (state.mode !== 'select') endMode();
    state.proposals = []; // 前の向きで作った AI提案は使えない
    commit(p => {
      for (let i = 0; i < turns; i++) rotateProject(p);
      if (p.background) p.background.assetId = assetId;
    });
    fitToView();
    toast(`間取り全体を${turns === 3 ? '左' : '右'}に90°回しました。元に戻すで取り消せます`, 'ok');
  } catch {
    toast('間取りを回せませんでした。下絵の画像を読み込めません', 'error');
  } finally {
    busy = false;
  }
}
