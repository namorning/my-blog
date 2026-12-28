// 2048 순수 게임 로직. DOM, localStorage, Math.random에 직접 의존하지 않는다.
// 모든 함수는 입력을 바꾸지 않고 새 값을 돌려준다.

export const SIZE = 4;
export const WIN_VALUE = 2048;
const DIRECTIONS = ['left', 'right', 'up', 'down'];

// 0으로 채운 보드
export function createEmptyBoard(size = SIZE) {
  return Array.from({ length: size }, () => Array(size).fill(0));
}

function cloneBoard(board) {
  return board.map((row) => row.slice());
}

function transpose(board) {
  return board[0].map((_, c) => board.map((row) => row[c]));
}

function reverseRows(board) {
  return board.map((row) => row.slice().reverse());
}

// 한 줄을 왼쪽으로 밀고 합친다. merged는 합쳐진 결과 칸의 인덱스
export function slideRow(row) {
  const values = row.filter((v) => v !== 0);
  const result = [];
  const merged = [];
  let gained = 0;
  let i = 0;
  while (i < values.length) {
    if (i + 1 < values.length && values[i] === values[i + 1]) {
      const value = values[i] * 2;
      merged.push(result.length);
      result.push(value);
      gained += value;
      i += 2;
    } else {
      result.push(values[i]);
      i += 1;
    }
  }
  while (result.length < row.length) result.push(0);
  return { row: result, gained, merged };
}

// 보드를 dir 방향으로 민다. merged는 합쳐진 칸의 [행, 열] 목록
export function move(board, dir) {
  if (!DIRECTIONS.includes(dir)) throw new Error(`알 수 없는 방향: ${dir}`);
  const vertical = dir === 'up' || dir === 'down';
  const reversed = dir === 'right' || dir === 'down';

  // 모든 방향을 "왼쪽 밀기"로 바꿔 처리한다
  let work = vertical ? transpose(board) : cloneBoard(board);
  if (reversed) work = reverseRows(work);

  let gained = 0;
  const mergedWork = [];
  work = work.map((row, r) => {
    const out = slideRow(row);
    gained += out.gained;
    out.merged.forEach((c) => mergedWork.push([r, c]));
    return out.row;
  });

  // 원래 방향으로 되돌린다
  const n = work.length;
  if (reversed) work = reverseRows(work);
  if (vertical) work = transpose(work);
  const merged = mergedWork.map(([r, c]) => {
    const cc = reversed ? n - 1 - c : c;
    return vertical ? [cc, r] : [r, cc];
  });

  const moved = work.some((row, r) => row.some((v, c) => v !== board[r][c]));
  return { board: work, gained, moved, merged };
}

// 빈 칸 하나에 2(90%) 또는 4(10%)를 놓는다. 빈 칸이 없으면 같은 보드를 돌려준다
export function addRandomTile(board, rng = Math.random) {
  const empty = [];
  board.forEach((row, r) => row.forEach((v, c) => { if (v === 0) empty.push([r, c]); }));
  if (empty.length === 0) return board;
  const [r, c] = empty[Math.min(empty.length - 1, Math.floor(rng() * empty.length))];
  const next = cloneBoard(board);
  next[r][c] = rng() < 0.9 ? 2 : 4;
  return next;
}

// 빈 칸이나 가로·세로로 이웃한 같은 값이 있으면 움직일 수 있다
export function canMove(board) {
  const n = board.length;
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      const v = board[r][c];
      if (v === 0) return true;
      if (c + 1 < n && board[r][c + 1] === v) return true;
      if (r + 1 < n && board[r + 1][c] === v) return true;
    }
  }
  return false;
}

export function hasWon(board) {
  return board.some((row) => row.some((v) => v >= WIN_VALUE));
}

// 빈 보드에 타일 2개를 놓은 초기 상태
export function newGame(rng = Math.random) {
  const board = addRandomTile(addRandomTile(createEmptyBoard(), rng), rng);
  return { board, score: 0, won: false, over: false, keepPlaying: false };
}

// 한 턴 처리. 움직임이 없거나 게임이 끝났으면 같은 state를 돌려준다
export function step(state, dir, rng = Math.random) {
  if (state.over) return state;
  const result = move(state.board, dir);
  if (!result.moved) return state;
  const board = addRandomTile(result.board, rng);
  const won = state.won || hasWon(board);
  return {
    board,
    score: state.score + result.gained,
    won,
    over: !canMove(board),
    keepPlaying: state.keepPlaying,
  };
}

// 저장된 진행 상태가 올바른지 검사한다(복원용)
export function isValidState(state) {
  if (!state || typeof state !== 'object') return false;
  const { board, score, won, over, keepPlaying } = state;
  if (!Array.isArray(board) || board.length !== SIZE) return false;
  const cellsOk = board.every((row) => Array.isArray(row) && row.length === SIZE
    && row.every((v) => v === 0 || (Number.isInteger(v) && v >= 2 && Number.isInteger(Math.log2(v)))));
  if (!cellsOk) return false;
  if (!Number.isInteger(score) || score < 0) return false;
  return typeof won === 'boolean' && typeof over === 'boolean' && typeof keepPlaying === 'boolean';
}

// 저장된 값을 게임 상태로 되살린다. 형식이 틀리면 null.
// won·over는 저장값을 믿지 않고 보드로 다시 계산한다(keepPlaying은 저장값 유지)
export function restoreState(saved) {
  if (!isValidState(saved)) return null;
  const board = saved.board.map((row) => row.slice());
  return {
    board,
    score: saved.score,
    won: hasWon(board),
    over: !canMove(board),
    keepPlaying: saved.keepPlaying,
  };
}
