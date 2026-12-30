// 화면, 가입과 로그인, 입장과 일정 변경 흐름.
// 벌금 계산은 logic.js, 달력 계산은 calendar.js, 요청은 api.js, 기기 저장은 session.js가 맡는다.
import { ENDPOINT } from './config.js';
import {
  cleanId, DEFAULT_START_TIME, idProblem, nameProblem, passwordProblem, readInvite, START_TIMES,
} from './account.js';
import { createApi } from './api.js';
import {
  createDayLookup, leaveTarget, monthWeeks, planBlock, relativeDay, rosterOf, shiftMonth,
  shortNames, weekDates,
} from './calendar.js';
import { createDemoFetch, DEMO_INVITE, DEMO_NAME, DEMO_PASSWORD } from './demo.js';
import { addDays, requiredCount, summarize, weekStart } from './logic.js';
import { createMemoryStorage, createSessionStore } from './session.js';

const SLOW_MS = 5000;
const MOVE_DELAY_MS = 600; // 기록 결과를 읽을 시간
const REFRESH_GAP_MS = 30000;
const MEET_PREFIX = 'https://meet.google.com/';
const WEEKDAYS = ['일', '월', '화', '수', '목', '금', '토'];
// 기호는 이름과 상태를 다 적을 수 없는 좁은 월 보기에서만 쓴다
const STATES = {
  ok: { symbol: '✓', label: '참여' },
  late: { symbol: '!', label: '참여(지각)' },
  planned: { symbol: '○', label: '참여예정' },
  off: { symbol: '–', label: '휴무' },
  absent: { symbol: '✕', label: '결석' },
};

const params = new URLSearchParams(location.search);
const isDemo = params.has('demo');
const isConfigured = isDemo || ENDPOINT !== '';
const api = createApi(isDemo
  ? { endpoint: 'demo', fetch: createDemoFetch(params.get('demo')) }
  : { endpoint: ENDPOINT, fetch: (...args) => window.fetch(...args) });

const $ = (id) => document.getElementById(id);
const views = Object.fromEntries(['setup', 'login', 'signup', 'start', 'home'].map((name) => [name, $(`view-${name}`)]));
const enterBtn = $('enter');
const leaveBtn = $('leave');
const END_TIME = '22:30'; // 모두 같은 종료 시각. 안내용이며 벌금 계산에는 쓰지 않는다
const nameInput = $('login-name');
const passwordInput = $('login-password');
const confirmInput = $('login-confirm');
const signupName = $('signup-name');
const signupDisplay = $('signup-display');
const signupPassword = $('signup-password');
const signupConfirm = $('signup-confirm');
const signupInvite = $('signup-invite');
const rememberBoxes = [$('login-remember'), $('signup-remember')]; // 두 화면이 같은 선택을 쓴다
const startSelect = $('start-time');
const daysBody = $('days-body');
const dayDialog = $('day-dialog');
const planButtons = [...$('plan').querySelectorAll('button')];
const viewButtons = [...$('view-switch').querySelectorAll('button')];
const statusEl = $('status');
const meetFirst = $('meet-first');

// 저장소에 접근하는 것만으로 오류가 나는 브라우저가 있다
function openStorage(name) {
  try {
    return window[name];
  } catch {
    return null;
  }
}

const store = createSessionStore(isDemo
  ? { local: createMemoryStorage(), session: createMemoryStorage() }
  : { local: openStorage('localStorage'), session: openStorage('sessionStorage') });

// ── 상태 ──
// { token, name, meetUrl, kept }. 이 탭의 로그인이며, 다른 탭에서 바꿔도 어긋나지 않게 처음에 한 번만 읽는다.
// 이름과 미트 링크는 서버가 늦거나 멈춰도 쓰려고 함께 저장한다. kept는 자동 로그인으로 저장했는지
let session = store.load();
let data = null;
let dataDay = ''; // data를 받은 날(기기 기준). 자정이 지났는지 볼 때만 쓴다
let signingUp = false; // 아이디 만들기 화면
let settingPassword = false; // 비밀번호가 초기화돼 한 번 더 입력받는 중
let authProgress = ''; // 가입이나 로그인을 처리하는 동안의 안내
let invite = ''; // 초대 링크로 받은 코드. 메모리에만 둔다
let idCheck = null; // 중복 확인 결과 { text, kind }
let notice = null; // { text, kind: 'info' | 'ok' | 'error' }
let pending = null; // 입장 요청 하나의 상태 { slow, autoMove }
let uncertain = false; // 직전 입장 요청이 기록됐는지 모름
let loading = false;
let loadError = '';
let calendarView = 'week'; // 'week' | 'month'
let shownDate = ''; // 이 날짜가 든 주나 달을 보여 준다. 비어 있으면 오늘
let focusDate = ''; // 달력에서 방향키로 옮기거나 누른 위치
let openDate = ''; // 선택 창을 연 날짜. 비어 있으면 닫힘
let leaving = false; // 퇴장을 기록하는 중
let savingPlan = false;
let planNotice = null; // 선택 창의 안내. 창이 닫혀 있으면 입장 버튼 아래에 보인다
let savingStart = false;
let editingStart = false; // 이미 정한 시작 시간을 바꾸는 중
let uncertainStart = ''; // 저장됐는지 모르는 시작 시간. 없으면 ''
let needsReload = false; // 겹친 요청이 모두 끝나면 현황을 다시 받는다

// 늦게 온 옛 응답이 새 현황을 덮지 않도록 요청마다 번호를 매긴다
let requestSeq = 0;
let appliedSeq = 0;
let cancelledSeq = 0; // 이 번호까지의 조회는 결과를 버린다(로그인이 풀린 뒤 도착한 응답)
let lastLoadAt = 0;

function deviceDay() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Seoul', dateStyle: 'short' }).format(new Date());
}

const isBusy = () => pending !== null || leaving || savingPlan || savingStart;

function meetUrl() {
  const url = session?.meetUrl ?? '';
  return url.startsWith(MEET_PREFIX) ? url : '';
}

const isStale = () => data !== null && dataDay !== deviceDay();

function applyData(next, seq) {
  if (!session || seq <= appliedSeq) return;
  appliedSeq = seq;
  data = next;
  dataDay = deviceDay();
  loadError = '';
  Object.assign(session, { name: myself().name, meetUrl: next.meetUrl });
  store.update(session);
  if (myEntry()) {
    // 응답을 못 받은 입장이 실제로는 기록돼 있었다
    if (uncertain) notice = null;
    uncertain = false;
  }
  if (uncertainStart && myself().startTime === uncertainStart) {
    // 응답을 못 받은 저장이 실제로는 돼 있었다
    uncertainStart = '';
    editingStart = false;
    notice = { text: '시작 시간을 저장했습니다.', kind: 'ok' };
  }
}

function startSession({ token, data: next }, remember, seq) {
  session = { token, name: '', meetUrl: '', kept: false };
  applyData(next, seq);
  session.kept = store.save(session, remember);
}

// 이 탭의 로그인 상태만 지운다. 저장한 값은 부르는 쪽에서 지운다
function endSession() {
  session = null;
  data = null;
  cancelledSeq = requestSeq;
  loading = false;
  loadError = '';
  uncertain = false;
  calendarView = 'week';
  shownDate = '';
  focusDate = '';
  openDate = '';
  planNotice = null;
  needsReload = false;
  editingStart = false;
  uncertainStart = '';
  // 다음 사람이 모르고 자동 로그인하지 않게 한다
  for (const box of rememberBoxes) box.checked = false;
}

// 다른 탭에서 로그아웃했으면 이 탭도 따른다. 처리 중인 요청이 있으면 끝난 뒤에 다시 확인한다
function followSignOut() {
  if (!session || isBusy()) return;
  const signedOut = store.isSignedOut();
  if (!signedOut && (!session.kept || store.isKept())) return;
  store.drop(session.token); // 다른 탭에서 새로 한 로그인은 건드리지 않는다
  endSession();
  notice = { text: signedOut ? '다른 탭에서 로그아웃했습니다.' : '다른 탭에서 로그인 상태가 바뀌었습니다.', kind: 'info' };
  render();
}

const myself = () => data.members.find((m) => m.id === data.me);

// 오늘 내 입장 기록(가장 이른 것). 날짜가 바뀐 뒤의 옛 현황은 쓰지 않는다
function myEntry() {
  if (!data || isStale()) return null;
  return data.entries
    .filter((e) => e.date === data.today && e.memberId === data.me)
    .sort((a, b) => a.time.localeCompare(b.time))[0] ?? null;
}

// 퇴장을 적을 내 입장 기록. 자정을 막 넘겼으면 어제 것일 수 있다
const myLeaveEntry = () => (data && !isStale() ? leaveTarget(myself(), data) : null);

// ── 렌더링 ──
function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function currentView() {
  if (!isConfigured) return 'setup';
  if (!session) return signingUp ? 'signup' : 'login';
  return data && (editingStart || !myself().startTime) ? 'start' : 'home';
}

const shortDate = (date) => date.slice(5).split('-').map(Number).join('/');
const weekday = (date) => WEEKDAYS[new Date(`${date}T00:00:00Z`).getUTCDay()];
const longDate = (date) => {
  const [, month, day] = date.split('-').map(Number);
  return `${month}월 ${day}일 (${weekday(date)})`;
};
const won = (amount) => `${amount.toLocaleString('ko-KR')}원`;

function render() {
  const view = currentView();
  for (const [name, node] of Object.entries(views)) node.hidden = name !== view;

  $('demo-bar').hidden = !isDemo;
  $('who').hidden = !session;
  $('who-name').textContent = session ? `${session.name} · ` : '';
  $('logout').disabled = isBusy();

  if (view === 'login') renderLogin();
  if (view === 'signup') renderSignup();
  if (view === 'start') renderStart();
  if (view === 'home') renderEnter();
  renderStatus(statusEl, statusLines(view));
  renderMeetLinks(view);
  renderPanels(view);
}

function renderLogin() {
  $('confirm-field').hidden = !settingPassword;
  passwordInput.autocomplete = settingPassword ? 'new-password' : 'current-password';
  $('login-hint').hidden = !settingPassword;
  $('login-submit').textContent = settingPassword ? '비밀번호 정하고 로그인' : '로그인';
  $('login-submit').disabled = authProgress !== '';
  $('open-signup').disabled = authProgress !== '';
}

function renderSignup() {
  $('invite-field').hidden = invite !== '';
  $('signup-submit').disabled = authProgress !== '';
  $('close-signup').disabled = authProgress !== '';
  renderStatus($('id-status'), idCheck ? [idCheck] : []);
}

function renderStart() {
  $('start-title').textContent = editingStart ? '시작 시간 바꾸기' : '시작 시간 정하기';
  $('start-submit').disabled = savingStart;
  $('start-cancel').hidden = !editingStart;
  $('start-cancel').disabled = savingStart;
}

function renderEnter() {
  $('date-line').textContent = data ? `${longDate(data.today)} · 시작 ${myself().startTime} · 종료 ${END_TIME}` : '';
  $('edit-start').hidden = !data;
  $('edit-start').disabled = isBusy();

  if (pending) enterBtn.textContent = '기록 중…';
  else if (myEntry()) enterBtn.textContent = '미트 다시 열기';
  else if (uncertain) enterBtn.textContent = '다시 기록';
  else enterBtn.textContent = `${session.name} 이름으로 입장`;

  const hadFocus = document.activeElement === enterBtn;
  enterBtn.disabled = pending !== null;
  if (pending) pending.hadFocus ||= hadFocus;

  const target = myLeaveEntry();
  leaveBtn.hidden = !target || pending !== null;
  // disabled로 바꾸면 키보드 포커스를 잃으므로 상태만 알리고 누름은 leave에서 막는다
  leaveBtn.setAttribute('aria-disabled', String(isBusy()));
  if (leaving) leaveBtn.textContent = '퇴장 기록 중…';
  else leaveBtn.textContent = target?.leaveTime ? '퇴장 시각 다시 기록' : '퇴장';
}

function statusLines(view) {
  const lines = [];
  const entry = view === 'home' ? myEntry() : null;
  if (entry && !pending) lines.push({ text: `${entry.time.slice(0, 5)} 입장 기록됨`, kind: 'ok' });
  const left = view === 'home' && !pending ? myLeaveEntry() : null;
  if (left?.leaveTime) {
    const day = left.date === data.today ? '' : `${shortDate(left.date)} `;
    lines.push({ text: `${day}${left.leaveTime.slice(0, 5)} 퇴장 기록됨`, kind: 'ok' });
  }
  if (notice) lines.push(notice);
  else if (authProgress) lines.push({ text: authProgress, kind: 'info' });
  else if (savingStart) lines.push({ text: '저장하고 있습니다.', kind: 'info' });
  else if (loading && !data) lines.push({ text: '불러오는 중…', kind: 'info' });
  if (loadError) lines.push({ text: loadError, kind: 'info' });
  if (planNotice && !openDate) lines.push(planNotice);
  return lines;
}

function renderStatus(node, lines) {
  // 같은 내용이면 그대로 두어 화면 낭독기가 되풀이해 읽지 않게 한다
  const signature = JSON.stringify(lines);
  if (node.dataset.signature === signature) return;
  node.dataset.signature = signature;
  node.replaceChildren(...lines.map(({ text, kind }) => el('p', `is-${kind}`, text)));
}

function renderMeetLinks(view) {
  const url = meetUrl();
  if (url) meetFirst.href = url;
  else meetFirst.removeAttribute('href');
  // 평소에는 입장 버튼만 보이고, 입장 확인이 늦거나 실패했을 때만 링크를 보인다
  meetFirst.hidden = view !== 'home' || !url || !(pending?.slow || uncertain);
  meetFirst.textContent = pending ? '미트 먼저 열기' : '미트 열기';
  $('reload').hidden = !loadError || view !== 'home';
  $('actions').hidden = meetFirst.hidden && $('reload').hidden;
}

// ── 달력 ──
const firstDate = () => shownDate || data.today;
const firstMonth = () => firstDate().slice(0, 7);

const isHoliday = (date) => data.holidays.some((h) => h.date === date && !h.memberId);
// 테두리 색: 일요일과 공휴일은 빨강, 토요일은 파랑
function dayColor(date) {
  if (isHoliday(date) || weekday(date) === '일') return 'is-red';
  return weekday(date) === '토' ? 'is-blue' : '';
}

const dayLabel = ({ status, time, leaveTime }) => (
  `${STATES[status].label}${time && ` ${time}`}${leaveTime && `–${leaveTime}`}`);

// 지각도 참여라서 초록으로 쓰고 '(지각)'만 노랗게 한다
const stateClass = (status) => `state-${status === 'late' ? 'ok' : status}`;

function stateText(className, status, text) {
  const node = el('span', className);
  const [before, after] = text.split('(지각)');
  node.append(before);
  if (after !== undefined) node.append(el('span', `state-${status}`, '(지각)'), after);
  return node;
}

function periodTitle(dates) {
  const [year, month, day] = dates[0].split('-').map(Number);
  if (calendarView === 'month') return `${year}년 ${month}월`;
  const [, lastMonth, lastDay] = dates.at(-1).split('-').map(Number);
  const yearText = dates[0].slice(0, 4) === data.today.slice(0, 4) ? '' : `${year}년 `;
  return `${yearText}${month}월 ${day}일 – ${lastMonth === month ? '' : `${lastMonth}월 `}${lastDay}일`;
}

let drawn = []; // 마지막으로 그린 달력의 조건. 같으면 다시 그리지 않는다

function renderCalendar(dayStates) {
  const isMonth = calendarView === 'month';
  const weeks = isMonth ? monthWeeks(firstMonth()) : [weekDates(firstDate())];
  const dates = weeks.flat().filter(Boolean);
  const focusable = [focusDate, data.today].find((date) => dates.includes(date)) ?? dates[0];
  const next = [data, calendarView, dates[0], focusable];
  if (next.every((value, i) => value === drawn[i])) return;
  drawn = next;

  $('calendar').classList.toggle('is-month', isMonth);
  $('weekday-row').hidden = !isMonth;
  $('period-title').textContent = periodTitle(dates);
  $('prev').setAttribute('aria-label', isMonth ? '이전 달' : '이전 주');
  $('next').setAttribute('aria-label', isMonth ? '다음 달' : '다음 주');
  for (const button of viewButtons) button.setAttribute('aria-pressed', String(button.dataset.view === calendarView));

  const names = shortNames(data.members);
  const focused = daysBody.contains(document.activeElement) ? document.activeElement.dataset.date : '';
  daysBody.replaceChildren(...weeks.map((week) => {
    const row = el('tr');
    row.setAttribute('role', 'row'); // 좁은 주 보기에서 display를 바꿔도 표로 읽히게 한다
    row.append(...week.map((date) => {
      const cell = el('td', date && dayColor(date));
      cell.setAttribute('role', 'gridcell');
      if (date) cell.append(dayButton(date, dayStates(date), names, date === focusable));
      return cell;
    }));
    return row;
  }));
  if (focused) dayButtonOf(focused)?.focus();

  const numbered = data.members.filter((m) => names.get(m.id) !== [...m.name][0]);
  $('short-names').hidden = numbered.length === 0;
  $('short-names').textContent = numbered.map((m) => `${names.get(m.id)} = ${m.name}`).join(', ');
}

const dayButtonOf = (date) => daysBody.querySelector(`[data-date="${date}"]`);

function dayButton(date, people, names, focusable) {
  const isMonth = calendarView === 'month';
  const relative = relativeDay(date, data.today);
  const button = el('button', 'day-btn');
  button.type = 'button';
  button.dataset.date = date;
  button.tabIndex = focusable ? 0 : -1;
  button.setAttribute('aria-haspopup', 'dialog');
  if (date === data.today) button.setAttribute('aria-current', 'date');
  button.setAttribute('aria-label', [
    longDate(date),
    ...(relative ? [relative] : []),
    ...(isHoliday(date) ? ['공휴일'] : []),
    ...people.map((p) => `${p.name} ${dayLabel(p)}`),
  ].join(', '));

  if (!isMonth) button.append(el('span', 'weekday', [weekday(date), relative].filter(Boolean).join(' · ')));
  button.append(el('span', 'day-number', String(Number(date.slice(8)))));
  if (isHoliday(date)) button.append(el('span', 'holiday-mark', '공휴일'));
  const chips = el('span', 'chips');
  chips.append(...people.map((person) => {
    const { symbol, label } = STATES[person.status];
    const chip = el('span', `chip ${stateClass(person.status)}`);
    const full = el('span', 'chip-full', `${person.name}: `);
    full.append(stateText('chip-state', person.status, isMonth ? label : dayLabel(person)));
    chip.append(full);
    if (isMonth) {
      const short = el('span', 'chip-short');
      short.append(el('span', `state-${person.status}`, symbol), names.get(person.id));
      chip.append(short);
    }
    return chip;
  }));
  button.append(chips);
  return button;
}

// ── 선택 창 ──
const PLAN_HINTS = {
  '': () => '표시는 선택입니다. 휴무로 표시해도 주 필수 횟수는 줄지 않습니다.',
  past: () => '지난 날의 일정은 바꿀 수 없습니다.',
  outside: () => '참여 기간이 아니어서 일정을 표시할 수 없습니다.',
  far: () => `일정은 ${data.settings.planDays}일 뒤까지만 표시할 수 있습니다.`,
  started: () => '시작 시각이 지나 오늘 일정은 바꿀 수 없습니다.',
  entered: () => '이미 입장해 오늘 일정은 바꿀 수 없습니다.',
};

const myPlan = (date) => data.plans.find((p) => p.date === date && p.memberId === data.me)?.status ?? '';

function renderDialog(dayStates) {
  if (!openDate) {
    if (dayDialog.open) dayDialog.close();
    return;
  }
  const date = openDate;
  const relative = relativeDay(date, data.today);
  $('day-title').textContent = relative ? `${relative}, ${longDate(date)}` : longDate(date);

  // 멤버를 적은 공휴일 줄은 그 멤버의 필수 횟수만 줄인다
  const reduced = data.holidays.filter((h) => h.date === date && h.memberId)
    .map((h) => data.members.find((m) => m.id === h.memberId)?.name).filter(Boolean);
  const notes = [
    ...(isHoliday(date) ? ['공휴일'] : []),
    ...(reduced.length ? [`필수 횟수 1회 차감: ${[...new Set(reduced)].join(', ')}`] : []),
  ];
  $('day-note').hidden = notes.length === 0;
  $('day-note').textContent = notes.join(' · ');

  const block = planBlock(myself(), date, data);
  const rows = dayStates(date).map((person) => {
    const row = el('li', '', `${person.name}: `);
    row.append(stateText(stateClass(person.status), person.status, dayLabel(person)));
    if (person.time && !person.leaveTime && date < data.today) row.append(el('span', 'empty', ' · 퇴장 미기록'));
    return row;
  });
  if (!rows.length && block) rows.push(el('li', 'empty', '기록이 없습니다'));
  $('day-list').hidden = rows.length === 0;
  $('day-list').replaceChildren(...rows);

  const chosen = myPlan(date);
  $('plan').hidden = block !== '';
  $('plan-clear').hidden = chosen === '';
  for (const button of planButtons) {
    const { status } = button.dataset;
    if (status) button.setAttribute('aria-pressed', String(status === chosen));
    // disabled로 바꾸면 키보드 포커스를 잃으므로 상태만 알리고 누름은 savePlan에서 막는다
    button.setAttribute('aria-disabled', String(savingPlan || pending !== null));
  }
  let hint = PLAN_HINTS[block]?.() ?? '';
  if (pending?.slow) hint = '입장 확인이 늦어지고 있습니다. 창을 닫으면 미트를 먼저 열 수 있습니다.';
  else if (pending && !block) hint = '입장을 기록하는 중입니다. 끝나면 바꿀 수 있습니다.';
  $('plan-hint').textContent = hint;
  renderStatus($('plan-status'), planNotice ? [planNotice] : []);

  if (!dayDialog.open) dayDialog.showModal();
  // 다시 받은 현황 때문에 누르던 버튼이 사라졌으면 포커스를 창 안에 남긴다
  else if (document.activeElement?.closest('[hidden]')) $('day-title').focus();
}

function openDay(date) {
  openDate = date;
  focusDate = date;
  if (!savingPlan) planNotice = null;
  render();
}

function closeDay() {
  const date = openDate;
  openDate = '';
  if (!savingPlan) planNotice = null;
  render();
  (dayButtonOf(date) ?? daysBody.querySelector('[tabindex="0"]'))?.focus();
}

function renderPanels(view) {
  const visible = view === 'home' && data !== null;
  $('panels').hidden = !visible;
  $('warnings').hidden = !visible || data.warnings.length === 0;
  if (!visible) openDate = '';
  const dayStates = visible ? createDayLookup(data) : null;
  if (visible) renderCalendar(dayStates);
  renderDialog(dayStates);
  if (!visible) return;

  $('week-note').textContent = weekNote();
  const people = new Map(summarize(data).map((person) => [person.id, person]));
  const roster = rosterOf(data);
  // 참여가 끝난 멤버도 정산할 벌금이 남았으면 맨 아래에 보여 준다
  const ended = data.members.filter((m) => people.get(m.id)?.balance > 0 && !roster.includes(m));
  // 다시 그려도 펼쳐 둔 내역은 유지한다
  const list = $('roster');
  const opened = new Set([...list.querySelectorAll('details[open]')].map((d) => d.dataset.id));
  list.replaceChildren(...[...roster, ...ended]
    .map((member) => rosterRow(member, people.get(member.id), opened.has(member.id))));

  const { weeklyRequired, lateFee, absentFee } = data.settings;
  $('rule-week').textContent = `주 ${weeklyRequired}회 참여(공휴일 제외), 1회 휴무 가능`;
  $('rule-fine').textContent = `지각 ${won(lateFee)} / 결석 ${won(absentFee)}`;

  $('warning-list').replaceChildren(...data.warnings.map((text) => el('li', '', text)));
}

// 이번 주의 기간과 필수 횟수
function weekNote() {
  const week = weekStart(data.today);
  const required = requiredCount({ id: '' }, week, data);
  const reduced = data.settings.weeklyRequired - required;
  return `이번 주 ${shortDate(week)}–${shortDate(addDays(week, 6))} · ${required}회 참여${reduced ? ` (공휴일 ${reduced}일 제외)` : ''}`;
}

function weekStats({ count, required, late, absent, off }) {
  const stats = el('ul', 'week-stats');
  stats.append(...[
    ['참석', `${count}/${required}회`, ''],
    ['지각', `${late}회`, ''],
    ['결석', `${absent}회`, absent ? 'state-absent' : ''],
    ['개인휴무', `${off}회`, ''],
  ].map(([label, value, className]) => {
    const item = el('li', '', `${label} `);
    item.append(el('span', className, value));
    return item;
  }));
  return stats;
}

function rosterRow(member, { active, week, items, balance }, open) {
  const item = el('li');
  item.classList.toggle('is-me', member.id === data.me);
  const row = el('div', 'roster-row');
  const fine = el('span', 'fine', '누적 벌금 ');
  fine.append(el('strong', '', won(Math.max(0, balance)))); // 낸 돈이 더 많아도 0원으로 보인다
  const ended = member.to && member.to < data.today;
  row.append(
    el('span', 'row-name', member.name),
    el('span', 'row-start', ended ? '참여 종료' : `시작 ${member.startTime}`),
    active ? weekStats(week) : el('span', 'week-stats'),
    fine,
  );
  const details = el('details');
  details.dataset.id = member.id;
  details.open = open;
  const summary = el('summary', '', '벌금 내역');
  summary.setAttribute('aria-label', `${member.name} 벌금 내역`);
  const list = el('ul', 'items');
  list.append(...items.map(fineItem));
  if (!items.length) list.append(el('li', '', '내역이 없습니다'));
  details.append(summary, list);
  item.append(row, details);
  return item;
}

function fineItem({ type, date, count, amount }) {
  const label = type === '결석' ? `${shortDate(date)} 주 결석 ${count}회` : `${shortDate(date)} ${type}`;
  const item = el('li');
  item.append(el('span', '', label), el('span', '', `${amount < 0 ? '-' : '+'}${won(Math.abs(amount))}`));
  return item;
}

// ── 가입과 로그인 ──
// problem: { text, input }. 있으면 보내지 않는다. onError는 오류를 알리고 포커스를 둘 입력란을 돌려준다
async function signIn({ problem, progress, send, onError }) {
  if (authProgress) return;
  if (problem) {
    notice = { text: problem.text, kind: 'error' };
    render();
    problem.input.focus();
    return;
  }

  const seq = ++requestSeq;
  let failedInput = null;
  authProgress = progress;
  notice = null;
  lastLoadAt = Date.now();
  render();
  try {
    const remember = rememberBoxes[0].checked;
    startSession(await send(remember), remember, seq);
    signingUp = false;
    settingPassword = false;
    idCheck = null;
    for (const input of [passwordInput, confirmInput, signupPassword, signupConfirm]) input.value = '';
  } catch (error) {
    notice = { text: error.message, kind: 'error' };
    failedInput = onError(error);
  }
  authProgress = '';
  render();
  // 입장 버튼에 포커스를 두면 Enter를 한 번 더 눌렀을 때 바로 입장되므로 날짜 줄에 둔다
  (failedInput ?? (currentView() === 'start' ? startSelect : $('date-line'))).focus();
}

const NO_INVITE = '초대 코드를 입력해 주세요. 단톡방의 초대 링크에 들어 있습니다.';
const inviteCode = () => invite || signupInvite.value.trim();
const mismatch = (input) => ({ text: '두 비밀번호가 다릅니다. 다시 확인해 주세요.', input });

function logIn() {
  const name = cleanId(nameInput.value);
  const password = passwordInput.value;
  const problem = () => {
    if (!name) return { text: '아이디를 입력해 주세요.', input: nameInput };
    if (passwordProblem(password)) return { text: passwordProblem(password), input: passwordInput };
    return settingPassword && confirmInput.value !== password ? mismatch(confirmInput) : null;
  };
  signIn({
    problem: problem(),
    progress: '로그인하고 있습니다.',
    send: (remember) => (settingPassword ? api.setPassword : api.login)(name, password, remember),
    onError(error) {
      if (error.code === 'NEED_PASSWORD') {
        settingPassword = true;
        notice.kind = 'info';
      }
      return settingPassword ? confirmInput : passwordInput;
    },
  });
}

function signUp() {
  const name = cleanId(signupName.value);
  const displayName = cleanId(signupDisplay.value);
  const password = signupPassword.value;
  const problem = () => {
    if (idProblem(name)) return { text: idProblem(name), input: signupName };
    if (passwordProblem(password)) return { text: passwordProblem(password), input: signupPassword };
    if (signupConfirm.value !== password) return mismatch(signupConfirm);
    if (nameProblem(displayName)) return { text: nameProblem(displayName), input: signupDisplay };
    return inviteCode() ? null : { text: NO_INVITE, input: signupInvite };
  };
  signIn({
    problem: problem(),
    progress: '아이디를 만들고 있습니다.',
    send: (remember) => api.signup(name, displayName, password, inviteCode(), remember),
    onError(error) {
      if (error.code === 'BAD_INVITE') return askInvite();
      if (error.code === 'ID_TAKEN') {
        idCheck = null; // 앞서 받은 "쓸 수 있는 아이디"가 남아 있으면 헷갈린다
        return signupName;
      }
      if (!error.rejected) {
        notice.text = '아이디가 만들어졌는지 확인하지 못했습니다. 같은 아이디와 비밀번호로 먼저 로그인해 보고, 안 되면 다시 만들어 주세요.';
        nameInput.value = name;
        return $('close-signup');
      }
      if (['BAD_NAME', 'NAME_TAKEN'].includes(error.code)) return signupDisplay;
      return error.code === 'BAD_ID' ? signupName : signupPassword;
    },
  });
}

// 링크의 코드가 바뀌었거나 틀렸으면 직접 넣을 수 있게 한다
function askInvite() {
  invite = '';
  return signupInvite;
}

// 편의 기능이다. 누르지 않아도 가입할 수 있고 겹치는지는 서버가 가입할 때 다시 본다
async function checkId() {
  const name = cleanId(signupName.value);
  const problem = idProblem(name) || (inviteCode() ? '' : NO_INVITE);
  if (problem) {
    idCheck = { text: problem, kind: 'error' };
    render();
    (idProblem(name) ? signupName : signupInvite).focus();
    return;
  }
  const check = { text: '확인하고 있습니다.', kind: 'info' };
  idCheck = check;
  render();
  let result;
  let failedInput = null;
  try {
    const { available } = await api.checkId(name, inviteCode());
    result = available
      ? { text: `${name}: 쓸 수 있는 아이디입니다.`, kind: 'ok' }
      : { text: `${name}: 이미 있는 아이디입니다.`, kind: 'error' };
  } catch (error) {
    result = { text: error.rejected ? error.message : '확인하지 못했습니다. 아이디를 만들 때 다시 확인합니다.', kind: 'error' };
    if (error.code === 'BAD_INVITE') failedInput = askInvite();
  }
  // 기다리는 사이 아이디를 고쳤거나 화면을 옮겼으면 버린다
  if (idCheck !== check) return;
  idCheck = result;
  render();
  failedInput?.focus();
}

function showSignup(open) {
  signingUp = open;
  settingPassword = false;
  idCheck = null;
  notice = null;
  for (const input of [confirmInput, signupPassword, signupConfirm]) input.value = '';
  render();
  (open ? signupName : nameInput).focus();
}

// 코드가 방문 기록이나 화면 공유에 남지 않게 주소 표시줄에서 지운다
function takeInvite() {
  const code = readInvite(location.hash);
  if (!code) return;
  invite = code;
  history.replaceState(history.state, '', location.pathname + location.search);
}

// 서버가 로그인을 거절한 경우. 저장한 값은 지우되, 미트 링크는 이 화면에서만 계속 쓸 수 있게 둔다
function expireSession(message) {
  const { token } = session;
  endSession();
  store.drop(token);
  notice = { text: message, kind: 'error' };
}

// ── 시작 시간 ──
function editStart(open) {
  editingStart = open;
  uncertainStart = '';
  notice = null;
  if (open) startSelect.value = myself().startTime;
  render();
  (open ? startSelect : $('edit-start')).focus();
}

async function saveStartTime() {
  if (savingStart) return;
  const seq = ++requestSeq;
  const startTime = startSelect.value;
  savingStart = true;
  uncertainStart = '';
  notice = null;
  render();
  try {
    const { data: next } = await api.setStartTime(session.token, startTime);
    applyData(next, seq);
    editingStart = false;
    notice = { text: '시작 시간을 저장했습니다.', kind: 'ok' };
  } catch (error) {
    if (error.code === 'AUTH_REQUIRED') {
      expireSession(`저장되지 않았습니다. ${error.message}`);
    } else {
      // 응답만 못 받았거나 다른 기기에서 정했을 수 있으므로 다시 받아 확인한다
      notice = {
        text: error.rejected ? error.message : '저장됐는지 확인하지 못했습니다. 이 화면이 그대로면 다시 눌러 주세요.',
        kind: 'error',
      };
      uncertainStart = error.rejected ? '' : startTime;
      needsReload = true;
    }
  }
  savingStart = false;
  render();
  if (currentView() === 'home') $('date-line').focus();
  settle();
}

// ── 현황 조회 ──
async function load() {
  if (!session || isBusy() || loading) return;
  const seq = ++requestSeq;
  needsReload = false;
  loading = true;
  loadError = '';
  lastLoadAt = Date.now();
  render();
  try {
    const result = await api.status(session.token);
    if (seq <= cancelledSeq) return;
    applyData(result.data, seq);
  } catch (error) {
    if (seq <= cancelledSeq) return;
    if (error.code === 'AUTH_REQUIRED') {
      // 그사이 보낸 요청이 있으면 그 요청도 같은 답을 받으므로 거기서 처리한다
      if (!isBusy()) expireSession(error.message);
    } else loadError = error.rejected ? error.message : '현황을 불러오지 못했습니다.';
  } finally {
    if (seq > cancelledSeq) loading = false;
    render();
    if (needsReload) settle(); // 이 조회를 기다리는 동안 다시 받을 일이 생겼다
  }
}

// 입장이나 저장이 끝날 때마다 부른다. 겹친 요청이 남아 있으면 마지막 요청이 끝날 때 처리한다
function settle() {
  followSignOut();
  if (needsReload) load();
}

// ── 일정 변경 ──
async function savePlan(status) {
  if (savingPlan || pending || !openDate) return;
  const date = openDate;
  if (leaving) needsReload = true; // 어느 응답이 최신 현황인지 알 수 없다
  const seq = ++requestSeq;
  savingPlan = true;
  planNotice = { text: '저장하고 있습니다.', kind: 'info' };
  let saved = false;
  render();
  try {
    // 저장했다는 응답을 받은 뒤에만 바뀐 상태를 보여 준다
    const { data: next } = await api.plan(session.token, date, status);
    applyData(next, seq);
    planNotice = null;
    saved = true;
  } catch (error) {
    if (error.code === 'AUTH_REQUIRED') {
      // 입장을 기록하는 중이면 그 요청도 같은 답을 받으므로 거기서 처리한다
      if (!pending) expireSession(`저장되지 않았습니다. ${error.message}`);
    } else {
      planNotice = {
        text: error.rejected
          ? `${longDate(date)} 일정이 저장되지 않았습니다. ${error.message}`
          : `${longDate(date)} 일정이 저장되지 않았을 수 있습니다. ${error.message} 표시를 확인하고 다시 눌러 주세요.`,
        kind: 'error',
      };
      needsReload = true;
    }
  }
  savingPlan = false;
  // 기다리는 사이 창을 닫았거나 다른 날을 열었으면 그대로 둔다
  if (saved && openDate === date) closeDay();
  else render();
  if (!session) nameInput.focus();
  settle();
}

// ── 달력 이동 ──
function showFrom(date) {
  shownDate = date === data.today ? '' : date;
}

function showMonth(month) {
  showFrom(data.today.startsWith(month) ? data.today : `${month}-01`);
}

// 이번 주면 오늘에 맞춰, 자정을 넘겨도 따라가게 한다
function showWeek(date) {
  showFrom(weekDates(date).includes(data.today) ? data.today : date);
}

function movePeriod(count) {
  if (calendarView === 'month') showMonth(shiftMonth(firstMonth(), count));
  else showWeek(addDays(weekDates(firstDate())[0], count * 7));
  focusDate = '';
  render();
}

function moveFocus(date) {
  if (calendarView === 'month') {
    if (!date.startsWith(firstMonth())) showMonth(date.slice(0, 7));
  } else showWeek(date);
  focusDate = date;
  render();
  dayButtonOf(date).focus();
}

// ── 입장 ──
async function enter() {
  if (pending) return;
  if (myEntry()) {
    openMeet();
    return;
  }
  // 저장 중인 일정이 있으면 어느 응답이 최신 현황인지 알 수 없어, 둘 다 끝난 뒤 다시 받는다
  if (savingPlan || leaving) needsReload = true;
  const attempt = { slow: false, autoMove: true, hadFocus: false };
  const seq = ++requestSeq;
  const startedAt = performance.now();
  pending = attempt;
  uncertain = false;
  notice = { text: '입장을 기록하고 있습니다.', kind: 'info' };
  render();
  const slowTimer = setTimeout(() => {
    attempt.slow = true;
    notice = { text: '아직 기록을 확인하지 못했습니다. 계속 기다리는 중입니다.', kind: 'info' };
    render();
  }, SLOW_MS);

  let move = false;
  try {
    const { checkin, data: next } = await api.checkin(session.token);
    clearTimeout(slowTimer);
    applyData(next, seq);
    const time = checkin.time.slice(0, 5);
    // 화면이 멈춰 있어 타이머가 늦게 돈 경우까지 시간으로 확인한다
    const inTime = !attempt.slow && performance.now() - startedAt < SLOW_MS;
    move = inTime && attempt.autoMove;
    notice = { text: `${time} 입장 기록됨`, kind: 'ok' };
    if (move) {
      render();
      await new Promise((resolve) => { setTimeout(resolve, MOVE_DELAY_MS); });
    }
    // 기다리는 사이 링크로 이미 열었으면 이동하지 않는다
    move &&= attempt.autoMove;
    if (myEntry()) notice = null; // 이제 현황에서 기록을 보여 준다
  } catch (error) {
    clearTimeout(slowTimer);
    if (error.code === 'AUTH_REQUIRED') {
      expireSession(`기록되지 않았습니다. ${error.message}`);
    } else if (error.rejected) {
      notice = { text: `기록되지 않았습니다. ${error.message}`, kind: 'error' };
      if (error.code === 'NEED_START_TIME') needsReload = true;
    } else {
      uncertain = true;
      notice = { text: '입장이 기록되지 않았을 수 있습니다. 다시 기록해도 첫 시각이 유지됩니다.', kind: 'error' };
    }
  }
  pending = null;
  render();
  if (attempt.hadFocus && document.activeElement === document.body) {
    (currentView() === 'login' ? nameInput : enterBtn).focus();
  }
  // 이동하는 중에는 다시 받지 않는다. 돌아오면 pageshow에서 받는다
  if (move && openMeet()) return;
  settle();
}

// ── 퇴장 ──
async function leave() {
  if (isBusy() || !myLeaveEntry()) return;
  const seq = ++requestSeq;
  leaving = true;
  notice = { text: '퇴장을 기록하고 있습니다.', kind: 'info' };
  render();
  try {
    const { data: next } = await api.leave(session.token);
    applyData(next, seq);
    notice = null; // 이제 현황에서 기록을 보여 준다
  } catch (error) {
    if (error.code === 'AUTH_REQUIRED') {
      // 그사이 보낸 다른 요청도 같은 답을 받으므로 거기서 처리한다
      if (!pending && !savingPlan) expireSession(`퇴장이 기록되지 않았습니다. ${error.message}`);
    } else {
      notice = {
        text: error.rejected
          ? `퇴장이 기록되지 않았습니다. ${error.message}`
          : '퇴장이 기록됐는지 확인하지 못했습니다. 퇴장 시각이 보이지 않으면 다시 눌러 주세요.',
        kind: 'error',
      };
      needsReload = true;
    }
  }
  leaving = false;
  render();
  settle();
}

function showDemoMove() {
  notice = { text: '체험 모드에서는 미트로 이동하지 않습니다.', kind: 'info' };
  render();
}

// 미트로 이동하면 true
function openMeet() {
  if (isDemo) {
    showDemoMove();
    return false;
  }
  const url = meetUrl();
  if (url) {
    location.assign(url);
    return true;
  }
  notice = { text: '미트 링크가 없습니다. 단톡방의 링크로 들어가 주세요.', kind: 'error' };
  render();
  return false;
}

// ── 이벤트 ──
enterBtn.addEventListener('click', enter);
leaveBtn.addEventListener('click', leave);

meetFirst.addEventListener('click', (event) => {
  if (pending) pending.autoMove = false; // 이미 열었으니 이 탭까지 이동하지 않는다
  if (isDemo) {
    event.preventDefault();
    showDemoMove();
  }
});

$('login-form').addEventListener('submit', (event) => {
  event.preventDefault();
  logIn();
});

$('signup-form').addEventListener('submit', (event) => {
  event.preventDefault();
  signUp();
});

$('start-form').addEventListener('submit', (event) => {
  event.preventDefault();
  saveStartTime();
});

$('edit-start').addEventListener('click', () => editStart(true));
$('start-cancel').addEventListener('click', () => editStart(false));

$('open-signup').addEventListener('click', () => showSignup(true));
$('close-signup').addEventListener('click', () => showSignup(false));
$('check-id').addEventListener('click', checkId);

signupName.addEventListener('input', () => {
  if (!idCheck) return;
  idCheck = null;
  render();
});

for (const box of rememberBoxes) {
  box.addEventListener('change', () => {
    for (const other of rememberBoxes) other.checked = box.checked;
  });
}

// 다른 아이디로 바꾸면 비밀번호를 정하는 단계도 다시 시작한다
nameInput.addEventListener('input', () => {
  if (!settingPassword) return;
  settingPassword = false;
  confirmInput.value = '';
  notice = null;
  render();
});

$('logout').addEventListener('click', () => {
  endSession();
  store.clear();
  notice = { text: '로그아웃했습니다.', kind: 'info' };
  render();
  nameInput.focus();
});

$('prev').addEventListener('click', () => movePeriod(-1));
$('next').addEventListener('click', () => movePeriod(1));

$('go-today').addEventListener('click', () => {
  shownDate = '';
  focusDate = '';
  render();
});

for (const button of viewButtons) {
  button.addEventListener('click', () => {
    // 월 보기에서 고른 날짜가 있으면 그 주를 연다
    if (data && calendarView === 'month' && button.dataset.view === 'week' && focusDate.startsWith(firstMonth())) {
      showWeek(focusDate);
    }
    calendarView = button.dataset.view;
    render();
  });
}

daysBody.addEventListener('click', (event) => {
  const button = event.target.closest('.day-btn');
  if (button) openDay(button.dataset.date);
});

const KEY_DAYS = {
  week: { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -1, ArrowDown: 1 }, // 휴대폰 너비에서는 세로로 쌓인다
  month: { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 },
};

daysBody.addEventListener('keydown', (event) => {
  const { date } = event.target.dataset;
  const days = KEY_DAYS[calendarView][event.key];
  if (!date || !days || event.altKey || event.ctrlKey || event.metaKey) return;
  event.preventDefault();
  moveFocus(addDays(date, days));
});

for (const button of planButtons) {
  button.addEventListener('click', () => savePlan(button.dataset.status));
}

$('day-close').addEventListener('click', closeDay);

// Esc로 닫은 경우. 화면에서 닫았으면 openDate가 이미 비어 있다
dayDialog.addEventListener('close', () => {
  if (openDate && !dayDialog.open) closeDay();
  // 로그인이 풀려 닫혔으면 돌아갈 날짜 칸이 없다
  else if (!session) nameInput.focus();
});

// 창 안에서 누른 채 밖으로 끌고 나간 것은 바깥을 누른 것으로 보지 않는다
let pressedOutside = false;
dayDialog.addEventListener('pointerdown', (event) => { pressedOutside = event.target === dayDialog; });
dayDialog.addEventListener('click', (event) => {
  if (event.target === dayDialog && pressedOutside) closeDay();
});

$('reload').addEventListener('click', () => load());

// 미트에서 뒤로 가기로 돌아온 경우
window.addEventListener('pageshow', (event) => {
  if (!event.persisted) return;
  followSignOut();
  load();
});

window.addEventListener('storage', followSignOut);

// 열어 둔 화면에서 초대 링크를 누른 경우
window.addEventListener('hashchange', () => {
  takeInvite();
  render();
});

document.addEventListener('visibilitychange', () => {
  if (document.hidden) return;
  followSignOut();
  if (isStale() || Date.now() - lastLoadAt > REFRESH_GAP_MS) load();
});

// 켜 둔 채 자정이 지나면 새 날짜의 현황으로 바꾼다
setInterval(() => {
  if (!document.hidden && isStale()) load();
}, 60000);

// ── 시작 ──
$('legend').append(...Object.entries(STATES).map(([status, { symbol, label }]) => {
  const item = el('li', '', label);
  item.prepend(el('span', `state-${status}`, symbol));
  return item;
}));
startSelect.append(...START_TIMES.map((time) => new Option(time, time, time === DEFAULT_START_TIME, time === DEFAULT_START_TIME)));
takeInvite();
if (isDemo) {
  signupInvite.value = DEMO_INVITE;
  nameInput.value = DEMO_NAME;
  passwordInput.value = DEMO_PASSWORD;
  // 브라우저에 저장된 실제 비밀번호를 채우거나 체험용을 저장하지 않게 한다
  $('login-form').autocomplete = 'off';
  $('signup-form').autocomplete = 'off';
  $('login-demo-hint').textContent = '체험용 아이디와 비밀번호를 미리 채웠습니다. 아이디를 C로 바꾸면 비밀번호가 초기화된 경우를 볼 수 있습니다.';
}
render();
if (isConfigured) load();
