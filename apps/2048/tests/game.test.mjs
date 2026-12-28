// 2048 게임 로직 단위 테스트(node:test)
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  createEmptyBoard, newGame, slideRow, move, addRandomTile,
  canMove, hasWon, step, isValidState, restoreState,
} from '../game.js';

// 정해진 값을 차례로 돌려주는 rng
function seq(...values) {
  let i = 0;
  return () => values[i++ % values.length];
}

const countTiles = (board) => board.flat().filter((v) => v !== 0).length;

describe('createEmptyBoard', () => {
  test('4×4 보드를 0으로 채운다', () => {
    assert.deepEqual(createEmptyBoard(), [[0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0]]);
  });
});

describe('slideRow', () => {
  const cases = [
    [[2, 0, 2, 0], [4, 0, 0, 0], 4],
    [[2, 2, 2, 2], [4, 4, 0, 0], 8],
    [[2, 2, 4, 0], [4, 4, 0, 0], 4],
    [[4, 4, 8, 0], [8, 8, 0, 0], 8],
    [[2, 4, 8, 16], [2, 4, 8, 16], 0],
    [[0, 0, 0, 0], [0, 0, 0, 0], 0],
    [[2, 2, 4, 4], [4, 8, 0, 0], 12],
  ];
  for (const [input, expected, gained] of cases) {
    test(`${JSON.stringify(input)} → ${JSON.stringify(expected)}, +${gained}`, () => {
      const result = slideRow(input);
      assert.deepEqual(result.row, expected);
      assert.equal(result.gained, gained);
    });
  }

  test('merged는 합쳐진 칸 인덱스', () => {
    assert.deepEqual(slideRow([2, 2, 2, 2]).merged, [0, 1]);
    assert.deepEqual(slideRow([0, 4, 2, 2]).merged, [1]);
    assert.deepEqual(slideRow([2, 4, 8, 16]).merged, []);
  });

  test('입력 줄을 바꾸지 않는다', () => {
    const row = [2, 2, 0, 4];
    slideRow(row);
    assert.deepEqual(row, [2, 2, 0, 4]);
  });
});

describe('move', () => {
  const board = [
    [2, 0, 2, 4],
    [0, 4, 0, 4],
    [2, 0, 0, 0],
    [2, 4, 8, 8],
  ];

  test('left', () => {
    const r = move(board, 'left');
    assert.deepEqual(r.board, [
      [4, 4, 0, 0],
      [8, 0, 0, 0],
      [2, 0, 0, 0],
      [2, 4, 16, 0],
    ]);
    assert.equal(r.gained, 4 + 8 + 16);
    assert.equal(r.moved, true);
    assert.deepEqual(r.merged, [[0, 0], [1, 0], [3, 2]]);
  });

  test('right', () => {
    const r = move(board, 'right');
    assert.deepEqual(r.board, [
      [0, 0, 4, 4],
      [0, 0, 0, 8],
      [0, 0, 0, 2],
      [0, 2, 4, 16],
    ]);
    assert.equal(r.gained, 28);
    assert.equal(r.moved, true);
    assert.deepEqual(r.merged, [[0, 2], [1, 3], [3, 3]]);
  });

  test('up', () => {
    const r = move(board, 'up');
    assert.deepEqual(r.board, [
      [4, 8, 2, 8],
      [2, 0, 8, 8],
      [0, 0, 0, 0],
      [0, 0, 0, 0],
    ]);
    assert.equal(r.gained, 4 + 8 + 8);
    assert.equal(r.moved, true);
    assert.deepEqual(r.merged, [[0, 0], [0, 1], [0, 3]]);
  });

  test('down', () => {
    const r = move(board, 'down');
    assert.deepEqual(r.board, [
      [0, 0, 0, 0],
      [0, 0, 0, 0],
      [2, 0, 2, 8],
      [4, 8, 8, 8],
    ]);
    assert.equal(r.gained, 20);
    assert.equal(r.moved, true);
    assert.deepEqual(r.merged, [[3, 0], [3, 1], [2, 3]]);
  });

  test('움직일 수 없으면 moved === false', () => {
    const stuckLeft = [
      [2, 4, 0, 0],
      [8, 0, 0, 0],
      [0, 0, 0, 0],
      [4, 2, 4, 2],
    ];
    const r = move(stuckLeft, 'left');
    assert.equal(r.moved, false);
    assert.equal(r.gained, 0);
    assert.deepEqual(r.board, stuckLeft);
    assert.equal(move(stuckLeft, 'right').moved, true);
  });

  test('입력 보드를 바꾸지 않는다', () => {
    const copy = board.map((row) => row.slice());
    for (const dir of ['left', 'right', 'up', 'down']) move(board, dir);
    assert.deepEqual(board, copy);
  });

  test('알 수 없는 방향은 오류', () => {
    assert.throws(() => move(board, 'diagonal'));
  });
});

describe('addRandomTile', () => {
  test('고정 rng로 위치와 값 2를 정한다', () => {
    // 빈 칸 16개 중 0.5 → 8번째(행 2, 열 0), 값 rng 0.5 < 0.9 → 2
    const board = addRandomTile(createEmptyBoard(), seq(0.5, 0.5));
    assert.equal(board[2][0], 2);
    assert.equal(countTiles(board), 1);
  });

  test('값 rng가 0.9 이상이면 4', () => {
    const board = addRandomTile(createEmptyBoard(), seq(0, 0.95));
    assert.equal(board[0][0], 4);
  });

  test('빈 칸 중에서만 고른다', () => {
    const start = [
      [2, 2, 2, 2],
      [2, 2, 2, 2],
      [2, 2, 2, 0],
      [2, 2, 2, 2],
    ];
    const board = addRandomTile(start, seq(0.99, 0.1));
    assert.equal(board[2][3], 2);
    assert.equal(start[2][3], 0, '입력 보드는 그대로');
  });

  test('꽉 찬 보드는 그대로', () => {
    const full = [
      [2, 4, 2, 4],
      [4, 2, 4, 2],
      [2, 4, 2, 4],
      [4, 2, 4, 2],
    ];
    assert.deepEqual(addRandomTile(full, seq(0.3)), full);
  });
});

describe('canMove', () => {
  test('빈 칸이 있으면 true', () => {
    assert.equal(canMove([
      [2, 4, 2, 4],
      [4, 2, 4, 2],
      [2, 4, 0, 4],
      [4, 2, 4, 2],
    ]), true);
  });

  test('꽉 찼지만 가로로 인접한 같은 값이 있으면 true', () => {
    assert.equal(canMove([
      [2, 2, 8, 4],
      [4, 8, 4, 2],
      [2, 4, 2, 4],
      [4, 2, 4, 2],
    ]), true);
  });

  test('꽉 찼지만 세로로 인접한 같은 값이 있으면 true', () => {
    assert.equal(canMove([
      [2, 4, 2, 4],
      [4, 2, 4, 2],
      [2, 4, 2, 8],
      [4, 2, 4, 8],
    ]), true);
  });

  test('꽉 차고 합칠 것이 없으면 false', () => {
    assert.equal(canMove([
      [2, 4, 2, 4],
      [4, 2, 4, 2],
      [2, 4, 2, 4],
      [4, 2, 4, 2],
    ]), false);
  });
});

describe('hasWon', () => {
  test('2048이 있으면 true', () => {
    const board = createEmptyBoard();
    board[1][2] = 2048;
    assert.equal(hasWon(board), true);
  });

  test('없으면 false', () => {
    const board = createEmptyBoard();
    board[0][0] = 1024;
    assert.equal(hasWon(board), false);
  });
});

describe('newGame', () => {
  test('0이 아닌 칸이 정확히 2개, 초기 상태값', () => {
    for (let i = 0; i < 20; i++) {
      const state = newGame();
      assert.equal(countTiles(state.board), 2);
      assert.equal(state.score, 0);
      assert.equal(state.won, false);
      assert.equal(state.over, false);
      assert.equal(state.keepPlaying, false);
    }
  });

  test('같은 rng 값이 연속해도 서로 다른 칸에 놓는다', () => {
    const state = newGame(seq(0, 0));
    assert.equal(countTiles(state.board), 2);
  });
});

describe('step', () => {
  const base = (board, extra = {}) => ({
    board, score: 10, won: false, over: false, keepPlaying: false, ...extra,
  });

  test('움직이지 않으면 같은 state를 돌려주고 새 타일이 없다', () => {
    const state = base([
      [2, 0, 0, 0],
      [4, 0, 0, 0],
      [0, 0, 0, 0],
      [0, 0, 0, 0],
    ]);
    assert.equal(step(state, 'left', seq(0)), state);
    assert.equal(step(state, 'up', seq(0)), state);
  });

  test('움직이면 점수를 누적하고 새 타일을 1개 놓는다', () => {
    const state = base([
      [2, 2, 0, 0],
      [0, 0, 0, 0],
      [0, 0, 0, 0],
      [0, 0, 0, 0],
    ]);
    const next = step(state, 'left', seq(0, 0));
    assert.equal(next.score, 14);
    assert.equal(countTiles(next.board), 2);
    assert.equal(next.board[0][0], 4);
    assert.equal(next.board[0][1], 2, '첫 빈 칸(0,1)에 2');
    assert.equal(state.score, 10, '입력 state는 그대로');
  });

  test('2048이 생기면 won', () => {
    const state = base([
      [1024, 1024, 0, 0],
      [0, 0, 0, 0],
      [0, 0, 0, 0],
      [0, 0, 0, 0],
    ]);
    const next = step(state, 'left', seq(0.5, 0));
    assert.equal(next.won, true);
    assert.equal(next.score, 10 + 2048);
    assert.equal(next.keepPlaying, false);
  });

  test('keepPlaying은 다음 턴에도 유지된다', () => {
    const state = base([
      [2048, 2, 0, 0],
      [0, 0, 0, 0],
      [0, 0, 0, 0],
      [0, 0, 0, 0],
    ], { won: true, keepPlaying: true });
    const next = step(state, 'right', seq(0, 0));
    assert.equal(next.won, true);
    assert.equal(next.keepPlaying, true);
  });

  test('막히면 over', () => {
    // 왼쪽 이동 후 (0,3)에 4가 생기면 더 움직일 수 없다
    const state = base([
      [2, 4, 0, 8],
      [4, 2, 4, 2],
      [2, 4, 2, 4],
      [4, 2, 4, 2],
    ]);
    const next = step(state, 'left', seq(0, 0.95));
    assert.deepEqual(next.board, [
      [2, 4, 8, 4],
      [4, 2, 4, 2],
      [2, 4, 2, 4],
      [4, 2, 4, 2],
    ]);
    assert.equal(next.over, true);
  });

  test('over 상태에서는 무시', () => {
    const state = base(createEmptyBoard(), { over: true });
    assert.equal(step(state, 'left', seq(0)), state);
  });
});

describe('isValidState', () => {
  const valid = () => ({ ...newGame(seq(0.1, 0.2, 0.7, 0.95)) });

  test('정상 상태는 true', () => {
    assert.equal(isValidState(valid()), true);
  });

  test('깨진 값은 false', () => {
    const broken = [
      null,
      'text',
      {},
      { ...valid(), board: [[0, 0, 0, 0]] },
      { ...valid(), board: createEmptyBoard().map((row, r) => (r === 0 ? [0, 0, 0] : row)) },
      { ...valid(), board: createEmptyBoard().map((row, r) => (r === 0 ? [3, 0, 0, 0] : row)) },
      { ...valid(), board: createEmptyBoard().map((row, r) => (r === 0 ? ['2', 0, 0, 0] : row)) },
      { ...valid(), board: createEmptyBoard().map((row, r) => (r === 0 ? [1, 0, 0, 0] : row)) },
      { ...valid(), score: -1 },
      { ...valid(), score: 1.5 },
      { ...valid(), score: '0' },
      { ...valid(), won: 'no' },
      { ...valid(), over: undefined },
      { ...valid(), keepPlaying: 1 },
    ];
    broken.forEach((s, i) => assert.equal(isValidState(s), false, `경우 ${i}`));
  });

  test('JSON 왕복 후에도 true', () => {
    assert.equal(isValidState(JSON.parse(JSON.stringify(valid()))), true);
  });
});

describe('restoreState', () => {
  const stuck = [
    [2, 4, 2, 4],
    [4, 2, 4, 2],
    [2, 4, 2, 4],
    [4, 2, 4, 2],
  ];

  test('막힌 보드에 over: false로 저장돼 있어도 over를 true로 되살린다', () => {
    const saved = { board: stuck, score: 100, won: false, over: false, keepPlaying: false };
    const state = restoreState(saved);
    assert.equal(state.over, true);
    assert.equal(state.score, 100);
    assert.equal(saved.over, false, '입력은 그대로');
  });

  test('움직일 수 있는 보드에 over: true로 저장돼 있으면 false로 고친다', () => {
    const board = createEmptyBoard();
    board[0][0] = 2;
    const state = restoreState({ board, score: 0, won: false, over: true, keepPlaying: false });
    assert.equal(state.over, false);
  });

  test('won은 보드로 다시 계산하고 keepPlaying은 저장값을 유지한다', () => {
    const board = createEmptyBoard();
    board[1][1] = 2048;
    const a = restoreState({ board, score: 0, won: false, over: false, keepPlaying: true });
    assert.equal(a.won, true);
    assert.equal(a.keepPlaying, true);
    const b = restoreState({ board: createEmptyBoard(), score: 0, won: true, over: false, keepPlaying: false });
    assert.equal(b.won, false);
    assert.equal(b.keepPlaying, false);
  });

  test('보드를 복사해 저장값과 공유하지 않는다', () => {
    const board = createEmptyBoard();
    const state = restoreState({ board, score: 0, won: false, over: false, keepPlaying: false });
    state.board[0][0] = 4;
    assert.equal(board[0][0], 0);
  });

  test('형식이 틀리면 null', () => {
    assert.equal(restoreState(null), null);
    assert.equal(restoreState({ board: [[0]], score: 0, won: false, over: false, keepPlaying: false }), null);
  });
});
