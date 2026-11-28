import { expect, mock, test } from 'claude-code/testing'
import type { TestBody } from 'claude-code/testing'

import type { SeedRow } from '../hooks/count'

const PANE = {
  plugin: 'context-pane',
  component: 'Pane',
  requestId: 'context-pane',
  props: {
    title: 'コンテキスト',
    isFocused: false,
    bodyColumns: 40,
    placement: 'dock',
    scroll: { offset: 0, bodyRows: 30 },
    view: {},
  },
} as const

type Dollar = Parameters<TestBody>[0]
type On = Parameters<TestBody>[1]

// テストの環境の型には setTimeout が無いが、動く。
const later = (globalThis as unknown as { setTimeout: (fn: (v?: unknown) => void, ms: number) => void }).setTimeout
// session.start と道具の呼び出しのあと、待たずに走らせた取り直しが終わるまで。
const settle = () => new Promise(resolve => later(resolve, 20))

const BREAKDOWN = {
  categories: [
    { name: 'System prompt', tokens: 4000, color: 'promptBorder', isDeferred: false, kind: 'used' },
    { name: 'Messages', tokens: 40_000, color: 'permission', isDeferred: false, kind: 'used' },
    { name: 'MCP tools (deferred)', tokens: 9000, color: 'inactive', isDeferred: true, kind: 'deferred' },
    { name: 'Free space', tokens: 150_000, color: 'inactive', isDeferred: false, kind: 'free' },
  ],
  totalTokens: 50_000,
  maxTokens: 200_000,
  rawMaxTokens: 200_000,
  autocompactSource: 'auto',
  percentage: 25,
  gridRows: [],
  model: 'claude-test',
  modelLabel: 'Test 1',
  memoryFiles: [
    { path: '/repo/CLAUDE.md', type: 'Project', tokens: 1200 },
    { path: '/home/u/.claude/CLAUDE.md', type: 'User', tokens: 300 },
  ],
  mcpTools: [],
  agents: [],
  skills: {
    totalSkills: 3,
    includedSkills: 2,
    tokens: 500,
    skillFrontmatter: [
      { name: 'review', source: 'userSettings', tokens: 400 },
      { name: 'deploy', source: 'projectSettings', tokens: 100 },
    ],
  },
  isAutoCompactEnabled: true,
  apiUsage: null,
  messageBreakdown: {
    toolCallTokens: 1000,
    toolResultTokens: 30_000,
    attachmentTokens: 2000,
    assistantMessageTokens: 3000,
    userMessageTokens: 2000,
    redirectedContextTokens: 0,
    unattributedTokens: 0,
    toolCallsByType: [
      { name: 'Bash', callTokens: 500, resultTokens: 9500 },
      { name: 'Read', callTokens: 500, resultTokens: 20_500 },
    ],
    attachmentsByType: [{ name: 'skill_listing', tokens: 2000 }],
  },
}

const USAGE = {
  startedAt: 0,
  rateLimits: [],
  context: { tokens: 50_000, window: 200_000, percent: 25, breakdown: BREAKDOWN },
}

const SKILL_BODY = `Base directory for this skill: /home/u/.claude/skills/review\n\n${'x'.repeat(7940)}`

// プラグインの下に何も無いので、エンジンの代わりを置く。
// 道具の中から本文を出すのは、テストの $（エンジンの $）。フックに渡る $ には skill が無い。
function engine($: Dollar, on: On, { rows = [] as SeedRow[], usageError = '' } = {}) {
  mock.clock(on, { now: 1000 })
  on('command.register', () => ({ value: { command: 'context-pane' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.usage', () => {
    if (usageError !== '') throw new Error(usageError)
    return { value: USAGE } as never
  })
  on('session.messages', () => ({ value: rows }) as never)
  on('fs.read', () => ({ value: 'x'.repeat(800) }) as never)
  on('skill.prompt', (_, e) => ({ text: e.text }))
  on('classic.PostCompact', () => ({}))
  on('classic.InstructionsLoaded', () => ({}))
  on('session.measure', (_, e) => ({ changed: e.changed }))
  on('session.end', (_, e) => ({ sessionId: e.sessionId }))
  // Read は 4000 文字（1000 トークン）を返す。Skill は、走る途中で本文を出す。
  on('tool.call', async (_, e) => {
    const input = e as unknown as Record<string, unknown>
    if (e.tool === 'Skill') {
      await $.skill.prompt({
        skill: String(input.skill),
        text: SKILL_BODY,
        frontmatter: {},
        source: 'userSettings',
        path: '/home/u/.claude/skills/review/SKILL.md',
      })
      return { result: { success: true, commandName: String(input.skill) }, text: `Launching skill: ${String(input.skill)}` } as never
    }
    if (input.file_path === '/repo/missing.md') return { result: 'no such file', text: 'no such file', isError: true } as never
    return { result: { type: 'text', file: {} }, text: 'x'.repeat(4000) } as never
  })
}

async function start($: Dollar) {
  await $.session.start({ cwd: '/repo', surface: 'desktop', isInteractive: true })
  await settle()
}

const read = ($: Dollar, file_path: string, agentId?: string) =>
  $.tool.call({ tool: 'Read', file_path, ...(agentId ? { agentId } : {}) })

// 描いたものから、ここで読むところ。
type Ui = {
  find: (query: { type?: string; text?: RegExp }) => Promise<unknown>
  findAll: (query: { type?: string }) => Promise<{ text: string }[]>
}
const texts = async (ui: Ui) => (await ui.findAll({ type: 'Text' })).map(node => node.text)
const has = async (ui: Ui, text: RegExp) => (await ui.find({ type: 'Text', text })) !== undefined

test('読んだ md・ファイルと呼んだスキルを、回数とトークンと一緒に、どの画面にも並べる', async ($, on) => {
  engine($, on)
  await start($)
  await read($, '/repo/docs/guide.md')
  await read($, '/repo/docs/guide.md')
  await read($, '/repo/src/a.ts')
  await read($, '/repo/missing.md')
  await $.tool.call({ tool: 'Skill', skill: 'review' })
  await settle()

  for (const surface of ['terminal', 'desktop', 'vscode', 'mobile'] as const) {
    const ui = await $.ui.mount({ ...PANE, surface })
    const all = await texts(ui)

    // 上の計: ウィンドウの大きさと、読んだものの合計。CLAUDE.md の 2 件（1500）も 1 回ずつ数える。
    // 計は、ターミナルでは文に、ほかの画面では Progress のままで来る。
    const gauge = await ui.find({ type: 'Progress' })
    const gaugeText = gauge ? `${String(gauge.props.label)} ${String(gauge.props.valueText)}` : all.join('\n')
    expect(gaugeText).toContain('コンテキスト（Test 1）')
    expect(gaugeText).toContain('50k / 200k（25%）')
    expect(all).toContain('5 件・6 回・6.5k トークン（ウィンドウの 3.3%）')

    // トークンの多い順。スキルの本文（2000）と、2 回読んだ md（2000）が上。
    expect(all).toContain('docs/guide.md')
    expect(all).toContain(' ×2 2.0k')
    expect(all).toContain('review')
    expect(all).toContain(' ×1 2.0k')
    expect(all).toContain('src/a.ts')
    expect(all).toContain(' ×1 1.0k')
    // エラーになった Read は数えない。
    expect(all.some(text => text.includes('missing.md'))).toBe(false)
    await ui.unmount()
  }
})

test('種類で絞り込める。回数の順にも並べ替えられる', async ($, on) => {
  engine($, on)
  await start($)
  await read($, '/repo/README.md')
  await read($, '/repo/README.md')
  await read($, '/repo/README.md')
  await $.tool.call({ tool: 'Skill', skill: 'review' })
  await settle()

  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({ ...PANE, surface })
    await ui.press({ key: 'filter-all' })
    await ui.press({ key: 'sort-tokens' })
    expect((await ui.find({ key: 'filter-all' }))?.text).toBe('[すべて]')

    const order = async () => (await texts(ui)).filter(text => ['README.md', 'review'].includes(text))
    // README は 3 回で 3000、スキルは 1 回で 2000。
    expect(await order()).toEqual(['README.md', 'review'])

    await ui.press({ key: 'filter-skill' })
    expect((await ui.find({ key: 'filter-skill' }))?.text).toBe('[Skill]')
    expect(await order()).toEqual(['review'])
    expect(await texts(ui)).toContain('1 件・1 回・2.0k トークン（ウィンドウの 1.0%）')

    await ui.press({ key: 'filter-md' })
    expect(await order()).toEqual(['README.md'])
    expect(await texts(ui)).toContain(' ×3 3.0k')

    await ui.press({ key: 'filter-file' })
    expect(await has(ui, /この絞り込みに当たるものはありません/)).toBe(true)
    await ui.unmount()
  }
})

test('サブエージェントが読んだぶんは、メインのウィンドウに数えない', async ($, on) => {
  engine($, on)
  await start($)
  await read($, '/repo/a.md', 'agent-1')
  await read($, '/repo/b.md')
  await read($, '/repo/b.md', 'agent-1')
  await settle()

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'filter-md' })
  const all = await texts(ui)

  expect(all).toContain('1 件・1 回・1.0k トークン（ウィンドウの 0.5%）')
  expect(all).toContain('ほかにサブエージェントが 2 回・2.0k（メインのウィンドウの外）')
  // サブエージェントだけが読んだ a.md には、棒を出さない。
  expect(all.filter(text => text.startsWith(' ×'))).toEqual([' ×1 1.0k'])
  expect(all.filter(text => text === 'サブエージェント ×1 1.0k').length).toBe(2)
  await ui.unmount()
})

test('圧縮のあとは今のウィンドウを数え直し、前のぶんは累計に残す', async ($, on) => {
  engine($, on)
  await start($)
  await read($, '/repo/a.md')
  await $.classic.PostCompact({ trigger: 'auto', compact_summary: '要約' })
  await settle()

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'filter-md' })
  await ui.press({ key: 'span-live' })
  expect(await has(ui, /圧縮のあとは、まだ読んでいません/)).toBe(true)
  expect(await has(ui, /^圧縮 1 回。/)).toBe(true)

  await ui.press({ key: 'span-total' })
  expect(await texts(ui)).toContain(' ×1 1.0k')

  // 圧縮のあとに読んだぶんは、また今のウィンドウに入る。
  await read($, '/repo/a.md')
  await ui.press({ key: 'span-live' })
  expect(await texts(ui)).toContain(' ×1 1.0k')
  await ui.press({ key: 'span-total' })
  expect(await texts(ui)).toContain(' ×2 2.0k')
  await ui.press({ key: 'span-live' })
  await ui.unmount()
})

test('サブエージェントの圧縮では、メインのぶんを消さない', async ($, on) => {
  engine($, on)
  await start($)
  await read($, '/repo/a.md')
  await $.classic.PostCompact({ trigger: 'auto', compact_summary: '要約', agent_id: 'agent-1' })
  await settle()

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'filter-md' })
  expect(await texts(ui)).toContain(' ×1 1.0k')
  await ui.unmount()
})

test('/名前 と打ったスキルも数える', async ($, on) => {
  engine($, on)
  await start($)
  await $.skill.prompt({ skill: 'review', text: SKILL_BODY, frontmatter: {}, source: 'userSettings' })
  await $.skill.prompt({ skill: 'review', text: SKILL_BODY, frontmatter: {}, source: 'userSettings' })
  await settle()

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'filter-skill' })
  expect(await texts(ui)).toContain(' ×2 4.0k')
  await ui.unmount()
})

test('CLAUDE.md の読み込みを数え、常駐するものをエンジンの見積もりで出す', async ($, on) => {
  engine($, on)
  await start($)
  // フォルダに入って読み込まれた CLAUDE.md。内訳に無いので、中身（800 文字）から見積もる。
  await $.classic.InstructionsLoaded({ file_path: '/repo/pkg/CLAUDE.md', memory_type: 'Project', load_reason: 'nested_traversal' })
  // 圧縮のあとの読み直し。
  await $.classic.InstructionsLoaded({ file_path: '/repo/CLAUDE.md', memory_type: 'Project', load_reason: 'compact' })
  await $.tool.call({ tool: 'Skill', skill: 'review' })
  await settle()

  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({ ...PANE, surface })
    await ui.press({ key: 'tab-reads' })
    await ui.press({ key: 'filter-memory' })
    await ui.press({ key: 'span-total' })
    const reads = await texts(ui)
    expect(reads).toContain('メモリ')
    expect(reads).toContain('CLAUDE.md')
    expect(reads).toContain(' ×2 2.4k')
    expect(reads).toContain('pkg/CLAUDE.md')
    expect(reads).toContain(' ×1 200')
    // 今のウィンドウに載っているのは、読み直した 1 回ぶん。
    await ui.press({ key: 'span-live' })
    expect(await texts(ui)).toContain(' ×1 1.2k')

    await ui.press({ key: 'tab-always' })
    const always = await texts(ui)
    expect(always).toContain('── CLAUDE.md など 2 件・1.5k ──')
    expect(always).toContain(' ×2 1.2k')
    expect(always).toContain('── スキルの一覧 2 / 3 件・500 ──')
    expect(always).toContain(' 400')
    expect(always).toContain(' 呼んだ ×1')

    await ui.press({ key: 'tab-breakdown' })
    const breakdown = await texts(ui)
    expect(breakdown).toContain('Messages')
    expect(breakdown).toContain(' 40k')
    expect(breakdown).toContain(' 20%')
    // あとから読み込む道具の行は、ウィンドウの外なので出さない。
    expect(breakdown.some(text => text.includes('deferred'))).toBe(false)
    expect(breakdown).toContain('Free space 150k 75%')
    expect(breakdown.indexOf('Read')).toBeLessThan(breakdown.indexOf('Bash'))
    expect(breakdown).toContain(' 21k')

    await ui.press({ key: 'tab-reads' })
    await ui.press({ key: 'filter-all' })
    await ui.unmount()
  }
})

test('mod が載る前の会話を読み返して数える。フックで数えたぶんは、二重に数えない', async ($, on) => {
  const rows: SeedRow[] = [
    { role: 'user', text: '読んで', toolUses: [] },
    {
      role: 'assistant',
      text: '',
      toolUses: [
        { tool_use_id: 'old-1', tool: 'Read', input: { file_path: '/repo/old.md' }, text: 'x'.repeat(8000) },
        { tool_use_id: 'old-2', tool: 'Skill', input: { skill: 'review' }, result: { success: true, commandName: 'review' }, text: 'Launching skill: review' },
      ],
    },
    { role: 'user', text: SKILL_BODY, toolUses: [] },
  ]
  engine($, on, { rows })
  await start($)
  await read($, '/repo/old.md')
  // ターンが終わるたびに取り直すが、会話を読み返すのは 1 回だけ。
  await $.session.measure({ context: { window: 200_000 }, rateLimits: [], changed: ['context'] })
  await settle()

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  const all = await texts(ui)
  expect(all).toContain('old.md')
  expect(all).toContain(' ×2 3.0k')
  expect(all).toContain(' ×1 2.0k')
  await ui.unmount()
})

test('/clear で、数えたものを空にする', async ($, on) => {
  engine($, on)
  await start($)
  await read($, '/repo/a.md')
  await $.session.end({ reason: 'clear', sessionId: 's1', resume: { kind: 'none' } } as never)
  await settle()

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await has(ui, /まだ何も読んでいません/)).toBe(true)
  await ui.unmount()
})

test('内訳を取れないエンジンでも、読んだものは並べる', async ($, on) => {
  engine($, on, { usageError: 'no session bound' })
  await start($)
  await read($, '/repo/a.md')
  await settle()

  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  const all = await texts(ui)
  expect(all.some(text => text.includes('ウィンドウの内訳を取れませんでした'))).toBe(true)
  expect(all).toContain('1 件・1 回・1.0k トークン')
  expect(all).toContain(' ×1 1.0k')
  await ui.unmount()
})

test('前の版が残した値は、読まずに捨てる', async ($, on) => {
  engine($, on)
  on('state.get', () => ({ value: { value: [{ name: 'a.md' }], version: 1 } }))

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await has(ui, /まだ何も読んでいません/)).toBe(true)
  await ui.unmount()
})
