// 지각·결석·벌금 계산 테스트(node:test)
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { isLate, weekStart, requiredCount, summarize } from '../logic.js';

const A = { id: 'm1', name: 'A', startTime: '20:00', from: '2026-12-21', to: '' };
const entry = (date, time = '20:00', extra = {}) => ({ date, memberId: 'm1', time, startTime: '20:00', ...extra });
const holiday = (date, memberId = '') => ({ date, memberId });
const adjust = (type, amount, date = '2026-12-28') => ({ date, memberId: 'm1', type, amount });

function makeData(overrides = {}) {
  return {
    today: '2026-12-28',
    meetUrl: '',
    settings: { startDate: '2026-12-21', weeklyRequired: 4, lateFee: 500, absentFee: 700, graceMinutes: 5, openTime: '18:00' },
    members: [A],
    entries: [],
    plans: [],
    adjustments: [],
    holidays: [],
    warnings: [],
    ...overrides,
  };
}

const first = (overrides) => summarize(makeData(overrides))[0];
const absent = (person) => person.items.filter((i) => i.type === '결석');
const days = (...list) => list.map((d) => entry(`2026-12-${d}`));

describe('isLate', () => {
  const cases = [
    ['20:05:59', '20:00', 5, false],
    ['20:06:00', '20:00', 5, true],
    ['20:06', '20:00', 5, true],
    ['19:59:59', '20:00', 5, false],
    ['20:00:59', '20:00', 0, false],
    ['20:01', '20:00', 0, true],
    ['20:03', '19:58', 5, false],
    ['20:04', '19:58', 5, true],
  ];
  for (const [time, start, grace, expected] of cases) {
    test(`${start} 시작, 유예 ${grace}분, ${time} → ${expected ? '지각' : '정상'}`, () => {
      assert.equal(isLate(time, start, grace), expected);
    });
  }
});

describe('weekStart', () => {
  const cases = [
    ['2026-12-27', '2026-12-21'], // 일요일
    ['2026-12-28', '2026-12-28'], // 월요일
    ['2027-01-01', '2026-12-28'], // 연말
    ['2027-01-03', '2026-12-28'],
    ['2027-01-04', '2027-01-04'],
  ];
  for (const [date, expected] of cases) {
    test(`${date} → ${expected}`, () => assert.equal(weekStart(date), expected));
  }
});

describe('requiredCount', () => {
  const count = (holidays) => requiredCount(A, '2026-12-21', makeData({ holidays }));
  test('공휴일이 없으면 4회', () => assert.equal(count([]), 4));
  test('같은 날짜의 공휴일은 한 번만 센다', () => {
    assert.equal(count([holiday('2026-12-25'), holiday('2026-12-25'), holiday('2026-12-25', 'm1')]), 3);
  });
  test('멤버를 적은 공휴일은 본인만 줄인다', () => {
    assert.equal(count([holiday('2026-12-22', 'm1')]), 3);
    assert.equal(count([holiday('2026-12-22', 'm2')]), 4);
  });
  test('다른 주의 공휴일은 세지 않는다', () => {
    assert.equal(count([holiday('2026-12-20'), holiday('2026-12-28')]), 4);
  });
  test('주말 공휴일은 줄이지 않고, 평일 공휴일은 날마다 줄인다', () => {
    assert.equal(count([holiday('2026-12-26'), holiday('2026-12-27')]), 4);
    assert.equal(count([holiday('2026-12-24'), holiday('2026-12-25'), holiday('2026-12-26')]), 2);
  });
  test('멤버를 적은 줄은 주말이어도 본인을 줄인다', () => {
    assert.equal(count([holiday('2026-12-26', 'm1')]), 3);
  });
  test('일정에 표시한 개인 휴무는 줄이지 않는다', () => {
    const plans = [{ date: '2026-12-22', memberId: 'm1', status: '휴무' }];
    assert.equal(requiredCount(A, '2026-12-21', makeData({ plans })), 4);
  });
  test('0보다 작아지지 않는다', () => {
    assert.equal(count([21, 22, 23, 24, 25].map((d) => holiday(`2026-12-${d}`))), 0);
  });
});

describe('벌금', () => {
  test('평소 주 3회 참여 → 결석 1회 700원', () => {
    const person = first({ entries: days(21, 22, 23) });
    assert.deepEqual(person.items, [{ type: '결석', date: '2026-12-21', count: 1, amount: 700 }]);
    assert.equal(person.balance, 700);
  });

  test('개인 휴무와 결석 표시는 벌금을 바꾸지 않는다', () => {
    const plans = ['참석', '휴무', '휴무'].map((status, i) => ({ date: `2026-12-2${4 + i}`, memberId: 'm1', status }));
    assert.deepEqual(first({ entries: days(21, 22, 23), plans }), first({ entries: days(21, 22, 23) }));
  });

  const holidayWeek = {
    holidays: [holiday('2026-12-25')],
    entries: [entry('2026-12-21'), entry('2026-12-22', '20:06:00')],
  };
  test('공휴일이 있는 주 2회 참여, 1회 지각 → 1,200원', () => {
    assert.equal(first(holidayWeek).balance, 1200);
  });
  test('이월 1,000원, 납부 1,500원을 더하면 700원', () => {
    assert.equal(first({ ...holidayWeek, adjustments: [adjust('이월', 1000), adjust('납부', 1500)] }).balance, 700);
  });
  test('5회 참여해도 남는 횟수는 다음 주로 넘기지 않는다', () => {
    const person = first({ today: '2027-01-04', entries: days(21, 22, 23, 24, 25, 28, 29, 30) });
    assert.deepEqual(absent(person), [{ type: '결석', date: '2026-12-28', count: 1, amount: 700 }]);
  });
  test('면제와 납부가 더 많으면 음수', () => {
    const person = first({ entries: days(21, 22, 23, 24), adjustments: [adjust('면제', 200), adjust('납부', 300)] });
    assert.equal(person.balance, -500);
  });
  test('다른 멤버의 조정은 반영하지 않는다', () => {
    assert.equal(first({ entries: days(21, 22, 23, 24), adjustments: [{ ...adjust('이월', 900), memberId: 'm2' }] }).balance, 0);
  });

  test('일요일까지는 그 주 결석을 계산하지 않는다', () => {
    assert.equal(first({ today: '2026-12-27' }).balance, 0);
    assert.equal(first({ today: '2026-12-28' }).balance, 2800);
  });
  test('이번 주 지각은 바로 더한다', () => {
    assert.equal(first({ today: '2026-12-21', entries: [entry('2026-12-21', '20:30')] }).balance, 500);
  });
  test('지각은 기록에 남은 시작시각으로 판단한다', () => {
    const entries = [entry('2026-12-21', '20:30', { startTime: '20:30' })];
    assert.equal(first({ today: '2026-12-21', entries }).balance, 0);
  });

  test('주 중간에 들어온 주는 결석을 계산하지 않는다', () => {
    const person = first({ today: '2027-01-04', members: [{ ...A, from: '2026-12-23' }] });
    assert.deepEqual(absent(person).map((i) => i.date), ['2026-12-28']);
  });
  test('주 중간에 나간 주부터 결석을 계산하지 않는다', () => {
    const person = first({ today: '2027-01-11', members: [{ ...A, to: '2026-12-30' }] });
    assert.deepEqual(absent(person).map((i) => i.date), ['2026-12-21']);
    assert.equal(person.active, false);
  });
  test('일요일에 나가면 그 주까지 계산한다', () => {
    const person = first({ today: '2027-01-11', members: [{ ...A, to: '2026-12-27' }] });
    assert.deepEqual(absent(person).map((i) => i.date), ['2026-12-21']);
  });

  test('정산시작일 전의 기록과 조정은 뺀다', () => {
    const person = first({
      today: '2026-12-21',
      members: [{ ...A, from: '2026-12-01' }],
      entries: [entry('2026-12-18', '21:00')],
      adjustments: [adjust('이월', 3000, '2026-12-20')],
    });
    assert.deepEqual(person.items, []);
  });
});

describe('현황', () => {
  test('참여시작일 전과 종료일 뒤의 기록은 뺀다', () => {
    const late = ['22', '24', '26'].map((d) => entry(`2026-12-${d}`, '21:00'));
    const person = first({ members: [{ ...A, from: '2026-12-23', to: '2026-12-25' }], entries: late });
    assert.deepEqual(person.items, [{ type: '지각', date: '2026-12-24', amount: 500 }]);
  });
  test('같은 날 줄이 여러 개면 가장 이른 시각만 쓴다', () => {
    const person = first({ entries: [entry('2026-12-28', '20:30'), entry('2026-12-28', '20:02:11'), entry('2026-12-28', '20:10')] });
    assert.deepEqual(person.items.filter((i) => i.type === '지각'), []);
    assert.equal(person.week.count, 1);
  });
  test('이번 주 횟수는 월요일부터 센다', () => {
    assert.deepEqual(first({ entries: days(26, 27, 28) }).week, { count: 1, required: 4, late: 0, absent: 0, off: 0 });
  });
  const off = (date) => ({ date, memberId: 'm1', status: '휴무' });
  test('이번 주 지각과 휴무를 센다. 휴무로 표시했어도 입장한 날은 참석이다', () => {
    const { week } = first({
      today: '2026-12-31',
      settings: { ...makeData().settings, graceMinutes: 0 },
      entries: [entry('2026-12-28', '20:00:59'), entry('2026-12-29', '20:01:00')],
      plans: [off('2026-12-29'), off('2026-12-30'), off('2027-01-01'), off('2027-01-04'), off('2026-12-27')],
    });
    assert.deepEqual(week, { count: 2, required: 4, late: 1, absent: 0, off: 2 });
  });
  test('이번 주 결석은 남은 날에 모두 와도 못 채울 때부터 세고, 벌금은 주가 끝나야 더한다', () => {
    const week = (today, entries = [entry('2026-12-28')]) => first({ today, entries, members: [{ ...A, from: '2026-12-28' }] });
    assert.equal(week('2027-01-01').week.absent, 0); // 1회 + 금토일 3일
    assert.equal(week('2027-01-02').week.absent, 1);
    assert.equal(week('2027-01-02', [entry('2026-12-28'), entry('2027-01-02')]).week.absent, 1); // 오늘 이미 입장
    assert.equal(week('2027-01-03').week.absent, 2);
    assert.equal(week('2027-01-03').balance, 0);
    assert.equal(week('2027-01-04').balance, 2100);
  });
  test('주 중간에 들어온 주는 결석으로 세지 않는다', () => {
    assert.equal(first({ today: '2027-01-03', members: [{ ...A, from: '2026-12-29' }] }).week.absent, 0);
  });
  test('입력을 바꾸지 않는다', () => {
    const data = makeData({ entries: days(23, 21), adjustments: [adjust('이월', 100)], holidays: [holiday('2026-12-25')] });
    const copy = structuredClone(data);
    summarize(data);
    assert.deepEqual(data, copy);
  });
});

test('시작 시간을 정하지 않은 멤버는 벌금 계산에서 뺀다', () => {
  const pending = { id: 'm2', name: 'B', startTime: '', from: '2026-12-21', to: '' };
  assert.deepEqual(summarize(makeData({ members: [A, pending] })).map((p) => p.id), ['m1']);
});
