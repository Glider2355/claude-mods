import { expect, test } from 'claude-code/testing'

import { createdPrs, parseRemote, sessionIds } from '../hooks/github'
import { cutPatch, splitRows } from '../hooks/split'
import { statBlocks, treeOrder, treeRows } from '../hooks/tree'
import type { PrFile } from '../types'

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

const file = (path: string): PrFile => ({ path, status: 'modified', additions: 1, deletions: 0, patch: '', isPatchCut: false })

test('ファイルの道からツリーを組む。フォルダが先、中がフォルダ 1 つだけならつなげ、畳んだ中は出さない', () => {
  const files = ['b.md', 'src/z.ts', 'src/lib/deep/only/x.ts', 'src/Lib2/y.ts', 'A.md', 'docs/guide/intro.md'].map(file)
  const show = (closed: string[] = []) =>
    treeRows(files, new Set(closed)).map(row => `${'  '.repeat(row.depth)}${row.kind === 'dir' ? `${row.name}/` : row.name}`)
  expect(show()).toEqual([
    'docs/guide/',
    '  intro.md',
    'src/',
    '  lib/deep/only/',
    '    x.ts',
    '  Lib2/',
    '    y.ts',
    '  z.ts',
    'A.md',
    'b.md',
  ])
  expect(show(['src'])).toEqual(['docs/guide/', '  intro.md', 'src/', 'A.md', 'b.md'])
  expect(treeRows(files, new Set(['src'])).find(row => row.path === 'src')).toMatchObject({ isOpen: false, fileCount: 3 })
  // つなげたフォルダの path は、いちばん深いフォルダの道。
  expect(treeRows(files).find(row => row.name === 'lib/deep/only')?.path).toBe('src/lib/deep/only')
  expect(treeOrder(files).map(f => f.path)).toEqual([
    'docs/guide/intro.md',
    'src/lib/deep/only/x.ts',
    'src/Lib2/y.ts',
    'src/z.ts',
    'A.md',
    'b.md',
  ])
})

test('増減の升は 5 つ。少しでもあれば 1 升は出し、合わせて 5 を超えない', () => {
  expect(statBlocks(0, 0)).toEqual({ added: 0, removed: 0, neutral: 5 })
  expect(statBlocks(2, 1)).toEqual({ added: 2, removed: 1, neutral: 2 })
  expect(statBlocks(100, 40)).toEqual({ added: 4, removed: 1, neutral: 0 })
  expect(statBlocks(500, 1)).toEqual({ added: 4, removed: 1, neutral: 0 })
  expect(statBlocks(0, 30)).toEqual({ added: 0, removed: 5, neutral: 0 })
  expect(statBlocks(5, 5)).toEqual({ added: 2, removed: 3, neutral: 0 })
})
