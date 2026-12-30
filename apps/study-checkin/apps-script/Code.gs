/**
 * 스터디 입장 체크 서버(Google Apps Script).
 * 구글 시트의 확장 프로그램 → Apps Script에 붙여 넣고 setup()을 한 번 실행한다.
 * 미트 링크와 초대코드는 이 파일이 아니라 '설정' 시트에 둔다. 비밀 키는 setup()이 스크립트 속성에 만든다.
 * 벌금은 여기서 계산하지 않는다. 화면의 logic.js가 계산한다.
 *
 * 이 스크립트가 붙어 있는 시트에만 접근하도록 권한을 줄인다.
 * @OnlyCurrentDoc
 */

const TIME_ZONE = 'Asia/Seoul';
const LOCK_WAIT_MS = 5000;
const MEET_PREFIX = 'https://meet.google.com/';
const ADJUSTMENT_TYPES = ['납부', '면제', '이월'];
const PLAN_STATUSES = ['참석', '휴무'];
const LEAVE_UNTIL = '06:00'; // 이 시각 전에 누른 퇴장은 어제 입장에도 적을 수 있다
const PLAN_DAYS = 60; // 오늘부터 며칠 뒤까지 일정을 바꿀 수 있는지
const DAY_MS = 24 * 60 * 60 * 1000;
const LONG_TOKEN_MS = 90 * DAY_MS; // 자동 로그인
const SHORT_TOKEN_MS = DAY_MS / 2;
const MAX_FAILURES = 5;
const BLOCK_SECONDS = 600;
const ID_PATTERN = /^[가-힣A-Za-z0-9_-]{2,12}$/;
const NAME_PATTERN = /^[가-힣A-Za-z0-9_-]{1,12}$/;
const FIRST_START_MINUTES = 18 * 60;
const LAST_START_MINUTES = 22 * 60;
const MIN_INVITE_LENGTH = 8;
const MAX_INVITE_FAILURES = 20; // INVITE_WINDOW_MS마다 받는 서로 다른 틀린 코드의 수
const INVITE_WINDOW_MS = 60 * 1000;
const SECRET_PROPERTY = 'SECRET_KEY';
// 비밀번호 칸에 저장하는 값: 솔트.HMAC-SHA256
const PASSWORD_PATTERN = /^[0-9a-f]{32}\.[\w-]{43}=?$/;

const HEADERS = {
  '멤버': ['멤버ID', '아이디', '시작시각', '참여시작일', '참여종료일', '비밀번호', '이름'],
  '입장': ['날짜', '멤버ID', '입장시각', '시작시각', '메모', '퇴장시각'],
  '일정': ['날짜', '멤버ID', '상태', '변경시각'],
  '벌금조정': ['날짜', '멤버ID', '종류', '금액', '메모'],
  '공휴일': ['날짜', '멤버ID', '메모'],
  '설정': ['항목', '값'],
};

const DEFAULT_SETTINGS = [
  ['미트링크', ''],
  ['정산시작일', ''],
  ['주필수횟수', '4'],
  ['지각벌금', '500'],
  ['결석벌금', '700'],
  ['지각유예분', '0'],
  ['입장가능시각', '18:00'],
];

// ── 처음 한 번 실행 ──

/** 없는 시트와 비밀 키만 만든다. 이미 있는 것은 건드리지 않는다. */
function setup() {
  const book = SpreadsheetApp.getActiveSpreadsheet();
  Object.keys(HEADERS).forEach(function (name) {
    if (book.getSheetByName(name)) return;
    const sheet = book.insertSheet(name);
    const rows = [HEADERS[name]];
    if (name === '설정') rows.push(...DEFAULT_SETTINGS, ['초대코드', randomText_().slice(0, 16)]);
    // 날짜와 시각이 자동으로 바뀌지 않도록 일반 텍스트 서식을 먼저 지정한다
    sheet.getRange(1, 1, sheet.getMaxRows(), HEADERS[name].length).setNumberFormat('@');
    sheet.getRange(1, 1, rows.length, HEADERS[name].length).setValues(rows);
    sheet.setFrozenRows(1);
  });
  const properties = PropertiesService.getScriptProperties();
  if (!properties.getProperty(SECRET_PROPERTY)) {
    properties.setProperty(SECRET_PROPERTY, randomText_() + randomText_());
  }
}

// ── 요청 처리 ──

function doGet() {
  return ContentService.createTextOutput('스터디 입장 체크 서버입니다. 입장은 스터디 페이지에서 해 주세요.');
}

function doPost(e) {
  let result;
  try {
    result = handle_(e);
  } catch (error) {
    if (error && error.apiCode) {
      result = { ok: false, error: { code: error.apiCode, message: error.message } };
    } else {
      console.error(error);
      result = { ok: false, error: { code: 'SERVER_ERROR', message: '서버 오류가 났습니다.' } };
    }
  }
  return ContentService.createTextOutput(JSON.stringify(result))
    .setMimeType(ContentService.MimeType.JSON);
}

function handle_(e) {
  const request = parseRequest_(e);
  const book = SpreadsheetApp.getActiveSpreadsheet();
  const now = currentTime_();
  if (request.action === 'checkId') return { ok: true, available: isIdAvailable_(book, request, now) };
  if (['login', 'setPassword', 'signup'].indexOf(request.action) >= 0) {
    const login = request.action === 'signup' ? signUp_(book, request, now) : login_(book, request, now);
    return {
      ok: true,
      token: createToken_(login.account, now, request.remember === true),
      data: readData_(book, login.members, login.account.member, now),
    };
  }

  // 토큰이 맞기 전에는 어떤 데이터도 돌려주지 않는다
  let members = readMembers_(book);
  let member = authenticate_(members, request.token, now).member;
  const result = { ok: true };
  if (request.action === 'checkin') {
    result.checkin = checkIn_(book, member, now);
  } else if (request.action === 'leave') {
    result.leave = leave_(book, member, now);
  } else if (request.action === 'plan') {
    result.plan = changePlan_(book, member, request.date, request.status, now);
  } else if (request.action === 'setStartTime') {
    members = setStartTime_(book, request, now);
    member = authenticate_(members, request.token, now).member;
  } else if (request.action !== 'status') {
    throw fail_('BAD_REQUEST', '알 수 없는 요청입니다.');
  }
  result.data = readData_(book, members, member, now);
  return result;
}

function parseRequest_(e) {
  let request = null;
  try {
    request = JSON.parse(e.postData.contents);
  } catch (error) {
    // 아래에서 형식 오류로 처리한다
  }
  if (!request || typeof request !== 'object') throw fail_('BAD_REQUEST', '요청 형식이 잘못되었습니다.');
  return request;
}

function withLock_(action) {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(LOCK_WAIT_MS)) {
    throw fail_('BUSY', '다른 요청을 처리하고 있습니다. 잠시 뒤 다시 눌러 주세요.');
  }
  try {
    return action();
  } finally {
    lock.releaseLock();
  }
}

// ── 가입 ──

/** 초대 코드가 맞을 때만 아이디가 있는지 알려 준다. */
function isIdAvailable_(book, request, now) {
  checkInvite_(readRawSettings_(book), request.invite, now);
  return !readMembers_(book).loginIds[idKey_(readNewId_(request.name))];
}

/** 겹치는 아이디와 이름 확인, 추가를 잠금 안에서 한 번에 처리해, 동시에 가입해도 하나만 만든다. */
function signUp_(book, request, now) {
  const raw = readRawSettings_(book);
  checkInvite_(raw, request.invite, now);
  const loginId = readNewId_(request.name);
  const name = readNewName_(request.displayName);
  const password = readPassword_(request.password);
  readSettings_(book, raw, []); // 설정이 잘못됐으면 줄을 추가하기 전에 멈춘다
  return withLock_(function () {
    const before = readMembers_(book);
    if (before.loginIds[idKey_(loginId)]) throw fail_('ID_TAKEN', '이미 있는 아이디입니다. 다른 아이디를 입력해 주세요.');
    if (before.names[idKey_(name)]) throw fail_('NAME_TAKEN', '이미 있는 이름입니다. 구분할 수 있게 다르게 적어 주세요.');
    const id = nextMemberId_(book);
    appendText_(getSheet_(book, '멤버'), [id, loginId, '', now.date, '', createStored_(id, password), name]);
    SpreadsheetApp.flush();
    CacheService.getScriptCache().remove(loginKey_(loginId));
    const members = readMembers_(book);
    return { members: members, account: findAccount_(members, id) };
  });
}

/**
 * 누가 보냈는지 알 수 없어 틀린 횟수를 모두 합쳐 센다. 대신 1분 단위로만 막고,
 * 같은 틀린 코드는 한 번만 세어 잘못된 링크로 되풀이해 누른 사람 때문에 막히지 않게 한다.
 * 로그인을 기다리게 하지 않으려고 잠금 없이 센다. 동시에 보내면 조금 더 시도할 수 있다.
 */
function checkInvite_(raw, value, now) {
  const cache = CacheService.getScriptCache();
  const countKey = 'invite:' + Math.floor(now.ms / INVITE_WINDOW_MS);
  const failures = Number(cache.get(countKey)) || 0;
  if (failures >= MAX_INVITE_FAILURES) {
    throw fail_('TOO_MANY_ATTEMPTS', '틀린 초대 코드가 많아 가입을 잠시 막았습니다. 1분 뒤에 다시 시도해 주세요.');
  }
  const code = normalizeText_(value).trim();
  const expected = inviteCode_(raw);
  if (expected.length >= MIN_INVITE_LENGTH && isSame_(code, expected)) return;
  const seenKey = countKey + ':' + hmac_(['invite', code]);
  if (!cache.get(seenKey)) {
    cache.put(seenKey, '1', 2 * INVITE_WINDOW_MS / 1000);
    cache.put(countKey, String(failures + 1), 2 * INVITE_WINDOW_MS / 1000);
  }
  throw fail_('BAD_INVITE', '초대 코드가 맞지 않습니다. 단톡방의 초대 링크를 확인해 주세요.');
}

function inviteCode_(raw) {
  return normalizeText_(String(raw['초대코드'] ? raw['초대코드'].value : '')).trim();
}

function readNewId_(value) {
  const loginId = normalizeText_(value).trim();
  if (!ID_PATTERN.test(loginId)) {
    throw fail_('BAD_ID', '아이디는 한글, 영문, 숫자, _, -로 2~12자로 입력해 주세요.');
  }
  return loginId;
}

function readNewName_(value) {
  const name = normalizeText_(value).trim();
  if (!NAME_PATTERN.test(name)) {
    throw fail_('BAD_NAME', '이름은 한글, 영문, 숫자, _, -로 1~12자로 입력해 주세요.');
  }
  return name;
}

/** 줄을 지운 옛 멤버의 기록이 새 멤버에게 붙지 않도록 다른 시트에 남은 ID도 피한다. */
function nextMemberId_(book) {
  let last = 0;
  Object.keys(HEADERS).forEach(function (name) {
    const column = HEADERS[name].indexOf('멤버ID');
    if (column < 0) return;
    readRows_(book, name).forEach(function (row) {
      const match = /^m(\d{1,9})$/i.exec(String(row.values[column]).trim());
      if (match) last = Math.max(last, Number(match[1]));
    });
  });
  return 'm' + (last + 1);
}

/** 본인이 언제든 바꿀 수 있다. 입장 줄에는 그때의 시작 시간이 남아 지난 지각은 바뀌지 않는다. */
function setStartTime_(book, request, now) {
  if (!isStartTime_(request.startTime)) {
    throw fail_('BAD_REQUEST', '시작 시간은 18:00부터 22:00까지 10분 단위로 골라 주세요.');
  }
  return withLock_(function () {
    const account = authenticate_(readMembers_(book), request.token, now);
    writeText_(getSheet_(book, '멤버'), account.row, HEADERS['멤버'].indexOf('시작시각') + 1, [request.startTime]);
    SpreadsheetApp.flush();
    return readMembers_(book);
  });
}

function isStartTime_(value) {
  if (typeof value !== 'string' || !/^\d{2}:\d0$/.test(value) || parseTime_(value) !== value) return false;
  const minutes = Number(value.slice(0, 2)) * 60 + Number(value.slice(3));
  return minutes >= FIRST_START_MINUTES && minutes <= LAST_START_MINUTES;
}

function requireStartTime_(member) {
  if (!member.startTime) throw fail_('NEED_START_TIME', '시작 시간을 먼저 정해 주세요.');
}

// ── 로그인 ──

/**
 * login: 비밀번호를 확인한다. 총무가 비밀번호 칸을 비웠으면 NEED_PASSWORD로 답한다.
 * setPassword: 비밀번호 칸이 비었을 때만 정한다. 이미 있으면 login과 똑같이 확인만 한다.
 * 시도 횟수를 동시에 우회하거나 비밀번호를 두 번 정하지 못하게 모두 잠금 안에서 처리한다.
 */
function login_(book, request, now) {
  const loginId = normalizeText_(request.name).trim();
  if (!loginId) throw fail_('BAD_REQUEST', '아이디를 입력해 주세요.');
  const password = readPassword_(request.password);
  return withLock_(function () {
    const members = readMembers_(book);
    if (members.duplicates[idKey_(loginId)]) {
      throw fail_('DUPLICATE_NAME', '같은 아이디가 둘 이상 등록되어 로그인할 수 없습니다. 총무에게 알려 주세요.');
    }
    const account = members.accounts.find(function (a) { return idKey_(a.loginId) === idKey_(loginId); });
    const usable = account && !isEnded_(account, now);
    const cache = CacheService.getScriptCache();
    const cacheKey = loginKey_(loginId);

    if (usable && !account.stored) {
      requireValidRow_(account);
      if (request.action !== 'setPassword') {
        throw fail_('NEED_PASSWORD', '비밀번호가 초기화되었습니다. 새로 쓸 비밀번호를 한 번 더 입력해 주세요.');
      }
      account.stored = createStored_(account.member.id, password);
      writeText_(getSheet_(book, '멤버'), account.row, HEADERS['멤버'].indexOf('비밀번호') + 1, [account.stored]);
      SpreadsheetApp.flush();
    } else {
      const failures = Number(cache.get(cacheKey)) || 0;
      if (failures >= MAX_FAILURES) {
        throw fail_('TOO_MANY_ATTEMPTS', '여러 번 틀려 잠시 막았습니다. 10분 뒤에 다시 시도해 주세요.');
      }
      // 등록되지 않은 아이디도 똑같이 세고 똑같이 답해, 아이디가 있는지 드러나지 않게 한다
      if (!usable || !checkPassword_(account, password)) {
        cache.put(cacheKey, String(failures + 1), BLOCK_SECONDS);
        throw fail_('BAD_LOGIN', '아이디 또는 비밀번호가 맞지 않습니다.');
      }
    }
    cache.remove(cacheKey);
    requireValidRow_(account);
    return { members: members, account: account };
  });
}

function loginKey_(loginId) {
  return 'login:' + hmac_(['name', idKey_(loginId)]);
}

function readPassword_(value) {
  const password = normalizeText_(value);
  if (password.length < 4 || password.length > 64) {
    throw fail_('BAD_PASSWORD', '비밀번호는 4~64자로 입력해 주세요.');
  }
  return password;
}

/** 비밀번호 칸에 저장할 값 */
function createStored_(memberId, password) {
  const salt = randomText_();
  return salt + '.' + hashPassword_(memberId, salt, password);
}

function checkPassword_(account, password) {
  if (!PASSWORD_PATTERN.test(account.stored)) return false;
  const parts = account.stored.split('.');
  return isSame_(parts[1], hashPassword_(account.member.id, parts[0], password));
}

function hashPassword_(memberId, salt, password) {
  return hmac_(['password', memberId, salt, password]);
}

/** 토큰은 '멤버ID.만료시각(ms).서명'. 서명에 비밀번호 칸을 넣어, 초기화하면 옛 토큰이 무효가 된다. */
function createToken_(account, now, remember) {
  const expires = now.ms + (remember ? LONG_TOKEN_MS : SHORT_TOKEN_MS);
  return account.member.id + '.' + expires + '.' + signToken_(account, expires);
}

function signToken_(account, expires) {
  return hmac_(['token', account.member.id, expires, account.stored]);
}

/** 토큰의 계정을 돌려준다. 요청에 적힌 다른 멤버 정보는 보지 않는다. */
function authenticate_(members, token, now) {
  const match = /^(.+)\.(\d{1,15})\.([\w=-]+)$/.exec(typeof token === 'string' ? token : '');
  const account = match && findAccount_(members, match[1]);
  const valid = account && account.stored && Number(match[2]) > now.ms && !isEnded_(account, now)
    && isSame_(match[3], signToken_(account, Number(match[2])));
  if (!valid) throw fail_('AUTH_REQUIRED', '다시 로그인해 주세요.');
  requireValidRow_(account);
  return account;
}

function findAccount_(members, id) {
  return members.accounts.find(function (a) { return a.member.id === id; });
}

/** 잘못 적은 줄의 종료일은 믿지 않는다. 본인 확인 뒤 requireValidRow_에서 알린다. */
function isEnded_(account, now) {
  return account.valid && Boolean(account.member.to) && account.member.to < now.date;
}

/** 본인인 것을 확인한 뒤에 부른다. 시작시각이 빈 줄은 잘못된 줄이 아니다. */
function requireValidRow_(account) {
  if (!account.valid) {
    throw fail_('MEMBER_ROW_INVALID', '멤버 시트에 내 정보가 잘못 적혀 있습니다. 총무에게 확인해 달라고 알려 주세요.');
  }
}

/** 값의 경계가 섞이지 않도록 배열을 JSON으로 바꿔 서명한다. */
function hmac_(parts) {
  const secret = PropertiesService.getScriptProperties().getProperty(SECRET_PROPERTY);
  if (!secret) throw fail_('NOT_CONFIGURED', '서버 설정이 끝나지 않았습니다.');
  return Utilities.base64EncodeWebSafe(
    Utilities.computeHmacSha256Signature(JSON.stringify(parts), secret, Utilities.Charset.UTF_8));
}

/** 걸리는 시간으로 일치한 길이가 드러나지 않게 끝까지 비교한다. */
function isSame_(a, b) {
  let diff = a.length ^ b.length;
  for (let i = 0; i < a.length; i += 1) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

function randomText_() {
  return Utilities.getUuid().replace(/-/g, '');
}

/** 기기마다 다를 수 있는 한글 조합 방식을 통일한다. */
function normalizeText_(value) {
  return typeof value === 'string' ? value.normalize('NFC') : '';
}

/** 대소문자만 다른 아이디나 이름을 같은 것으로 본다. 앞의 글자는 객체의 기본 속성과 겹치지 않게 한다. */
function idKey_(name) {
  return 'name:' + name.toLowerCase();
}

// ── 입장과 일정 ──

/** 확인과 추가를 잠금 안에서 한 번에 처리해 하루에 한 줄만 남긴다. */
function checkIn_(book, member, now) {
  requireStartTime_(member);
  const settings = readSettings_(book, readRawSettings_(book), []);
  if (member.from > now.date) {
    throw fail_('NOT_STARTED', '참여시작일(' + member.from + ')부터 입장할 수 있습니다.');
  }
  return withLock_(function () {
    const first = firstEntryTime_(book, member, now);
    if (first) return { date: now.date, time: first, already: true };
    if (now.time < settings.openTime) {
      throw fail_('TOO_EARLY', settings.openTime + '부터 기록됩니다.');
    }
    // 요청으로 받은 문자열이 아니라 시트와 서버 시각에서 온 값만 쓴다
    appendText_(getSheet_(book, '입장'), [now.date, member.id, now.time, member.startTime]);
    SpreadsheetApp.flush();
    return { date: now.date, time: now.time, already: false };
  });
}

/** 오늘의 가장 이른 입장 시각. 없으면 undefined. */
function firstEntryTime_(book, member, now) {
  return readEntries_(book, null, now.date, null, [])
    .filter(function (entry) { return entry.date === now.date && entry.memberId === member.id; })
    .map(function (entry) { return entry.time; })
    .sort()[0];
}

/** 오늘 입장한 줄에 퇴장 시각을 적는다. 다시 누르면 마지막 시각으로 바꾼다. 벌금과는 관계없다. */
function leave_(book, member, now) {
  return withLock_(function () {
    const rows = readRows_(book, '입장').map(function (row) {
      return {
        row: row.row,
        date: toDate_(row.values[0], book),
        memberId: String(row.values[1]).trim(),
        time: toTime_(row.values[2], row.display[2], book),
      };
    }).filter(function (entry) { return entry.memberId === member.id && entry.time; });
    // 화면은 하루에 가장 이른 줄만 쓰므로 그 줄에 적는다
    const find = function (date) {
      return rows.filter(function (entry) { return entry.date === date; })
        .sort(function (a, b) { return a.time < b.time ? -1 : 1; })[0];
    };
    const target = find(now.date) || (now.time < LEAVE_UNTIL ? find(addDays_(now.date, -1)) : null);
    if (!target) throw fail_('NOT_ENTERED', '입장 기록이 없어 퇴장을 기록하지 않았습니다.');
    writeText_(getSheet_(book, '입장'), target.row, HEADERS['입장'].indexOf('퇴장시각') + 1, [now.time]);
    SpreadsheetApp.flush();
    return { date: target.date, time: now.time };
  });
}

/** status가 ''이면 미정으로 되돌린다. 같은 날 같은 멤버는 한 줄만 남긴다. */
function changePlan_(book, member, date, status, now) {
  requireStartTime_(member);
  const validDate = typeof date === 'string' && toDate_(date, book) === date;
  if (!validDate || (status !== '' && PLAN_STATUSES.indexOf(status) < 0)) {
    throw fail_('BAD_REQUEST', '요청 형식이 잘못되었습니다.');
  }
  if (date < now.date) throw fail_('PLAN_CLOSED', '지난 날의 일정은 바꿀 수 없습니다.');
  if (date > addDays_(now.date, PLAN_DAYS)) {
    throw fail_('PLAN_CLOSED', PLAN_DAYS + '일 뒤까지만 일정을 바꿀 수 있습니다.');
  }
  if (date < member.from || (member.to && date > member.to)) {
    throw fail_('PLAN_CLOSED', '참여 기간 밖의 날입니다.');
  }
  return withLock_(function () {
    if (date === now.date) {
      if (firstEntryTime_(book, member, now)) throw fail_('PLAN_CLOSED', '이미 입장해 일정을 바꿀 수 없습니다.');
      if (now.time >= member.startTime) throw fail_('PLAN_CLOSED', '시작 시각이 지나 오늘 일정을 바꿀 수 없습니다.');
    }
    const sheet = getSheet_(book, '일정');
    const rows = readRows_(book, '일정')
      .filter(function (row) {
        return toDate_(row.values[0], book) === date && String(row.values[1]).trim() === member.id;
      })
      .map(function (row) { return row.row; });
    if (status) {
      const values = [date, member.id, status, now.date + ' ' + now.time];
      if (rows.length) writeText_(sheet, rows.pop(), 1, values);
      else appendText_(sheet, values);
    }
    rows.reverse().forEach(function (row) { deleteRow_(sheet, row); });
    SpreadsheetApp.flush();
    return { date: date, status: status };
  });
}

function appendText_(sheet, values) {
  const row = sheet.getLastRow() + 1;
  if (row > sheet.getMaxRows()) sheet.insertRowsAfter(sheet.getMaxRows(), 1);
  writeText_(sheet, row, 1, values);
}

function writeText_(sheet, row, column, values) {
  sheet.getRange(row, column, 1, values.length).setNumberFormat('@').setValues([values]);
}

function deleteRow_(sheet, row) {
  // 머리글 아래의 마지막 한 줄은 지울 수 없으므로 빈 줄을 먼저 만든다
  if (sheet.getMaxRows() <= 2) sheet.insertRowsAfter(sheet.getMaxRows(), 1);
  sheet.deleteRow(row);
}

// ── 시트 읽기 ──

function readData_(book, members, me, now) {
  const warnings = [];
  const raw = readRawSettings_(book);
  const settings = readSettings_(book, raw, warnings);
  if (settings.startDate > now.date) {
    warnings.push('정산시작일(' + settings.startDate + ') 전이라 아직 벌금을 계산하지 않습니다');
  }
  members.warnings.forEach(function (text) { warnings.push(text); });
  const invite = inviteCode_(raw);
  if (invite && invite.length < MIN_INVITE_LENGTH) {
    warnings.push('설정 시트의 초대코드가 짧아 가입을 받지 않습니다. ' + MIN_INVITE_LENGTH + '자 이상으로 적어 주세요');
  } else if (/[^\w-]/.test(invite)) {
    // +나 &는 초대 링크에서 다른 뜻으로 읽힌다
    warnings.push('설정 시트의 초대코드는 영문, 숫자, _, -만 써 주세요. 다른 문자가 있으면 초대 링크가 동작하지 않을 수 있습니다');
  }
  const meetUrl = String(raw['미트링크'] ? raw['미트링크'].value : '').trim();
  const meetOk = meetUrl.indexOf(MEET_PREFIX) === 0;
  if (!meetOk) warnings.push('설정 시트의 미트링크를 확인해 주세요');
  return {
    today: now.date,
    time: now.time,
    me: me.id,
    meetUrl: meetOk ? meetUrl : '',
    settings: settings,
    members: members.list,
    entries: readEntries_(book, members, now.date, settings, warnings),
    plans: readPlans_(book, members.ids, warnings),
    adjustments: readAdjustments_(book, members.ids, now.date, settings.startDate, warnings),
    holidays: readHolidays_(book, members.ids, warnings),
    warnings: warnings,
  };
}

function readRawSettings_(book) {
  const raw = {};
  readRows_(book, '설정').forEach(function (row) {
    raw[String(row.values[0]).trim()] = { value: row.values[1], display: row.display[1] };
  });
  return raw;
}

function readSettings_(book, raw, warnings) {
  const cell = function (name) { return raw[name] || { value: '', display: '' }; };
  const startDate = toDate_(cell('정산시작일').value, book);
  if (!startDate) throw fail_('NOT_CONFIGURED', '설정 시트의 정산시작일을 확인해 주세요.');
  if (new Date(startDate + 'T00:00:00Z').getUTCDay() !== 1) {
    warnings.push('설정 시트의 정산시작일이 월요일인지 확인해 주세요');
  }

  const fallback = function (name) {
    warnings.push('설정 시트의 ' + name + '을(를) 확인해 주세요. 기본값으로 계산합니다');
    return DEFAULT_SETTINGS.find(function (row) { return row[0] === name; })[1];
  };
  const number = function (name) {
    const value = toAmount_(cell(name).value);
    return value === null ? Number(fallback(name)) : value;
  };
  const openCell = cell('입장가능시각');
  const openTime = toTime_(openCell.value, openCell.display, book) || fallback('입장가능시각');
  return {
    startDate: startDate,
    weeklyRequired: number('주필수횟수'),
    lateFee: number('지각벌금'),
    absentFee: number('결석벌금'),
    graceMinutes: number('지각유예분'),
    openTime: openTime.slice(0, 5),
    planDays: PLAN_DAYS,
  };
}

/**
 * list: 올바른 멤버. 응답에 그대로 넣으므로 아이디와 비밀번호 칸을 담지 않는다. 이름 칸이 비었으면 아이디를 이름으로 쓴다. startTime이 ''이면 아직 정하는 중이다.
 * accounts: 모든 줄의 멤버와 아이디(loginId), 비밀번호 칸(stored), 행 번호, 올바른 줄인지(valid). 서버 안에서만 쓴다.
 * ids, loginIds, names, duplicates: 형식이 잘못된 줄까지 포함한 멤버ID, 아이디, 이름, 두 번 이상 나온 아이디.
 */
function readMembers_(book) {
  const result = { list: [], accounts: [], ids: {}, loginIds: {}, names: {}, duplicates: {}, warnings: [] };
  readRows_(book, '멤버').forEach(function (row) {
    const id = String(row.values[0]).trim();
    const loginId = normalizeText_(String(row.values[1])).trim();
    const startTime = isBlank_(row.values[2]) ? '' : toTime_(row.values[2], row.display[2], book);
    const member = {
      id: id,
      name: normalizeText_(String(row.values[6])).trim() || loginId,
      startTime: startTime && startTime.slice(0, 5),
      from: toDate_(row.values[3], book),
      to: isBlank_(row.values[4]) ? '' : toDate_(row.values[4], book),
    };
    const stored = String(row.values[5]).trim();
    const valid = Boolean(id && !result.ids['id:' + id] && loginId && member.startTime !== null && member.from
      && member.to !== null && (!member.to || member.to >= member.from));
    if (id) result.ids['id:' + id] = true;
    if (loginId) {
      const key = idKey_(loginId);
      if (result.loginIds[key]) result.duplicates[key] = loginId;
      result.loginIds[key] = true;
    }
    if (member.name) result.names[idKey_(member.name)] = true;
    result.accounts.push({ member: member, loginId: loginId, stored: stored, row: row.row, valid: valid });
    if (valid) result.list.push(member);
    else warnRow_(result.warnings, '멤버', row);
    if (stored && !PASSWORD_PATTERN.test(stored)) {
      result.warnings.push('멤버 시트 ' + row.row + '행의 비밀번호 칸을 비워 주세요. 비밀번호는 본인이 로그인하면서 정합니다');
    }
  });
  Object.keys(result.duplicates).forEach(function (key) {
    result.warnings.push('멤버 시트에 같은 아이디가 있어 로그인할 수 없습니다: ' + result.duplicates[key]);
  });
  return result;
}

/** members와 settings가 null이면 멤버ID, 참여 기간, 이른 시각은 확인하지 않는다. */
function readEntries_(book, members, today, settings, warnings) {
  const list = [];
  const early = [];
  const outside = [];
  readRows_(book, '입장').forEach(function (row) {
    const startTime = toTime_(row.values[3], row.display[3], book);
    const entry = {
      date: toDate_(row.values[0], book),
      memberId: String(row.values[1]).trim(),
      time: toTime_(row.values[2], row.display[2], book),
      startTime: startTime && startTime.slice(0, 5),
      leaveTime: isBlank_(row.values[5]) ? '' : toTime_(row.values[5], row.display[5], book),
    };
    // 퇴장은 참고용이라 잘못 적혀 있어도 입장은 그대로 쓰고 알리기만 한다
    if (entry.leaveTime === null) {
      entry.leaveTime = '';
      warnRow_(warnings, '입장', row);
    }
    const valid = entry.date && entry.date <= today && entry.time && entry.startTime
      && (!members || members.ids['id:' + entry.memberId]);
    if (!valid) {
      warnRow_(warnings, '입장', row);
      return;
    }
    list.push(entry);
    if (!members || entry.date < settings.startDate) return;
    // 저녁 8:30을 8:30으로 적으면 오전으로 읽힌다. 설정이 바뀌었을 수도 있어 빼지 않고 알리기만 한다
    if (entry.time < settings.openTime) early.push(row.row);
    const member = members.list.find(function (m) { return m.id === entry.memberId; });
    if (member && (entry.date < member.from || (member.to && entry.date > member.to))) outside.push(row.row);
  });
  if (early.length) {
    warnings.push('입장 시트 ' + early.join(', ') + '행의 시각이 ' + settings.openTime
      + '보다 이릅니다. 오후 시각은 20:30처럼 적어 주세요');
  }
  if (outside.length) {
    warnings.push('입장 시트 ' + outside.join(', ') + '행은 멤버의 참여 기간 밖이라 계산에서 뺐습니다');
  }
  return list;
}

function readAdjustments_(book, ids, today, startDate, warnings) {
  const list = [];
  let old = 0;
  readRows_(book, '벌금조정').forEach(function (row) {
    const item = {
      date: toDate_(row.values[0], book),
      memberId: String(row.values[1]).trim(),
      type: String(row.values[2]).trim(),
      amount: toAmount_(row.values[3]),
    };
    if (item.date && item.date <= today && ids['id:' + item.memberId]
      && ADJUSTMENT_TYPES.indexOf(item.type) >= 0 && item.amount) {
      list.push(item);
      if (item.date < startDate) old += 1;
    } else {
      warnRow_(warnings, '벌금조정', row);
    }
  });
  // 정산시작일을 새로 정하면 옛 줄이 많아지므로 한 줄로 묶어 알린다
  if (old) {
    warnings.push('정산시작일(' + startDate + ') 이전 날짜의 벌금조정 ' + old
      + '줄은 계산에서 뺐습니다. 이월은 정산시작일 이후 날짜로 적어 주세요');
  }
  return list;
}

/** 같은 날 같은 멤버의 줄이 여러 개면 마지막 줄만 남긴다. */
function readPlans_(book, ids, warnings) {
  const byKey = {};
  readRows_(book, '일정').forEach(function (row) {
    const item = {
      date: toDate_(row.values[0], book),
      memberId: String(row.values[1]).trim(),
      status: String(row.values[2]).trim(),
    };
    if (item.date && ids['id:' + item.memberId] && PLAN_STATUSES.indexOf(item.status) >= 0) {
      byKey[item.date + ' ' + item.memberId] = item;
    } else {
      warnRow_(warnings, '일정', row);
    }
  });
  return Object.keys(byKey).map(function (key) { return byKey[key]; });
}

function readHolidays_(book, ids, warnings) {
  const list = [];
  readRows_(book, '공휴일').forEach(function (row) {
    const item = { date: toDate_(row.values[0], book), memberId: String(row.values[1]).trim() };
    if (item.date && (!item.memberId || ids['id:' + item.memberId])) list.push(item);
    else warnRow_(warnings, '공휴일', row);
  });
  return list;
}

/** 머리글과 빈 줄을 뺀 줄. row는 시트에 보이는 행 번호다. */
function readRows_(book, name) {
  const sheet = getSheet_(book, name);
  const count = sheet.getLastRow() - 1;
  if (count < 1) return [];
  const range = sheet.getRange(2, 1, count, HEADERS[name].length);
  const display = range.getDisplayValues();
  return range.getValues()
    .map(function (values, i) { return { row: i + 2, values: values, display: display[i] }; })
    .filter(function (row) { return !row.values.every(isBlank_); });
}

function getSheet_(book, name) {
  const sheet = book.getSheetByName(name);
  if (!sheet) throw fail_('NOT_CONFIGURED', '서버 설정이 끝나지 않았습니다.');
  return sheet;
}

function warnRow_(warnings, name, row) {
  warnings.push(name + ' 시트 ' + row.row + '행을 확인해 주세요');
}

// ── 값 정리: 사람이 고친 칸은 Date나 다른 표기일 수 있다. 해석할 수 없으면 null ──

function isBlank_(value) {
  return value === null || value === undefined || String(value).trim() === '';
}

function isDate_(value) {
  return Object.prototype.toString.call(value) === '[object Date]' && !isNaN(value.getTime());
}

function pad_(value) {
  return ('0' + value).slice(-2);
}

/** 'YYYY-MM-DD'로 바꾼다. 2026-1-5, 2026/1/5, 2026. 1. 5.도 받는다. */
function toDate_(value, book) {
  const text = isDate_(value)
    ? Utilities.formatDate(value, book.getSpreadsheetTimeZone(), 'yyyy-MM-dd')
    : String(value).trim();
  const match = /^(\d{4})\s*[-./]\s*(\d{1,2})\s*[-./]\s*(\d{1,2})\s*\.?$/.exec(text);
  if (!match || Number(match[1]) < 2000) return null;
  const date = match[1] + '-' + pad_(match[2]) + '-' + pad_(match[3]);
  const parsed = new Date(date + 'T00:00:00Z');
  // 2월 30일처럼 없는 날짜를 거른다
  return !isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === date ? date : null;
}

function addDays_(date, days) {
  return new Date(new Date(date + 'T00:00:00Z').getTime() + days * DAY_MS).toISOString().slice(0, 10);
}

/** 'HH:mm' 또는 'HH:mm:ss'로 바꾼다. 9:05, 오후 8:05, 8:05 PM도 받는다. */
function toTime_(value, display, book) {
  if (!isDate_(value)) return parseTime_(value);
  // 시각만 있는 칸은 1899년 날짜라 시간대 변환이 어긋날 수 있어 화면에 보이는 값을 먼저 쓴다
  return parseTime_(display)
    || parseTime_(Utilities.formatDate(value, book.getSpreadsheetTimeZone(), 'HH:mm:ss'));
}

function parseTime_(value) {
  const match = /^(오전|오후|AM|PM)?\s*(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(AM|PM)?$/i.exec(String(value).trim());
  if (!match) return null;
  const half = (match[1] || match[5] || '').toUpperCase();
  let hour = Number(match[2]);
  if (half) {
    if (hour < 1 || hour > 12) return null;
    hour = hour % 12 + (half === '오후' || half === 'PM' ? 12 : 0);
  }
  if (hour > 23 || Number(match[3]) > 59 || Number(match[4] || 0) > 59) return null;
  return pad_(hour) + ':' + match[3] + (match[4] ? ':' + match[4] : '');
}

/** 0 이상의 정수. '1,000원'도 받는다. */
function toAmount_(value) {
  const text = String(value).trim().replace(/,/g, '').replace(/\s*원$/, '');
  return /^\d+$/.test(text) ? Number(text) : null;
}

// ── 기타 ──

/** 서버 시각. 테스트에서는 이 함수를 바꿔 시각을 고정한다. */
function currentTime_() {
  const now = new Date();
  return {
    date: Utilities.formatDate(now, TIME_ZONE, 'yyyy-MM-dd'),
    time: Utilities.formatDate(now, TIME_ZONE, 'HH:mm:ss'),
    ms: now.getTime(),
  };
}

function fail_(code, message) {
  const error = new Error(message);
  error.apiCode = code;
  return error;
}
