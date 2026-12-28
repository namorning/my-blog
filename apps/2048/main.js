// DOM 연결: 렌더링, 키보드·스와이프 입력, 점수·진행 상태 저장, 안내 표시
import { newGame, step, move, restoreState } from './game.js';

const BEST_KEY = '2048-best';
const STATE_KEY = '2048-state';
const SWIPE_MIN = 30;

const KEY_DIRS = {
  ArrowLeft: 'left', ArrowRight: 'right', ArrowUp: 'up', ArrowDown: 'down',
  a: 'left', d: 'right', w: 'up', s: 'down',
  A: 'left', D: 'right', W: 'up', S: 'down',
};
const ARROWS = new Set(['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown']);

const boardEl = document.getElementById('board');
const scoreEl = document.getElementById('score');
const bestEl = document.getElementById('best');
const overlayEl = document.getElementById('overlay');
const messageEl = document.getElementById('overlay-message');
const keepBtn = document.getElementById('keep-playing');
const overlayNewBtn = document.getElementById('overlay-new-game');
const newGameBtn = document.getElementById('new-game');
const statusEl = document.getElementById('status');

// ── 저장소(사용할 수 없어도 게임은 동작) ──
function readStorage(key) {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeStorage(key, value) {
  try {
    localStorage.setItem(key, value);
  } catch {
    // 저장할 수 없으면 이번 화면에서만 유지된다
  }
}

function loadBest() {
  const value = Number(readStorage(BEST_KEY));
  return Number.isInteger(value) && value > 0 ? value : 0;
}

function loadState() {
  const raw = readStorage(STATE_KEY);
  if (!raw) return null;
  try {
    return restoreState(JSON.parse(raw));
  } catch {
    return null;
  }
}

function saveState() {
  writeStorage(STATE_KEY, JSON.stringify(state));
}

// ── 상태 ──
let best = loadBest();
let state = loadState() ?? newGame();
saveState();

// ── 렌더링 ──
function tileClass(value) {
  return value > 2048 ? 'tile-super' : `tile-${value}`;
}

function render(fresh = [], merged = []) {
  const isFresh = (r, c) => fresh.some(([fr, fc]) => fr === r && fc === c);
  const isMerged = (r, c) => merged.some(([mr, mc]) => mr === r && mc === c);

  const cells = [];
  state.board.forEach((row, r) => row.forEach((value, c) => {
    const cell = document.createElement('div');
    cell.className = 'cell';
    if (value) {
      cell.textContent = value;
      cell.classList.add(tileClass(value));
      const digits = String(value).length;
      if (digits >= 3) cell.classList.add(`digits-${Math.min(digits, 5)}`);
      if (isFresh(r, c)) cell.classList.add('tile-new');
      else if (isMerged(r, c)) cell.classList.add('tile-merged');
    }
    cells.push(cell);
  }));
  boardEl.replaceChildren(...cells);

  scoreEl.textContent = state.score;
  if (state.score > best) {
    best = state.score;
    writeStorage(BEST_KEY, String(best));
  }
  bestEl.textContent = best;

  renderOverlay();
}

function overlayVisible() {
  return !overlayEl.hidden;
}

// 화면 낭독기용 알림. 같은 문구도 다시 읽히도록 비운 뒤 잠시 후 넣는다
let announceTimer = 0;
function announce(text) {
  clearTimeout(announceTimer);
  statusEl.textContent = '';
  announceTimer = setTimeout(() => { statusEl.textContent = text; }, 100);
}

function renderOverlay() {
  const wasVisible = overlayVisible();
  if (state.won && !state.keepPlaying) {
    messageEl.textContent = '2048 달성!';
    keepBtn.hidden = false;
    overlayNewBtn.textContent = '새 게임';
    overlayEl.hidden = false;
  } else if (state.over) {
    messageEl.textContent = '게임 오버';
    keepBtn.hidden = true;
    overlayNewBtn.textContent = '다시 하기';
    overlayEl.hidden = false;
  } else {
    messageEl.textContent = '';
    overlayEl.hidden = true;
    clearTimeout(announceTimer);
    statusEl.textContent = '';
    return;
  }
  // 안내가 새로 뜨거나 승리 → 게임 오버로 바뀔 때만 알리고 버튼으로 포커스를 옮긴다
  if (!wasVisible || document.activeElement === keepBtn) {
    announce(messageEl.textContent);
    (keepBtn.hidden ? overlayNewBtn : keepBtn).focus();
  }
}

// ── 게임 진행 ──
function play(dir) {
  if (overlayVisible()) return;
  const { board: slid, merged } = move(state.board, dir);
  const next = step(state, dir);
  if (next === state) return;
  // 이동 직후 비어 있던 칸에 생긴 값이 새 타일이다
  const fresh = [];
  next.board.forEach((row, r) => row.forEach((v, c) => {
    if (v && !slid[r][c]) fresh.push([r, c]);
  }));
  state = next;
  saveState();
  render(fresh, merged);
}

function startNewGame() {
  state = newGame();
  saveState();
  const fresh = [];
  state.board.forEach((row, r) => row.forEach((v, c) => { if (v) fresh.push([r, c]); }));
  render(fresh);
  boardEl.focus();
}

function keepPlaying() {
  state = { ...state, keepPlaying: true };
  saveState();
  render();
  if (!overlayVisible()) boardEl.focus();
}

// ── 키보드 ──
document.addEventListener('keydown', (event) => {
  if (event.ctrlKey || event.altKey || event.metaKey) return;
  const dir = KEY_DIRS[event.key];
  if (!dir) return;
  const target = event.target;
  const typing = target instanceof HTMLElement
    && (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName));
  if (typing) return;
  // 버튼에 포커스가 있을 때는 방향키만 처리한다
  if (!ARROWS.has(event.key) && target instanceof HTMLButtonElement) return;
  event.preventDefault();
  play(dir);
});

// ── 스와이프(Pointer Events) ──
let start = null;

boardEl.addEventListener('pointerdown', (event) => {
  if (!event.isPrimary) return;
  start = { x: event.clientX, y: event.clientY, id: event.pointerId };
  try {
    // 보드 밖에서 손을 떼도 pointerup을 받는다
    boardEl.setPointerCapture(event.pointerId);
  } catch {}
});

boardEl.addEventListener('pointerup', (event) => {
  if (!start || event.pointerId !== start.id) return;
  const dx = event.clientX - start.x;
  const dy = event.clientY - start.y;
  start = null;
  if (Math.max(Math.abs(dx), Math.abs(dy)) < SWIPE_MIN) return;
  if (Math.abs(dx) > Math.abs(dy)) play(dx > 0 ? 'right' : 'left');
  else play(dy > 0 ? 'down' : 'up');
});

boardEl.addEventListener('pointercancel', () => { start = null; });

// ── 버튼 ──
newGameBtn.addEventListener('click', startNewGame);
overlayNewBtn.addEventListener('click', startNewGame);
keepBtn.addEventListener('click', keepPlaying);

render();
