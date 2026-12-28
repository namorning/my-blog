// 로그인 저장 위치와 초대 링크 테스트(node:test)
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { isSameId, passwordProblem, readInvite } from '../account.js';
import { createMemoryStorage, createSessionStore, SESSION_KEY, SIGN_OUT_KEY } from '../session.js';

const record = (token, name = 'A') => ({ token, name, meetUrl: 'https://meet.google.com/test-only' });

// 탭마다 sessionStorage는 따로, localStorage는 함께 쓴다
function openTabs() {
  const local = createMemoryStorage();
  const open = (session = createMemoryStorage()) => ({ session, store: createSessionStore({ local, session }) });
  return { local, open };
}

describe('저장 위치', () => {
  test('자동 로그인이면 localStorage에 두어 새로 연 탭에서도 로그인된다', () => {
    const { local, open } = openTabs();
    const tab = open();
    assert.equal(tab.store.save(record('t1'), true), true);
    assert.equal(tab.session.getItem(SESSION_KEY), null);
    assert.ok(local.getItem(SESSION_KEY));
    assert.deepEqual(open().store.load(), { ...record('t1'), kept: true });
  });
  test('아니면 sessionStorage에 두어 그 탭에서만 유지된다', () => {
    const { local, open } = openTabs();
    const tab = open();
    assert.equal(tab.store.save(record('t1'), false), false);
    assert.equal(local.getItem(SESSION_KEY), null);
    assert.deepEqual(open(tab.session).store.load(), { ...record('t1'), kept: false });
    assert.equal(open().store.load(), null);
  });
  test('다시 로그인하면 다른 쪽에 남은 정보를 지운다', () => {
    const { local, open } = openTabs();
    const tab = open();
    tab.store.save(record('t1'), true);
    tab.store.save(record('t2'), false);
    assert.equal(local.getItem(SESSION_KEY), null);
    tab.store.save(record('t3'), true);
    assert.equal(tab.session.getItem(SESSION_KEY), null);
    assert.equal(tab.store.load().token, 't3');
  });
  test('토큰, 이름, 미트 링크와 로그인 시각만 저장한다', () => {
    const { local, open } = openTabs();
    open().store.save({ ...record('t1'), password: 'pass-1234', kept: false }, true);
    const { at, ...rest } = JSON.parse(local.getItem(SESSION_KEY));
    assert.deepEqual(rest, record('t1'));
    assert.ok(at > 0);
  });
  test('저장할 수 없거나 값이 깨져도 오류를 내지 않는다', () => {
    const blocked = { getItem() { throw new Error(); }, setItem() { throw new Error(); }, removeItem() { throw new Error(); } };
    for (const storage of [null, blocked]) {
      const store = createSessionStore({ local: storage, session: storage });
      assert.equal(store.save(record('t1'), true), false);
      store.update(record('t1'));
      store.drop('t1');
      store.clear();
      assert.equal(store.load(), null);
    }
    const { local, open } = openTabs();
    for (const value of ['{', 'null', '1', '{}']) {
      local.setItem(SESSION_KEY, value);
      assert.equal(open().store.load(), null);
    }
  });
  test('localStorage만 막혔으면 자동 로그인을 골라도 그 탭에서 유지한다', () => {
    const session = createMemoryStorage();
    const store = createSessionStore({ local: null, session });
    assert.equal(store.save(record('t1'), true), false);
    assert.equal(store.load().token, 't1');
  });
});

describe('로그아웃', () => {
  test('두 저장소를 모두 지우고 다른 탭에 알린다', () => {
    const { local, open } = openTabs();
    const tab = open();
    const signals = [];
    const { setItem } = local;
    local.setItem = (key, value) => { signals.push(key); setItem(key, value); };
    tab.session.setItem(SESSION_KEY, JSON.stringify(record('t1')));
    local.setItem(SESSION_KEY, JSON.stringify(record('t2')));
    tab.store.clear();
    assert.equal(tab.store.load(), null);
    assert.equal(local.getItem(SESSION_KEY), null);
    assert.equal(signals.at(-1), SIGN_OUT_KEY);
  });
  test('미트로 가 있던 탭도 돌아오면 로그아웃돼 있다', () => {
    const { open } = openTabs();
    const away = open();
    away.store.save(record('t1'), false);
    const other = open();
    other.store.save(record('t2', 'B'), true);
    assert.equal(away.store.isSignedOut(), false);
    other.store.clear();
    assert.equal(away.store.isSignedOut(), true); // 화면이 메모리에 남아 있던 경우
    assert.equal(open(away.session).store.load(), null); // 새로 읽는 경우
    assert.equal(away.session.getItem(SESSION_KEY), null);
  });
  test('로그아웃한 뒤 새로 로그인하면 유지된다', () => {
    const { open } = openTabs();
    const tab = open();
    for (const remember of [true, false]) {
      tab.store.save(record('t1'), remember);
      tab.store.clear();
      tab.store.save(record('t2'), remember);
      tab.store.update(record('t2', 'A2'));
      assert.equal(tab.store.isSignedOut(), false);
      assert.equal(open(tab.session).store.load().name, 'A2');
    }
  });
  test('다른 탭이 뒤늦게 현황을 받아도 로그인이 되살아나지 않는다', () => {
    const { open } = openTabs();
    const first = open();
    first.store.save(record('t1'), true);
    const second = open();
    second.store.load();
    first.store.clear();
    assert.equal(second.store.isKept(), false);
    second.store.update(record('t1'));
    assert.equal(open().store.load(), null);
  });
  test('다른 탭에서 새로 로그인했으면 옛 탭이 되돌리거나 지우지 않는다', () => {
    const { open } = openTabs();
    const first = open();
    first.store.save(record('t1'), true);
    const second = open();
    second.store.save(record('t2', 'B'), true);
    first.store.update(record('t1'));
    first.store.drop('t1');
    assert.equal(open().store.load().name, 'B');
  });
  test('같은 로그인이면 이름과 미트 링크를 고친다', () => {
    const { open } = openTabs();
    const tab = open();
    for (const remember of [true, false]) {
      tab.store.save(record('t1'), remember);
      tab.store.update(record('t1', 'A2'));
      assert.equal(tab.store.load().name, 'A2');
    }
  });
});

describe('입력 정리', () => {
  test('초대 링크에서 코드를 읽는다', () => {
    for (const [hash, expected] of [
      ['#invite=abc123', 'abc123'], ['#invite=%EA%B0%80', '가'], ['#other=1&invite=abc', 'abc'], ['', ''], ['#invite=', ''], ['#abc', ''], ['#invite=%', '%'],
    ]) assert.equal(readInvite(hash), expected);
  });
  test('대소문자, 공백, 한글 조합 방식만 다른 아이디는 같다', () => {
    assert.ok(isSameId(' Ab가 ', 'aB가'.normalize('NFD')));
    assert.ok(!isSameId('ab', 'a-b'));
  });
  test('비밀번호는 4~64자', () => {
    for (const [value, ok] of [['123', false], ['1234', true], ['x'.repeat(64), true], ['x'.repeat(65), false]]) {
      assert.equal(passwordProblem(value) === '', ok);
    }
  });
});
