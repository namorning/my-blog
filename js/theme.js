// 시스템 설정을 따르다가, 버튼으로 고르면 그 값을 저장해 우선 적용한다.
// 저장된 값을 처음 적용하는 일은 index.html의 인라인 스크립트가 한다.

const root = document.documentElement;
const button = document.querySelector('.theme-toggle');
const systemDark = window.matchMedia('(prefers-color-scheme: dark)');

function currentTheme() {
  return root.dataset.theme ?? (systemDark.matches ? 'dark' : 'light');
}

function updateButton() {
  const isDark = currentTheme() === 'dark';
  const label = isDark ? '라이트 모드로 전환' : '다크 모드로 전환';
  button.classList.toggle('is-dark', isDark);
  button.setAttribute('aria-label', label);
  button.title = label;
}

button.addEventListener('click', () => {
  const next = currentTheme() === 'dark' ? 'light' : 'dark';
  root.dataset.theme = next;
  try {
    localStorage.setItem('theme', next);
  } catch {
    // 저장소를 쓸 수 없어도 이번 화면에서는 전환된다
  }
  updateButton();
});

systemDark.addEventListener('change', updateButton);
updateButton();
button.hidden = false;
