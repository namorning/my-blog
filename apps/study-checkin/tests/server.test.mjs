// Code.gs를 가짜 시트로 확인하는 테스트(node:test + node:vm)
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { idProblem, nameProblem, START_TIMES } from '../account.js';
import { createDayLookup } from '../calendar.js';
import { summarize } from '../logic.js';

const SOURCE = readFileSync(new URL('../apps-script/Code.gs', import.meta.url), 'utf8');
const PASSWORD = 'pass-1234';
const SECRET = 'test-secret-key';
const SALT = '0123456789abcdef0123456789abcdef';
const START = '2026-12-28T20:02:11+09:00';
const MEET = 'https://meet.google.com/test-only';
const INVITE = 'invite-test-code';
const HOUR = 3600000;
const DAY = 24 * HOUR;

function formatDate(date, timeZone, pattern) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
    timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
  }).formatToParts(date).map((p) => [p.type, p.value]));
  if (pattern === 'yyyy-MM-dd') return `${parts.year}-${parts.month}-${parts.day}`;
  if (pattern === 'HH:mm:ss') return `${parts.hour}:${parts.minute}:${parts.second}`;
  throw new Error(`지원하지 않는 형식: ${pattern}`);
}

// 칸은 값 그대로, 또는 { value, display }로 화면 표시를 따로 정한다
const valueOf = (cell) => (cell?.display !== undefined ? cell.value : cell ?? '');
const displayOf = (cell) => (cell?.display !== undefined ? cell.display : String(cell ?? ''));

// 실제 시트처럼 일반 텍스트 서식이 아닌 칸은 숫자, 날짜, 수식으로 바꾼다
function autoConvert(value) {
  if (/^[=+]/.test(value)) return '#수식';
  if (value !== '' && !Number.isNaN(Number(value))) return Number(value);
  return /^\d+-\d+(-\d+)?$/.test(value) ? { value: new Date(0), display: '날짜' } : value;
}

class FakeSheet {
  constructor(log, rows = [], maxRows = 1000) {
    Object.assign(this, { log, rows, maxRows, formats: [] });
  }
  getLastRow() {
    return this.rows.findLastIndex((row) => row.some((cell) => displayOf(cell) !== '')) + 1;
  }
  getMaxRows() { return this.maxRows; }
  insertRowsAfter(_row, count) { this.maxRows += count; }
  setFrozenRows() {}
  isText(row, column) {
    return this.formats.some((f) => f.format === '@' && row >= f.row && row < f.row + f.height
      && column >= f.column && column < f.column + f.width);
  }
  deleteRow(row) {
    assert.ok(row >= 2 && row <= this.maxRows && this.maxRows > 2, '지울 수 없는 줄');
    this.log.push('delete');
    this.rows.splice(row - 1, 1);
    this.maxRows -= 1;
  }
  getRange(row, column, height, width) {
    assert.ok(row >= 1 && height >= 1 && row + height - 1 <= this.maxRows, '시트 범위를 벗어남');
    const read = (convert) => Array.from({ length: height }, (_, r) => (
      Array.from({ length: width }, (_, c) => convert(this.rows[row - 1 + r]?.[column - 1 + c]))));
    const range = {
      getValues: () => read(valueOf),
      getDisplayValues: () => read(displayOf),
      setNumberFormat: (format) => {
        this.formats.push({ row, column, height, width, format });
        return range;
      },
      setValues: (values) => {
        this.log.push('write');
        values.forEach((line, r) => {
          this.rows[row - 1 + r] ??= [];
          line.forEach((value, c) => {
            this.rows[row - 1 + r][column - 1 + c] = this.isText(row + r, column + c) ? value : autoConvert(value);
          });
        });
        return range;
      },
    };
    return range;
  }
}

const SETTINGS = {
  '미트링크': MEET, '정산시작일': '2026-12-21', '주필수횟수': '4',
  '지각벌금': '500', '결석벌금': '700', '지각유예분': '5', '입장가능시각': '18:00', '초대코드': INVITE,
};

const hmac = (parts, secret = SECRET) => createHmac('sha256', secret).update(JSON.stringify(parts)).digest('base64url') + '=';
const stored = (id, password = PASSWORD) => `${SALT}.${hmac(['password', id, SALT, password])}`;
const memberRow = (id, name, { start = '20:00', from = '2026-12-21', to = '', password = stored(id) } = {}) => (
  [id, name, start, from, to, password]);

function createServer({ settings = {}, tables = {}, now = START, secret = SECRET, locked = false, onLock = () => {}, empty = false, timeZone = 'Asia/Seoul' } = {}) {
  const log = [];
  const clock = { now };
  const sheets = new Map();
  if (!empty) {
    const rows = {
      '멤버': [memberRow('m1', 'A'), memberRow('m2', 'B', { start: '19:30' })],
      '입장': [], '일정': [], '벌금조정': [], '공휴일': [],
      '설정': Object.entries({ ...SETTINGS, ...settings }),
      ...tables,
    };
    for (const [name, body] of Object.entries(rows)) sheets.set(name, new FakeSheet(log, [['머리글'], ...body]));
  }
  const book = {
    getSheetByName: (name) => sheets.get(name) ?? null,
    getSpreadsheetTimeZone: () => timeZone,
    insertSheet: (name) => {
      const sheet = new FakeSheet(log);
      sheets.set(name, sheet);
      return sheet;
    },
  };
  const properties = new Map(empty || !secret ? [] : [['SECRET_KEY', secret]]);
  const cache = new Map();
  const cached = (key) => (cache.get(key)?.until > Date.parse(clock.now) ? cache.get(key).value : null);
  const output = (text) => ({ text, setMimeType() { return this; } });
  const context = vm.createContext({
    console: { error: (error) => log.push(`error ${error?.stack ?? error}`) },
    Utilities: {
      formatDate,
      Charset: { UTF_8: 'utf8' },
      getUuid: randomUUID,
      // 실제처럼 부호 있는 바이트 배열을 주고받는다
      computeHmacSha256Signature: (value, key, charset) => {
        assert.equal(charset, 'utf8', '문자 집합을 생략했을 때의 동작은 문서에 없다');
        return [...new Int8Array(createHmac('sha256', key).update(value).digest())];
      },
      base64EncodeWebSafe: (bytes) => (
        Buffer.from(Int8Array.from(bytes)).toString('base64').replaceAll('+', '-').replaceAll('/', '_')),
    },
    PropertiesService: {
      getScriptProperties: () => ({
        getProperty: (key) => properties.get(key) ?? null,
        setProperty: (key, value) => properties.set(key, value),
      }),
    },
    CacheService: {
      getScriptCache: () => ({
        get: cached,
        put: (key, value, seconds) => {
          assert.ok(key.length <= 250 && typeof value === 'string');
          cache.set(key, { value, until: Date.parse(clock.now) + seconds * 1000 });
        },
        remove: (key) => cache.delete(key),
      }),
    },
    ContentService: { createTextOutput: output, MimeType: { JSON: 'json' } },
    LockService: {
      getScriptLock: () => ({
        tryLock: (ms) => { log.push(`lock ${ms}`); onLock(sheets); return !locked; },
        releaseLock: () => log.push('release'),
      }),
    },
    SpreadsheetApp: { getActiveSpreadsheet: () => book, flush: () => log.push('flush') },
  });
  vm.runInContext(SOURCE, context);
  const realTime = context.currentTime_;
  context.currentTime_ = () => ({
    date: formatDate(new Date(clock.now), 'Asia/Seoul', 'yyyy-MM-dd'),
    time: formatDate(new Date(clock.now), 'Asia/Seoul', 'HH:mm:ss'),
    ms: Date.parse(clock.now),
  });
  const raw = (e) => JSON.parse(context.doPost(e).text);
  const send = (body) => raw({ postData: { contents: JSON.stringify(body) } });
  return {
    log, clock, sheets, context, raw, realTime, send, properties,
    // 토큰은 서버와 따로 계산해, 서명 형식이 바뀌면 테스트가 알아채게 한다
    post: (body, id = 'm1') => send({ token: tokenOf(id), ...body }),
    login: (name = 'A', password = PASSWORD, action = 'login') => send({ action, name, password, remember: true }),
    signup: (name, extra = {}) => send({ action: 'signup', name, displayName: name, password: PASSWORD, invite: INVITE, ...extra }),
    checkId: (name, code = INVITE) => send({ action: 'checkId', name, invite: code }),
    memberRows: () => sheets.get('멤버').rows.slice(1).map((row) => [...row]),
    passwordCell: (row = 2) => sheets.get('멤버').rows[row - 1][5],
    entries: () => sheets.get('입장').rows.slice(1),
    plans: () => sheets.get('일정').rows.slice(1).map((row) => [...row]),
  };
}

function tokenOf(id, { expires = Date.parse(START) + 90 * 86400000, cell = stored(id) } = {}) {
  return `${id}.${expires}.${hmac(['token', id, expires, cell])}`;
}

const failure = (result) => {
  assert.equal(result.ok, false);
  return result.error.code;
};

const AUTH_REQUIRED = { ok: false, error: { code: 'AUTH_REQUIRED', message: '다시 로그인해 주세요.' } };
const BAD_LOGIN = { ok: false, error: { code: 'BAD_LOGIN', message: '아이디 또는 비밀번호가 맞지 않습니다.' } };
const later = (iso, ms) => new Date(Date.parse(iso) + ms).toISOString();

describe('로그인', () => {
  test('맞으면 토큰과 현황을 주고, 그 토큰으로 조회할 수 있다', () => {
    const server = createServer();
    const result = server.login();
    assert.equal(result.data.me, 'm1');
    assert.equal(result.token, tokenOf('m1'));
    assert.equal(server.send({ action: 'status', token: result.token }).data.me, 'm1');
  });
  test('틀린 이름과 틀린 비밀번호는 같은 오류이고 데이터가 없다', () => {
    const server = createServer();
    assert.deepEqual(server.login('A', 'wrong-pass'), BAD_LOGIN);
    assert.deepEqual(server.login('Z'), BAD_LOGIN);
    assert.deepEqual(server.login('B', 'wrong-pass', 'setPassword'), BAD_LOGIN);
  });
  test('비밀번호는 4~64자이고 문자열만 받는다', () => {
    const server = createServer();
    for (const password of ['', '123', 'x'.repeat(65), 1234, null, ['1234']]) {
      assert.equal(failure(server.login('A', password)), 'BAD_PASSWORD');
    }
    for (const name of ['', ' ', null, 1]) assert.equal(failure(server.login(name)), 'BAD_REQUEST');
  });
  test('토큰이 없거나 고쳤거나 만료되면 어떤 요청에도 데이터를 주지 않는다', () => {
    const good = tokenOf('m1');
    const [id, expires, signature] = good.split('.');
    const bad = [
      undefined, null, '', 1, [good], {}, 'm1', `${id}.${expires}.`,
      `m2.${expires}.${signature}`,
      `${id}.${Number(expires) + 1}.${signature}`,
      `${id}.${expires}.${signature.slice(0, -2)}`,
      `${id}.${expires}.${signature}x`,
      tokenOf('m9'),
      tokenOf('m1', { expires: Date.parse(START) }),
    ];
    for (const token of bad) {
      for (const action of ['status', 'checkin', 'plan', 'delete']) {
        const server = createServer();
        assert.deepEqual(server.send({ action, token, memberId: 'm1', date: '2026-12-29', status: '참석' }), AUTH_REQUIRED);
        assert.deepEqual(server.log, []);
      }
    }
  });
  test('토큰은 자동 로그인이면 90일, 아니면 12시간 동안 쓸 수 있다', () => {
    const requests = [
      (server, remember) => server.send({ action: 'login', name: 'A', password: PASSWORD, remember }),
      (server, remember) => server.signup('new-id', { remember }),
    ];
    for (const request of requests) {
      for (const [remember, life] of [[true, 90 * DAY], [false, 12 * HOUR], [undefined, 12 * HOUR], ['true', 12 * HOUR]]) {
        const server = createServer();
        const { token } = request(server, remember);
        server.clock.now = later(START, life - 1);
        assert.equal(server.send({ action: 'status', token }).ok, true);
        server.clock.now = later(START, life);
        assert.deepEqual(server.send({ action: 'status', token }), AUTH_REQUIRED);
      }
    }
  });
  test('비밀번호를 초기화하면 옛 토큰은 무효이고, 새로 정해도 되살아나지 않는다', () => {
    const server = createServer();
    const { token } = server.login();
    server.sheets.get('멤버').rows[1][5] = '';
    assert.deepEqual(server.send({ action: 'status', token }), AUTH_REQUIRED);
    assert.deepEqual(server.send({ action: 'status', token: tokenOf('m1', { cell: '' }) }), AUTH_REQUIRED);
    assert.equal(server.login('A', PASSWORD, 'setPassword').ok, true);
    assert.deepEqual(server.send({ action: 'status', token }), AUTH_REQUIRED);
  });
  test('참여가 끝난 멤버는 로그인도 조회도 할 수 없다', () => {
    const server = createServer({ tables: { '멤버': [memberRow('m1', 'A', { to: '2026-12-27' }), memberRow('m2', 'B', { to: '2026-12-27', password: '' })] } });
    assert.deepEqual(server.login(), BAD_LOGIN);
    assert.deepEqual(server.login('B', PASSWORD, 'setPassword'), BAD_LOGIN);
    assert.deepEqual(server.post({ action: 'status' }), AUTH_REQUIRED);
  });
  test('아이디가 겹치면 로그인하지 못하고, 로그인한 화면에 경고한다', () => {
    const server = createServer({ tables: { '멤버': [memberRow('m1', 'A'), memberRow('m2', ' b '), memberRow('m3', 'B', { password: '' })] } });
    for (const action of ['login', 'setPassword']) {
      const result = server.login('B', PASSWORD, action);
      assert.equal(failure(result), 'DUPLICATE_NAME');
      assert.equal(result.data, undefined);
    }
    assert.equal(server.passwordCell(4), '');
    assert.deepEqual(server.login().data.warnings, ['멤버 시트에 같은 아이디가 있어 로그인할 수 없습니다: B']);
  });
  test('한글을 조합하는 방식이 달라도 같은 이름과 비밀번호로 본다', () => {
    const server = createServer({ tables: { '멤버': [memberRow('m1', '가나', { password: '' })] } });
    server.login('가나'.normalize('NFD'), '비밀번호'.normalize('NFD'), 'setPassword');
    assert.equal(server.login('가나', '비밀번호').ok, true);
  });
  test('비밀 키가 없으면 NOT_CONFIGURED', () => {
    const server = createServer({ secret: '' });
    assert.equal(failure(server.login()), 'NOT_CONFIGURED');
    assert.equal(failure(server.post({ action: 'status' })), 'NOT_CONFIGURED');
  });
  test('시트가 없으면 NOT_CONFIGURED', () => {
    assert.equal(failure(createServer({ empty: true }).login()), 'NOT_CONFIGURED');
  });
});

describe('비밀번호 재설정', () => {
  const fresh = () => createServer({ tables: { '멤버': [memberRow('m1', 'A', { password: '' }), memberRow('m2', 'B')] } });

  test('빈 칸이면 한 번 더 입력받은 뒤에만 정한다', () => {
    const server = fresh();
    const result = server.login();
    assert.equal(failure(result), 'NEED_PASSWORD');
    assert.equal(result.data, undefined);
    assert.equal(server.passwordCell(), '');
    const { token } = server.login('A', PASSWORD, 'setPassword');
    assert.equal(server.send({ action: 'status', token }).ok, true);
    assert.equal(server.login().ok, true);
    assert.deepEqual(server.login('A', 'wrong-pass'), BAD_LOGIN);
  });
  test('원문 대신 솔트와 HMAC만, 잠금 안에서 텍스트로 저장한다', () => {
    const server = fresh();
    server.login('A', PASSWORD, 'setPassword');
    const [salt, hash] = server.passwordCell().split('.');
    assert.match(salt, /^[0-9a-f]{32}$/);
    assert.equal(hash, hmac(['password', 'm1', salt, PASSWORD]));
    assert.deepEqual(server.log, ['lock 5000', 'write', 'flush', 'release']);
    assert.deepEqual(server.sheets.get('멤버').formats, [{ row: 2, column: 6, height: 1, width: 1, format: '@' }]);
    const other = fresh();
    other.login('A', PASSWORD, 'setPassword');
    assert.notEqual(other.passwordCell(), server.passwordCell());
  });
  test('이미 정해진 비밀번호를 덮어쓸 수 없다', () => {
    const server = createServer();
    const before = server.passwordCell();
    assert.deepEqual(server.login('A', 'new-pass', 'setPassword'), BAD_LOGIN);
    assert.equal(server.login('A', PASSWORD, 'setPassword').ok, true);
    assert.equal(server.passwordCell(), before);
  });
  test('총무가 칸에 직접 적은 값으로는 로그인할 수 없고 경고한다', () => {
    const server = createServer({ tables: { '멤버': [memberRow('m1', 'A'), memberRow('m2', 'B', { password: 'plain-1234' })] } });
    assert.deepEqual(server.login('B', 'plain-1234'), BAD_LOGIN);
    const { warnings } = server.login().data;
    assert.equal(warnings.length, 1);
    assert.match(warnings[0], /^멤버 시트 3행의 비밀번호 칸/);
    assert.ok(!warnings[0].includes('plain-1234'));
  });
});

describe('반복 시도 제한', () => {
  const fail = (server, name, count) => {
    for (let i = 0; i < count; i += 1) assert.deepEqual(server.login(name, 'wrong-pass'), BAD_LOGIN);
  };
  test('5번 틀리면 맞는 비밀번호도 10분간 막고, 다른 이름은 막지 않는다', () => {
    const server = createServer();
    fail(server, 'A', 5);
    assert.equal(failure(server.login()), 'TOO_MANY_ATTEMPTS');
    assert.equal(failure(server.login('A', PASSWORD, 'setPassword')), 'TOO_MANY_ATTEMPTS');
    assert.equal(server.login('B').ok, true);
    server.clock.now = later(START, 599000);
    assert.equal(failure(server.login()), 'TOO_MANY_ATTEMPTS');
    server.clock.now = later(START, 600000);
    assert.equal(server.login().ok, true);
  });
  test('4번까지는 막지 않고, 성공하면 횟수를 지운다', () => {
    const server = createServer();
    fail(server, 'A', 4);
    assert.equal(server.login().ok, true);
    fail(server, 'A', 4);
    assert.equal(server.login().ok, true);
  });
  test('없는 이름도 똑같이 막는다', () => {
    const server = createServer();
    fail(server, 'Z'.repeat(500), 5);
    assert.equal(failure(server.login('Z'.repeat(500))), 'TOO_MANY_ATTEMPTS');
  });
  test('동시에 보내 횟수를 피할 수 없도록 잠금 안에서 센다', () => {
    const server = createServer({ locked: true });
    assert.equal(failure(server.login()), 'BUSY');
  });
});

describe('가입', () => {
  const code = (result) => failure(result);

  test('멤버 한 줄을 추가하고 바로 로그인된다', () => {
    const server = createServer();
    const result = server.signup(' 가나_1 ');
    assert.equal(result.data.me, 'm3');
    assert.deepEqual(result.data.members.at(-1), { id: 'm3', name: '가나_1', startTime: '', from: '2026-12-28', to: '' });
    const row = server.memberRows().at(-1);
    assert.deepEqual(row.slice(0, 5), ['m3', '가나_1', '', '2026-12-28', '']);
    const [salt, hash] = row[5].split('.');
    assert.equal(hash, hmac(['password', 'm3', salt, PASSWORD]));
    assert.equal(server.send({ action: 'status', token: result.token }).data.me, 'm3');
    assert.equal(server.login('가나_1').data.me, 'm3');
    assert.deepEqual(server.log.slice(0, 4), ['lock 5000', 'write', 'flush', 'release']);
  });
  test('아이디로 로그인하고 응답에는 이름만 나온다', () => {
    const server = createServer();
    const { data, token } = server.signup('login-id', { displayName: ' 가나 ' });
    assert.equal(server.memberRows().at(-1)[6], '가나');
    assert.equal(data.members.at(-1).name, '가나');
    assert.equal(server.login('login-id').data.me, 'm3');
    assert.deepEqual(server.login('가나'), BAD_LOGIN);
    for (const result of [data, server.send({ action: 'status', token }), server.login()]) {
      assert.ok(!JSON.stringify(result).includes('login-id'));
    }
  });
  test('이름 칸이 빈 줄은 아이디를 이름으로 쓴다', () => {
    assert.equal(createServer().login().data.members[0].name, 'A');
  });
  test('이름은 형식이 맞아야 하고 이미 쓰는 이름은 받지 않으며, 화면과 서버의 규칙이 같다', () => {
    for (const name of ['가', 'x'.repeat(12), '0012', '-1', '', ' ', 'x'.repeat(13), '가 나', '=1+1', '<b>']) {
      const server = createServer();
      assert.equal(server.signup('new-id', { displayName: name }).ok, nameProblem(name) === '', name);
      if (nameProblem(name) === '') assert.equal(server.memberRows().at(-1)[6], name);
    }
    for (const displayName of [undefined, null, 12]) assert.equal(code(createServer().signup('new-id', { displayName })), 'BAD_NAME');
    const server = createServer();
    assert.equal(code(server.signup('new-id', { displayName: 'a' })), 'NAME_TAKEN');
    assert.equal(server.memberRows().length, 2);
  });
  test('첫 멤버도 가입할 수 있다', () => {
    assert.equal(createServer({ tables: { '멤버': [] } }).signup('첫멤버').data.me, 'm1');
  });
  test('초대 코드가 없거나 틀리거나, 설정이 비었거나 짧으면 아이디가 있든 없든 똑같이 거절한다', () => {
    const cases = [
      [INVITE, [undefined, null, '', 'wrong', INVITE.toUpperCase(), `${INVITE}x`, 1, [INVITE]]],
      ['', ['', undefined, INVITE]],
      ['1234567', ['1234567']],
    ];
    for (const [setting, codes] of cases) {
      for (const invite of codes) {
        const server = createServer({ settings: { '초대코드': setting } });
        const results = ['A', 'new-id', '!'].flatMap((name) => [
          server.send({ action: 'checkId', name, invite }), server.signup(name, { invite: invite ?? null })]);
        for (const result of results) assert.deepEqual(result, results[0]);
        assert.equal(code(results[0]), 'BAD_INVITE');
        assert.equal(server.memberRows().length, 2);
        assert.deepEqual(server.log, []);
      }
    }
    const { warnings } = createServer({ settings: { '초대코드': '1234567' } }).login().data;
    assert.match(warnings[0], /초대코드가 짧아/);
    assert.match(createServer({ settings: { '초대코드': 'ab+cd1234' } }).login().data.warnings[0], /영문, 숫자, _, -만/);
    assert.deepEqual(createServer({ settings: { '초대코드': '' } }).login().data.warnings, []);
  });
  test('서로 다른 틀린 코드가 쌓이면 1분 안에서만 막고, 로그인은 막지 않는다', () => {
    const server = createServer({ now: '2026-12-28T20:02:00+09:00' });
    for (let i = 0; i < 20; i += 1) assert.equal(code(server.checkId('A', `wrong-${i}`)), 'BAD_INVITE');
    assert.equal(code(server.checkId('new-id')), 'TOO_MANY_ATTEMPTS');
    assert.equal(code(server.signup('new-id')), 'TOO_MANY_ATTEMPTS');
    assert.equal(server.login().ok, true);
    server.clock.now = '2026-12-28T20:03:00+09:00';
    assert.equal(server.signup('new-id').ok, true);
  });
  test('같은 틀린 코드를 되풀이해도 다른 사람의 가입을 막지 않는다', () => {
    const server = createServer();
    for (let i = 0; i < 50; i += 1) assert.equal(code(server.checkId('A', 'old-code')), 'BAD_INVITE');
    assert.equal(server.signup('new-id').ok, true);
  });
  test('중복 확인은 있는지만 알려 준다', () => {
    const server = createServer({ tables: { '멤버': [
      memberRow('m1', 'Abc'), memberRow('m2', '가나', { to: '2026-12-22' }), memberRow('m3', '다라', { start: '저녁' })] } });
    for (const [name, available] of [['Abc', false], ['aBC', false], [' abc ', false], ['가나'.normalize('NFD'), false], ['다라', false], ['abcd', true], ['constructor', true]]) {
      assert.deepEqual(server.checkId(name), { ok: true, available }, name);
      assert.equal(server.signup(name).ok, available, name);
    }
  });
  test('형식이 잘못된 아이디는 받지 않고, 화면과 서버의 규칙이 같다', () => {
    const bad = ['', ' ', '가', 'x'.repeat(13), '가 나', 'a.b', '=1+1', '+82', '@ab', "'ab", 'a\nb', '😀😀', 'ａｂ', 'ㄱㄴ', '<b>', 'a\u200bb'];
    const good = ['가나', 'ab', 'x'.repeat(12), '0012', '-1', '--', '가'.repeat(12).normalize('NFD')];
    for (const name of [...bad, ...good]) {
      const server = createServer();
      assert.equal(idProblem(name) === '', good.includes(name), name);
      assert.equal(server.signup(name).ok, good.includes(name), name);
      if (bad.includes(name)) assert.equal(code(server.checkId(name)), 'BAD_ID');
    }
    for (const name of [undefined, null, 12, ['ab']]) assert.equal(code(createServer().signup(name)), 'BAD_ID');
  });
  test('숫자, 날짜, 수식처럼 보이는 아이디도 그대로 저장되고 로그인된다', () => {
    for (const name of ['0012', '-1', '1e5', '1-2', '2026-12-28', '12345678']) {
      const server = createServer();
      assert.equal(server.signup(name).ok, true);
      assert.equal(server.memberRows().at(-1)[1], name);
      assert.equal(server.login(name).data.me, 'm3');
    }
  });
  test('기존 멤버의 비밀번호를 덮어쓸 수 없다. 초기화된 멤버도 마찬가지다', () => {
    const server = createServer({ tables: { '멤버': [memberRow('m1', 'Aa'), memberRow('m2', 'Bb', { password: '' })] } });
    const before = server.memberRows();
    for (const name of ['Aa', 'aa', 'Bb', 'BB']) {
      const result = server.signup(name, { password: 'other-pass' });
      assert.equal(code(result), 'ID_TAKEN');
      assert.equal(result.data, undefined);
      assert.equal(result.token, undefined);
    }
    assert.deepEqual(server.memberRows(), before);
  });
  test('동시에 같은 아이디로 가입해도 하나만 만든다', () => {
    // 잠금을 기다리는 사이 먼저 온 요청이 줄을 추가한 상황
    const server = createServer({ onLock: (sheets) => {
      if (sheets.get('멤버').rows.length === 3) sheets.get('멤버').rows.push(memberRow('m3', 'NEW-id'));
    } });
    assert.equal(code(server.signup('new-id')), 'ID_TAKEN');
    assert.equal(server.memberRows().length, 3);
    assert.equal(server.signup('other').data.me, 'm4');
  });
  test('다른 시트에 남은 멤버ID도 다시 쓰지 않는다', () => {
    const server = createServer({ tables: { '벌금조정': [['2026-12-21', 'M7', '납부', '500', '']], '입장': [['2026-12-21', 'm5', '20:00', '20:00']] } });
    assert.equal(server.signup('new-id').data.me, 'm8');
  });
  test('비밀번호 길이, 잠금 실패, 설정 오류에서는 줄을 추가하지 않는다', () => {
    const attempts = [
      ['BAD_PASSWORD', createServer(), { password: '123' }],
      ['BUSY', createServer({ locked: true })],
      ['NOT_CONFIGURED', createServer({ settings: { '정산시작일': '' } })],
    ];
    for (const [expected, server, extra] of attempts) {
      assert.equal(code(server.signup('new-id', extra)), expected);
      assert.equal(server.memberRows().length, 2);
    }
  });
  test('로그인 시도 제한은 대소문자를 바꿔도 피할 수 없다', () => {
    const server = createServer({ tables: { '멤버': [memberRow('m1', 'Abc')] } });
    for (const name of ['abc', 'Abc', 'ABC', 'aBc', 'abC']) assert.deepEqual(server.login(name, 'wrong-pass'), BAD_LOGIN);
    assert.equal(code(server.login('Abc')), 'TOO_MANY_ATTEMPTS');
  });
  test('가입 전에 그 아이디로 틀린 기록은 새 멤버의 로그인을 막지 않는다', () => {
    const server = createServer();
    for (let i = 0; i < 5; i += 1) server.login('new-id', 'wrong-pass');
    server.signup('new-id');
    assert.equal(server.login('new-id').ok, true);
  });
});

describe('시작 시간', () => {
  const joined = (now) => {
    const server = createServer({ now });
    const { token } = server.signup('new-id');
    return { server, token, set: (startTime) => server.send({ action: 'setStartTime', token, startTime }) };
  };
  test('18:00~22:00의 10분 단위만 받는다', () => {
    assert.equal(START_TIMES.length, 25);
    for (const time of START_TIMES) {
      const { server, set } = joined();
      assert.equal(set(time).data.members.at(-1).startTime, time);
      assert.equal(server.memberRows().at(-1)[2], time);
    }
    const { server, set } = joined();
    for (const time of ['17:50', '22:10', '20:05', '20:60', '20:00:00', '8:00', '오후 8:00', '', '=1', null, undefined, 20, ['20:00']]) {
      assert.equal(failure(set(time)), 'BAD_REQUEST');
    }
    assert.equal(server.memberRows().at(-1)[2], '');
  });
  test('본인 칸만 잠금 안에서 쓰고, 나중에 다시 바꿀 수 있다', () => {
    const { server, token, set } = joined();
    server.log.length = 0;
    assert.equal(server.send({ action: 'setStartTime', token, startTime: '19:30', memberId: 'm1' }).ok, true);
    assert.deepEqual(server.log, ['lock 5000', 'write', 'flush', 'release']);
    assert.equal(set('21:00').data.members.at(-1).startTime, '21:00');
    assert.deepEqual(server.memberRows().map((row) => row[2]), ['20:00', '19:30', '21:00']);
  });
  test('바꿔도 이미 입장한 날의 지각은 그대로다', () => {
    const server = createServer(); // A는 20:00 시작
    server.clock.now = '2026-12-28T20:10:00+09:00';
    server.post({ action: 'checkin' });
    const fines = ({ data }) => summarize(data).find((p) => p.id === 'm1').items.filter((i) => i.date === '2026-12-28');
    const before = fines(server.post({ action: 'status' }));
    assert.equal(before.length, 1);
    assert.deepEqual(fines(server.post({ action: 'setStartTime', startTime: '21:00' })), before);
  });
  test('로그인하지 않으면 정할 수 없다', () => {
    assert.deepEqual(createServer().send({ action: 'setStartTime', startTime: '20:00' }), AUTH_REQUIRED);
  });
  test('정하기 전에는 입장과 일정 변경을 거절하고, 정하면 받는다', () => {
    const { server, token, set } = joined();
    const requests = [{ action: 'checkin', token }, { action: 'plan', token, date: '2026-12-30', status: '참석' }];
    for (const request of requests) assert.equal(failure(server.send(request)), 'NEED_START_TIME');
    assert.equal(server.entries().length + server.plans().length, 0);
    set('20:00');
    for (const request of requests) assert.equal(server.send(request).ok, true);
  });
  test('정하지 않은 멤버가 있어도 다른 사람의 화면은 경고 없이 나오고, 벌금 계산에서 빠진다', () => {
    const { server } = joined();
    server.clock.now = '2027-01-11T20:00:00+09:00';
    const { data } = server.post({ action: 'status' });
    assert.deepEqual(data.warnings, []);
    assert.equal(data.members.length, 3);
    assert.deepEqual(summarize(data).map((p) => p.id), ['m1', 'm2']);
    assert.deepEqual(createDayLookup(data)(data.today), []);
  });
});

describe('잘못 적은 멤버 줄', () => {
  const broken = [['시작시각', { start: '저녁' }], ['참여시작일', { from: '어제' }], ['종료일', { to: '언젠가' }], ['종료일이 시작일보다 이름', { to: '2026-01-31' }]];
  const make = (options) => createServer({ tables: { '멤버': [memberRow('m1', 'A', options), memberRow('m2', 'B')] } });

  for (const [name, options] of broken) {
    test(`${name}: 본인에게만 총무에게 알리라고 답하고 횟수를 세지 않는다`, () => {
      const server = make(options);
      for (let i = 0; i < 6; i += 1) {
        const result = server.login();
        assert.equal(failure(result), 'MEMBER_ROW_INVALID');
        assert.deepEqual(Object.keys(result), ['ok', 'error']);
      }
      for (const action of ['status', 'checkin', 'plan', 'setStartTime']) {
        const request = { action, date: '2026-12-30', status: '참석', startTime: '20:00' };
        assert.equal(failure(server.post(request)), 'MEMBER_ROW_INVALID');
      }
      assert.deepEqual(server.login('A', 'wrong-pass'), BAD_LOGIN);
      assert.deepEqual(server.send({ action: 'status', token: `${tokenOf('m1')}x` }), AUTH_REQUIRED);
      assert.equal(server.entries().length, 0);
      server.sheets.get('멤버').rows[1] = memberRow('m1', 'A');
      assert.equal(server.login().ok, true);
      assert.equal(server.post({ action: 'status' }).ok, true);
    });
  }
  test('시작 시간을 정하는 중인 멤버는 잘못된 줄로 답하지 않는다', () => {
    const server = make({ start: ' ' });
    assert.equal(server.login().data.members[0].startTime, '');
    assert.deepEqual(server.login().data.warnings, []);
    assert.equal(failure(server.post({ action: 'checkin' })), 'NEED_START_TIME');
  });
  test('비밀번호가 초기화된 잘못된 줄에는 비밀번호를 쓰지 않는다', () => {
    const server = make({ start: '저녁', password: '' });
    for (const action of ['login', 'setPassword']) assert.equal(failure(server.login('A', PASSWORD, action)), 'MEMBER_ROW_INVALID');
    assert.equal(server.passwordCell(), '');
  });
});

describe('비밀 값 노출', () => {
  test('응답과 로그에 비밀번호, 해시, 비밀 키가 없다', () => {
    const server = createServer({ tables: { '멤버': [memberRow('m1', 'A'), memberRow('m2', 'B', { password: '' })] } });
    const texts = [
      server.login(), server.login('B'), server.login('B', PASSWORD, 'setPassword'), server.login('A', 'wrong-pass'),
      server.post({ action: 'status' }), server.post({ action: 'checkin' }),
      server.post({ action: 'plan', date: '2026-12-30', status: '참석' }),
      server.checkId('new-id'), server.signup('new-id'), server.signup('A'), server.checkId('new-id', 'wrong-code'),
    ].map((result) => JSON.stringify(result));
    server.sheets.get('입장').getRange = () => { throw new Error('시트 오류'); };
    texts.push(JSON.stringify(server.login()), server.log.join('\n'));
    assert.ok(server.log.some((line) => line.startsWith('error')));
    const hashes = [server.passwordCell(2), server.passwordCell(3), server.passwordCell(4)].flatMap((cell) => cell.split('.'));
    for (const secret of [PASSWORD, 'wrong-pass', SECRET, INVITE, 'wrong-code', ...hashes]) {
      for (const text of texts) assert.ok(!text.includes(secret));
    }
  });
});

describe('잘못된 요청', () => {
  test('본문이 없거나 JSON이 아니면 BAD_REQUEST', () => {
    const server = createServer();
    for (const e of [undefined, {}, { postData: { contents: '{' } }, { postData: { contents: 'null' } }]) {
      assert.equal(failure(server.raw(e)), 'BAD_REQUEST');
    }
  });
  test('모르는 action은 BAD_REQUEST', () => {
    assert.equal(failure(createServer().post({ action: 'delete' })), 'BAD_REQUEST');
  });
  test('예상 못 한 예외도 JSON으로 돌려주고 내용은 숨긴다', () => {
    const server = createServer();
    server.sheets.get('멤버').getRange = () => { throw new Error('비밀 내용'); };
    assert.deepEqual(server.post({ action: 'status' }), { ok: false, error: { code: 'SERVER_ERROR', message: '서버 오류가 났습니다.' } });
  });
});

describe('입장', () => {
  test('요청에 적은 멤버와 시각을 무시하고 본인을 서버 시각으로 기록한다', () => {
    const server = createServer();
    const result = server.post({ action: 'checkin', memberId: 'm2', time: '01:00', date: '2000-01-01' });
    assert.deepEqual(result.checkin, { date: '2026-12-28', time: '20:02:11', already: false });
    assert.deepEqual(result.data.entries, [{ date: '2026-12-28', memberId: 'm1', time: '20:02:11', startTime: '20:00', leaveTime: '' }]);
    assert.deepEqual([...server.entries()[0]], ['2026-12-28', 'm1', '20:02:11', '20:00']);
    assert.deepEqual(server.sheets.get('입장').formats, [{ row: 2, column: 1, height: 1, width: 4, format: '@' }]);
  });
  test('확인, 추가, flush를 잠금 안에서 처리한다', () => {
    const server = createServer();
    server.post({ action: 'checkin' });
    assert.deepEqual(server.log, ['lock 5000', 'write', 'flush', 'release']);
  });
  test('두 번째 입장은 첫 시각을 유지한다', () => {
    const server = createServer();
    server.post({ action: 'checkin' });
    server.clock.now = '2026-12-28T21:00:00+09:00';
    const result = server.post({ action: 'checkin' });
    assert.deepEqual(result.checkin, { date: '2026-12-28', time: '20:02:11', already: true });
    assert.equal(server.entries().length, 1);
  });
  test('다른 멤버와 다음 날은 새로 기록한다', () => {
    const server = createServer();
    server.post({ action: 'checkin' });
    server.post({ action: 'checkin' }, 'm2');
    server.clock.now = '2026-12-29T20:00:00+09:00';
    assert.equal(server.post({ action: 'checkin' }).checkin.already, false);
    assert.equal(server.entries().length, 3);
  });
  test('입장 가능 시각 전에는 거절하고, 그 시각부터 받는다', () => {
    const server = createServer({ now: '2026-12-28T17:59:59+09:00' });
    const result = server.post({ action: 'checkin' });
    assert.equal(failure(result), 'TOO_EARLY');
    assert.equal(result.error.message, '18:00부터 기록됩니다.');
    assert.equal(server.entries().length, 0);
    assert.equal(server.log.at(-1), 'release');
    server.clock.now = '2026-12-28T18:00:00+09:00';
    assert.equal(server.post({ action: 'checkin' }).ok, true);
  });
  test('참여시작일 전에는 거절한다', () => {
    const server = createServer({ tables: { '멤버': [memberRow('m1', 'A', { from: '2026-12-29' })] } });
    assert.equal(failure(server.post({ action: 'checkin' })), 'NOT_STARTED');
    assert.equal(server.entries().length, 0);
  });
  test('휴무로 표시한 날에도 입장할 수 있다', () => {
    const server = createServer({ tables: { '일정': [['2026-12-28', 'm1', '휴무', '']] } });
    assert.equal(server.post({ action: 'checkin' }).ok, true);
  });
  test('잠금을 얻지 못하면 BUSY이고 기록하지 않는다', () => {
    const server = createServer({ locked: true });
    assert.equal(failure(server.post({ action: 'checkin' })), 'BUSY');
    assert.deepEqual(server.log, ['lock 5000']);
  });
  test('시트의 줄이 모자라면 늘린다', () => {
    const server = createServer();
    server.sheets.get('입장').maxRows = 1;
    assert.equal(server.post({ action: 'checkin' }).ok, true);
  });
});

describe('일정 변경', () => {
  const EARLY = '2026-12-28T18:30:00+09:00';
  const change = (server, date, status = '참석', id = 'm1') => server.post({ action: 'plan', date, status }, id);

  test('본인 일정만 텍스트로 저장한다', () => {
    const server = createServer();
    const result = server.post({ action: 'plan', date: '2026-12-30', status: '참석', memberId: 'm2' });
    assert.deepEqual(result.plan, { date: '2026-12-30', status: '참석' });
    assert.deepEqual(result.data.plans, [{ date: '2026-12-30', memberId: 'm1', status: '참석' }]);
    assert.deepEqual(server.plans(), [['2026-12-30', 'm1', '참석', '2026-12-28 20:02:11']]);
    assert.deepEqual(server.log, ['lock 5000', 'write', 'flush', 'release']);
    assert.equal(server.sheets.get('일정').formats[0].format, '@');
  });
  test('다시 바꾸면 같은 줄을 고치고, 미정으로 되돌리면 줄을 지운다', () => {
    const server = createServer();
    change(server, '2026-12-30', '참석', 'm2');
    change(server, '2026-12-30');
    change(server, '2026-12-30', '휴무');
    assert.deepEqual(server.plans().map((row) => row.slice(0, 3)), [['2026-12-30', 'm2', '참석'], ['2026-12-30', 'm1', '휴무']]);
    const result = change(server, '2026-12-30', '');
    assert.deepEqual(result.plan, { date: '2026-12-30', status: '' });
    assert.deepEqual(result.data.plans, [{ date: '2026-12-30', memberId: 'm2', status: '참석' }]);
    assert.equal(server.plans().length, 1);
    assert.equal(change(server, '2026-12-30', '').ok, true);
  });
  test('줄이 여러 개면 마지막 줄을 쓰고, 바꿀 때 한 줄로 줄인다', () => {
    const rows = [['2026/12/30', 'm1', '참석', ''], ['2026-12-30', 'm2', '참석', ''], ['2026-12-30', 'm1', '휴무', ''], ['2026-12-31', 'm1', '참석', '']];
    const server = createServer({ tables: { '일정': rows } });
    const { plans } = server.post({ action: 'status' }).data;
    assert.equal(plans.find((p) => p.date === '2026-12-30' && p.memberId === 'm1').status, '휴무');
    assert.equal(plans.length, 3);
    change(server, '2026-12-30');
    assert.deepEqual(server.plans().map((row) => row.slice(0, 3)), [
      ['2026-12-30', 'm2', '참석'], ['2026-12-30', 'm1', '참석'], ['2026-12-31', 'm1', '참석'],
    ]);
  });
  test('같은 날의 줄이 여러 개여도 모두 지우고 다른 줄은 남긴다', () => {
    const mine = ['2026-12-30', 'm1', '참석', ''];
    const others = [['2026-12-30', 'm2', '참석', ''], ['2026-12-31', 'm1', '휴무', '']];
    const server = createServer({ tables: { '일정': [mine, others[0], [...mine], [...mine], others[1]] } });
    assert.equal(change(server, '2026-12-30', '').ok, true);
    assert.deepEqual(server.plans(), others);
  });
  test('시트에 마지막 한 줄만 남아도 지울 수 있다', () => {
    const server = createServer({ tables: { '일정': [['2026-12-30', 'm1', '참석', '']] } });
    server.sheets.get('일정').maxRows = 2;
    assert.equal(change(server, '2026-12-30', '').ok, true);
    assert.equal(server.plans().length, 0);
  });
  test('오늘은 본인 시작 시각 전까지 바꿀 수 있다', () => {
    const server = createServer({ now: '2026-12-28T19:59:59+09:00' });
    assert.equal(change(server, '2026-12-28').ok, true);
    assert.equal(failure(change(server, '2026-12-28', '참석', 'm2')), 'PLAN_CLOSED');
    server.clock.now = '2026-12-28T20:00:00+09:00';
    assert.equal(failure(change(server, '2026-12-28', '휴무')), 'PLAN_CLOSED');
    assert.equal(server.plans()[0][2], '참석');
  });
  test('오늘 이미 입장했으면 시작 시각 전이라도 거절한다', () => {
    const server = createServer({ now: EARLY });
    server.post({ action: 'checkin' });
    assert.equal(failure(change(server, '2026-12-28')), 'PLAN_CLOSED');
    assert.equal(change(server, '2026-12-29').ok, true);
  });
  test('어제와 61일 뒤는 거절하고 60일 뒤까지 받는다', () => {
    const server = createServer({ now: EARLY });
    assert.equal(failure(change(server, '2026-12-27')), 'PLAN_CLOSED');
    assert.equal(change(server, '2027-02-26').ok, true);
    assert.equal(failure(change(server, '2027-02-27')), 'PLAN_CLOSED');
  });
  test('참여 기간 밖은 거절한다', () => {
    const server = createServer({ now: EARLY, tables: { '멤버': [memberRow('m1', 'A', { from: '2026-12-29', to: '2026-12-31' })] } });
    assert.equal(failure(change(server, '2026-12-28')), 'PLAN_CLOSED');
    assert.equal(change(server, '2026-12-29').ok, true);
    assert.equal(change(server, '2026-12-31').ok, true);
    assert.equal(failure(change(server, '2027-01-01')), 'PLAN_CLOSED');
  });
  test('날짜나 상태가 잘못된 요청은 쓰지 않는다', () => {
    const server = createServer();
    for (const date of ['2026-12-32', '2026-1-5', '=1+1', '', null, undefined, 20261230]) {
      assert.equal(failure(change(server, date)), 'BAD_REQUEST');
    }
    for (const status of ['불참', '=1+1', null, undefined, ['참석']]) {
      assert.equal(failure(server.post({ action: 'plan', date: '2026-12-30', status: status ?? null })), 'BAD_REQUEST');
    }
    assert.equal(server.plans().length, 0);
  });
  test('잠금을 얻지 못하면 BUSY', () => {
    const server = createServer({ locked: true });
    assert.equal(failure(change(server, '2026-12-30')), 'BUSY');
    assert.equal(server.plans().length, 0);
  });
  test('개인 휴무는 필수 횟수와 벌금을 바꾸지 않는다', () => {
    const server = createServer();
    const fines = (data) => summarize(data).map(({ week, items, balance }) => [week.required, items, balance]);
    const before = fines(server.post({ action: 'status' }).data);
    const { data } = change(server, '2026-12-30', '휴무');
    assert.deepEqual(data.holidays, []);
    assert.deepEqual(fines(data), before);
  });
});

describe('퇴장', () => {
  const enter = (server, at = START) => { server.clock.now = at; server.post({ action: 'checkin' }); };
  test('오늘 입장한 줄에 서버 시각을 텍스트로 적고, 나머지 칸은 그대로 둔다', () => {
    const server = createServer();
    enter(server);
    server.clock.now = '2026-12-28T22:31:05+09:00';
    server.log.length = 0;
    const result = server.post({ action: 'leave', memberId: 'm2', time: '01:00' });
    assert.deepEqual(result.leave, { date: '2026-12-28', time: '22:31:05' });
    assert.equal(result.data.entries[0].leaveTime, '22:31:05');
    assert.deepEqual(server.log, ['lock 5000', 'write', 'flush', 'release']);
    const row = server.entries()[0];
    assert.deepEqual([...row.slice(0, 4), row[5]], ['2026-12-28', 'm1', '20:02:11', '20:00', '22:31:05']);
    assert.ok(server.sheets.get('입장').isText(2, 6));
  });
  test('다시 누르면 마지막 시각으로 바꾸고 줄은 늘지 않는다', () => {
    const server = createServer();
    enter(server);
    server.clock.now = '2026-12-28T21:00:00+09:00';
    server.post({ action: 'leave' });
    server.clock.now = '2026-12-28T22:40:00+09:00';
    assert.equal(server.post({ action: 'leave' }).data.entries[0].leaveTime, '22:40:00');
    assert.equal(server.entries().length, 1);
  });
  test('입장하지 않았으면 거절한다', () => {
    const server = createServer();
    server.post({ action: 'checkin' }, 'm2');
    assert.equal(failure(server.post({ action: 'leave' })), 'NOT_ENTERED');
    assert.equal(server.entries()[0][5], undefined);
  });
  test('자정을 넘기면 6시 전까지 어제 입장에 적는다', () => {
    const server = createServer();
    enter(server);
    server.clock.now = '2026-12-29T00:10:00+09:00';
    assert.deepEqual(server.post({ action: 'leave' }).leave, { date: '2026-12-28', time: '00:10:00' });
    server.clock.now = '2026-12-29T06:00:00+09:00';
    assert.equal(failure(server.post({ action: 'leave' })), 'NOT_ENTERED');
  });
  test('같은 날 줄이 둘이면 화면이 쓰는 가장 이른 줄에 적는다', () => {
    const server = createServer({
      now: '2026-12-28T22:30:00+09:00',
      tables: { '입장': [['2026-12-28', 'm1', '20:30', '20:00'], ['2026-12-28', 'm1', '20:01', '20:00']] },
    });
    server.post({ action: 'leave' });
    assert.equal(server.entries()[0][5], undefined);
    assert.equal(server.entries()[1][5], '22:30:00');
  });
  test('퇴장 칸이 잘못돼도 입장은 쓰고 알린다', () => {
    const { data } = createServer({
      tables: { '입장': [['2026-12-28', 'm1', '20:01', '20:00', '', '늦게']] },
    }).post({ action: 'status' });
    assert.equal(data.entries[0].leaveTime, '');
    assert.deepEqual(data.warnings, ['입장 시트 2행을 확인해 주세요']);
  });
});

describe('시트 읽기', () => {
  const dateCell = (iso, display) => ({ value: new Date(iso), display });

  test('사람이 고친 날짜와 시각을 정리한다', () => {
    const server = createServer({
      tables: {
        '입장': [
          ['2026. 12. 21.', 'm1', '9:05', '20:00:00'],
          [dateCell('2026-12-22T00:00:00+09:00', '12월 22일'), 'm1', dateCell('1899-12-30T11:35:08Z', '오후 8:03:00'), '20:00'],
          ['2026/12/23', ' m1 ', '8:04 PM', '오후 8:00'],
          ['2026-12-24', 'm1', '오전 12:10', '20:00'],
        ],
      },
    });
    const { entries, warnings } = server.post({ action: 'status' }).data;
    assert.deepEqual(entries.map((e) => [e.date, e.memberId, e.time, e.startTime]), [
      ['2026-12-21', 'm1', '09:05', '20:00'],
      ['2026-12-22', 'm1', '20:03:00', '20:00'],
      ['2026-12-23', 'm1', '20:04', '20:00'],
      ['2026-12-24', 'm1', '00:10', '20:00'],
    ]);
    // 오전 시각은 계산에 넣되 알린다
    assert.deepEqual(warnings, ['입장 시트 2, 5행의 시각이 18:00보다 이릅니다. 오후 시각은 20:30처럼 적어 주세요']);
  });
  test('시트 시간대가 서울이 아니어도 날짜와 시각이 밀리지 않는다', () => {
    const server = createServer({
      timeZone: 'America/New_York',
      tables: { '입장': [[dateCell('2026-12-22T00:00:00-05:00', '12/22'), 'm1', dateCell('2026-12-22T20:03:00-05:00', '저녁'), '20:00']] },
    });
    const { data } = server.post({ action: 'status' });
    assert.deepEqual(data.entries, [{ date: '2026-12-22', memberId: 'm1', time: '20:03:00', startTime: '20:00', leaveTime: '' }]);
  });
  test('정산시작일 이전과 미래 날짜의 벌금조정을 알린다', () => {
    const { data } = createServer({
      tables: { '벌금조정': [['2026-12-20', 'm1', '이월', '3000'], ['2026-12-19', 'm2', '이월', '500'], ['2027-12-28', 'm1', '납부', '3000'], ['2026-12-21', 'm1', '이월', '1000']] },
    }).post({ action: 'status' });
    assert.deepEqual(data.warnings, [
      '벌금조정 시트 4행을 확인해 주세요',
      '정산시작일(2026-12-21) 이전 날짜의 벌금조정 2줄은 계산에서 뺐습니다. 이월은 정산시작일 이후 날짜로 적어 주세요',
    ]);
    assert.ok(data.adjustments.every((a) => a.date <= data.today));
  });
  test('참여 기간 밖의 입장을 알린다', () => {
    const { data } = createServer({
      tables: {
        '멤버': [memberRow('m1', 'A', { from: '2026-12-23', to: '2026-12-25' }), memberRow('m2', 'B')],
        '입장': ['20', '22', '23', '26'].map((d) => [`2026-12-${d}`, 'm1', '20:00', '20:00']),
      },
    }).post({ action: 'status' }, 'm2');
    assert.deepEqual(data.warnings, ['입장 시트 3, 5행은 멤버의 참여 기간 밖이라 계산에서 뺐습니다']);
  });
  test('종료일이 시작일보다 이른 멤버와 미래의 정산시작일을 알린다', () => {
    const { data } = createServer({
      settings: { '정산시작일': '2027-01-04' },
      tables: { '멤버': [memberRow('m1', 'A', { to: '2026-01-31' }), memberRow('m2', 'B')] },
    }).post({ action: 'status' }, 'm2');
    assert.deepEqual(data.warnings, [
      '정산시작일(2027-01-04) 전이라 아직 벌금을 계산하지 않습니다', '멤버 시트 2행을 확인해 주세요',
    ]);
  });
  test('사람이 다시 쓴 오늘 기록도 중복으로 알아본다', () => {
    const server = createServer({ tables: { '입장': [['2026/12/28', 'm1', '19:55', '20:00'], ['2026-12-28', 'm1', '9:50', '20:00']] } });
    assert.deepEqual(server.post({ action: 'checkin' }).checkin, { date: '2026-12-28', time: '09:50', already: true });
  });
  test('해석할 수 없는 줄은 빼고 행 번호를 알린다', () => {
    const server = createServer({
      tables: {
        '멤버': [memberRow('m1', 'A'), memberRow('m2', 'B', { start: '저녁' }), memberRow('m1', 'C')],
        '입장': [
          ['2026-12-21', 'm1', '20:00', '20:00'],
          ['', '', '', ''],
          ['2026-02-30', 'm1', '20:00', '20:00'],
          ['2026-12-21', 'm1', '25:00', '20:00'],
          ['2026-12-21', 'm9', '20:00', '20:00'],
          ['2026-12-21', 'm1', '20:00', ''],
          ['2027-12-21', 'm1', '20:00', '20:00'],
          ['2026-12-21', 'm2', '20:00', '20:00'],
        ],
        '벌금조정': [['2026-12-21', 'm1', '납부', '1,000원'], ['2026-12-21', 'm1', '환불', '500'], ['2026-12-21', 'm1', '납부', '-500']],
        '일정': [['2026-12-30', 'm1', '참석', ''], ['2026-12-30', 'm9', '참석', ''], ['2026-12-31', 'm1', '늦음', ''], ['내일', 'm1', '참석', '']],
        '공휴일': [['2026-12-25', ''], ['크리스마스', '']],
      },
    });
    const { data } = server.post({ action: 'status' });
    assert.deepEqual(data.warnings, [
      '멤버 시트 3행을 확인해 주세요', '멤버 시트 4행을 확인해 주세요',
      ...[4, 5, 6, 7, 8].map((row) => `입장 시트 ${row}행을 확인해 주세요`),
      ...[3, 4, 5].map((row) => `일정 시트 ${row}행을 확인해 주세요`),
      '벌금조정 시트 3행을 확인해 주세요', '벌금조정 시트 4행을 확인해 주세요',
      '공휴일 시트 3행을 확인해 주세요',
    ]);
    assert.deepEqual(data.members.map((m) => m.name), ['A']);
    assert.deepEqual(data.adjustments, [{ date: '2026-12-21', memberId: 'm1', type: '납부', amount: 1000 }]);
    assert.deepEqual(data.holidays, [{ date: '2026-12-25', memberId: '' }]);
  });
  test('설정 숫자가 잘못되면 기본값을 쓰고 알린다', () => {
    const { data } = createServer({ settings: { '지각벌금': '오백', '입장가능시각': '6시' } }).post({ action: 'status' });
    assert.equal(data.settings.lateFee, 500);
    assert.equal(data.settings.openTime, '18:00');
    assert.equal(data.warnings.length, 2);
  });
  test('정산시작일이 없으면 NOT_CONFIGURED, 월요일이 아니면 경고', () => {
    assert.equal(failure(createServer({ settings: { '정산시작일': '' } }).post({ action: 'status' })), 'NOT_CONFIGURED');
    assert.equal(createServer({ settings: { '정산시작일': '2026-12-22' } }).post({ action: 'status' }).data.warnings.length, 1);
  });
  test('미트 주소가 아니면 돌려주지 않는다', () => {
    for (const url of ['javascript:alert(1)', 'https://meet.google.com.example.test/', '']) {
      const { data } = createServer({ settings: { '미트링크': url } }).post({ action: 'status' });
      assert.equal(data.meetUrl, '');
      assert.equal(data.warnings.length, 1);
    }
  });
});

describe('기타', () => {
  test('setup은 없는 시트와 비밀 키만 만들고, 텍스트 서식을 값보다 먼저 지정한다', () => {
    const server = createServer({ empty: true });
    server.context.setup();
    assert.deepEqual([...server.sheets.keys()], ['멤버', '입장', '일정', '벌금조정', '공휴일', '설정']);
    assert.equal(server.sheets.get('입장').formats[0].format, '@');
    const invite = server.sheets.get('설정').rows.find((row) => row[0] === '초대코드');
    assert.match(invite[1], /^[0-9a-f]{16}$/);
    invite[1] = ''; // 총무가 가입을 닫음
    const secret = server.properties.get('SECRET_KEY');
    assert.match(secret, /^[0-9a-f]{64}$/);
    server.sheets.get('멤버').rows[1] = memberRow('m1', 'A');
    server.context.setup();
    assert.equal(server.properties.get('SECRET_KEY'), secret);
    assert.equal(server.sheets.get('멤버').rows.length, 2);
    assert.equal(invite[1], '');
  });
  test('doGet은 안내 문구만 돌려준다', () => {
    const { text } = createServer().context.doGet();
    assert.ok(!text.includes('meet.google.com'));
  });
  test('서버 시각은 Asia/Seoul로 바꾼다', () => {
    const { realTime } = createServer();
    const expected = formatDate(new Date(), 'Asia/Seoul', 'yyyy-MM-dd');
    const { date, time, ms } = realTime();
    assert.equal(date, expected);
    assert.match(time, /^\d{2}:\d{2}:\d{2}$/);
    assert.ok(Math.abs(Date.now() - ms) < 5000);
  });
});
