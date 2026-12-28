// 달력 계산. DOM, 네트워크, 현재 시각에 의존하지 않고 서버가 준 data만 쓴다.
// 달은 'YYYY-MM', 날짜는 'YYYY-MM-DD' 문자열이다. 입력을 바꾸지 않는다.
import { addDays, isLate, memberEntries, weekStart } from './logic.js';

export const DAYS_SHOWN = 4; // 4일 보기의 칸 수
const RELATIVE_DAYS = ['오늘', '내일', '모레', '글피'];

// start부터 이어지는 4일
export const dayRange = (start) => Array.from({ length: DAYS_SHOWN }, (_, i) => addDays(start, i));

// 오늘부터 3일 뒤까지의 이름. 그 밖의 날은 ''
export const relativeDay = (date, today) => (
  RELATIVE_DAYS.find((_, i) => addDays(today, i) === date) ?? '');

export function shiftMonth(month, count) {
  const [year, number] = month.split('-').map(Number);
  return new Date(Date.UTC(year, number - 1 + count, 1)).toISOString().slice(0, 7);
}

// 월요일부터 시작하는 주의 목록. 다른 달의 칸은 ''이다
export function monthWeeks(month) {
  const weeks = [];
  for (let day = weekStart(`${month}-01`); day.slice(0, 7) <= month; day = addDays(day, 7)) {
    weeks.push(Array.from({ length: 7 }, (_, i) => addDays(day, i))
      .map((date) => (date.startsWith(month) ? date : '')));
  }
  return weeks;
}

const inPeriod = (member, date) => date >= member.from && (!member.to || date <= member.to);

const findPlan = (member, date, data) => (
  data.plans.find((p) => p.memberId === member.id && p.date === date)?.status ?? '');

function dayStatus(entry, plan, date, data) {
  if (entry) return isLate(entry.time, entry.startTime, data.settings.graceMinutes) ? 'late' : 'ok';
  if (plan === '휴무') return 'off';
  if (plan === '참석') return date >= data.today ? 'planned' : 'absent';
  return '';
}

// 참여자 명단. 시작 시간이 이른 순서이고, 시작 시간을 정하지 않았거나 참여가 끝난 멤버는 뺀다
export const rosterOf = (data) => data.members
  .filter((member) => member.startTime && (!member.to || member.to >= data.today))
  .sort((a, b) => a.startTime.localeCompare(b.startTime) || a.name.localeCompare(b.name));

// 날짜를 받아 그날 기록이 있는 멤버의 상태를 돌려주는 함수를 만든다.
// 표시도 입장도 없는 멤버와 참여 기간 밖의 멤버는 뺀다.
// status: ok(입장) late(지각) planned(참여예정) off(휴무) absent(불참)
export function createDayLookup(data) {
  const people = data.members.map((member) => ({
    member,
    entries: new Map(memberEntries(member, data).map((entry) => [entry.date, entry])),
  }));
  return (date) => people
    .filter(({ member }) => inPeriod(member, date))
    .map(({ member, entries }) => {
      const entry = entries.get(date);
      return {
        id: member.id,
        name: member.name,
        status: dayStatus(entry, findPlan(member, date, data), date, data),
        time: entry?.time.slice(0, 5) ?? '',
      };
    })
    .filter(({ status }) => status);
}

// 일정을 바꿀 수 없는 이유. 바꿀 수 있으면 ''. 최종 판단은 서버가 다시 한다
export function planBlock(member, date, data) {
  if (!member.startTime) return 'unset';
  if (date < data.today) return 'past';
  if (!inPeriod(member, date)) return 'outside';
  if (date > addDays(data.today, data.settings.planDays)) return 'far';
  if (date === data.today) {
    if (memberEntries(member, data).some((e) => e.date === date)) return 'entered';
    if (data.time >= member.startTime) return 'started';
  }
  return '';
}

// 좁은 칸에 쓸 이름. 첫 글자가 겹치는 멤버에게는 번호를 붙인다(멤버ID → 이름)
export function shortNames(members) {
  const initial = (member) => [...member.name][0];
  return new Map(members.map((member) => {
    const group = members.filter((m) => initial(m) === initial(member));
    return [member.id, initial(member) + (group.length > 1 ? group.indexOf(member) + 1 : '')];
  }));
}
