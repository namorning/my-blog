import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { test } from 'node:test';

const root = new URL('../', import.meta.url);
const html = readFileSync(new URL('index.html', root), 'utf8');

test('스크립트와 스타일은 모두 같은 버전으로 부른다', () => {
  const versions = [...html.matchAll(/([\w-]+\.(?:js|css))\?v=([\w-]+)/g)];
  const files = readdirSync(root).filter((name) => /\.(js|css)$/.test(name)).sort();
  assert.deepEqual(versions.map((match) => match[1]).sort(), files);
  assert.equal(new Set(versions.map((match) => match[2])).size, 1);
});
