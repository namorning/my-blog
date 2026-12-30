// 달력 상태와 기간 계산 테스트(node:test)
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { createDayLookup, leaveTarget, monthWeeks, planBlock, relativeDay, rosterOf, shiftMonth, shortNames, weekDates } from '../calendar.js';
import { addDays } from '../logic.js';

const A = { id: 'm1', name: 'A', startTime: '20:00', from: '2026-12-21', to: '' };
const TODAY = '2026-12-28';
const entry = (date, time = '20:00:00', startTime = '20:00') => ({ date, memberId: 'm1', time, startTime });
const plan = (date, status, memberId = 'm1') => ({ date, memberId, status });

function makeData(overrides = {}) {
  return {
    today: TODAY,
    time: '19:00:00',
    me: 'm1',
    settings: { startDate: '2026-12-21', weeklyRequired: 4, lateFee: 500, absentFee: 700, graceMinutes: 5, openTime: '18:00', planDays: 60 },
    members: [A],
    entries: [],
    plans: [],
    adjustments: [],
    holidays: [],
    warnings: [],
    ...overrides,
  };
}

describe('weekDates', () => {
  for (const [name, date, first, last] of [
    ['월요일', '2026-12-28', '2026-12-28', '2027-01-03'],
    ['일요일은 앞 주에 든다', '2027-01-03', '2026-12-28', '2027-01-03'],
    ['윤년 2월 말', '2028-02-29', '2028-02-28', '2028-03-05'],
  ]) {
    test(name, () => {
      const dates = weekDates(date);
      assert.deepEqual([dates.length, dates[0], dates[6]], [7, first, last]);
    });
  }
});

describe('relativeDay', () => {
  const names = (today) => [0, 1, 2, 3].map((n) => relativeDay(addDays(today, n), today));
  for (const today of ['2026-12-28', '2026-12-30', '2027-01-29']) {
    test(`${today}부터 오늘, 내일, 모레, 글피`, () => assert.deepEqual(names(today), ['오늘', '내일', '모레', '글피']));
  }
  test('어제와 4일 뒤에는 이름이 없다', () => {
    assert.equal(relativeDay('2026-12-31', '2027-01-01'), '');
    assert.equal(relativeDay('2027-01-05', '2027-01-01'), '');
  });
});

describe('shiftMonth', () => {
  for (const [month, count, expected] of [
    ['2026-12', 1, '2027-01'], ['2027-01', -1, '2026-12'], ['2026-12', 0, '2026-12'], ['2026-12', 14, '2028-02'],
  ]) {
    test(`${month} ${count} → ${expected}`, () => assert.equal(shiftMonth(month, count), expected));
  }
});

describe('monthWeeks', () => {
  const check = (month, weeks, firstColumn, days) => test(month, () => {
    const result = monthWeeks(month);
    assert.equal(result.length, weeks);
    assert.ok(result.every((week) => week.length === 7));
    assert.equal(result[0].findIndex(Boolean), firstColumn);
    const dates = result.flat().filter(Boolean);
    assert.equal(dates.length, days);
    assert.equal(dates[0], `${month}-01`);
    assert.equal(dates.at(-1), `${month}-${days}`);
  });
  check('2026-12', 5, 1, 31); // 화요일 시작
  check('2027-02', 4, 0, 28); // 월요일 시작, 일요일 끝
  check('2027-08', 6, 6, 31); // 일요일 시작
  check('2028-02', 5, 1, 29); // 윤년
});

describe('달력 상태', () => {
  const PAST = '2026-12-23';
  const FUTURE = '2026-12-30';
  const cases = [
    ['입장', PAST, { entries: [entry(PAST)] }, 'ok'],
    ['지각', PAST, { entries: [entry(PAST, '20:06:00')] }, 'late'],
    ['오늘 입장', TODAY, { entries: [entry(TODAY)] }, 'ok'],
    ['입장이 휴무 표시보다 우선', PAST, { entries: [entry(PAST)], plans: [plan(PAST, '휴무')] }, 'ok'],
    ['지각이 참석 표시보다 우선', PAST, { entries: [entry(PAST, '20:06')], plans: [plan(PAST, '참석')] }, 'late'],
    ['오늘 예정', TODAY, { plans: [plan(TODAY, '참석')] }, 'planned'],
    ['시작 시각이 지난 오늘도 예정', TODAY, { time: '23:59:59', plans: [plan(TODAY, '참석')] }, 'planned'],
    ['앞날 예정', FUTURE, { plans: [plan(FUTURE, '참석')] }, 'planned'],
    ['지난 휴무', PAST, { plans: [plan(PAST, '휴무')] }, 'off'],
    ['오늘 휴무', TODAY, { plans: [plan(TODAY, '휴무')] }, 'off'],
    ['앞날 휴무', FUTURE, { plans: [plan(FUTURE, '휴무')] }, 'off'],
    ['어제부터 결석', '2026-12-27', { plans: [plan('2026-12-27', '참석')] }, 'absent'],
    ['오늘 기록 없음', TODAY, {}, undefined],
    ['앞날 기록 없음', FUTURE, {}, undefined],
    ['지난 날 기록 없음', PAST, {}, undefined],
    ['다른 멤버의 일정은 보지 않음', FUTURE, { plans: [plan(FUTURE, '휴무', 'm2')] }, undefined],
  ];
  for (const [name, date, overrides, expected] of cases) {
    test(name, () => assert.equal(createDayLookup(makeData(overrides))(date)[0]?.status, expected));
  }

  test('참여 기간 밖의 멤버는 기록이나 일정이 있어도 뺀다', () => {
    const members = [{ ...A, from: '2026-12-23', to: '2026-12-30' }];
    const lookup = createDayLookup(makeData({
      members, entries: ['22', '23'].map((d) => entry(`2026-12-${d}`)), plans: [plan('2026-12-30', '참석'), plan('2026-12-31', '참석')],
    }));
    assert.deepEqual(['22', '23', '30', '31'].map((d) => lookup(`2026-12-${d}`).length), [0, 1, 1, 0]);
  });
  test('기록이 있는 멤버만 멤버 순서대로 돌려준다', () => {
    const members = ['m1', 'm2', 'm3'].map((id) => ({ ...A, id, name: id }));
    const plans = [plan(FUTURE, '휴무', 'm3'), plan(FUTURE, '참석', 'm1')];
    assert.deepEqual(createDayLookup(makeData({ members, plans }))(FUTURE).map((p) => [p.name, p.status]), [['m1', 'planned'], ['m3', 'off']]);
  });
  test('가장 이른 입장을 분까지, 그때의 시작 시간으로 판단해 돌려준다', () => {
    const entries = [entry(PAST, '20:30', '19:30'), entry(PAST, '19:31:10', '19:30')];
    assert.deepEqual(createDayLookup(makeData({ entries }))(PAST), [
      { id: 'm1', name: 'A', status: 'ok', time: '19:31', leaveTime: '' },
    ]);
  });
  test('달과 해가 바뀌어도 날짜로만 판단한다', () => {
    const lookup = createDayLookup(makeData({ today: '2027-01-01', plans: [plan('2026-12-31', '참석'), plan('2027-01-01', '참석')] }));
    assert.equal(lookup('2026-12-31')[0].status, 'absent');
    assert.equal(lookup('2027-01-01')[0].status, 'planned');
  });
  test('입력을 바꾸지 않는다', () => {
    const data = makeData({ entries: [entry(PAST), entry('2026-12-22')], plans: [plan(PAST, '참석')] });
    const copy = structuredClone(data);
    createDayLookup(data)(PAST);
    shortNames(data.members);
    assert.deepEqual(data, copy);
  });
});

test('퇴장 시각을 분까지 돌려주고, 옛 서버처럼 값이 없어도 동작한다', () => {
  const entries = [{ ...entry('2026-12-23'), leaveTime: '22:31:40' }, entry('2026-12-24')];
  const lookup = createDayLookup(makeData({ entries }));
  assert.equal(lookup('2026-12-23')[0].leaveTime, '22:31');
  assert.equal(lookup('2026-12-24')[0].leaveTime, '');
});

describe('leaveTarget', () => {
  const target = (overrides) => leaveTarget(A, makeData(overrides))?.date ?? null;
  const both = [entry('2026-12-27'), entry(TODAY)];
  test('오늘 입장이 있으면 오늘', () => assert.equal(target({ time: '22:30:00', entries: both }), TODAY));
  test('입장이 없으면 null', () => assert.equal(target({ time: '22:30:00', entries: [entry('2026-12-27')] }), null));
  test('새벽 6시 전에는 어제 입장까지 본다', () => {
    assert.equal(target({ time: '00:10:00', entries: [entry('2026-12-27')] }), '2026-12-27');
    assert.equal(target({ time: '06:00:00', entries: [entry('2026-12-27')] }), null);
    assert.equal(target({ time: '00:10:00', entries: [entry('2026-12-26')] }), null);
  });
});

describe('planBlock', () => {
  const cases = [
    ['어제', '2026-12-27', {}, 'past'],
    ['시작 1초 전', TODAY, { time: '19:59:59' }, ''],
    ['시작 시각', TODAY, { time: '20:00:00' }, 'started'],
    ['이미 입장', TODAY, { entries: [entry(TODAY, '18:30:00')] }, 'entered'],
    ['시작 시각이 지나도 내일은 가능', '2026-12-29', { time: '23:00:00' }, ''],
    ['60일 뒤', '2027-02-26', {}, ''],
    ['61일 뒤', '2027-02-27', {}, 'far'],
    ['참여 시작 전', TODAY, { members: [{ ...A, from: '2026-12-29' }] }, 'outside'],
    ['참여 종료 뒤', '2026-12-30', { members: [{ ...A, to: '2026-12-29' }] }, 'outside'],
  ];
  for (const [name, date, overrides, expected] of cases) {
    test(name, () => {
      const data = makeData(overrides);
      assert.equal(planBlock(data.members[0], date, data), expected);
    });
  }
});

describe('shortNames', () => {
  const short = (...names) => [...shortNames(names.map((name, i) => ({ id: `m${i}`, name }))).values()];
  test('첫 글자만 쓴다', () => assert.deepEqual(short('A', 'Bb', 'C'), ['A', 'B', 'C']));
  test('첫 글자가 겹치면 번호를 붙인다', () => assert.deepEqual(short('Aa', 'B', 'Ab'), ['A1', 'B', 'A2']));
});

test('참여자 명단은 시작 시간순이고, 시작 시간이 없거나 참여가 끝난 멤버는 뺀다', () => {
  const member = (id, name, startTime, to = '') => ({ id, name, startTime, from: '2026-12-21', to });
  const data = makeData({ members: [
    member('m1', 'C', '20:00'), member('m2', 'B', '19:30'), member('m3', 'A', '20:00'),
    member('m4', 'D', ''), member('m5', 'E', '19:00', '2026-12-27'), member('m6', 'F', '21:00', TODAY),
  ] });
  assert.deepEqual(rosterOf(data).map((m) => m.name), ['B', 'A', 'C', 'F']);
  assert.equal(data.members[0].id, 'm1'); // 입력을 바꾸지 않는다
});

test('시작 시간을 정하지 않은 멤버는 일정을 바꿀 수 없다', () => {
  const pending = { id: 'm2', name: 'B', startTime: '', from: '2026-12-21', to: '' };
  assert.equal(planBlock(pending, '2026-12-30', makeData({ members: [A, pending] })), 'unset');
});
