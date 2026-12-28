import test from 'node:test';
import assert from 'node:assert/strict';
import { renderMarkdown } from '../js/markdown.js';

// 줄바꿈은 화면에 영향이 없으므로 무시하고 비교한다
const render = (md) => renderMarkdown(md).replace(/\n/g, '');
const check = (name, md, expected) => test(name, () => assert.equal(render(md), expected));

check('제목과 고유한 id', '## 제목 하나\n## 제목 하나 ##', '<h2 id="제목-하나">제목 하나</h2><h2 id="제목-하나-1">제목 하나</h2>');
check('공백 없는 #은 제목이 아니다', '#태그', '<p>#태그</p>');
check('문단 구분', '하나\n\n둘', '<p>하나</p><p>둘</p>');
check('Windows 줄바꿈', '하나\r\n\r\n둘', '<p>하나</p><p>둘</p>');
check('강제 줄바꿈', '하나  \n둘\\\n셋', '<p>하나<br>둘<br>셋</p>');
check('구분선', '위\n\n---\n\n* * *', '<p>위</p><hr><hr>');
check('빈 입력', '', '');

check('강조', '**굵게** *기울임* ~~취소~~ __굵게__ _기울임_', '<p><strong>굵게</strong> <em>기울임</em> <del>취소</del> <strong>굵게</strong> <em>기울임</em></p>');
check('조사가 붙은 강조', '**"중요"**한 *말*이', '<p><strong>&quot;중요&quot;</strong>한 <em>말</em>이</p>');
check('겹친 강조', '***둘 다*** **굵게 *안쪽* 끝**', '<p><strong><em>둘 다</em></strong> <strong>굵게 <em>안쪽</em> 끝</strong></p>');
check('강조가 아닌 기호', '2 * 3 * 4 snake_case_name **열림', '<p>2 * 3 * 4 snake_case_name **열림</p>');
check('백슬래시 이스케이프', '\\*별\\* \\`코드\\`', '<p>*별* `코드`</p>');
check('숫자가 자리표시자와 섞이지 않는다', '`a`1`b`', '<p><code>a</code>1<code>b</code></p>');

check('인라인 코드 안은 해석하지 않는다', '`**a** <b> [x](y)`', '<p><code>**a** &lt;b&gt; [x](y)</code></p>');
check('백틱이 든 인라인 코드', '`` a`b ``', '<p><code>a`b</code></p>');
check('코드 블록', '```js\nconst a = "**b**";\n\n# c\n```\n끝', '<pre tabindex="0"><code class="language-js">const a = &quot;**b**&quot;;# c</code></pre><p>끝</p>');
check('닫히지 않은 코드 블록', '```\na', '<pre tabindex="0"><code>a</code></pre>');
test('코드 블록의 들여쓰기와 빈 줄 유지', () => {
  assert.match(renderMarkdown('```\na\n\n\tb\n  c\n```'), /<code>a\n\n\tb\n {2}c\n<\/code>/);
});

check('링크', '[글 **굵게**](https://a.com/x_(y)?a=1&b=2 "제목")', '<p><a href="https://a.com/x_(y)?a=1&amp;b=2" title="제목">글 <strong>굵게</strong></a></p>');
check('상대 링크와 앵커', '[a](#/posts/b) [c](#제목) [d](../e.html) [f](mailto:a@b.c)', '<p><a href="#/posts/b">a</a> <a href="#제목">c</a> <a href="../e.html">d</a> <a href="mailto:a@b.c">f</a></p>');
check('주소 속 밑줄은 강조가 아니다', '[a](b_c_d) [e](f_g_h)', '<p><a href="b_c_d">a</a> <a href="f_g_h">e</a></p>');
check('이미지', '![설명 "a"](images/a.jpg)', '<p><img src="images/a.jpg" alt="설명 &quot;a&quot;" loading="lazy"></p>');
check('이미지 링크', '[![a](b.png)](c)', '<p><a href="c"><img src="b.png" alt="a" loading="lazy"></a></p>');

check('목록', '- 하나\n- 둘\n- 셋', '<ul><li>하나</li><li>둘</li><li>셋</li></ul>');
check('중첩 목록', '- a\n  - b\n    - c\n- d', '<ul><li>a<ul><li>b<ul><li>c</li></ul></li></ul></li><li>d</li></ul>');
check('네 칸·탭 중첩 목록', '- a\n    - b\n    - c\n- d\n\t- e', '<ul><li>a<ul><li>b</li><li>c</li></ul></li><li>d<ul><li>e</li></ul></li></ul>');
check('번호 목록 아래 두 칸 중첩', '1. a\n  - b\n    - c\n2. d', '<ol><li>a<ul><li>b<ul><li>c</li></ul></li></ul></li><li>d</li></ol>');
check('시작 번호', '3. a\n4. b', '<ol start="3"><li>a</li><li>b</li></ol>');
check('띄어 쓴 목록은 문단으로 감싼다', '- a\n\n- b', '<ul><li><p>a</p></li><li><p>b</p></li></ul>');
check('목록 안의 코드 블록', '- a\n  ```\n  x\n  ```', '<ul><li>a<pre tabindex="0"><code>x</code></pre></li></ul>');
check('목록 뒤의 문단', '- a\n\n끝', '<ul><li>a</li></ul><p>끝</p>');
check('문단 속 날짜는 목록이 아니다', '작성일\n2026. 1. 1.', '<p>작성일2026. 1. 1.</p>');

check('인용문', '> a\n> > b\n>\n> - c', '<blockquote><p>a</p><blockquote><p>b</p></blockquote><ul><li>c</li></ul></blockquote>');

const table = (inner) => `<div class="table-wrap" tabindex="0" role="region" aria-label="표"><table>${inner}</table></div>`;
check('표', '| a | b | c |\n|---|:-:|--:|\n| **1** | x \\| y |\n\n끝', table('<thead><tr><th>a</th><th class="align-center">b</th><th class="align-right">c</th></tr></thead><tbody><tr><td><strong>1</strong></td><td class="align-center">x | y</td><td class="align-right"></td></tr></tbody>') + '<p>끝</p>');

check('HTML 이스케이프', '<script>alert(1)</script> &amp;', '<p>&lt;script&gt;alert(1)&lt;/script&gt; &amp;amp;</p>');
for (const url of ['javascript:alert`1`', 'JaVaScRiPt:x', 'java\\script:x', 'data:text/html,x', 'vbscript:x', '\u0001javascript:x']) {
  test(`위험한 주소 차단: ${JSON.stringify(url)}`, () => {
    assert.doesNotMatch(render(`[a](${url})`), /<a /);
    assert.doesNotMatch(render(`![a](${url})`), /<img /);
  });
}
test('속성 밖으로 빠져나갈 수 없다', () => {
  assert.doesNotMatch(render('[a](x"onclick="y) ![b" onerror="z](w)'), /" on(click|error)=|"on/);
  assert.doesNotMatch(render('```a"onclick="b\n```'), /"onclick/);
});

test('비정상 입력에도 빨리 끝난다', () => {
  const began = performance.now();
  for (const part of ['>', '- ', '[', '*', '**a', '`', '_a ', '![', '[a](', '|', '~~a']) {
    renderMarkdown(part.repeat(3000));
  }
  assert.ok(performance.now() - began < 5000);
});
