import { WhiteboardBench } from '/lib/index.js';

const $ = (id) => document.getElementById(id);

const input = $('coords');
const pendingEl = $('pending');
const historyEl = $('history');
const errorsEl = $('errors');
const countEl = $('count');
const markerEl = $('marker');
const draftEl = $('draft-marker');
const trailEl = $('trail');
const markerReadout = $('marker-readout');
const windowStart = $('window-start');
const windowSize = $('window-size');
const replayNote = $('replay-note');
const deltaInput = $('delta');
const commitDraftBtn = $('commit-draft');
const cancelDraftBtn = $('cancel-draft');

const WINDOW_SIZE = 20;

let bench = new WhiteboardBench();
let cursor = 0;

function toPercent(milli) {
  // Map -50..50 cells onto 0..100 percent of the board.
  const percent = ((milli / 1000 + 50) / 100) * 100;
  return Math.min(Math.max(percent, 0), 100);
}

function renderMarker() {
  markerEl.style.left = `${toPercent(bench.marker)}%`;
  markerEl.style.top = '50%';
  markerReadout.textContent = `标记 ${bench.markerText}`;
}

function renderPending() {
  const partial = bench.pendingText;
  pendingEl.textContent =
    partial === '' ? '' : `待定：${partial}（尚未确认）`;
}

function renderHistory() {
  countEl.textContent = `${bench.count} 段`;
  const start = Number(windowStart.value) || 0;
  const size = Math.max(1, Number(windowSize.value) || WINDOW_SIZE);
  const slice = bench.replay(start, start + size);
  historyEl.replaceChildren(
    ...slice.map((entry) => {
      const li = document.createElement('li');
      const seq = document.createElement('span');
      seq.className = 'seq';
      seq.textContent = `#${entry.seq}`;
      const text = document.createElement('span');
      text.className = 'text';
      text.textContent = entry.text;
      const cells = document.createElement('span');
      cells.className = 'cells';
      cells.textContent = `${entry.milli} 毫格`;
      li.append(seq, text, cells);
      return li;
    }),
  );
  const contiguous = slice.every(
    (entry, i) => i === 0 || entry.seq === slice[i - 1].seq + 1,
  );
  replayNote.textContent = contiguous
    ? `回看 ${start}–${start + slice.length} / ${bench.count}，顺序与整段提交一致。`
    : '回看顺序异常。';
}

function renderTrail() {
  const recent = bench.positions().slice(-400);
  trailEl.replaceChildren(
    ...recent.map((entry) => {
      const li = document.createElement('li');
      li.style.left = `${toPercent(entry.milli)}%`;
      li.style.top = '50%';
      li.title = `#${entry.seq} ${entry.text}`;
      return li;
    }),
  );
}

function renderErrors() {
  errorsEl.replaceChildren(
    ...bench.errors.map(({ raw, error }) => {
      const li = document.createElement('li');
      const token = document.createElement('span');
      token.className = 'raw';
      token.textContent = JSON.stringify(raw);
      const reason = document.createElement('span');
      reason.className = 'reason';
      reason.textContent = error.message;
      li.append(token, reason);
      return li;
    }),
  );
}

function renderDraft() {
  const draft = bench.draft;
  commitDraftBtn.disabled = draft === null;
  cancelDraftBtn.disabled = draft === null;
  if (draft === null) {
    draftEl.style.display = 'none';
    return;
  }
  draftEl.style.display = 'block';
  draftEl.style.left = `${toPercent(draft.milli)}%`;
  draftEl.style.top = '50%';
  draftEl.title = `试演 ${draft.text}`;
}

/** Feed only the newly typed tail so each keystroke is one stream chunk. */
function syncInput() {
  const text = input.value;

  if (text.length < cursor) {
    // The box shrank or was replaced: rebuild from scratch.
    bench = new WhiteboardBench();
    cursor = 0;
    renderMarker();
  }

  const chunk = text.slice(cursor);
  cursor = text.length;
  if (chunk !== '') bench.feed(chunk);
  renderPending();
  renderHistory();
  renderTrail();
  renderErrors();
}

input.addEventListener('input', syncInput);

input.addEventListener('keydown', (event) => {
  if (event.key === 'Enter') {
    event.preventDefault();
    bench.flush();
    renderPending();
    renderHistory();
    renderTrail();
  }
});

$('confirm').addEventListener('click', () => {
  bench.flush();
  renderPending();
  renderHistory();
  renderTrail();
});

$('clear').addEventListener('click', () => {
  input.value = '';
  cursor = 0;
  bench = new WhiteboardBench();
  renderMarker();
  renderPending();
  renderHistory();
  renderTrail();
  renderErrors();
  renderDraft();
});

$('revise').addEventListener('submit', (event) => {
  event.preventDefault();
  try {
    bench.preview(deltaInput.value);
    replayNote.textContent = `试演 ${bench.draft.text}（尚未写入历史）`;
  } catch (error) {
    replayNote.textContent = `试演失败：${error.message}`;
  }
  renderDraft();
});

commitDraftBtn.addEventListener('click', () => {
  try {
    bench.commitDraft();
    renderDraft();
    renderMarker();
    renderHistory();
    renderTrail();
  } catch (error) {
    replayNote.textContent = `提交失败：${error.message}`;
  }
});

cancelDraftBtn.addEventListener('click', () => {
  bench.cancelDraft();
  renderDraft();
});

windowStart.addEventListener('input', renderHistory);
windowSize.addEventListener('input', renderHistory);
$('skip-start').addEventListener('click', () => {
  windowStart.value = '0';
  renderHistory();
});
$('skip-end').addEventListener('click', () => {
  const size = Math.max(1, Number(windowSize.value) || WINDOW_SIZE);
  windowStart.value = String(Math.max(0, bench.count - size));
  renderHistory();
});

renderMarker();
renderHistory();
renderPending();
renderDraft();
renderErrors();
renderTrail();
