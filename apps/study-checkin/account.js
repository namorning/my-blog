// 아이디와 이름 규칙, 고를 수 있는 시작 시간. DOM과 네트워크에 의존하지 않는다.
// 입력 도중에 알려 주기 위한 것이고, 최종 판단은 서버가 같은 규칙으로 다시 한다.

const ID_PATTERN = /^[가-힣A-Za-z0-9_-]{2,12}$/;
const NAME_PATTERN = /^[가-힣A-Za-z0-9_-]{1,12}$/;

export const DEFAULT_START_TIME = '20:00';
// 18:00~22:00, 10분 단위
export const START_TIMES = Array.from({ length: 25 }, (_, i) => (
  `${18 + Math.floor(i / 6)}:${String((i % 6) * 10).padStart(2, '0')}`));

// 기기마다 다를 수 있는 한글 조합 방식을 통일하고 앞뒤 공백을 없앤다
export const cleanId = (value) => value.normalize('NFC').trim();

// 영문 대소문자만 다른 아이디는 같은 것으로 본다
export const isSameId = (a, b) => cleanId(a).toLowerCase() === cleanId(b).toLowerCase();

// 쓸 수 없는 이유. 쓸 수 있으면 ''
export function idProblem(value) {
  const id = cleanId(value);
  if (!id) return '아이디를 입력해 주세요.';
  return ID_PATTERN.test(id) ? '' : '아이디는 한글, 영문, 숫자, _, -로 2~12자로 입력해 주세요.';
}

// 다른 스터디원에게 보이는 이름
export function nameProblem(value) {
  const name = cleanId(value);
  if (!name) return '이름을 입력해 주세요.';
  return NAME_PATTERN.test(name) ? '' : '이름은 한글, 영문, 숫자, _, -로 1~12자로 입력해 주세요.';
}

export function passwordProblem(value) {
  const { length } = value.normalize('NFC');
  return length < 4 || length > 64 ? '비밀번호는 4~64자로 입력해 주세요.' : '';
}

// 초대 링크(#invite=코드)의 코드. 없으면 ''
export function readInvite(hash) {
  return (new URLSearchParams(hash.replace(/^#/, '')).get('invite') ?? '').trim();
}
