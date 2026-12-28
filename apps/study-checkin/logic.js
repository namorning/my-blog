// 지각·결석·벌금 계산. DOM, 네트워크, 현재 시각에 의존하지 않고 서버가 준 data만 쓴다.
// 날짜는 'YYYY-MM-DD', 시각은 'HH:mm' 또는 'HH:mm:ss' 문자열이다. 입력을 바꾸지 않는다.

const DAY_MS = 24 * 60 * 60 * 1000;

// 기기 시간대의 영향을 받지 않도록 날짜를 UTC로 다룬다
const toMs = (date) => Date.parse(`${date}T00:00:00Z`);

export function addDays(date, days) {
  return new Date(toMs(date) + days * DAY_MS).toISOString().slice(0, 10);
}

function toMinutes(time) {
  const [hours, minutes] = time.split(':').map(Number);
  return hours * 60 + minutes;
}

// 분 단위로 비교하고 초는 버린다
export function isLate(time, startTime, graceMinutes) {
  return toMinutes(time) > toMinutes(startTime) + graceMinutes;
}

// 그 주의 월요일
export function weekStart(date) {
  const daysFromMonday = (new Date(toMs(date)).getUTCDay() + 6) % 7;
  return addDays(date, -daysFromMonday);
}

// week은 그 주 월요일. 같은 날짜의 공휴일은 한 번만 센다.
// 멤버가 일정에 표시한 개인 휴무(data.plans)는 알림용이라 보지 않는다
export function requiredCount(member, week, data) {
  const end = addDays(week, 6);
  const days = new Set(data.holidays
    .filter((h) => (!h.memberId || h.memberId === member.id) && h.date >= week && h.date <= end)
    .map((h) => h.date));
  return Math.max(0, data.settings.weeklyRequired - days.size);
}

// 참여 기간 안의 입장 기록. 같은 날에는 가장 이른 시각만 남긴다
export function memberEntries(member, data) {
  const byDate = new Map();
  for (const entry of data.entries) {
    if (entry.memberId !== member.id || entry.date > data.today) continue;
    if (entry.date < member.from || (member.to && entry.date > member.to)) continue;
    const first = byDate.get(entry.date);
    if (!first || entry.time < first.time) byDate.set(entry.date, entry);
  }
  return [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date));
}

function countInWeek(entries, week) {
  const end = addDays(week, 6);
  return entries.filter((e) => e.date >= week && e.date <= end).length;
}

function lateFines(entries, { startDate, graceMinutes, lateFee }) {
  return entries
    .filter((e) => e.date >= startDate && isLate(e.time, e.startTime, graceMinutes))
    .map((e) => ({ type: '지각', date: e.date, amount: lateFee }));
}

// 처음부터 끝까지 참여할 수 있었고 이미 끝난 주만 계산한다
function absentFines(member, entries, data) {
  const { startDate, absentFee } = data.settings;
  const from = member.from > startDate ? member.from : startDate;
  const fines = [];
  let week = weekStart(from);
  if (week < from) week = addDays(week, 7);
  for (; addDays(week, 6) < data.today; week = addDays(week, 7)) {
    if (member.to && member.to < addDays(week, 6)) break;
    const count = Math.max(0, requiredCount(member, week, data) - countInWeek(entries, week));
    if (count) fines.push({ type: '결석', date: week, count, amount: count * absentFee });
  }
  return fines;
}

function adjustmentItems(member, data) {
  return data.adjustments
    .filter((a) => a.memberId === member.id && a.date >= data.settings.startDate)
    .map((a) => ({ type: a.type, date: a.date, amount: a.type === '이월' ? a.amount : -a.amount }));
}

// 멤버별 이번 주 횟수, 벌금 내역과 잔액.
// 시작 시간을 아직 정하지 않은 멤버는 뺀다.
// items의 amount는 더할 금액이 양수, 뺄 금액(납부·면제)이 음수다
export function summarize(data) {
  const week = weekStart(data.today);
  return data.members.filter((member) => member.startTime).map((member) => {
    const entries = memberEntries(member, data);
    const items = [
      ...lateFines(entries, data.settings),
      ...absentFines(member, entries, data),
      ...adjustmentItems(member, data),
    ].sort((a, b) => a.date.localeCompare(b.date));
    return {
      id: member.id,
      name: member.name,
      active: member.from <= data.today && (!member.to || member.to >= data.today),
      week: { count: countInWeek(entries, week), required: requiredCount(member, week, data) },
      items,
      balance: items.reduce((sum, item) => sum + item.amount, 0),
    };
  });
}
