// 체험 모드용 가짜 서버. 가상 인물 A, B, C만 쓰고 네트워크로 요청하지 않는다.
// createApi에 넘길 fetch를 흉내 내므로 화면은 실제 서버와 같은 길을 지난다.

import { idProblem, isSameId, cleanId, nameProblem, START_TIMES } from './account.js';
import { leaveTarget, planBlock } from './calendar.js';

export const DEMO_NAME = 'A';
export const DEMO_PASSWORD = 'demo1234';
export const DEMO_INVITE = 'demo-invite';
const TODAY = '2026-12-31';
const NOW = '20:02:11';
const LEAVE_NOW = '22:30:27'; // 체험 모드는 시각이 멈춰 있어 퇴장은 스터디가 끝난 뒤로 보여 준다

// 입장 요청에 답하기까지 걸리는 시간(ms). late는 화면의 20초 제한을 넘긴다
const CHECKIN_DELAY = { slow: 7000, late: 25000 };
const DEFAULT_DELAY = 400;

function createData() {
  const entry = (date, memberId, time, startTime, leaveTime = '') => ({ date, memberId, time, startTime, leaveTime });
  const plan = (date, memberId, status) => ({ date, memberId, status });
  return {
    today: TODAY,
    time: NOW,
    meetUrl: 'https://meet.google.com/',
    settings: {
      startDate: '2026-12-21', weeklyRequired: 4, lateFee: 500, absentFee: 700, graceMinutes: 0, openTime: '18:00', planDays: 60,
    },
    members: [
      { id: 'm1', name: 'A', startTime: '20:00', from: '2026-12-21', to: '' },
      { id: 'm2', name: 'B', startTime: '19:30', from: '2026-12-21', to: '' },
      { id: 'm3', name: 'C', startTime: '19:50', from: '2026-12-21', to: '' },
    ],
    entries: [
      entry('2026-12-21', 'm1', '19:58:40', '20:00', '22:30:12'),
      entry('2026-12-23', 'm1', '20:11:05', '20:00', '22:31:40'),
      entry('2026-12-28', 'm1', '20:03:20', '20:00', '22:30:05'),
      entry('2026-12-29', 'm1', '19:59:02', '20:00', '22:34:51'),
      entry('2026-12-21', 'm2', '19:28:10', '19:30'),
      entry('2026-12-22', 'm2', '19:31:44', '19:30'),
      entry('2026-12-24', 'm2', '19:30:09', '19:30'),
      entry('2026-12-28', 'm2', '19:29:51', '19:30', '22:30:44'),
      entry('2026-12-30', 'm2', '19:33:27', '19:30', '22:15:03'),
      entry('2026-12-31', 'm2', '19:41:30', '19:30'),
      entry('2026-12-22', 'm3', '19:49:12', '19:50'),
      entry('2026-12-23', 'm3', '19:52:38', '19:50'),
      entry('2026-12-26', 'm3', '19:47:55', '19:50'),
      entry('2026-12-29', 'm3', '19:50:16', '19:50'),
    ],
    plans: [
      plan('2026-12-30', 'm1', '참석'), // 입장 기록이 없어 결석
      plan('2026-12-30', 'm3', '휴무'),
      plan('2026-12-31', 'm1', '참석'),
      plan('2026-12-31', 'm3', '휴무'),
      plan('2027-01-02', 'm1', '참석'),
      plan('2027-01-02', 'm2', '휴무'),
      plan('2027-01-04', 'm1', '참석'),
      plan('2027-01-04', 'm2', '참석'),
      plan('2027-01-04', 'm3', '참석'),
      plan('2027-01-05', 'm2', '참석'),
      plan('2027-01-05', 'm3', '휴무'),
    ],
    adjustments: [
      { date: '2026-12-21', memberId: 'm1', type: '이월', amount: 1000 },
      { date: '2026-12-28', memberId: 'm1', type: '납부', amount: 1500 },
      { date: '2026-12-28', memberId: 'm3', type: '납부', amount: 500 },
    ],
    holidays: [{ date: '2026-12-25', memberId: '' }, { date: '2027-01-01', memberId: '' }],
    warnings: [],
  };
}

const fail = (code, message) => ({ ok: false, error: { code, message } });

const findById = (server, loginId) => server.data.members.find((m) => isSameId(server.loginIds[m.id], loginId));

function joinOrCheck(server, { action, name, displayName, password, invite }) {
  if (invite !== DEMO_INVITE) return fail('BAD_INVITE', `초대 코드가 맞지 않습니다. 체험용 코드는 ${DEMO_INVITE}입니다.`);
  if (idProblem(name)) return fail('BAD_ID', idProblem(name));
  const taken = Boolean(findById(server, name));
  if (action === 'checkId') return { ok: true, available: !taken };
  if (taken) return fail('ID_TAKEN', '이미 있는 아이디입니다. 다른 아이디를 입력해 주세요.');
  if (nameProblem(displayName)) return fail('BAD_NAME', nameProblem(displayName));
  const { data, loginIds, passwords } = server;
  if (data.members.some((m) => isSameId(m.name, displayName))) {
    return fail('NAME_TAKEN', '이미 있는 이름입니다. 구분할 수 있게 다르게 적어 주세요.');
  }
  const id = `m${data.members.length + 1}`;
  data.members.push({ id, name: cleanId(displayName), startTime: '', from: TODAY, to: '' });
  loginIds[id] = cleanId(name);
  passwords[id] = password;
  return { ok: true, token: id, data: { ...data, me: id } };
}

function login(server, { action, name, password }) {
  const member = findById(server, name);
  if (member && !server.passwords[member.id]) {
    if (action === 'login') return fail('NEED_PASSWORD', '비밀번호가 초기화되었습니다. 새로 쓸 비밀번호를 한 번 더 입력해 주세요.');
    server.passwords[member.id] = password;
  }
  if (!member || server.passwords[member.id] !== password) {
    return fail('BAD_LOGIN', '아이디 또는 비밀번호가 맞지 않습니다.');
  }
  return { ok: true, token: member.id, data: { ...server.data, me: member.id } };
}

function checkIn(data, member) {
  const first = data.entries.find((e) => e.date === TODAY && e.memberId === member.id);
  if (!first) data.entries.push({ date: TODAY, memberId: member.id, time: NOW, startTime: member.startTime, leaveTime: '' });
  return { date: TODAY, time: first?.time ?? NOW, already: Boolean(first) };
}

function handle(server, request) {
  const { data } = server;
  if (request.action === 'checkId' || request.action === 'signup') return joinOrCheck(server, request);
  if (request.action === 'login' || request.action === 'setPassword') return login(server, request);
  const member = data.members.find((m) => m.id === request.token);
  if (!member) return fail('AUTH_REQUIRED', '다시 로그인해 주세요.');

  if (request.action === 'setStartTime') {
    if (!START_TIMES.includes(request.startTime)) return fail('BAD_REQUEST', '시작 시간을 다시 골라 주세요.');
    member.startTime = request.startTime;
  } else if (request.action !== 'status' && !member.startTime) {
    return fail('NEED_START_TIME', '시작 시간을 먼저 정해 주세요.');
  }

  const result = { ok: true, data: { ...data, me: member.id } };
  if (request.action === 'checkin') result.checkin = checkIn(data, member);
  if (request.action === 'leave') {
    const target = leaveTarget(member, data);
    if (!target) return fail('NOT_ENTERED', '입장 기록이 없어 퇴장을 기록하지 않았습니다.');
    target.leaveTime = LEAVE_NOW;
    result.leave = { date: target.date, time: LEAVE_NOW };
  }
  if (request.action === 'plan') {
    const { date, status } = request;
    if (planBlock(member, date, data)) return fail('PLAN_CLOSED', '이 날의 일정은 바꿀 수 없습니다.');
    data.plans = data.plans.filter((p) => p.date !== date || p.memberId !== member.id);
    if (status) data.plans.push({ date, memberId: member.id, status });
    result.plan = { date, status };
    result.data.plans = data.plans;
  }
  return result;
}

// mode: '' | 'slow' | 'late' | 'fail'
export function createDemoFetch(mode) {
  // C는 총무가 비밀번호를 초기화한 멤버다
  const server = {
    data: createData(),
    loginIds: { m1: 'A', m2: 'B', m3: 'C' },
    passwords: { m1: DEMO_PASSWORD, m2: DEMO_PASSWORD, m3: '' },
  };
  return async (_url, { body }) => {
    const request = JSON.parse(body);
    const delay = (request.action === 'checkin' && CHECKIN_DELAY[mode]) || DEFAULT_DELAY;
    await new Promise((resolve) => { setTimeout(resolve, delay); });
    if (mode === 'fail' && ['checkin', 'leave', 'plan'].includes(request.action)) throw new TypeError('체험용 네트워크 오류');
    const text = JSON.stringify(handle(server, request));
    return { text: async () => text };
  };
}
