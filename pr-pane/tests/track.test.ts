import { expect, test } from 'claude-code/testing'

import type { PrListItem } from '../types'
import {
  bashRefs,
  closingNumbers,
  groupsOf,
  markOf,
  mcpRefs,
  mentionedNumbers,
  textRefs,
  toolRefs,
  touchedKeys,
  urlKey,
} from '../hooks/track'

test('gh の命令と URL から、名指しした issue / PR を拾う', () => {
  expect(bashRefs('gh issue view 12')).toEqual({ refs: [], numbers: [12] })
  expect(bashRefs('gh pr checks --watch 7 && gh issue comment #3 -b done')).toEqual({ refs: [], numbers: [7, 3] })
  expect(bashRefs('gh pr view 5 -R Acme/App --json title')).toEqual({ refs: [{ repo: 'Acme/App', number: 5 }], numbers: [] })
  expect(bashRefs('gh api repos/o/r/issues/9/comments -f body=hi')).toEqual({ refs: [{ repo: 'o/r', number: 9 }], numbers: [] })
  expect(bashRefs('gh api repos/{owner}/{repo}/pulls/4')).toEqual({ refs: [], numbers: [4] })
  expect(bashRefs('open https://github.com/o/r/pull/8')).toEqual({ refs: [{ repo: 'o/r', number: 8 }], numbers: [] })
  expect(bashRefs('git commit -m "一覧を直す (Fixes #21)"')).toEqual({ refs: [], numbers: [21] })
})

test('一覧を取るだけの命令や、番号でない数は拾わない', () => {
  expect(bashRefs('gh issue list --limit 30')).toEqual({ refs: [], numbers: [] })
  expect(bashRefs('gh pr list --state open')).toEqual({ refs: [], numbers: [] })
  expect(bashRefs('gh pr view --json number')).toEqual({ refs: [], numbers: [] })
  expect(bashRefs('gh pr checks --interval 10')).toEqual({ refs: [], numbers: [] })
  expect(bashRefs('echo "#12" # 12 個')).toEqual({ refs: [], numbers: [] })
  expect(bashRefs('gh api repos/o/r/issues?per_page=100')).toEqual({ refs: [], numbers: [] })
})

test('GitHub MCP の道具は、引数の owner・repo と番号で拾う', () => {
  expect(mcpRefs('mcp__github__issue_read', { method: 'get', owner: 'o', repo: 'r', issue_number: 12 }).refs).toEqual([
    { repo: 'o/r', number: 12 },
  ])
  expect(mcpRefs('mcp__plugin_github_github__pull_request_read', { owner: 'o', repo: 'r', pullNumber: 7 }).refs).toEqual([
    { repo: 'o/r', number: 7 },
  ])
  expect(mcpRefs('mcp__github__list_issues', { owner: 'o', repo: 'r' }).refs).toEqual([])
  expect(mcpRefs('mcp__slack__read', { owner: 'o', repo: 'r', issue_number: 1 }).refs).toEqual([])
})

test('作る呼び出しは答えの URL を拾い、読む呼び出しの答えは見ない', () => {
  const made = '{"url":"https://github.com/o/r/issues/31"}'
  expect(toolRefs('mcp__github__issue_write', { method: 'create', owner: 'o', repo: 'r', title: 't' }, made).refs).toEqual([
    { repo: 'o/r', number: 31 },
  ])
  expect(toolRefs('Bash', { command: 'gh issue create -t t -b b' }, 'https://github.com/o/r/issues/32\n').refs).toEqual([
    { repo: 'o/r', number: 32 },
  ])
  const body = '{"body":"see https://github.com/o/r/issues/99"}'
  expect(toolRefs('mcp__github__issue_read', { method: 'get', owner: 'o', repo: 'r', issue_number: 12 }, body).refs).toEqual([
    { repo: 'o/r', number: 12 },
  ])
})

test('文の中の #12 と URL を拾う。色・見出し・貼ったログの番号は拾わない', () => {
  expect(mentionedNumbers('#12 を直して。#12 と #7')).toEqual([12, 7])
  expect(mentionedNumbers('# 12 見出し、a#3、&#39;、#0、#abc、#12-x')).toEqual([])
  expect(textRefs('https://github.com/o/r/issues/5 と #6 をお願い')).toEqual({ refs: [{ repo: 'o/r', number: 5 }], numbers: [6] })
  const log = Array.from({ length: 12 }, (_, i) => `#${i + 1} [build ${i + 1}/12] RUN step`).join('\n')
  expect(textRefs(`${log}\nhttps://github.com/o/r/pull/2`)).toEqual({ refs: [{ repo: 'o/r', number: 2 }], numbers: [] })
})

test('鍵は小文字の owner/repo#番号。リポジトリの無い番号は今のリポジトリで読む', () => {
  expect(touchedKeys({ refs: [{ repo: 'Acme/App', number: 5 }], numbers: [6, 5] }, 'Acme/App')).toEqual(['acme/app#5', 'acme/app#6'])
  expect(touchedKeys({ refs: [], numbers: [6] }, '')).toEqual([])
  expect(urlKey('https://github.com/Acme/App/pull/5')).toBe('acme/app#5')
  expect(urlKey('https://example.com/')).toBe('')
})

test('PR の本文の閉じる言葉から、issue の番号を拾う', () => {
  expect(closingNumbers('Closes #12\nfixes: #3、Resolved https://github.com/o/r/issues/8\nsee #99')).toEqual([12, 3, 8])
  expect(closingNumbers('prefixes #1, disclose #2')).toEqual([])
})

const pr = (number: number, head: string, sessions: string[], closes: number[]): PrListItem => ({
  number,
  title: `PR ${number}`,
  url: `https://github.com/O/R/pull/${number}`,
  head,
  author: 'claude',
  isDraft: false,
  reviewDecision: '',
  ci: 'none',
  checks: { success: 0, failure: 0, pending: 0, skipped: 0 },
  sessions,
  closes,
})

test('まとまりごとに issue / PR を決める。PR が閉じる issue は、その PR を扱うまとまりのもの', () => {
  const prs = [pr(20, 'claude/mine', [], [12]), pr(21, 'claude/kid', [], [13]), pr(22, 'x', ['KIDSESSION2'], []), pr(23, 'y', [], [])]
  const groups = groupsOf(
    {
      mine: ['O/R#20', 'o/r#5'],
      agents: ['o/r#6'],
      children: [
        { id: 'KIDSESSION1', branch: 'claude/kid', title: '子 1', refs: ['o/r#14'] },
        { id: 'KIDSESSION2', branch: '' },
      ],
    },
    prs,
  )
  expect(groups.map(g => g.keys)).toEqual([
    ['o/r#20', 'o/r#5', 'o/r#12'],
    ['o/r#6'],
    ['o/r#14', 'o/r#21', 'o/r#13'],
    ['o/r#22'],
  ])
  expect(markOf('o/r#12', groups)).toBe('mine')
  expect(markOf('o/r#13', groups)).toBe('child')
  expect(markOf('o/r#6', groups)).toBe('child')
  expect(markOf('o/r#23', groups)).toBe('other')
  expect(markOf('', groups)).toBe('other')
})
