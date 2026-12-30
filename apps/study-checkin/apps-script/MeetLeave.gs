/**
 * 구글 미트 기록에서 나간 시각을 읽어 '입장' 시트의 퇴장시각 칸에 적는다.
 * 페이지 서버(Code.gs)와 다른 Apps Script 프로젝트에 둔다. 여기가 멈춰도 페이지와 퇴장 버튼은 그대로 동작한다.
 *
 * 준비: 스크립트 속성 SHEET_ID에 시트 ID를 넣고, 미트 API를 켠 클라우드 프로젝트에 연결한 뒤 install()을 한 번 실행한다.
 * '구글계정' 시트의 멤버ID 칸이 비어 있는 사람은 기록하지 않는다.
 */

const TIME_ZONE = 'Asia/Seoul';
const API = 'https://meet.googleapis.com/v2/';
const DAY_MS = 24 * 60 * 60 * 1000;
const LOOK_BACK_DAYS = 3; // 며칠 멈췄다가 다시 켜져도 채울 수 있게
const EVERY_MINUTES = 5;
const NIGHT_ENDS = '06:00'; // 이 시각 전은 전날 스터디로 본다
const OPENS = '18:00';
const ACCOUNTS = '구글계정';
const ACCOUNT_HEADER = ['구글ID', '구글이름', '멤버ID'];
const LEAVE_COLUMN = 6; // 입장 시트의 퇴장시각

/** 처음 한 번 실행한다. 시트를 준비하고 지금까지의 기록을 채운 뒤 자동 실행을 켠다. */
function install() {
  recordLeaves();
  ScriptApp.getProjectTriggers()
    .filter(function (trigger) { return trigger.getHandlerFunction() === 'run'; })
    .forEach(function (trigger) { ScriptApp.deleteTrigger(trigger); });
  ScriptApp.newTrigger('run').timeBased().everyMinutes(EVERY_MINUTES).create();
}

/** 자동 실행. 스터디가 없는 낮에는 아무것도 하지 않는다. 오류가 나면 구글이 메일로 알려 준다. */
function run() {
  const time = clock_(currentMs_()).time;
  if (time >= NIGHT_ENDS && time < OPENS) return;
  recordLeaves();
}

/** 적은 줄 수를 돌려준다. 몇 번 실행해도 결과가 같다. */
function recordLeaves() {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(1000)) return 0;
  try {
    const book = SpreadsheetApp.openById(PropertiesService.getScriptProperties().getProperty('SHEET_ID'));
    const people = readPeople_(meetingCode_(book));
    const members = matchMembers_(book, people);
    return writeLeaves_(book, people, members);
  } finally {
    lock.releaseLock();
  }
}

// ── 미트 기록 ──

/** 날짜와 구글ID별로 마지막에 나간 시각(ms). 아직 회의에 있으면 endMs가 null이다. */
function readPeople_(code) {
  const since = new Date(currentMs_() - LOOK_BACK_DAYS * DAY_MS).toISOString();
  const filter = 'space.meeting_code = "' + code + '" AND start_time >= "' + since + '"';
  const people = {};
  list_('conferenceRecords', 'conferenceRecords', filter).forEach(function (record) {
    list_(record.name + '/participants', 'participants', '').forEach(function (participant) {
      const user = participant.signedinUser; // 로그인하지 않고 들어온 사람은 누구인지 알 수 없다
      if (!user || !user.user || !participant.earliestStartTime) return;
      const date = studyDate_(new Date(participant.earliestStartTime).getTime());
      const key = date + ' ' + user.user;
      const endMs = participant.latestEndTime ? new Date(participant.latestEndTime).getTime() : null;
      const before = people[key];
      // 방이 비었다가 다시 열리면 회의가 여러 개로 나뉜다. 한 곳에라도 있으면 아직 나가지 않은 것이다
      const last = !before ? endMs
        : before.endMs === null || endMs === null ? null : Math.max(before.endMs, endMs);
      people[key] = { date: date, googleId: user.user, googleName: user.displayName || '', endMs: last };
    });
  });
  return Object.keys(people).map(function (key) { return people[key]; });
}

function list_(path, field, filter) {
  const items = [];
  let pageToken = '';
  do {
    const query = ['pageSize=100'];
    if (filter) query.push('filter=' + encodeURIComponent(filter));
    if (pageToken) query.push('pageToken=' + encodeURIComponent(pageToken));
    const response = UrlFetchApp.fetch(API + path + '?' + query.join('&'), {
      headers: { Authorization: 'Bearer ' + ScriptApp.getOAuthToken() },
    });
    const body = JSON.parse(response.getContentText());
    items.push.apply(items, body[field] || []);
    pageToken = body.nextPageToken || '';
  } while (pageToken);
  return items;
}

// ── 시트 ──

/** 설정 시트에서 미트링크 칸만 읽는다. */
function meetingCode_(book) {
  const sheet = book.getSheetByName('설정');
  const row = column_(sheet, 1).indexOf('미트링크') + 2;
  const link = row < 2 ? '' : String(sheet.getRange(row, 2, 1, 1).getDisplayValues()[0][0]);
  const match = /^https:\/\/meet\.google\.com\/([a-z]{3}-[a-z]{4}-[a-z]{3})\b/.exec(link.trim());
  if (!match) throw new Error('설정 시트의 미트링크를 확인해 주세요');
  return match[1];
}

/** 구글ID별 멤버ID. 처음 보는 구글 계정은 멤버ID를 비운 채 적어 두고 사람이 채우게 한다. */
function matchMembers_(book, people) {
  let sheet = book.getSheetByName(ACCOUNTS);
  if (!sheet) {
    sheet = book.insertSheet(ACCOUNTS);
    writeText_(sheet, 1, 1, ACCOUNT_HEADER);
    sheet.setFrozenRows(1);
  }
  const ids = column_(sheet, 1);
  const memberIds = column_(sheet, 3);
  const members = {};
  ids.forEach(function (id, i) { members[id] = memberIds[i] || ''; });
  people.forEach(function (person) {
    if (members[person.googleId] !== undefined) return;
    members[person.googleId] = '';
    writeText_(sheet, sheet.getLastRow() + 1, 1, [person.googleId, person.googleName, '']);
  });
  return members;
}

function writeLeaves_(book, people, members) {
  const sheet = book.getSheetByName('입장');
  const dates = column_(sheet, 1);
  const memberIds = column_(sheet, 2);
  const times = column_(sheet, 3);
  const leaves = column_(sheet, LEAVE_COLUMN);
  let count = 0;
  people.forEach(function (person) {
    const memberId = members[person.googleId];
    if (!memberId || person.endMs === null) return;
    // 화면은 하루에 가장 이른 입장 줄만 쓰므로 그 줄에 적는다
    const index = dates.map(function (date, i) { return i; })
      .filter(function (i) { return dates[i] === person.date && memberIds[i] === memberId && /^\d\d:\d\d/.test(times[i]); })
      .sort(function (a, b) { return times[a] < times[b] ? -1 : 1; })[0];
    if (index === undefined) return;
    // 스터디 전에 같은 방을 잠깐 쓴 기록은 퇴장이 아니다
    if (person.endMs <= new Date(person.date + 'T' + times[index].slice(0, 5) + ':00+09:00').getTime()) return;
    const time = clock_(person.endMs).time;
    if (leaves[index] === time) return;
    writeText_(sheet, index + 2, LEAVE_COLUMN, [time]);
    leaves[index] = time;
    count += 1;
  });
  return count;
}

/** 머리글을 뺀 한 열을 화면에 보이는 글자로 읽는다. */
function column_(sheet, column) {
  const count = sheet.getLastRow() - 1;
  if (count < 1) return [];
  return sheet.getRange(2, column, count, 1).getDisplayValues()
    .map(function (row) { return String(row[0]).trim(); });
}

/** 구글 이름은 다른 사람이 정한 글자라 수식으로 읽히지 않게 일반 텍스트로 적는다. */
function writeText_(sheet, row, column, values) {
  if (row > sheet.getMaxRows()) sheet.insertRowsAfter(sheet.getMaxRows(), 1);
  sheet.getRange(row, column, 1, values.length).setNumberFormat('@').setValues([values]);
}

// ── 시각 ──

function clock_(ms) {
  const date = new Date(ms);
  return {
    date: Utilities.formatDate(date, TIME_ZONE, 'yyyy-MM-dd'),
    time: Utilities.formatDate(date, TIME_ZONE, 'HH:mm:ss'),
  };
}

/** 새벽에 들어온 사람은 전날 스터디에 온 것으로 본다. */
function studyDate_(ms) {
  const now = clock_(ms);
  return now.time < NIGHT_ENDS ? clock_(ms - DAY_MS).date : now.date;
}

/** 테스트에서는 이 함수를 바꿔 시각을 고정한다. */
function currentMs_() {
  return Date.now();
}
