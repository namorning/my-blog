// 요청과 오류 구분 테스트(node:test). 가짜 fetch만 쓴다
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { createApi } from '../api.js';
import { createDemoFetch, DEMO_INVITE, DEMO_NAME, DEMO_PASSWORD } from '../demo.js';

const DATA = { today: '2026-12-28', me: 'm1', settings: {}, members: [], entries: [], plans: [], adjustments: [], holidays: [], warnings: [] };
const reply = (body) => async () => ({ text: async () => (typeof body === 'string' ? body : JSON.stringify(body)) });
const make = (fetch, timeoutMs = 1000) => createApi({ endpoint: 'https://example.test/exec', fetch, timeoutMs });

describe('요청', () => {
  test('사전 요청이 생기지 않는 text/plain POST로 본문에 토큰을 넣는다', async () => {
    let call;
    const api = make(async (url, options) => {
      call = { url, options };
      return reply({ ok: true, checkin: { date: '2026-12-28', time: '20:02:11', already: false }, data: DATA })();
    });
    const result = await api.checkin('test-token');
    assert.equal(result.checkin.time, '20:02:11');
    assert.equal(call.url, 'https://example.test/exec');
    assert.equal(call.options.method, 'POST');
    assert.deepEqual(call.options.headers, { 'Content-Type': 'text/plain;charset=utf-8' });
    assert.equal(call.options.mode, undefined);
    assert.deepEqual(JSON.parse(call.options.body), { action: 'checkin', token: 'test-token' });
  });
  test('status는 현황을 돌려준다', async () => {
    assert.deepEqual((await make(reply({ ok: true, data: DATA })).status('t')).data, DATA);
  });
});

describe('요청 본문', () => {
  const cases = [
    ['checkId', ['A', 'code'], { action: 'checkId', name: 'A', invite: 'code' }],
    ['signup', ['A', '가', 'pass', 'code', true], { action: 'signup', name: 'A', displayName: '가', password: 'pass', invite: 'code', remember: true }],
    ['login', ['A', 'pass', false], { action: 'login', name: 'A', password: 'pass', remember: false }],
    ['setPassword', ['A', 'pass', true], { action: 'setPassword', name: 'A', password: 'pass', remember: true }],
    ['setStartTime', ['t', '20:00'], { action: 'setStartTime', token: 't', startTime: '20:00' }],
    ['status', ['t'], { action: 'status', token: 't' }],
    ['leave', ['t'], { action: 'leave', token: 't' }],
    ['plan', ['t', '2026-12-30', ''], { action: 'plan', token: 't', date: '2026-12-30', status: '' }],
  ];
  for (const [method, args, expected] of cases) {
    test(method, async () => {
      let body;
      await make(async (_url, options) => {
        body = JSON.parse(options.body);
        return reply({ ok: true, token: 't', available: true, leave: { date: '2026-12-28', time: '22:30:00' }, plan: { date: '2026-12-30', status: '' }, data: DATA })();
      })[method](...args);
      assert.deepEqual(body, expected);
    });
  }
});

describe('오류', () => {
  const rejects = (promise, code, rejected) => assert.rejects(promise, (error) => {
    assert.equal(error.name, 'ApiError');
    assert.equal(error.code, code);
    assert.equal(error.rejected, rejected);
    return true;
  });
  const failure = (code) => ({ ok: false, error: { code, message: '안내' } });

  test('서버가 거절', () => rejects(make(reply(failure('AUTH_REQUIRED'))).status('t'), 'AUTH_REQUIRED', true));
  test('SERVER_ERROR는 기록 여부를 알 수 없다', () => rejects(make(reply(failure('SERVER_ERROR'))).checkin('t'), 'SERVER_ERROR', false));
  test('HTML 응답', () => rejects(make(reply('<!DOCTYPE html><p>오류</p>')).checkin('t'), 'BAD_RESPONSE', false));
  test('JSON이지만 형식이 다른 응답', async () => {
    for (const body of ['null', '{}', { ok: true }, { ok: true, data: {} }, { ok: false }]) {
      await rejects(make(reply(body)).status('t'), 'BAD_RESPONSE', false);
    }
  });
  test('입장 응답에 기록 시각이 없으면 성공으로 보지 않는다', () => (
    rejects(make(reply({ ok: true, data: DATA })).checkin('t'), 'BAD_RESPONSE', false)));
  test('로그인 응답에 토큰이, 일정 응답에 저장한 상태가 없으면 성공으로 보지 않는다', async () => {
    await rejects(make(reply({ ok: true, data: DATA })).login('A', 'pass'), 'BAD_RESPONSE', false);
    await rejects(make(reply({ ok: true, data: DATA })).signup('A', '가', 'pass', 'code', false), 'BAD_RESPONSE', false);
    await rejects(make(reply({ ok: true })).checkId('A', 'code'), 'BAD_RESPONSE', false);
    await rejects(make(reply({ ok: true, data: DATA })).plan('t', '2026-12-30', '참석'), 'BAD_RESPONSE', false);
  });
  test('네트워크 오류', () => (
    rejects(make(async () => { throw new TypeError('Failed to fetch'); }).checkin('t'), 'NETWORK', false)));

  test('제한 시간을 넘기면 요청을 취소한다', async () => {
    let signal;
    const api = make((_url, options) => {
      signal = options.signal;
      return new Promise(() => {});
    }, 20);
    await rejects(api.checkin('t'), 'TIMEOUT', false);
    assert.equal(signal.aborted, true);
  });
  test('본문을 읽다가 멈춰도 제한 시간이 적용된다', () => (
    rejects(make(async () => ({ text: () => new Promise(() => {}) }), 20).status('t'), 'TIMEOUT', false)));
  test('제한 시간 안에 늦게 온 응답은 성공', async () => {
    const api = make(async () => {
      await new Promise((resolve) => { setTimeout(resolve, 30); });
      return reply({ ok: true, data: DATA })();
    });
    assert.equal((await api.status('t')).ok, true);
  });
});

describe('체험 모드 서버', () => {
  const start = async (mode = '') => {
    const api = make(createDemoFetch(mode), 5000);
    const { token, data } = await api.login(DEMO_NAME, DEMO_PASSWORD);
    return { api, token, data };
  };
  test('입장을 기록하고 다시 누르면 첫 기록을 돌려준다', async () => {
    const { api, token, data } = await start();
    const mine = (list) => list.filter((e) => e.date === data.today && e.memberId === data.me);
    assert.equal(mine(data.entries).length, 0);
    assert.equal((await api.checkin(token)).checkin.already, false);
    const again = await api.checkin(token);
    assert.equal(again.checkin.already, true);
    assert.equal(mine(again.data.entries).length, 1);
  });
  test('일정을 바꾸고 되돌린다', async () => {
    const { api, token } = await start();
    const mine = (data) => data.plans.filter((p) => p.date === '2027-01-04' && p.memberId === data.me).map((p) => p.status);
    assert.deepEqual(mine((await api.plan(token, '2027-01-04', '휴무')).data), ['휴무']);
    assert.deepEqual(mine((await api.plan(token, '2027-01-04', '')).data), []);
    await assert.rejects(api.plan(token, '2026-12-30', '휴무'), { code: 'PLAN_CLOSED' });
  });
  test('중복 확인, 가입, 시작 시간, 입장까지 된다', async () => {
    const api = make(createDemoFetch(''), 5000);
    await assert.rejects(api.checkId('A1', 'wrong'), { code: 'BAD_INVITE' });
    assert.equal((await api.checkId('a1', DEMO_INVITE)).available, true);
    const { token, data } = await api.signup('A1', 'D', 'my-pass', DEMO_INVITE, false);
    assert.equal(data.members.find((m) => m.id === data.me).startTime, '');
    assert.equal((await api.checkId('a1', DEMO_INVITE)).available, false);
    assert.equal(data.members.at(-1).name, 'D');
    await assert.rejects(api.signup('a1', 'E', 'my-pass', DEMO_INVITE, false), { code: 'ID_TAKEN' });
    await assert.rejects(api.signup('A2', 'd', 'my-pass', DEMO_INVITE, false), { code: 'NAME_TAKEN' });
    await assert.rejects(api.checkin(token), { code: 'NEED_START_TIME' });
    await assert.rejects(api.setStartTime(token, '23:00'), { code: 'BAD_REQUEST' });
    await api.setStartTime(token, '20:00');
    assert.equal((await api.setStartTime(token, '21:00')).data.members.at(-1).startTime, '21:00');
    assert.equal((await api.checkin(token)).checkin.already, false);
    assert.equal((await api.login('a1', 'my-pass', true)).token, token);
  });
  test('비밀번호가 초기화된 멤버는 다시 정한다', async () => {
    const api = make(createDemoFetch(''), 5000);
    await assert.rejects(api.login('C', 'my-pass'), { code: 'NEED_PASSWORD' });
    assert.equal((await api.setPassword('C', 'my-pass')).data.me, 'm3');
    await assert.rejects(api.setPassword('C', 'other'), { code: 'BAD_LOGIN' });
  });
  test('틀린 비밀번호, 로그인하지 않은 조회, 실패 모드', async () => {
    const { api, token } = await start('fail');
    await assert.rejects(api.login('A', 'wrong'), { code: 'BAD_LOGIN' });
    await assert.rejects(api.status(''), { code: 'AUTH_REQUIRED' });
    await assert.rejects(api.checkin(token), { code: 'NETWORK' });
    await assert.rejects(api.plan(token, '2027-01-04', '휴무'), { code: 'NETWORK' });
  });
});
