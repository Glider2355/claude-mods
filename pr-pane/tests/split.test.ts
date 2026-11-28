import { expect, test } from 'claude-code/testing'

import { createdPrs, parseRemote, sessionIds } from '../hooks/github'
import { highlight } from '../hooks/highlight'
import { cutPatch, splitRows } from '../hooks/split'

test('消した行と足した行を左右の組にし、余りは片側を空ける', () => {
  const rows = splitRows('@@ -10,3 +10,4 @@ fn\n a\n-b\n-c\n+B\n+C\n+D\n\\ No newline at end of file')
  expect(rows[0]).toEqual({ kind: 'hunk', text: '@@ -10,3 +10,4 @@ fn' })
  expect(rows.slice(1)).toEqual([
    { kind: 'line', left: { no: 10, text: 'a', kind: 'context' }, right: { no: 10, text: 'a', kind: 'context' } },
    { kind: 'line', left: { no: 11, text: 'b', kind: 'removed' }, right: { no: 11, text: 'B', kind: 'added' } },
    { kind: 'line', left: { no: 12, text: 'c', kind: 'removed' }, right: { no: 12, text: 'C', kind: 'added' } },
    { kind: 'line', left: { no: null, text: '', kind: 'empty' }, right: { no: 13, text: 'D', kind: 'added' } },
  ])
})

test('GitHub・SSH・クラウドの中継のどのリモートからも owner/repo を取る', () => {
  expect(parseRemote('git@github.com:o/r.git')).toEqual({ owner: 'o', name: 'r' })
  expect(parseRemote('https://github.com/o/r')).toEqual({ owner: 'o', name: 'r' })
  expect(parseRemote('http://local_proxy@127.0.0.1:1234/git/o/my.repo\n')).toEqual({ owner: 'o', name: 'my.repo' })
  expect(parseRemote('')).toBeNull()
})

test('作った PR の URL を、重ねずに拾う', () => {
  const text = 'https://github.com/o/r/pull/7\n{"html_url":"https://github.com/o/r/pull/7","base":"https://github.com/o/r/pull/8x"}'
  expect(createdPrs(text)).toEqual([
    { repo: 'o/r', number: 7 },
    { repo: 'o/r', number: 8 },
  ])
})

test('PR の本文・環境・create_session の答えから、セッションの ID を前置きを除いて拾う', () => {
  expect(sessionIds('https://claude.ai/code/session_01AbCdEfGh\nhttps://claude.ai/code/session_01AbCdEfGh')).toEqual(['01AbCdEfGh'])
  expect(sessionIds('cse_01AbCdEfGh')).toEqual(['01AbCdEfGh'])
  expect(sessionIds('my_session_x と env_01AbCdEfGh は違う')).toEqual([])
})

test('patch を途中で切ったら、最後の hunk の行数を残した行に合わせる', () => {
  const patch = '@@ -1,2 +1,2 @@\n a\n-b\n+B\n@@ -10,4 +10,5 @@ fn\n c\n-d\n+D\n+E\n e'
  expect(cutPatch(patch, 100)).toBe(patch)
  expect(cutPatch(patch, 7)).toBe('@@ -1,2 +1,2 @@\n a\n-b\n+B\n@@ -10,2 +10,1 @@ fn\n c\n-d')
  expect(splitRows(cutPatch(patch, 7)).at(-1)).toEqual({
    kind: 'line',
    left: { no: 11, text: 'd', kind: 'removed' },
    right: { no: null, text: '', kind: 'empty' },
  })
})

test('言語の色のために 1 行を切り分ける。切り分けた字をつなぐと元の行に戻る', () => {
  const kinds = (line: string, path: string) => highlight(line, path).map(t => [t.text, t.kind ?? ''])
  expect(kinds("  const total = sum(a, 1) // 合計 'x'", 'src/a.ts')).toEqual([
    ['  ', ''],
    ['const', 'keyword'],
    [' total = sum(a, ', ''],
    ['1', 'number'],
    [') ', ''],
    ["// 合計 'x'", 'comment'],
  ])
  expect(kinds('return rows.map(row => <Text mono wrap="truncate-end">)', 'a.tsx')).toEqual([
    ['return', 'keyword'],
    [' rows.map(row => <', ''],
    ['Text', 'type'],
    [' mono wrap=', ''],
    ['"truncate-end"', 'string'],
    ['>)', ''],
  ])
  expect(kinds('  name: "pr-pane" # 名前', 'a.yml')).toEqual([
    ['  name: ', ''],
    ['"pr-pane"', 'string'],
    [' ', ''],
    ['# 名前', 'comment'],
  ])
  expect(kinds('## 見出し', 'README.md')).toEqual([['## 見出し', 'keyword']])
  expect(kinds('`gh pr` を使う', 'README.md')).toEqual([
    ['`gh pr`', 'string'],
    [' を使う', ''],
  ])
  // 知らない拡張子は色を付けない。閉じていない文字列は行の終わりまで。
  expect(kinds('const a = 1', 'a.unknownext')).toEqual([['const a = 1', '']])
  expect(kinds('x = "abc', 'a.py')).toEqual([
    ['x = ', ''],
    ['"abc', 'string'],
  ])
  for (const [line, path] of [
    ["if (a.b_c1 === 0x1f && s !== 'it\\'s') { /* x */ y() }", 'a.ts'],
    ['SELECT id FROM users WHERE name = \'a\' -- 絞る', 'q.sql'],
    ['<div class="a"><!-- c --></div>', 'a.html'],
  ] as const) {
    expect(highlight(line, path).map(t => t.text).join('')).toBe(line)
  }
})
