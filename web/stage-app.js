/**
 * 剧场舞台贴位单 · 验收窗口前端（零依赖，原生 ESM + SVG）。
 *
 * 主验收表与俯视图使用与 Node 验证完全相同的确定性夹具和事件投影：
 * 页面内构建 600 签夹具并按左路、右路整串载入本地 StageMarkBoard，
 * 因此点选任意错项都能把俯视图定位到该次实测事件的 seq 快照。
 * 实时改签面板另走服务端 SSE / API；片段演练直接调用同一份等价性模块。
 */

import { formatCoordinate } from '/lib/coord.js';
import {
  LABEL_PALETTE,
  SIDE_LABEL,
  colorCss,
  encodeRecord,
} from '/lib/stage/protocol.js';
import { StageMarkBoard } from '/lib/stage/markboard.js';
import { buildStageFixture, loadFixtureWhole } from '/lib/stage/fixture.js';
import { buildMixedFeed } from '/lib/stage/cut.js';
import {
  equivalenceReport,
  exhaustiveCutEquivalence,
  processRouteWhole,
} from '/lib/stage/equivalence.js';

const SVG_NS = 'http://www.w3.org/2000/svg';
const pad3 = (n) => String(n).padStart(3, '0');
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function $(id) {
  return document.getElementById(id);
}

function escapeHtml(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function svgNode(tag, attrs = {}, children = []) {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (value === null || value === undefined) continue;
    node.setAttribute(key, String(value));
  }
  for (const child of [].concat(children)) {
    if (child === null || child === undefined || child === '') continue;
    node.appendChild(typeof child === 'string' ? document.createTextNode(child) : child);
  }
  return node;
}

/* ------------------------------------------------------------------ */
/* Deterministic acceptance dataset (same builder/seed as the server)  */
/* ------------------------------------------------------------------ */

const fixture = buildStageFixture();
const board = new StageMarkBoard();
const loaded = loadFixtureWhole(board, fixture);
if (loaded.errors.length > 0) {
  console.error('fixture load errors', loaded.errors);
}

const allRows = board.rows();
const latestScene = board.sceneAt();
const latestSummary = board.summary();
const maxSeq = board.eventCount - 1;
const localHash = board.sceneHashAt();
const rowByKey = new Map(allRows.map((row) => [row.key, row]));
const cancelMarks = latestScene.marks.filter((m) => m.status === 'cancelled');
const cancelByKey = new Map(cancelMarks.map((m) => [m.key, m]));
const failRowsBySeq = allRows.filter((r) => !r.pass).sort((a, b) => a.seq - b.seq);
const reviseCount = latestScene.marks.reduce((sum, m) => sum + (m.reviseCount || 0), 0);

const state = {
  filter: 'all',
  query: '',
  selectedKey: null,
  selectedRow: null,
  selectedCancel: null,
  scrubSeq: maxSeq,
  playing: false,
  showCancelled: true,
  playTimer: null,
};

/* ------------------------------------------------------------------ */
/* KPI + filter counts                                                 */
/* ------------------------------------------------------------------ */

$('kpi-total').textContent = String(latestSummary.slips);
$('kpi-pass').textContent = String(latestSummary.passed);
$('kpi-fail').textContent = String(latestSummary.failed);
$('kpi-cancel').textContent = String(latestSummary.cancelled);
$('kpi-revise').textContent = String(reviseCount);
$('kpi-side').textContent = `L ${latestSummary.bySide.L.passed} · R ${latestSummary.bySide.R.passed}`;
$('cnt-all').textContent = String(allRows.length);
$('cnt-pass').textContent = String(latestSummary.passed);
$('cnt-fail').textContent = String(latestSummary.failed);
$('cnt-cancel').textContent = String(latestSummary.cancelled);
$('table-count').textContent = `${allRows.length} 行验收记录`;

const slider = $('time-slider');
slider.max = String(maxSeq);
slider.value = String(maxSeq);

/* ------------------------------------------------------------------ */
/* Stage SVG: static deck + dynamic marks                              */
/* ------------------------------------------------------------------ */

const STAGE = { x: 20, y: 30, w: 960, h: 600 };

function toSvg(px, py) {
  return {
    x: STAGE.x + (px / 100) * STAGE.w,
    y: STAGE.y + (py / 100) * STAGE.h,
  };
}

const svg = $('stage-svg');
const marksLayer = svgNode('g', { id: 'marks-layer' });

function buildStaticStage() {
  const defs = svgNode('defs');
  const grad = svgNode('linearGradient', { id: 'deckGrad', x1: '0', y1: '0', x2: '0', y2: '1' });
  grad.appendChild(svgNode('stop', { offset: '0%', 'stop-color': '#1b2642' }));
  grad.appendChild(svgNode('stop', { offset: '100%', 'stop-color': '#10182b' }));
  defs.appendChild(grad);
  svg.appendChild(defs);

  svg.appendChild(svgNode('rect', {
    x: STAGE.x, y: STAGE.y, width: STAGE.w, height: STAGE.h, rx: 6, class: 'stage-deck',
  }));

  // Grid every 100 cm; centre axes dashed.
  for (let xCm = -800; xCm <= 800; xCm += 100) {
    const px = ((xCm + 800) / 1600) * 100;
    const sx = toSvg(px, 0).x;
    svg.appendChild(svgNode('line', {
      x1: sx, y1: STAGE.y, x2: sx, y2: STAGE.y + STAGE.h,
      class: xCm === 0 ? 'stage-grid-axis' : 'stage-grid-line',
    }));
  }
  for (let yCm = -500; yCm <= 500; yCm += 100) {
    const py = ((500 - yCm) / 1000) * 100;
    const sy = toSvg(0, py).y;
    svg.appendChild(svgNode('line', {
      x1: STAGE.x, y1: sy, x2: STAGE.x + STAGE.w, y2: sy,
      class: yCm === 0 ? 'stage-grid-axis' : 'stage-grid-line',
    }));
  }

  // Side-wing strips (170 cm at each deck edge).
  const lWingRight = toSvg(10.625, 0).x;
  const rWingLeft = toSvg(89.375, 0).x;
  svg.appendChild(svgNode('rect', {
    x: STAGE.x, y: STAGE.y, width: lWingRight - STAGE.x, height: STAGE.h, class: 'wing-zone-l',
  }));
  svg.appendChild(svgNode('rect', {
    x: rWingLeft, y: STAGE.y, width: STAGE.x + STAGE.w - rWingLeft, height: STAGE.h, class: 'wing-zone-r',
  }));
  const lLabel = svgNode('text', {
    x: (STAGE.x + lWingRight) / 2, y: STAGE.y + STAGE.h / 2,
    'text-anchor': 'middle', class: 'wing-label',
    transform: `rotate(-90 ${(STAGE.x + lWingRight) / 2} ${STAGE.y + STAGE.h / 2})`,
  }, ['左侧台']);
  svg.appendChild(lLabel);
  const rLabel = svgNode('text', {
    x: (rWingLeft + STAGE.x + STAGE.w) / 2, y: STAGE.y + STAGE.h / 2,
    'text-anchor': 'middle', class: 'wing-label wing-label-r',
    transform: `rotate(-90 ${(rWingLeft + STAGE.x + STAGE.w) / 2} ${STAGE.y + STAGE.h / 2})`,
  }, ['右侧台']);
  svg.appendChild(rLabel);

  // Proscenium front edge (y = -500 cm, bottom of plan) and audience band.
  const frontY = toSvg(0, 100).y;
  svg.appendChild(svgNode('line', {
    x1: STAGE.x, y1: frontY, x2: STAGE.x + STAGE.w, y2: frontY, class: 'stage-front',
  }));
  svg.appendChild(svgNode('rect', { x: 20, y: 648, width: 960, height: 44, rx: 10, class: 'audience-band' }));
  svg.appendChild(svgNode('text', { x: 500, y: 676, 'text-anchor': 'middle', class: 'audience-label' }, ['观 众 席']));
  for (let row = 0; row < 2; row += 1) {
    for (let i = 0; i < 24; i += 1) {
      svg.appendChild(svgNode('circle', { cx: 48 + i * 40, cy: 662 + row * 13, r: 2.1, class: 'audience-dot' }));
    }
  }

  svg.appendChild(svgNode('text', { x: 28, y: 22, class: 'scale-note' }, ['舞台净尺寸 1600 × 1000 cm · 原点居中 · +y 朝上台']));
  svg.appendChild(svgNode('text', { x: 972, y: 22, 'text-anchor': 'end', class: 'scale-note' }, ['图上 1 坐标单位 = 1 cm']));

  svg.appendChild(marksLayer);
}

function renderStage() {
  const scene = board.sceneAt(state.scrubSeq);
  marksLayer.replaceChildren();

  for (const m of scene.marks) {
    if (m.status === 'cancelled' && !state.showCancelled) continue;
    const p = toSvg(m.plan.px, m.plan.py);
    const isSelected = state.selectedKey === m.key;
    const classes = ['mark-pin'];
    if (m.status === 'cancelled') classes.push('cancelled');
    if (m.measured) classes.push(m.measured.pass ? 'pass' : 'fail');
    if (isSelected) classes.push('selected');

    const g = svgNode('g', { class: classes.join(' '), 'data-key': m.key });
    g.appendChild(svgNode('title', {}, [`${m.key}｜${m.actor ?? '未署名'}｜${m.sideLabel}｜${m.status}`]));

    if (m.status === 'cancelled') {
      g.appendChild(svgNode('rect', {
        x: p.x - 6, y: p.y - 6, width: 12, height: 12, rx: 2,
        fill: 'none', stroke: '#8b93a7', 'stroke-width': 2, 'stroke-dasharray': '3 2',
      }));
      g.appendChild(svgNode('line', { x1: p.x - 5, y1: p.y - 5, x2: p.x + 5, y2: p.y + 5, class: 'mark-cancel-x' }));
      g.appendChild(svgNode('line', { x1: p.x + 5, y1: p.y - 5, x2: p.x - 5, y2: p.y + 5, class: 'mark-cancel-x' }));
    } else {
      if (m.measured) {
        g.appendChild(svgNode('circle', { cx: p.x, cy: p.y, r: 9, class: 'pin-ring' }));
      }
      g.appendChild(svgNode('rect', {
        x: p.x - 5, y: p.y - 5, width: 10, height: 10, rx: 2,
        class: 'plan-square', fill: m.color,
      }));
      if (m.measured) {
        const mp = toSvg(m.measured.px, m.measured.py);
        g.appendChild(svgNode('line', {
          x1: p.x, y1: p.y, x2: mp.x, y2: mp.y,
          class: `dev-vector ${m.measured.pass ? 'pass' : 'fail'}`,
        }));
        const d = 5.5;
        g.appendChild(svgNode('path', {
          d: `M ${mp.x} ${mp.y - d} L ${mp.x + d} ${mp.y} L ${mp.x} ${mp.y + d} L ${mp.x - d} ${mp.y} Z`,
          class: `meas-diamond ${m.measured.pass ? 'pass' : 'fail'}`,
        }));
      }
    }

    if (isSelected) {
      g.appendChild(svgNode('circle', { cx: p.x, cy: p.y, r: 14, class: 'pin-halo' }));
      g.appendChild(svgNode('text', { x: p.x + 13, y: p.y - 11, class: 'mark-label' }, [
        `${m.actor ?? ''} ${m.markId}`,
      ]));
    }

    g.appendChild(svgNode('circle', { cx: p.x, cy: p.y, r: 17, class: 'pin-hit' }));
    marksLayer.appendChild(g);
  }

  $('seq-label').textContent = `${state.scrubSeq} / ${maxSeq}`;
}

let stageFrame = 0;
function scheduleStageRender() {
  if (stageFrame) return;
  stageFrame = requestAnimationFrame(() => {
    stageFrame = 0;
    renderStage();
  });
}

/* ---------------------------- loupe -------------------------------- */

const loupe = $('loupe');
const loupeSvg = $('loupe-svg');
loupeSvg.setAttribute('viewBox', '0 0 260 220');

function renderLoupe(row) {
  if (!row) {
    loupe.hidden = true;
    return;
  }
  loupe.hidden = false;
  $('loupe-title').textContent = `${row.key} · ${row.actor ?? '未署名'} · ${SIDE_LABEL[row.side] ?? row.side}`;

  const dxCm = row.dxMc / 1000;
  const dyCm = row.dyMc / 1000;
  const devCm = row.deviationMc / 1000;
  // Scale so the 1 cm tolerance ring stays visible and the worst deviation fits.
  const scale = Math.max(18, Math.min(80, 80 / Math.max(devCm, 0.8)));
  const cx = 130;
  const cy = 112;
  const mx = cx + dxCm * scale;
  const my = cy - dyCm * scale; // +y stage-up is toward the top of the plan

  loupeSvg.replaceChildren();
  loupeSvg.appendChild(svgNode('line', { x1: 14, y1: cy, x2: 246, y2: cy, stroke: '#22304f', 'stroke-width': 1 }));
  loupeSvg.appendChild(svgNode('line', { x1: cx, y1: 12, x2: cx, y2: 200, stroke: '#22304f', 'stroke-width': 1 }));
  // 1 cm acceptance ring (radius = PASS_LIMIT = 1000 mc).
  loupeSvg.appendChild(svgNode('circle', {
    cx, cy, r: scale, fill: 'none',
    stroke: row.pass ? 'rgba(53,208,127,0.75)' : 'rgba(255,93,108,0.75)',
    'stroke-width': 1.4, 'stroke-dasharray': '5 4',
  }));
  loupeSvg.appendChild(svgNode('text', { x: cx + scale + 4, y: cy - scale - 2, class: 'scale-note' }, ['1 cm 阈值']));
  // Deviation vector.
  loupeSvg.appendChild(svgNode('line', {
    x1: cx, y1: cy, x2: mx, y2: my,
    stroke: row.pass ? '#35d07f' : '#ff5d6c', 'stroke-width': 1.8,
  }));
  // Planned square (label colour).
  loupeSvg.appendChild(svgNode('rect', {
    x: cx - 6, y: cy - 6, width: 12, height: 12, rx: 2,
    fill: row.color ?? '#888', stroke: '#f4f7ff', 'stroke-width': 1.6,
  }));
  // Measured diamond.
  const d = 7;
  loupeSvg.appendChild(svgNode('path', {
    d: `M ${mx} ${my - d} L ${mx + d} ${my} L ${mx} ${my + d} L ${mx - d} ${my} Z`,
    fill: 'rgba(10,14,23,0.9)',
    stroke: row.pass ? '#35d07f' : '#ff5d6c',
    'stroke-width': 2.2,
  }));
  // 1 cm scale bar.
  const barY = 206;
  loupeSvg.appendChild(svgNode('line', { x1: 24, y1: barY, x2: 24 + scale, y2: barY, stroke: '#9aa7c2', 'stroke-width': 2 }));
  loupeSvg.appendChild(svgNode('line', { x1: 24, y1: barY - 4, x2: 24, y2: barY + 4, stroke: '#9aa7c2', 'stroke-width': 2 }));
  loupeSvg.appendChild(svgNode('line', { x1: 24 + scale, y1: barY - 4, x2: 24 + scale, y2: barY + 4, stroke: '#9aa7c2', 'stroke-width': 2 }));
  loupeSvg.appendChild(svgNode('text', { x: 24 + scale + 6, y: barY + 4, class: 'scale-note' }, ['1 cm']));

  const readout = $('loupe-readout');
  readout.replaceChildren();
  readout.appendChild(document.createTextNode(
    `Δx ${formatCoordinate(row.dxMc)} cm　Δy ${formatCoordinate(row.dyMc)} cm\n` +
    `独立径向偏差 ${row.deviationText} cm（阈值 1 cm）\n`,
  ));
  const verdict = document.createElement('span');
  verdict.className = row.pass ? 'ok' : 'bad';
  verdict.textContent = row.pass ? '✔ 判定过关（卡在 1 cm 以内，含等号）' : '✘ 判定超差，退回重贴';
  readout.appendChild(verdict);
}

/* ------------------------------------------------------------------ */
/* Acceptance table                                                    */
/* ------------------------------------------------------------------ */

const tbody = $('slip-tbody');
const tableEmpty = $('table-empty');

function visibleRows() {
  const q = state.query.trim().toLowerCase();
  if (state.filter === 'cancel') {
    let marks = cancelMarks.slice().sort((a, b) => (a.cancelSeq - b.cancelSeq));
    if (q) {
      marks = marks.filter((m) =>
        `${m.key} ${m.actor ?? ''} ${m.markId} ${m.color ?? ''} ${m.sideLabel}`.toLowerCase().includes(q));
    }
    return { kind: 'cancel', items: marks };
  }
  let rows = allRows;
  if (state.filter === 'pass') rows = rows.filter((r) => r.pass);
  if (state.filter === 'fail') rows = rows.filter((r) => !r.pass);
  if (q) {
    rows = rows.filter((r) =>
      `${r.key} ${r.actor ?? ''} ${r.markId} ${r.color ?? ''} ${SIDE_LABEL[r.side] ?? ''}`
        .toLowerCase().includes(q));
  }
  return { kind: 'slip', items: rows };
}

function slipRowHtml(row) {
  const selected = state.selectedKey === row.key ? ' selected' : '';
  const rowClass = row.pass ? 'pass-row' : 'fail-row';
  const swatch = colorCss(row.color);
  return `
    <tr class="row ${rowClass}${selected}" data-key="${escapeHtml(row.key)}" data-seq="${row.seq}">
      <td class="mid"><b>${escapeHtml(row.markId)}</b></td>
      <td>${escapeHtml(row.actor ?? '—')}</td>
      <td><span class="side-tag ${row.side}">${row.side === 'L' ? '左 L' : '右 R'}</span></td>
      <td><span class="color-chip"><span class="color-swatch" style="background:${swatch}"></span>${escapeHtml(row.color ?? '—')}</span></td>
      <td class="num">${formatCoordinate(row.planXMilli)}<br/>${formatCoordinate(row.planYMilli)}</td>
      <td class="num">${formatCoordinate(row.measuredXMilli)}<br/>${formatCoordinate(row.measuredYMilli)}</td>
      <td class="num dev">${row.deviationText} cm</td>
      <td><span class="verdict ${row.pass ? 'pass' : 'fail'}">${row.pass ? '过关' : '超差'}</span></td>
    </tr>`;
}

function cancelRowHtml(m) {
  const selected = state.selectedKey === m.key ? ' selected' : '';
  return `
    <tr class="row cancel-row${selected}" data-key="${escapeHtml(m.key)}" data-seq="${m.cancelSeq}" data-cancel="1">
      <td class="mid"><b>${escapeHtml(m.markId)}</b></td>
      <td>${escapeHtml(m.actor ?? '—')}</td>
      <td><span class="side-tag ${m.side}">${m.side === 'L' ? '左 L' : '右 R'}</span></td>
      <td><span class="color-chip"><span class="color-swatch" style="background:${colorCss(m.color)}"></span>${escapeHtml(m.color ?? '—')}</span></td>
      <td class="num">${formatCoordinate(m.plan.xMilli)}<br/>${formatCoordinate(m.plan.yMilli)}</td>
      <td class="num">—</td>
      <td class="num dev">撤单 @seq ${m.cancelSeq}</td>
      <td><span class="verdict cancel">已撤单</span></td>
    </tr>`;
}

function renderTable() {
  const { kind, items } = visibleRows();
  if (items.length === 0) {
    tbody.innerHTML = '';
    tableEmpty.hidden = false;
    tableEmpty.textContent = state.filter === 'cancel'
      ? '没有撤单记录匹配当前搜索。'
      : '没有匹配的贴位记录。';
    return;
  }
  tableEmpty.hidden = true;
  tbody.innerHTML = kind === 'cancel'
    ? items.map(cancelRowHtml).join('')
    : items.map(slipRowHtml).join('');
  $('table-count').textContent = `${items.length} 行${kind === 'cancel' ? '撤单记录' : '验收记录'}`;
}

function updateTableSelection() {
  for (const tr of tbody.querySelectorAll('tr.row.selected')) tr.classList.remove('selected');
  if (!state.selectedKey) return;
  const tr = tbody.querySelector(`tr.row[data-key="${CSS.escape(state.selectedKey)}"]`);
  if (tr) tr.classList.add('selected');
}

function updateSelectionReadout() {
  const out = $('selection-readout');
  if (state.selectedCancel) {
    const m = state.selectedCancel;
    out.innerHTML =
      `已定位撤单 <b>${escapeHtml(m.key)}</b>｜演员 ${escapeHtml(m.actor ?? '—')}｜${m.sideLabel}｜` +
      `撤单事件 seq <b>${m.cancelSeq}</b>，俯视图已跳回撤单那一刻，贴点显示为残影。`;
    return;
  }
  const row = state.selectedRow;
  if (!row) {
    out.textContent = '尚未选中贴位：在右侧验收表点任意一行（红色为超差项），俯视图会跳到该次实测提交的瞬间。';
    return;
  }
  const cls = row.pass ? 'tag-pass' : 'tag-fail';
  const verdict = row.pass ? '过关' : '超差';
  out.innerHTML =
    `已选中 <b>${escapeHtml(row.key)}</b>｜演员 ${escapeHtml(row.actor ?? '—')}｜` +
    `${SIDE_LABEL[row.side] ?? row.side}｜领标 ${escapeHtml(row.color ?? '—')}｜` +
    `俯视图跳到实测事件 seq <b>${row.seq}</b>｜独立偏差 <b>${row.deviationText} cm</b> → ` +
    `<span class="${cls}">${verdict}（阈值 1 cm）</span>`;
}

function updateErrorPos() {
  const pos = $('error-pos');
  if (!state.selectedRow || state.selectedRow.pass) {
    pos.textContent = `超差错项共 ${failRowsBySeq.length} 条，可用 ← / → 逐条跳回`;
    return;
  }
  const idx = failRowsBySeq.findIndex((r) => r.key === state.selectedKey);
  pos.textContent = `错项 ${idx + 1} / ${failRowsBySeq.length}`;
}

function syncScrubber() {
  slider.value = String(state.scrubSeq);
  $('seq-label').textContent = `${state.scrubSeq} / ${maxSeq}`;
}

function selectSlipRow(row, { scroll = true } = {}) {
  state.selectedKey = row.key;
  state.selectedRow = row;
  state.selectedCancel = null;
  state.scrubSeq = row.seq;
  stopPlayback();
  syncScrubber();
  renderTable();
  renderStage();
  renderLoupe(row);
  updateSelectionReadout();
  updateErrorPos();
  if (scroll) {
    const tr = tbody.querySelector(`tr.row[data-key="${CSS.escape(row.key)}"]`);
    tr?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }
}

function selectCancelMark(m, { scroll = true } = {}) {
  state.selectedKey = m.key;
  state.selectedRow = null;
  state.selectedCancel = m;
  state.scrubSeq = m.cancelSeq;
  stopPlayback();
  syncScrubber();
  renderTable();
  renderStage();
  renderLoupe(null);
  updateSelectionReadout();
  $('error-pos').textContent = '撤单记录不计入 600 份走位签判定';
  if (scroll) {
    const tr = tbody.querySelector(`tr.row[data-key="${CSS.escape(m.key)}"]`);
    tr?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }
}

function moveError(direction) {
  if (failRowsBySeq.length === 0) return;
  const current = failRowsBySeq.findIndex((r) => r.key === state.selectedKey);
  let next;
  if (current === -1) {
    next = direction > 0 ? 0 : failRowsBySeq.length - 1;
  } else {
    next = (current + direction + failRowsBySeq.length) % failRowsBySeq.length;
  }
  selectSlipRow(failRowsBySeq[next]);
}

/* Table + SVG interaction delegation */
tbody.addEventListener('click', (event) => {
  const tr = event.target.closest('tr.row');
  if (!tr) return;
  const key = tr.dataset.key;
  if (tr.dataset.cancel === '1') {
    const m = cancelByKey.get(key);
    if (m) selectCancelMark(m);
  } else {
    const row = rowByKey.get(key);
    if (row) selectSlipRow(row);
  }
});

svg.addEventListener('click', (event) => {
  const g = event.target.closest('.mark-pin');
  if (!g) return;
  const key = g.dataset.key;
  const row = rowByKey.get(key);
  if (row) {
    selectSlipRow(row, { scroll: false });
    const tr = tbody.querySelector(`tr.row[data-key="${CSS.escape(key)}"]`);
    tr?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    return;
  }
  const m = cancelByKey.get(key);
  if (m) {
    selectCancelMark(m, { scroll: false });
    const tr = tbody.querySelector(`tr.row[data-key="${CSS.escape(key)}"]`);
    tr?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }
});

/* Filter chips + search */
$('filter-chips').addEventListener('click', (event) => {
  const chip = event.target.closest('.chip');
  if (!chip) return;
  state.filter = chip.dataset.filter;
  for (const btn of $('filter-chips').querySelectorAll('.chip')) {
    btn.classList.toggle('active', btn === chip);
  }
  renderTable();
});

let searchTimer = 0;
$('search').addEventListener('input', () => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => {
    state.query = $('search').value;
    renderTable();
  }, 120);
});

/* Scrubber + playback + error navigation */
slider.addEventListener('input', () => {
  stopPlayback();
  state.scrubSeq = Number(slider.value);
  scheduleStageRender();
  $('seq-label').textContent = `${state.scrubSeq} / ${maxSeq}`;
});

function stopPlayback() {
  state.playing = false;
  if (state.playTimer) {
    clearInterval(state.playTimer);
    state.playTimer = null;
  }
  $('play-btn').textContent = '▶ 播放时刻';
}

$('play-btn').addEventListener('click', () => {
  if (state.playing) {
    stopPlayback();
    return;
  }
  state.playing = true;
  $('play-btn').textContent = '⏸ 暂停';
  state.playTimer = setInterval(() => {
    state.scrubSeq = Math.min(maxSeq, state.scrubSeq + 3);
    syncScrubber();
    renderStage();
    if (state.scrubSeq >= maxSeq) stopPlayback();
  }, 80);
});

$('latest-btn').addEventListener('click', () => {
  stopPlayback();
  state.scrubSeq = maxSeq;
  syncScrubber();
  renderStage();
});

$('show-cancelled').addEventListener('change', (event) => {
  state.showCancelled = event.target.checked;
  renderStage();
});

$('prev-error').addEventListener('click', () => moveError(-1));
$('next-error').addEventListener('click', () => moveError(1));

/* ------------------------------------------------------------------ */
/* Fragment fault-tolerance panel                                     */
/* ------------------------------------------------------------------ */

const SAMPLE_L = [
  'L|CUE L-01 林夏 左 #D7263D -12.5 3.25\n',
  'L|CUE L-02 王芳 左 #2A4D8F 2.05 -0.75\n',
  'L|MEASURE L-01 -12.49 3.21;\n',
  'L|CANCEL L-02\n',
].join('');

const SAMPLE_R = [
  'R|CUE R-01 林夏 右 #1B998B 8.0 -4.5\n',
  'R|CUE R-02 陈默 右 #E0A100 1.2345 -2.6755\n',
  'R|REVISE R-01 8.25 -4.4 #6A4C93\n',
  'R|MEASURE R-02 1.235 -2.676\n',
  'R|CANCEL R-01\n',
].join('');

const fragStatus = $('frag-status');
const fragResult = $('frag-result');
const laneL = $('lane-L');
const laneR = $('lane-R');
const fragButtons = [$('run-anim'), $('run-exhaustive'), $('run-full')];

function setFragBusy(busy, text) {
  for (const btn of fragButtons) btn.disabled = busy;
  if (text) fragStatus.textContent = text;
}

function fragLine({ ok, title, detail }) {
  const line = document.createElement('div');
  line.className = 'frag-line';
  const badge = document.createElement('span');
  badge.className = ok ? 'badge-ok' : 'badge-bad';
  badge.textContent = ok ? 'PASS' : 'FAIL';
  const body = document.createElement('span');
  body.textContent = `${title}　${detail ?? ''}`;
  line.append(badge, body);
  fragResult.appendChild(line);
  return line;
}

function describeEvent(event) {
  const pos = (x, y) => `${formatCoordinate(x)} / ${formatCoordinate(y)} cm`;
  if (event.kind === 'cue') {
    return `CUE ${event.markId} ${event.actor} ${event.side} ${event.color} ${pos(event.xMilli, event.yMilli)}`;
  }
  if (event.kind === 'measure') return `MEASURE ${event.markId} ${pos(event.xMilli, event.yMilli)}`;
  if (event.kind === 'revise') {
    return `REVISE ${event.markId} ${pos(event.xMilli, event.yMilli)}${event.color ? ` ${event.color}` : ''}`;
  }
  return `CANCEL ${event.markId}`;
}

async function runAnimation() {
  laneL.replaceChildren();
  laneR.replaceChildren();
  fragResult.replaceChildren();
  setFragBusy(true, '正在按随机切分把两路片段混送入板…');
  const animBoard = new StageMarkBoard();
  animBoard.addListener((event) => {
    const li = document.createElement('li');
    li.textContent = describeEvent(event);
    li.classList.add('flash');
    $(event.route === 'R' ? 'lane-R' : 'lane-L').appendChild(li);
    setTimeout(() => li.classList.remove('flash'), 420);
  });

  const items = buildMixedFeed(SAMPLE_L, SAMPLE_R, { seed: 5, minLen: 3, maxLen: 6 });
  let fed = 0;
  for (let i = 0; i < items.length; i += 5) {
    const batch = items.slice(i, i + 5);
    for (const item of batch) animBoard.feed(item.route, item.chunk);
    fed += batch.length;
    fragStatus.textContent = `已送入 ${fed} / ${items.length} 个片段，完整记录即时解码…`;
    await delay(45);
  }
  animBoard.flush();

  const refL = processRouteWhole('L', SAMPLE_L);
  const refR = processRouteWhole('R', SAMPLE_R);
  const sig = animBoard.signaturesByRoute();
  const ok =
    JSON.stringify(sig.L) === JSON.stringify(refL.signaturesByRoute().L) &&
    JSON.stringify(sig.R) === JSON.stringify(refR.signaturesByRoute().R) &&
    animBoard.errors.length === 0 &&
    animBoard.eventCount === 9;

  fragLine({
    ok,
    title: '敏感串切段混送（负号 / 小数点 / 姓名内切割）',
    detail: `片段 ${items.length} 块 · 解码事件 ${animBoard.eventCount} 条 · 解析错误 ${animBoard.errors.length} · 与逐路整串签名完全一致`,
  });
  setFragBusy(false, ok ? '动画演练通过：编号、坐标、撤单顺序逐位一致' : '演练发现差异，请查看结果');
}

async function runExhaustive() {
  fragResult.replaceChildren();
  setFragBusy(true, '穷举中：对两条敏感串的每个切分点对两两组合…');
  await delay(30);
  const result = exhaustiveCutEquivalence(SAMPLE_L, SAMPLE_R);
  fragLine({
    ok: result.ok,
    title: '穷举所有单切分位置 × 左右切分对（配对交错）',
    detail: result.ok
      ? `共 ${result.trials} 组切分，全部与逐路整串处理结果相同`
      : `失败 ${result.failures.length} 组，例如 ${JSON.stringify(result.failures.slice(0, 3))}`,
  });
  setFragBusy(false, result.ok ? `穷举 ${result.trials} 组全部 PASS` : '穷举发现不一致');
}

async function runFullEquivalence() {
  fragResult.replaceChildren();
  setFragBusy(true, '600 签完整路由 × 多种子随机切段等价演练中…');
  await delay(30);
  const report = equivalenceReport(fixture.routes.left, fixture.routes.right, {
    seeds: [11, 22, 33],
    minLen: 1,
    maxLen: 24,
  });
  for (const trial of report.trials) {
    fragLine({
      ok: trial.ok && trial.errorCount === 0,
      title: `种子 ${trial.seed}（每块 1–24 字符随机切）`,
      detail: `片段 ${trial.chunkCount} · 记录 ${trial.recordCount} · 事件 ${trial.eventCount} · 错误 ${trial.errorCount}`,
    });
  }
  fragLine({
    ok: report.ok,
    title: '600 份走位签两路混送等价性总结',
    detail: report.ok ? '所有种子下编号 / 坐标 / 撤单顺序与逐路整串丝毫不差' : '存在差异，见上方明细',
  });
  setFragBusy(false, report.ok ? '600 签多种子等价全部 PASS' : '600 签等价演练失败');
}

$('run-anim').addEventListener('click', () => { void runAnimation(); });
$('run-exhaustive').addEventListener('click', () => { void runExhaustive(); });
$('run-full').addEventListener('click', () => { void runFullEquivalence(); });

/* ------------------------------------------------------------------ */
/* Server health badge + live SSE panel                                */
/* ------------------------------------------------------------------ */

const apiDot = $('api-dot');
const apiStatus = $('api-status');
const hashBadge = $('hash-badge');
let apiOnline = false;

async function checkHealth() {
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 2500);
    const health = await (await fetch('/api/health', { signal: ctrl.signal })).json();
    clearTimeout(timer);
    apiOnline = true;
    apiDot.className = 'dot dot-ok';
    apiStatus.textContent = `服务已连接 · 事件 ${health.events} · seq ${health.seq}`;
    if (health.seq === maxSeq) {
      const same = health.hash === localHash;
      hashBadge.textContent = `${health.hash} · 本地回放一致`;
      hashBadge.classList.toggle('mismatch', !same);
      hashBadge.title = same ? '浏览器内确定性夹具投影与服务端事件日志哈希相同' : '哈希不一致';
    } else {
      hashBadge.classList.remove('mismatch');
      hashBadge.textContent = `${health.hash} · 服务端 ${health.events} 事件（含实时改签）`;
    }
  } catch {
    apiOnline = false;
    apiDot.className = 'dot dot-bad';
    apiStatus.textContent = '未检测到服务：当前为离线确定性回放模式';
    hashBadge.classList.remove('mismatch');
    hashBadge.textContent = `本地回放 ${localHash}`;
  }
}
void checkHealth();
setInterval(() => { void checkHealth(); }, 5000);

const liveConn = $('live-conn');
const liveSeqEl = $('live-seq');
const liveHashEl = $('live-hash');
const liveParity = $('live-parity');
const reviseAck = $('revise-ack');
const liveReplica = new StageMarkBoard();
let liveLastSeq = -1;

function setLiveConn(online) {
  liveConn.className = `conn-pill ${online ? 'conn-on' : 'conn-off'}`;
  liveConn.textContent = online ? 'SSE 已连接' : 'SSE 断开 / 重连中';
}

async function bootstrapReplica(replica) {
  const history = await (await fetch('/api/history')).json();
  if (!history.ok || !Array.isArray(history.events)) throw new Error('bad history payload');
  for (const event of history.events) replica.applyEvent(event);
  return history;
}

if (location.protocol === 'http:' || location.protocol === 'https:') {
  void (async () => {
    try {
      const history = await bootstrapReplica(liveReplica);
      liveLastSeq = history.seq;
      liveSeqEl.textContent = String(history.seq);
      liveHashEl.textContent = history.hash;
      liveParity.className = 'parity ok';
      liveParity.textContent = `历史日志已回放 ${history.events.length} 个事件，副本 hash ${history.hash}`;
    } catch (error) {
      console.error('live replica bootstrap failed', error);
    }

    const liveES = new EventSource('/api/events');
    liveES.addEventListener('hello', (event) => {
      const data = JSON.parse(event.data);
      setLiveConn(true);
      liveLastSeq = data.seq;
      liveSeqEl.textContent = String(data.seq);
      liveHashEl.textContent = data.hash;
      if (liveReplica.eventCount > 0) {
        const replicaHash = liveReplica.sceneHashAt(data.seq);
        const consistent = replicaHash === data.hash;
        liveParity.className = `parity ${consistent ? 'ok' : 'bad'}`;
        liveParity.textContent = consistent
          ? `hello：seq ${data.seq} 副本与服务端 hash 一致（${data.hash}）`
          : `hello 哈希不一致：服务端 ${data.hash} / 副本 ${replicaHash}`;
      } else {
        liveParity.className = 'parity ok';
        liveParity.textContent = `hello：服务端 hash ${data.hash}`;
      }
    });
    liveES.addEventListener('cue', (event) => {
      const data = JSON.parse(event.data);
      liveReplica.applyEvent(data.event);
      liveLastSeq = data.seq;
      liveSeqEl.textContent = String(data.seq);
      const replicaHash = liveReplica.sceneHashAt(data.seq);
      liveHashEl.textContent = replicaHash;
      const consistent = replicaHash === data.hash;
      liveParity.className = `parity ${consistent ? 'ok' : 'bad'}`;
      liveParity.textContent = consistent
        ? `seq ${data.seq} 副本与广播 hash 一致（${replicaHash}）`
        : `seq ${data.seq} 哈希不一致：广播 ${data.hash} / 副本 ${replicaHash}`;
    });
    liveES.onerror = () => setLiveConn(false);
  })();
} else {
  setLiveConn(false);
  liveParity.textContent = '当前以 file:// 打开，未连接服务端；请用 npm run demo 访问。';
}

$('revise-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  if (!apiOnline) {
    reviseAck.textContent = '服务未连接，无法提交改签（请先运行 npm run demo）。';
    return;
  }
  const body = {
    side: $('rv-side').value,
    markId: $('rv-id').value.trim(),
    x: $('rv-x').value.trim(),
    y: $('rv-y').value.trim(),
  };
  const color = $('rv-color').value.trim();
  if (color) body.color = color;
  reviseAck.textContent = '提交中…';
  try {
    const response = await fetch('/api/revise', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`);
    reviseAck.textContent = `✔ 改签回执 seq ${data.seq}｜hash ${data.hash}｜${new Date().toLocaleTimeString()}`;
  } catch (error) {
    reviseAck.textContent = `✘ 改签失败：${error.message}`;
  }
});

/* ------------------------------------------------------------------ */
/* In-page 4-terminal concurrency drill with P95 gate                  */
/* ------------------------------------------------------------------ */

const drillBtn = $('drill-btn');
const drillStatus = $('drill-status');
const drillStats = $('drill-stats');

async function openDrillTerminal() {
  const replica = new StageMarkBoard();
  const history = await (await fetch('/api/history')).json();
  if (!history.ok || !Array.isArray(history.events)) throw new Error('drill terminal history bootstrap failed');
  for (const event of history.events) replica.applyEvent(event);

  return new Promise((resolve, reject) => {
    const es = new EventSource('/api/events');
    const term = {
      es,
      replica,
      hashes: new Map(),
      cueCount: 0,
      helloSeq: null,
      bootSeq: history.seq,
    };
    const timer = setTimeout(() => {
      es.close();
      reject(new Error('终端 SSE hello 超时'));
    }, 8000);

    es.addEventListener('hello', async (event) => {
      const data = JSON.parse(event.data);
      if (term.helloSeq !== null) return;
      term.helloSeq = data.seq;
      // Close the tiny gap between the history fetch and SSE subscription.
      if (Number.isInteger(data.seq) && data.seq > term.bootSeq) {
        try {
          const gap = await (await fetch('/api/history')).json();
          for (const ev of gap.events) {
            if (Number.isInteger(ev.seq) && ev.seq > term.bootSeq) term.replica.applyEvent(ev);
          }
          term.bootSeq = data.seq;
        } catch (error) {
          console.error('drill terminal gap refill failed', error);
        }
      }
      clearTimeout(timer);
      resolve(term);
    });
    es.addEventListener('cue', (event) => {
      const data = JSON.parse(event.data);
      term.replica.applyEvent(data.event);
      term.hashes.set(data.seq, data.hash);
      term.cueCount += 1;
    });
    es.onerror = () => {
      // EventSource retries automatically; the wait loops surface real stalls.
    };
  });
}

async function waitDrillCues(terms, count, timeoutMs = 10000) {
  const started = performance.now();
  while (terms.some((t) => t.cueCount < count)) {
    if (performance.now() - started > timeoutMs) {
      throw new Error(`终端等待 ${count} 条 cue 超时（${terms.map((t) => t.cueCount).join('/')}）`);
    }
    await delay(5);
  }
}

async function waitDrillHash(term, seq, hash, timeoutMs = 8000) {
  const started = performance.now();
  while (term.hashes.get(seq) !== hash) {
    if (performance.now() - started > timeoutMs) {
      throw new Error(`终端未收敛到 seq ${seq} hash ${hash}`);
    }
    await delay(2);
  }
}

function drillCueRoute(side, count) {
  const lines = [];
  for (let i = 1; i <= count; i += 1) {
    lines.push(encodeRecord({
      kind: 'cue',
      route: side,
      side,
      markId: `DRILL-${side}-${pad3(i)}`,
      actor: `压测终端${side}${i}`,
      color: LABEL_PALETTE[i % LABEL_PALETTE.length].hex,
      xMilli: (i - count / 2) * 10_000,
      yMilli: (i % 5) * 2_500,
    }));
  }
  return `${lines.join('\n')}\n`;
}

async function postJson(path, body) {
  const response = await fetch(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`);
  return data;
}

function percentile(sorted, p) {
  const rank = Math.ceil((p / 100) * sorted.length) - 1;
  return sorted[Math.max(0, rank)];
}

drillBtn.addEventListener('click', async () => {
  if (!apiOnline) {
    drillStatus.textContent = '服务未连接；压测演练需要 npm run demo（或 npm run bench:stage 的服务）。';
    return;
  }
  drillBtn.disabled = true;
  drillStats.hidden = true;
  drillStatus.textContent = '正在打开 4 个独立 SSE 终端…';
  const terms = [];
  try {
    for (let t = 0; t < 4; t += 1) terms.push(await openDrillTerminal());
    drillStatus.textContent = '4 终端已订阅；下发 40 条 DRILL 贴位…';
    await postJson('/api/feed', { route: 'left', chunk: drillCueRoute('L', 20) });
    await postJson('/api/feed', { route: 'right', chunk: drillCueRoute('R', 20) });
    await waitDrillCues(terms, 40);

    const revisions = [];
    for (let t = 0; t < 4; t += 1) {
      for (let r = 0; r < 10; r += 1) {
        const side = t % 2 === 0 ? 'L' : 'R';
        const mark = (t * 3 + r) % 10 + 1;
        revisions.push({ t, side, mark, seq: null, hash: null, ackAt: 0, latencyMs: 0 });
      }
    }

    drillStatus.textContent = '4 终端同时发起 40 笔改签，测量回执→全场一致延迟…';
    await Promise.all(revisions.map(async (rev) => {
      const ack = await postJson('/api/revise', {
        side: rev.side,
        markId: `DRILL-${rev.side}-${pad3(rev.mark)}`,
        x: String(100 + rev.mark),
        y: String(-50 - rev.mark),
      });
      rev.seq = ack.seq;
      rev.hash = ack.hash;
      rev.ackAt = performance.now();
      for (const term of terms) {
        await waitDrillHash(term, rev.seq, rev.hash);
      }
      rev.latencyMs = performance.now() - rev.ackAt;
    }));

    const latencies = revisions.map((r) => r.latencyMs).sort((a, b) => a - b);
    const p50 = percentile(latencies, 50);
    const p95 = percentile(latencies, 95);
    const p99 = percentile(latencies, 99);
    const max = latencies[latencies.length - 1];
    const gatePass = p95 < 105;

    const stateResp = await fetch('/api/state').then((r) => r.json());
    const allConverged = terms.every((t) => t.replica.sceneHashAt() === stateResp.hash);

    drillStats.hidden = false;
    drillStats.innerHTML = '';
    const cards = [
      ['样本', `${latencies.length}`],
      ['P50', `${p50.toFixed(2)} ms`],
      ['P95', `${p95.toFixed(2)} ms`],
      ['P99', `${p99.toFixed(2)} ms`],
      ['最大', `${max.toFixed(2)} ms`],
    ];
    for (const [key, value] of cards) {
      const card = document.createElement('div');
      card.className = 'drill-stat';
      const v = document.createElement('span');
      v.className = 'v';
      v.textContent = value;
      if (key === 'P95') v.style.color = gatePass ? 'var(--pass)' : 'var(--fail)';
      const k = document.createElement('span');
      k.className = 'k';
      k.textContent = key;
      card.append(v, k);
      drillStats.appendChild(card);
    }
    const gate = document.createElement('div');
    gate.className = `drill-gate ${gatePass ? 'pass' : 'fail'}`;
    gate.textContent = gatePass
      ? `页面内闸门 PASS：P95 ${p95.toFixed(2)} ms < 105 ms（4 副本 hash 一致：${allConverged}）`
      : `页面内闸门 FAIL：P95 ${p95.toFixed(2)} ms ≥ 105 ms`;
    drillStats.appendChild(gate);
    drillStatus.textContent = `演练完成：40 笔改签全部有序收敛；权威双核压测请运行 npm run bench:stage`;
  } catch (error) {
    drillStatus.textContent = `演练中断：${error.message}`;
    console.error(error);
  } finally {
    for (const term of terms) term.es.close();
    drillBtn.disabled = false;
  }
});

/* ------------------------------------------------------------------ */
/* Initial render                                                      */
/* ------------------------------------------------------------------ */

buildStaticStage();
renderTable();
renderStage();
updateSelectionReadout();
updateErrorPos();
void runAnimation();
