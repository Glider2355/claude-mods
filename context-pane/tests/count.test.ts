import { expect, test } from 'claude-code/testing'

import type { Entry } from '../types'
import {
  addHit,
  afterCompact,
  bar,
  estimateTokens,
  fileHit,
  formatTokens,
  kindOfPath,
  MAX_ENTRIES,
  memoryHit,
  percentText,
  readTokens,
  reloadHit,
  seedHits,
  shortPath,
  shown,
  skillDir,
  skillHit,
  skillOf,
  totals,
} from '../hooks/count'

const none: Entry[] = []

test('トークンは、英数字 4 文字で 1、かな・漢字 1 文字で 1 と見積もる', () => {
  expect(estimateTokens('')).toBe(0)
  expect(estimateTokens('abcdefgh')).toBe(2)
  expect(estimateTokens('abc')).toBe(1)
  expect(estimateTokens('こんにちは')).toBe(5)
  expect(estimateTokens('héllo wörld')).toBe(4)
  expect(estimateTokens('README を読む')).toBe(5)
})

test('画像の Read は、出した大きさから見積もる', () => {
  expect(readTokens('abcdefgh', { type: 'text', file: {} })).toBe(2)
  expect(readTokens('', { type: 'image', file: { dimensions: { displayWidth: 1500, displayHeight: 1000 } } })).toBe(2000)
  expect(readTokens('', { type: 'image', file: {} })).toBe(0)
  expect(readTokens(undefined, undefined)).toBe(0)
})

test('トークンと割合を、短く書く', () => {
  expect(formatTokens(0)).toBe('0')
  expect(formatTokens(999)).toBe('999')
  expect(formatTokens(1234)).toBe('1.2k')
  expect(formatTokens(9960)).toBe('10k')
  expect(formatTokens(123_456)).toBe('123k')
  expect(formatTokens(1_234_567)).toBe('1.2M')
  expect(percentText(5000, 200_000)).toBe('2.5%')
  expect(percentText(50_000, 200_000)).toBe('25%')
  expect(percentText(10, 200_000)).toBe('<0.1%')
  expect(percentText(0, 200_000)).toBe('0.0%')
  expect(percentText(10, 0)).toBe('')
})

test('棒は、0 でなければ 1 升は塗る', () => {
  expect(bar(0, 100, 4)).toEqual(['', '░░░░'])
  expect(bar(1, 100, 4)).toEqual(['█', '░░░'])
  expect(bar(50, 100, 4)).toEqual(['██', '░░'])
  expect(bar(100, 100, 4)).toEqual(['████', ''])
  expect(bar(500, 100, 4)).toEqual(['████', ''])
  expect(bar(5, 0, 4)).toEqual(['', '░░░░'])
})

test('道から種類を決め、短い道にする', () => {
  expect(kindOfPath('/repo/README.md')).toBe('md')
  expect(kindOfPath('/repo/docs/a.MDX')).toBe('md')
  expect(kindOfPath('/repo/src/a.ts')).toBe('file')
  expect(shortPath('/repo/docs/guide.md', '/repo')).toBe('docs/guide.md')
  expect(shortPath('/home/u/.claude/skills/review/SKILL.md', '/repo')).toBe('…/skills/review/SKILL.md')
  expect(shortPath('/etc/a.md', '/repo')).toBe('/etc/a.md')
  expect(shortPath('/a/b/c/d.md', '')).toBe('…/b/c/d.md')
})

test('同じものを読むたびに、回数とトークンを足す。サブエージェントのぶんは分ける', () => {
  let list = addHit(none, fileHit('/repo/a.md', 1000, false, 1))
  list = addHit(list, fileHit('/repo/a.md', 40, false, 2))
  list = addHit(list, fileHit('/repo/a.md', 500, true, 3))
  list = addHit(list, skillHit('/review', '/skills/review', 2000, false, 4))

  expect(list).toEqual([
    {
      id: 'file:/repo/a.md',
      kind: 'md',
      name: 'a.md',
      path: '/repo/a.md',
      count: 2,
      tokens: 1040,
      liveCount: 2,
      liveTokens: 1040,
      subCount: 1,
      subTokens: 500,
      lastAt: 3,
    },
    {
      id: 'skill:review',
      kind: 'skill',
      name: 'review',
      path: '/skills/review',
      count: 1,
      tokens: 2000,
      liveCount: 1,
      liveTokens: 2000,
      subCount: 0,
      subTokens: 0,
      lastAt: 4,
    },
  ])
})

test('圧縮のあとは、今のウィンドウのぶんを 0 に戻す。CLAUDE.md は 1 回ぶんを残す', () => {
  let list = addHit(none, fileHit('/repo/a.md', 1000, false, 1))
  list = addHit(list, memoryHit('/repo/CLAUDE.md', 300, false, 1))
  list = addHit(list, memoryHit('/repo/CLAUDE.md', 300, false, 2))
  list = afterCompact(list)

  expect(list.map(e => [e.id, e.count, e.tokens, e.liveCount, e.liveTokens])).toEqual([
    ['file:/repo/a.md', 1, 1000, 0, 0],
    ['memory:/repo/CLAUDE.md', 2, 600, 1, 300],
  ])

  // 圧縮のあとの読み直しは、回数を足すが、今のウィンドウには 1 回ぶんだけ。順番が逆でも同じ。
  const reloaded = reloadHit(list, memoryHit('/repo/CLAUDE.md', 320, false, 3))
  expect(reloaded[1]).toMatchObject({ count: 3, tokens: 920, liveCount: 1, liveTokens: 320 })
  expect(afterCompact(reloaded)[1]).toMatchObject({ count: 3, liveCount: 1, liveTokens: 320 })
})

test('覚える数には上限があり、いちばん前に読んだものから捨てる', () => {
  let list = none
  for (let i = 0; i <= MAX_ENTRIES; i++) list = addHit(list, fileHit(`/repo/${i}.md`, 1, false, i))

  expect(list.length).toBe(MAX_ENTRIES)
  expect(list.some(entry => entry.id === 'file:/repo/0.md')).toBe(false)
  expect(list.some(entry => entry.id === `file:/repo/${MAX_ENTRIES}.md`)).toBe(true)
})

test('絞り込み、トークンか回数の順に並べ、合計を出す', () => {
  let list = addHit(none, fileHit('/repo/a.md', 100, false, 1))
  list = addHit(list, fileHit('/repo/a.md', 100, false, 2))
  list = addHit(list, fileHit('/repo/a.md', 100, false, 3))
  list = addHit(list, fileHit('/repo/b.ts', 5000, false, 4))
  list = addHit(list, skillHit('review', '', 2000, false, 5))
  list = addHit(list, fileHit('/repo/sub.md', 700, true, 6))

  expect(shown(list, 'all', 'live', 'tokens').map(e => e.name)).toEqual(['b.ts', 'review', 'a.md', 'sub.md'])
  expect(shown(list, 'all', 'live', 'count').map(e => e.name)).toEqual(['a.md', 'b.ts', 'review', 'sub.md'])
  expect(shown(list, 'md', 'live', 'tokens').map(e => e.name)).toEqual(['a.md', 'sub.md'])
  expect(totals(shown(list, 'all', 'live', 'tokens'), 'live')).toEqual({
    items: 3,
    count: 5,
    tokens: 7300,
    subCount: 1,
    subTokens: 700,
  })

  // 圧縮で消えたものは、今のウィンドウには出さない。累計には出す。
  const squeezed = afterCompact(list)
  expect(shown(squeezed, 'all', 'live', 'tokens').map(e => e.name)).toEqual(['sub.md'])
  expect(shown(squeezed, 'all', 'total', 'tokens').map(e => e.name)).toEqual(['b.ts', 'review', 'a.md', 'sub.md'])
})

test('スキルのフォルダの中のファイルは、そのスキルのものと分かる', () => {
  const body = 'Base directory for this skill: /tmp/bundled/authoring\n\n本文'
  expect(skillDir('/x/SKILL.md', body)).toBe('/tmp/bundled/authoring')
  expect(skillDir('/home/u/.claude/skills/review/SKILL.md', '本文')).toBe('/home/u/.claude/skills/review')
  expect(skillDir(undefined, '本文')).toBe('')

  let list = addHit(none, skillHit('authoring', '/tmp/bundled/authoring', 100, false, 1))
  list = addHit(list, fileHit('/tmp/bundled/authoring/reference.md', 100, false, 2))
  list = addHit(list, fileHit('/repo/.claude/skills/deploy/steps.md', 100, false, 3))
  list = addHit(list, fileHit('/repo/README.md', 100, false, 4))

  expect(list.map(entry => skillOf(entry, list))).toEqual(['', 'authoring', 'deploy', ''])
})

test('mod が載る前の会話から、Read とスキルの呼び出しを拾う', () => {
  const body = `Base directory for this skill: /skills/review\n\n${'x'.repeat(3960)}`
  const rows = [
    { role: 'user' as const, text: 'レビューして', toolUses: [] },
    {
      role: 'assistant' as const,
      text: '',
      toolUses: [
        { tool_use_id: 't1', tool: 'Read', input: { file_path: '/repo/a.md' }, text: 'x'.repeat(400) },
        { tool_use_id: 't2', tool: 'Read', input: { file_path: '/repo/gone.md' }, text: 'no such file', isError: true as const },
        { tool_use_id: 't3', tool: 'Read', input: { file_path: '/repo/seen.md' }, text: 'x'.repeat(400) },
        { tool_use_id: 't4', tool: 'Read', input: { file_path: '/repo/running.md' } },
        { tool_use_id: 't5', tool: 'Bash', input: { command: 'cat /repo/a.md' }, text: 'x'.repeat(400) },
        {
          tool_use_id: 't6',
          tool: 'Skill',
          input: { skill: 'review' },
          result: { success: true, commandName: 'review' },
          text: 'Launching skill: review',
        },
        {
          tool_use_id: 't7',
          tool: 'Skill',
          input: { skill: 'deep' },
          result: { success: true, commandName: 'deep', status: 'forked', result: '終わり' },
          text: '終わり',
        },
      ],
    },
    { role: 'user' as const, text: body, toolUses: [] },
  ]

  const hits = seedHits(rows, new Set(['t3']), 9)

  expect(hits.map(hit => [hit.id, hit.tokens, hit.isSub])).toEqual([
    ['file:/repo/a.md', 100, false],
    ['skill:review', estimateTokens(body), false],
    // 本文は 1 つの呼び出しにだけ当てる。別のエージェントで走ったものは、サブエージェントのぶん。
    ['skill:deep', estimateTokens('終わり'), true],
  ])
  expect(hits[1]?.path).toBe('/skills/review')
})
