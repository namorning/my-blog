// Apps Script 웹앱 요청. 시간 초과와 오류를 구분해 ApiError로 던진다.

export const TIMEOUT_MS = 20000;

// rejected가 true면 서버가 분명히 거절한 것이고(기록 안 됨),
// false면 요청이 처리됐는지 알 수 없는 것이다(기록됐을 수도 있음)
export class ApiError extends Error {
  constructor(code, message, rejected = false) {
    super(message);
    this.name = 'ApiError';
    this.code = code;
    this.rejected = rejected;
  }
}

const hasToken = (result) => isData(result.data) && typeof result.token === 'string' && result.token !== '';

// 응답에 꼭 있어야 하는 값
const HAS_RESULT = {
  checkId: (result) => typeof result.available === 'boolean',
  signup: hasToken,
  login: hasToken,
  setPassword: hasToken,
  setStartTime: (result) => isData(result.data),
  status: (result) => isData(result.data),
  checkin: (result) => isData(result.data) && typeof result.checkin?.time === 'string',
  leave: (result) => isData(result.data) && typeof result.leave?.time === 'string',
  plan: (result) => isData(result.data) && typeof result.plan?.status === 'string',
};

function isData(data) {
  return Boolean(data && data.settings && typeof data.today === 'string' && typeof data.me === 'string')
    && ['members', 'entries', 'plans', 'adjustments', 'holidays', 'warnings'].every((key) => Array.isArray(data[key]));
}

function readResult(text, action) {
  let result;
  try {
    result = JSON.parse(text);
  } catch {
    throw new ApiError('BAD_RESPONSE', '서버 응답을 읽지 못했습니다.');
  }
  if (result?.ok === false && result.error?.code) {
    const { code, message } = result.error;
    // SERVER_ERROR는 기록한 뒤에 났을 수도 있다
    throw new ApiError(code, message || '서버 오류가 났습니다.', code !== 'SERVER_ERROR');
  }
  const valid = result?.ok === true && HAS_RESULT[action](result);
  if (!valid) throw new ApiError('BAD_RESPONSE', '서버 응답을 읽지 못했습니다.');
  return result;
}

export function createApi({ endpoint, fetch, timeoutMs = TIMEOUT_MS }) {
  async function request(body) {
    const controller = new AbortController();
    let timer;
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => {
        reject(new ApiError('TIMEOUT', '서버 응답이 너무 늦습니다.'));
        controller.abort();
      }, timeoutMs);
    });
    const send = async () => {
      // 직접 추가한 헤더가 없는 text/plain 요청이라 CORS 사전 요청이 생기지 않는다
      const response = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify(body),
        signal: controller.signal,
      });
      return response.text();
    };
    let text;
    try {
      text = await Promise.race([send(), timeout]);
    } catch (error) {
      if (error instanceof ApiError) throw error;
      throw new ApiError('NETWORK', '서버에 연결하지 못했습니다.');
    } finally {
      clearTimeout(timer);
    }
    return readResult(text, body.action);
  }

  return {
    // name은 로그인용 아이디, displayName은 다른 스터디원에게 보이는 이름
    checkId: (name, invite) => request({ action: 'checkId', name, invite }),
    // remember: 자동 로그인. 서버가 주는 토큰의 유효 기간이 달라진다
    signup: (name, displayName, password, invite, remember) => (
      request({ action: 'signup', name, displayName, password, invite, remember })),
    login: (name, password, remember) => request({ action: 'login', name, password, remember }),
    setPassword: (name, password, remember) => request({ action: 'setPassword', name, password, remember }),
    setStartTime: (token, startTime) => request({ action: 'setStartTime', token, startTime }),
    status: (token) => request({ action: 'status', token }),
    checkin: (token) => request({ action: 'checkin', token }),
    leave: (token) => request({ action: 'leave', token }),
    // status: '참석' | '휴무' | ''(표시 지우기)
    plan: (token, date, status) => request({ action: 'plan', token, date, status }),
  };
}
