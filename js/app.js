import { renderMarkdown } from './markdown.js';

const main = document.querySelector('#main');
const siteTitle = document.querySelector('.site-title').textContent;

let posts = null; // 처음 한 번만 불러온다
let apps = null;
let latestRender = 0; // 늦게 도착한 이전 화면이 덮어쓰지 않게 구분한다

window.addEventListener('hashchange', () => {
  if (isRoute(location.hash)) render({ moveFocus: true });
});
document.addEventListener('click', handleAnchorClick);
render({ moveFocus: false });

// ── 라우팅 ───────────────────────────────────────────

function isRoute(hash) {
  return hash === '' || hash.startsWith('#/');
}

async function render({ moveFocus }) {
  const current = ++latestRender;
  const route = isRoute(location.hash) ? location.hash : '';

  let view;
  try {
    view = await buildView(route);
  } catch (error) {
    console.error(error);
    view = messageView('글을 불러오지 못했습니다', '잠시 후 새로고침해 주세요.');
  }
  if (current !== latestRender) return;

  document.title = view.title ? `${view.title} - ${siteTitle}` : siteTitle;
  main.replaceChildren(...view.nodes);
  window.scrollTo(0, 0);
  if (moveFocus) main.querySelector('h1')?.focus({ preventScroll: true });
}

async function buildView(route) {
  posts ??= await loadPosts();
  if (route === '' || route === '#/') {
    apps ??= await loadApps();
    return listView(posts, apps);
  }

  const slug = /^#\/posts\/([^/]+)$/.exec(route)?.[1];
  const post = posts.find((item) => item.slug === slug);
  if (!post) {
    return messageView('페이지를 찾을 수 없습니다', '주소가 바뀌었거나 삭제된 글일 수 있습니다.');
  }
  return postView(post, await (await request(`posts/${post.slug}.md`)).text());
}

// 본문의 #소제목 링크는 글 주소를 잃지 않도록 주소를 바꾸지 않고 이동한다
function handleAnchorClick(event) {
  const link = event.target.closest('a[href^="#"]');
  if (!link || event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey) return;

  const hash = link.getAttribute('href');
  if (hash.startsWith('#/')) return;

  event.preventDefault();
  let id = hash.slice(1);
  try {
    id = decodeURIComponent(id);
  } catch {
    // 잘못 인코딩된 주소는 적힌 그대로 찾는다
  }
  if (!id) return;

  const selector = `[id="${CSS.escape(id)}"]`;
  const target = main.querySelector(selector) ?? document.querySelector(selector);
  if (!target) return;
  if (!target.hasAttribute('tabindex')) target.tabIndex = -1;
  target.focus({ preventScroll: true });
  target.scrollIntoView();
}

// ── 데이터 ───────────────────────────────────────────

async function request(path) {
  // 글을 고친 뒤 새로고침하면 바로 보이도록 서버에 변경 여부를 확인한다
  const response = await fetch(path, { cache: 'no-cache' });
  if (!response.ok) throw new Error(`${path}: HTTP ${response.status}`);
  return response;
}

async function loadPosts() {
  const list = await (await request('posts/index.json')).json();
  return list.sort((a, b) => b.date.localeCompare(a.date));
}

// 웹앱 목록은 없거나 읽지 못해도 글 목록은 보여야 하므로 실패하면 빈 목록으로 둔다
async function loadApps() {
  try {
    const list = await (await request('apps/index.json')).json();
    return list.filter((app) => /^[a-z0-9-]+$/.test(app.slug) && app.title);
  } catch (error) {
    console.error(error);
    return [];
  }
}

// ── 화면 ─────────────────────────────────────────────

function listView(items, appItems = []) {
  const heading = pageHeading('글 목록');
  const appSection = appItems.length ? [appListView(appItems), el('h2', { className: 'section-title' }, '글')] : [];
  // 웹앱이 있으면 맨 위 제목을 사이트 소개로 바꾸고, 웹앱과 글을 소제목으로 나눈다
  if (appSection.length) heading.textContent = siteTitle;

  if (items.length === 0) {
    return { nodes: [heading, ...appSection, el('p', { className: 'notice' }, '아직 글이 없습니다.')] };
  }

  const list = el(
    'ul',
    { className: 'post-list' },
    ...items.map((post) =>
      el(
        'li',
        {},
        el(appSection.length ? 'h3' : 'h2', {}, el('a', { href: `#/posts/${post.slug}` }, post.title)),
        post.description ? el('p', {}, post.description) : '',
        postMeta(post),
      ),
    ),
  );
  return { nodes: [heading, ...appSection, list] };
}

// 웹앱 카드: 미리보기 이미지, 제목, 설명. 누르면 같은 탭에서 웹앱으로 이동한다
function appListView(appItems) {
  return el(
    'section',
    { className: 'apps' },
    el('h2', { className: 'section-title' }, '웹앱'),
    el(
      'ul',
      { className: 'app-list' },
      ...appItems.map((app) =>
        el(
          'li',
          {},
          el(
            'a',
            { className: 'app-card', href: `apps/${app.slug}/` },
            el('img', { src: `apps/${app.slug}/preview.png`, alt: '', loading: 'lazy', width: 720, height: 900 }),
            el('span', { className: 'app-title' }, app.title),
            app.description ? el('span', { className: 'app-desc' }, app.description) : '',
          ),
        ),
      ),
    ),
  );
}

function postView(post, markdown) {
  const body = el('div', { className: 'post-body' });
  body.innerHTML = renderMarkdown(markdown); // 변환기가 본문의 HTML을 모두 이스케이프한다

  const article = el(
    'article',
    {},
    el('header', { className: 'post-header' }, pageHeading(post.title), postMeta(post)),
    body,
  );
  return { title: post.title, nodes: [article, backLink()] };
}

function messageView(title, text) {
  return { title, nodes: [pageHeading(title), el('p', { className: 'notice' }, text), backLink()] };
}

function pageHeading(text) {
  return el('h1', { tabIndex: -1 }, text);
}

function backLink() {
  return el('p', { className: 'back-link' }, el('a', { href: '#/' }, '← 글 목록으로'));
}

function postMeta({ date, tags = [] }) {
  const [year, month, day] = date.split('-').map(Number);
  return el(
    'div',
    { className: 'post-meta' },
    el('time', { dateTime: date }, `${year}년 ${month}월 ${day}일`),
    ...tags.map((tag) => el('span', { className: 'tag' }, tag)),
  );
}

// 문자열 자식은 텍스트로만 들어가므로 HTML로 해석되지 않는다
function el(tag, props, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
}
