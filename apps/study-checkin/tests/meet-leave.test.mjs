// MeetLeave.gs를 가짜 미트 기록과 시트로 확인하는 테스트
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';

const SOURCE = readFileSync(new URL('../apps-script/MeetLeave.gs', import.meta.url), 'utf8');
const NIGHT = '2026-12-29T23:00:00+09:00';
const plain = (value) => JSON.parse(JSON.stringify(value));

function formatDate(date, timeZone, pattern) {
  const text = new Intl.DateTimeFormat('sv-SE', { timeZone, dateStyle: 'short', timeStyle: 'medium' }).format(date);
  return pattern === 'yyyy-MM-dd' ? text.slice(0, 10) : text.slice(11);
}

class Sheet {
  constructor(rows = []) { this.rows = rows; this.writes = 0; this.maxRows = 10; }
  getLastRow() { return this.rows.length; }
  getMaxRows() { return this.maxRows; }
  insertRowsAfter(_row, count) { this.maxRows += count; }
  setFrozenRows() {}
  getRange(row, column, height, width) {
    assert.ok(row >= 1 && row + height - 1 <= this.maxRows, '시트 범위를 벗어남');
    let text = false;
    const range = {
      getDisplayValues: () => Array.from({ length: height }, (_, r) => (
        Array.from({ length: width }, (_, c) => String(this.rows[row - 1 + r]?.[column - 1 + c] ?? '')))),
      setNumberFormat: (format) => { text = format === '@'; return range; },
      setValues: (values) => {
        assert.ok(text, '일반 텍스트 서식을 먼저 지정해야 한다');
        this.writes += 1;
        values.forEach((line, r) => line.forEach((value, c) => {
          (this.rows[row - 1 + r] ??= [])[column - 1 + c] = value;
        }));
        return range;
      },
    };
    return range;
  }
}

const person = (id, start, end, name = id) => ({
  signedinUser: { user: `users/${id}`, displayName: name }, earliestStartTime: start, ...(end && { latestEndTime: end }),
});

function setUp({ meetings = [], entries = [], accounts = null, now = NIGHT, status = 200, pageSize = 100, link = 'https://meet.google.com/abc-defg-hij' } = {}) {
  const sheets = new Map([
    ['설정', new Sheet([['항목', '값'], ['정산시작일', '2026-12-28'], ['미트링크', link], ['초대코드', 'secret-code']])],
    ['입장', new Sheet([['날짜', '멤버ID', '입장시각', '시작시각', '메모', '퇴장시각'], ...entries])],
  ]);
  if (accounts) sheets.set('구글계정', new Sheet([['구글ID', '구글이름', '멤버ID'], ...accounts]));
  const urls = [];
  const triggers = [{ name: 'run' }, { name: 'other' }];
  const context = vm.createContext({
    Utilities: { formatDate },
    PropertiesService: { getScriptProperties: () => ({ getProperty: (key) => (key === 'SHEET_ID' ? 'sheet' : null) }) },
    LockService: { getScriptLock: () => ({ tryLock: () => true, releaseLock() {} }) },
    SpreadsheetApp: {
      openById: (id) => {
        assert.equal(id, 'sheet');
        return {
          getSheetByName: (name) => sheets.get(name) ?? null,
          insertSheet: (name) => { sheets.set(name, new Sheet()); return sheets.get(name); },
        };
      },
    },
    ScriptApp: {
      getOAuthToken: () => 'token',
      getProjectTriggers: () => triggers.map((t) => ({ ...t, getHandlerFunction: () => t.name, source: t })),
      deleteTrigger: (t) => triggers.splice(triggers.indexOf(t.source), 1),
      newTrigger: (name) => {
        const trigger = { name };
        const builder = {
          timeBased: () => builder,
          everyMinutes: (n) => { trigger.minutes = n; return builder; },
          create: () => triggers.push(trigger),
        };
        return builder;
      },
    },
    UrlFetchApp: {
      fetch: (address, { headers }) => {
        assert.equal(headers.Authorization, 'Bearer token');
        if (status !== 200) throw new Error(`HTTP ${status}`); // muteHttpExceptions를 쓰지 않으면 실제로도 던진다
        const url = new URL(address);
        urls.push(url);
        const match = /^\/v2\/conferenceRecords\/(\d+)\/participants$/.exec(url.pathname);
        const all = match ? meetings[Number(match[1])] : meetings.map((_, i) => ({ name: `conferenceRecords/${i}` }));
        const from = Number(url.searchParams.get('pageToken') || 0);
        const next = from + pageSize < all.length ? { nextPageToken: String(from + pageSize) } : {};
        const body = all.length ? { [match ? 'participants' : 'conferenceRecords']: all.slice(from, from + pageSize), ...next } : {};
        return { getContentText: () => JSON.stringify(body) };
      },
    },
  });
  vm.runInContext(SOURCE, context);
  context.currentMs_ = () => Date.parse(now);
  return {
    context, sheets, urls, triggers,
    leaves: () => sheets.get('입장').rows.slice(1).map((row) => row[5] ?? ''),
    accounts: () => plain(sheets.get('구글계정').rows.slice(1)),
  };
}

const A = [['users/1', '가', 'm1']];
const row = (memberId, time, { date = '2026-12-29', leave = '' } = {}) => [date, memberId, time, '19:30', '', leave];

test('나간 시각을 한국 시각으로 그날 입장 줄에 적고, 다시 실행하면 쓰지 않는다', () => {
  const s = setUp({
    meetings: [[person('1', '2026-12-29T10:33:06.8Z', '2026-12-29T13:30:17.0Z'), person('2', '2026-12-29T10:57:22Z', '2026-12-29T13:33:13Z')]],
    entries: [row('m1', '19:32:56'), row('m2', '19:56:57')],
    accounts: [...A, ['users/2', '나', 'm2']],
  });
  assert.equal(s.context.recordLeaves(), 2);
  assert.deepEqual(s.leaves(), ['22:30:17', '22:33:13']);
  assert.equal(s.context.recordLeaves(), 0);
  assert.equal(s.sheets.get('입장').writes, 2);
});

test('그 방의 최근 기록만 묻는다', () => {
  const s = setUp({ meetings: [[]], accounts: A });
  s.context.recordLeaves();
  assert.equal(s.urls[0].searchParams.get('filter'),
    'space.meeting_code = "abc-defg-hij" AND start_time >= "2026-12-26T14:00:00.000Z"');
});

test('버튼으로 적은 시각보다 미트 기록을 쓰고, 미트 기록이 없으면 버튼 기록을 둔다', () => {
  const s = setUp({
    meetings: [[person('1', '2026-12-29T10:33:06Z', '2026-12-29T13:30:17Z')]],
    entries: [row('m1', '19:32:56', { leave: '22:40:00' }), row('m2', '19:56:57', { leave: '22:41:00' })],
    accounts: A,
  });
  s.context.recordLeaves();
  assert.deepEqual(s.leaves(), ['22:30:17', '22:41:00']);
});

test('아직 회의에 있으면 적지 않는다. 방이 나뉘었으면 마지막에 나간 시각을 쓴다', () => {
  const first = [person('1', '2026-12-29T10:33:00Z', '2026-12-29T11:00:00Z')];
  const inside = setUp({ meetings: [[person('1', '2026-12-29T11:05:00Z')], first], entries: [row('m1', '19:32')], accounts: A });
  inside.context.recordLeaves();
  assert.deepEqual(inside.leaves(), ['']);
  const left = setUp({ meetings: [[person('1', '2026-12-29T11:05:00Z', '2026-12-29T13:00:00Z')], first], entries: [row('m1', '19:32')], accounts: A });
  left.context.recordLeaves();
  assert.deepEqual(left.leaves(), ['22:00:00']);
});

test('자정을 넘겨 나가거나 새벽에 다시 들어와도 전날 줄에 적는다', () => {
  const s = setUp({
    meetings: [[person('1', '2026-12-29T15:20:00Z', '2026-12-29T16:05:00Z')], [person('1', '2026-12-29T10:33:00Z', '2026-12-29T15:10:00Z')]],
    entries: [row('m1', '19:32')], accounts: A, now: '2026-12-30T01:10:00+09:00',
  });
  s.context.recordLeaves();
  assert.deepEqual(s.leaves(), ['01:05:00']);
});

test('입장 전에 끝난 기록, 입장하지 않은 날, 로그인하지 않은 사람은 건너뛴다', () => {
  const s = setUp({
    meetings: [
      [person('1', '2026-12-29T05:00:00Z', '2026-12-29T06:00:00Z'), { anonymousUser: { displayName: '손님' }, earliestStartTime: '2026-12-29T10:00:00Z', latestEndTime: '2026-12-29T13:00:00Z' }],
      [person('1', '2026-12-28T10:00:00Z', '2026-12-28T13:00:00Z')],
    ],
    entries: [row('m1', '19:32')], accounts: A,
  });
  assert.equal(s.context.recordLeaves(), 0);
  assert.deepEqual(s.leaves(), ['']);
  assert.equal(s.accounts().length, 1);
});

test('같은 날 줄이 여러 개면 가장 이른 줄에 적는다', () => {
  const s = setUp({ meetings: [[person('1', '2026-12-29T10:33:00Z', '2026-12-29T13:00:00Z')]], entries: [row('m1', '20:10'), row('m1', '19:32')], accounts: A });
  s.context.recordLeaves();
  assert.deepEqual(s.leaves(), ['', '22:00:00']);
});

test('처음 보는 구글 계정은 멤버ID를 비워 한 번만 적고, 채우면 그때부터 기록한다', () => {
  const s = setUp({ meetings: [[person('1', '2026-12-29T10:33:00Z', '2026-12-29T13:00:00Z', '=가')]], entries: [row('m1', '19:32')] });
  s.context.recordLeaves();
  s.context.recordLeaves();
  assert.deepEqual(s.accounts(), [['users/1', '=가', '']]);
  assert.deepEqual(s.leaves(), ['']);
  s.sheets.get('구글계정').rows[1][2] = 'm1';
  s.context.recordLeaves();
  assert.deepEqual(s.leaves(), ['22:00:00']);
});

test('기록이 여러 쪽이면 모두 읽는다', () => {
  const people = Array.from({ length: 5 }, (_, i) => person(String(i), '2026-12-29T10:33:00Z', '2026-12-29T13:00:00Z'));
  const s = setUp({ meetings: [people, [], []], pageSize: 2 });
  s.context.recordLeaves();
  assert.equal(s.accounts().length, 5);
});

test('미트 기록을 읽지 못하면 오류를 내고 시트는 그대로 둔다', () => {
  const s = setUp({ status: 403, entries: [row('m1', '19:32', { leave: '22:40:00' })], accounts: A });
  assert.throws(() => s.context.recordLeaves(), /403/);
  assert.deepEqual(s.leaves(), ['22:40:00']);
  assert.throws(() => setUp({ link: 'https://example.com' }).context.recordLeaves(), /미트링크/);
});

test('낮에는 쉬고, install은 자동 실행을 하나만 켠다', () => {
  const day = setUp({ now: '2026-12-29T12:00:00+09:00', accounts: A });
  day.context.run();
  assert.equal(day.urls.length, 0);
  for (const now of ['2026-12-29T18:00:00+09:00', '2026-12-30T05:59:00+09:00']) {
    const night = setUp({ now, accounts: A });
    night.context.run();
    assert.ok(night.urls.length > 0);
  }
  day.context.install();
  day.context.install();
  assert.deepEqual(day.triggers, [{ name: 'other' }, { name: 'run', minutes: 5 }]);
});
