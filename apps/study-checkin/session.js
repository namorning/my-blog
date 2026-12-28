// 로그인 정보를 기기에 두는 곳. 자동 로그인이면 localStorage, 아니면 sessionStorage를 쓴다.
// 저장소는 넘겨받는다. 저장할 수 없어도(null이거나 오류) 예외를 던지지 않는다.

export const SESSION_KEY = 'study-checkin';
// 마지막 로그아웃 시각. 저장 값을 공유하지 않는 탭(sessionStorage)과 그때 미트로 가 있던 탭에도 로그아웃을 알린다
export const SIGN_OUT_KEY = 'study-checkin-logout';

export function createSessionStore({ local, session }) {
  let loginAt = 0; // 이 탭이 쓰는 로그인을 한 시각

  function read(storage) {
    try {
      const { token, name, meetUrl, at } = JSON.parse(storage.getItem(SESSION_KEY));
      if (!token) return null;
      return { token: String(token), name: String(name ?? ''), meetUrl: String(meetUrl ?? ''), at: Number(at) || 0 };
    } catch {
      return null;
    }
  }

  function write(storage, { token, name, meetUrl }) {
    try {
      storage.setItem(SESSION_KEY, JSON.stringify({ token, name, meetUrl, at: loginAt }));
      return true;
    } catch {
      return false;
    }
  }

  function remove(storage) {
    try {
      storage.removeItem(SESSION_KEY);
    } catch {
      // 저장할 수 없는 브라우저라 지울 것도 없다
    }
  }

  function signedOutAt() {
    try {
      return Number(local.getItem(SIGN_OUT_KEY)) || 0;
    } catch {
      return 0;
    }
  }

  return {
    // 이 탭에서 로그인한 정보가 먼저다. kept는 자동 로그인으로 저장된 것인지
    load() {
      for (const [storage, kept] of [[session, false], [local, true]]) {
        const found = read(storage);
        if (found && found.at > signedOutAt()) {
          const { at, ...record } = found;
          loginAt = at;
          return { ...record, kept };
        }
        if (found) remove(storage); // 로그인한 뒤에 다른 탭에서 로그아웃했다
      }
      return null;
    },
    // 로그인할 때만 부른다. 자동 로그인으로 저장했으면 true
    save(record, remember) {
      loginAt = Math.max(Date.now(), signedOutAt() + 1);
      if (remember && write(local, record)) {
        remove(session);
        return true;
      }
      write(session, record);
      remove(local);
      return false;
    },
    // 이름과 미트 링크를 고친다. 다른 탭이 지웠거나 바꾼 로그인은 되살리지 않는다
    update(record) {
      for (const storage of [local, session]) {
        if (read(storage)?.token === record.token) write(storage, record);
      }
    },
    // 서버가 거절한 토큰만 지운다. 다른 탭에서 새로 한 로그인은 남긴다
    drop(token) {
      for (const storage of [local, session]) {
        if (read(storage)?.token === token) remove(storage);
      }
    },
    // 로그아웃. 두 저장소를 모두 지우고 다른 탭에 알린다
    clear() {
      remove(local);
      remove(session);
      try {
        local.setItem(SIGN_OUT_KEY, String(Math.max(Date.now(), loginAt, signedOutAt() + 1)));
      } catch {
        // 알리지 못해도 이 탭은 로그아웃된다
      }
    },
    // 이 탭이 로그인한 뒤에 다른 탭에서 로그아웃했는지
    isSignedOut: () => signedOutAt() >= loginAt && signedOutAt() > 0,
    // 자동 로그인 정보가 남아 있는지
    isKept: () => read(local) !== null,
  };
}

// 체험 모드용. 실제 저장 값을 읽거나 바꾸지 않는다
export function createMemoryStorage() {
  const values = new Map();
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => { values.set(key, String(value)); },
    removeItem: (key) => { values.delete(key); },
  };
}
