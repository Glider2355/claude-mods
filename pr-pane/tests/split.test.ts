import { expect, test } from 'claude-code/testing'

import { createdPrs, parseRemote, sessionIds } from '../hooks/github'
import { splitRows } from '../hooks/split'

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
