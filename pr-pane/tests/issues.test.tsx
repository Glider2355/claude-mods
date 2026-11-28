import { expect, test } from 'claude-code/testing'
import type { TestBody } from 'claude-code/testing'

const PANE = {
  plugin: 'pr-pane',
  component: 'Pane',
  requestId: 'pr-pane',
  props: {
    title: 'PR・Issue',
    isFocused: false,
    bodyColumns: 40,
    placement: 'dock',
    scroll: { offset: 0, bodyRows: 30 },
    view: {},
  },
} as const

type Kit = Parameters<TestBody>[0]
type On = Parameters<TestBody>[1]

// テストの環境の型には setTimeout が無いが、動く。
const later = (globalThis as unknown as { setTimeout: (fn: (v?: unknown) => void, ms: number) => void }).setTimeout
const sleep = (ms: number) => new Promise(resolve => later(resolve, ms))

async function mountReady($: Kit) {
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  for (let i = 0; i < 200 && (await ui.find({ type: 'Text', text: /PR を取得しています/ })); i++) await sleep(5)
  return ui
}

// プロンプトを見て覚えるのは、プロンプトを通したあと。覚えるまで待つ。
async function until(check: () => Promise<unknown>) {
  for (let i = 0; i < 200 && !(await check()); i++) await sleep(5)
}

const ran = (exitCode: number, stdout: string, stderr = '') => ({
  value: { exitCode, stdout, stderr, isStdoutTruncated: false, isStderrTruncated: false },
})

const lines = (...rows: unknown[]) => rows.map(row => JSON.stringify(row)).join('\n')

const issueRow = (number: number, title: string, more: Record<string, unknown> = {}) => ({
  number,
  title,
  html_url: `https://github.com/O/R/issues/${number}`,
  state: 'open',
  pr: false,
  user: 'alice',
  labels: [],
  assignees: [],
  comments: 0,
  updated_at: '2026-11-20T01:02:03Z',
  ...more,
})

// クラウドのセッションの GitHub。gh pr（GraphQL）は断られ、gh api（REST）だけ通る。
// 今のブランチ claude/work の PR #40 は #12 を、子セッションの PR #41 は #13 を閉じる。
function cloud(on: On, seen: string[] = [], jqs: string[] = []) {
  on('command.register', () => ({ value: { command: 'pr-pane' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('clock.every', () => ({ value: undefined }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('prompt.submit', (_, e) => ({ text: e.text }))
  on('process.run', (_, e) => {
    const argv = e.argv
    if (argv[0] === 'git') return ran(0, argv[1] === 'remote' ? 'http://local_proxy@127.0.0.1:1234/git/O/R\n' : 'claude/work\n')
    if (argv[1] === 'pr') return ran(1, '', 'HTTP 403: GraphQL requests are not allowed (https://api.github.com/graphql)')
    const path = String(argv[2])
    seen.push(path)
    if (argv.includes('--jq')) jqs.push(String(argv[argv.indexOf('--jq') + 1]))
    if (path.includes('/pulls?head=')) return ran(0, JSON.stringify([{ number: 40 }]))
    if (path.includes('/check-runs')) return ran(0, JSON.stringify({ check_runs: [] }))
    if (path.includes('/pulls?state=open')) {
      return ran(
        0,
        lines(
          { number: 41, title: '子の PR', html_url: 'https://github.com/O/R/pull/41', draft: false, head: 'claude/kid', user: 'claude', sessions: [], closes: [13] },
          { number: 40, title: '一覧を直す', html_url: 'https://github.com/O/R/pull/40', draft: false, head: 'claude/work', user: 'claude', sessions: [], closes: [12] },
        ),
      )
    }
    const pull = /\/pulls\/(\d+)$/.exec(path)
    if (pull) {
      const number = Number(pull[1])
      return ran(
        0,
        JSON.stringify({
          number,
          title: number === 40 ? '一覧を直す' : '子の PR',
          html_url: `https://github.com/O/R/pull/${number}`,
          body: number === 40 ? 'Closes #12' : 'Fixes #13',
          state: 'open',
          draft: false,
          merged: false,
          head: { ref: number === 40 ? 'claude/work' : 'claude/kid', sha: 'abc' },
          base: { ref: 'main' },
          additions: 1,
          deletions: 1,
          changed_files: 1,
          mergeable_state: 'clean',
        }),
      )
    }
    if (path.includes('/issues?state=open')) {
      return ran(
        0,
        lines(
          issueRow(15, 'PR は issue の一覧に混ざる', { pr: true, html_url: 'https://github.com/O/R/pull/15' }),
          issueRow(14, '並びがおかしい'),
          issueRow(13, '子に頼む仕事', { user: 'bob' }),
          issueRow(12, '一覧が崩れる', { labels: ['bug', 'ui'], assignees: ['bob'], comments: 2 }),
        ),
      )
    }
    if (path.includes('/issues?state=closed')) return ran(0, lines(issueRow(9, '古い issue', { state: 'closed' })))
    if (path.includes('/comments?')) {
      return ran(
        0,
        lines(
          { user: 'bob', created_at: '2026-11-21T00:00:00Z', html_url: 'https://github.com/O/R/issues/12#c1', body: '再現しました' },
          { user: 'alice', created_at: '2026-11-22T00:00:00Z', html_url: 'https://github.com/O/R/issues/12#c2', body: '' },
        ),
      )
    }
    const one = /\/issues\/(\d+)$/.exec(path)
    if (one) {
      const number = Number(one[1])
      if (number === 333) return ran(1, '', 'gh: Not Found (HTTP 404)')
      // 名前と状態だけを取る呼び出し（「担当」）。
      if (argv.includes('--jq')) {
        return ran(0, JSON.stringify({ title: '古い issue', html_url: `https://github.com/O/R/issues/${number}`, state: 'closed', pr: false, merged: false }))
      }
      return ran(
        0,
        JSON.stringify({
          number,
          title: number === 12 ? '一覧が崩れる' : '並びがおかしい',
          html_url: `https://github.com/O/R/issues/${number}`,
          state: 'open',
          user: { login: 'alice' },
          labels: [{ name: 'bug' }, { name: 'ui' }],
          assignees: [{ login: 'bob' }],
          comments: number === 12 ? 2 : 0,
          created_at: '2026-11-20T01:02:03Z',
          updated_at: '2026-11-22T00:00:00Z',
          body: '<!-- テンプレート -->\n## 起きていること\n一覧が崩れる',
        }),
      )
    }
    return ran(1, '', `思っていない呼び出し: ${argv.join(' ')}`)
  })
}

test('Issue タブは開いている issue を並べ（PR は除く）、押した issue の本文とコメントを出し、一覧に戻れる', async ($, on) => {
  cloud(on)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

  const ui = await mountReady($)
  await ui.press({ key: 'tab-issues' })
  expect((await ui.find({ type: 'Text', text: /開いている issue/ }))?.text).toContain('開いている issue 3 件')
  expect(await ui.find({ type: 'Button', text: /#15/ })).toBeUndefined()
  // 今のブランチの PR #40 が「Closes #12」と書いている。
  expect((await ui.find({ type: 'Text', text: /^bug, ui/ }))?.text).toBe('bug, ui · alice · 担当 bob · コメント 2 · PR #40 が対応')

  await ui.press({ key: 'issue:12' })
  expect((await ui.find({ type: 'Link', text: /#12/ }))?.text).toContain('#12 一覧が崩れる')
  expect((await ui.find({ type: 'Text', text: /^alice · / }))?.text).toBe('alice · 2026-11-20')
  expect((await ui.find({ type: 'Text', text: /^ラベル/ }))?.text).toBe('ラベル: bug, ui')
  expect((await ui.find({ type: 'Text', text: /^コメント/ }))?.text).toBe('コメント 2 件')
  const texts = (await ui.findAll({ type: 'Markdown' })).map(md => md.text)
  expect(texts[0]).toContain('一覧が崩れる')
  expect(texts[0]).not.toContain('テンプレート')
  expect(texts[1]).toContain('再現しました')
  expect(await ui.find({ type: 'Text', text: /本文なし/ })).toBeDefined()
  expect((await ui.find({ type: 'Button', text: /対応する PR/ }))?.text).toContain('#40 一覧を直す')

  await ui.press({ key: 'back-issues' })
  expect(await ui.find({ type: 'Button', text: /#14/ })).toBeDefined()

  await ui.press({ key: 'issues-closed' })
  expect((await ui.find({ type: 'Text', text: /閉じた issue/ }))?.text).toContain('閉じた issue 1 件')
  expect(await ui.find({ type: 'Button', text: /#9 古い issue/ })).toBeDefined()
  await ui.unmount()
})

test('gh api に渡す jq の式は \\ を使わない（jq の文字列の中で重ね方を誤ると、式ごと読めなくなる）', async ($, on) => {
  const jqs: string[] = []
  cloud(on, [], jqs)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

  const ui = await mountReady($)
  await ui.press({ key: 'tab-issues' })
  await ui.press({ key: 'issue:12' })
  expect(jqs.length).toBeGreaterThanOrEqual(3)
  expect(jqs.filter(jq => jq.includes('\\'))).toEqual([])
  expect(jqs.some(jq => jq.includes('closes:'))).toBe(true)
  await ui.unmount()
})

test('issue から、対応する PR を開ける', async ($, on) => {
  cloud(on)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

  const ui = await mountReady($)
  await ui.press({ key: 'tab-issues' })
  await ui.press({ key: 'issue:12' })
  await ui.press({ key: 'issue-pr:40' })
  expect((await ui.find({ type: 'Link', text: /#40/ }))?.text).toContain('#40 一覧を直す')
  expect(await ui.find({ type: 'Text', text: /マージできる/ })).toBeDefined()
  await ui.unmount()
})

const callTool = ($: Kit) => $.tool.call as unknown as (call: Record<string, unknown>) => Promise<unknown>

// このセッションはプロンプトで #14 を頼まれ、子セッションに #13 を頼み、サブエージェントが #9 を読んだ。
async function work($: Kit, on: On) {
  on('tool.call', (_, e) =>
    e.tool === 'mcp__claude-code-remote__create_session'
      ? { result: { content: [{ type: 'text', text: '{"session_id":"session_KIDSESSION1","status":"running"}' }] }, text: '' }
      : { result: {}, text: '' },
  )
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  // 出どころ（origin）と wait はエンジンが付けるもの。テストでは文だけを渡す。
  const submit = $.prompt.submit as unknown as (prompt: { text: string }) => Promise<unknown>
  await submit({ text: '#14 を見て。色は #333 にして' })
  await callTool($)({
    tool: 'mcp__claude-code-remote__create_session',
    title: '13 番',
    prompt: 'https://github.com/o/r/issues/13 をやって',
    outcome_branch: 'claude/kid',
  })
  await callTool($)({ tool: 'mcp__github__issue_read', method: 'get', owner: 'o', repo: 'r', issue_number: 9, agentId: 'agent-1' })
  // 一覧を取っただけの呼び出しは、扱ったことにしない。
  await callTool($)({ tool: 'mcp__github__list_issues', owner: 'o', repo: 'r' })
}

test('Issue タブは、このセッションが扱っている issue に ★、子セッションが扱っている issue に ◆ を付けて先に出す', async ($, on) => {
  cloud(on)
  await work($, on)

  const ui = await mountReady($)
  await ui.press({ key: 'tab-issues' })
  // #14 はプロンプト、#12 は今のブランチの PR が閉じる。#13 は子セッションに頼んだ。
  await until(() => ui.find({ type: 'Text', text: /★ このセッション 2 件・◆ 子セッション 1 件/ }))
  expect((await ui.find({ type: 'Text', text: /開いている issue/ }))?.text).toContain('（★ このセッション 2 件・◆ 子セッション 1 件）')
  const buttons = (await ui.findAll({ type: 'Button', text: /#\d+/ })).map(b => b.text)
  expect(buttons.join(' ')).toMatch(/★ #14.*★ #12.*◆ #13/)

  await ui.press({ key: 'issue:13' })
  expect((await ui.find({ type: 'Text', text: /◆/ }))?.text).toBe('◆ 子セッションが扱っている issue')
  await ui.unmount()
})

test('担当タブは、このセッション・サブエージェント・子セッションごとに issue と PR を出し、押すと開く', async ($, on) => {
  const seen: string[] = []
  cloud(on, seen)
  await work($, on)

  const ui = await mountReady($)
  await ui.press({ key: 'tab-sessions' })
  await until(() => ui.find({ type: 'Button', text: /Issue #14/ }))
  // #333 は GitHub に無い（色）ので出さない。#40 は今のブランチの PR、#12 はそれが閉じる issue。
  expect((await ui.find({ type: 'Text', text: /★ このセッション（/ }))?.text).toBe('★ このセッション（3 件）')
  expect(await ui.find({ type: 'Button', text: /^Issue #14 並びがおかしい$/ })).toBeDefined()
  expect(await ui.find({ type: 'Button', text: /^PR #40 一覧を直す$/ })).toBeDefined()
  expect(await ui.find({ type: 'Button', text: /^Issue #12 一覧が崩れる$/ })).toBeDefined()
  expect(await ui.find({ type: 'Button', text: /#333/ })).toBeUndefined()
  expect(await ui.find({ type: 'Link', text: /#333/ })).toBeUndefined()

  // 閉じた #9 は一覧に無いので、名前と状態を取りに行く。
  expect((await ui.find({ type: 'Text', text: /サブエージェント/ }))?.text).toBe('◆ サブエージェント（1 件）')
  expect(await ui.find({ type: 'Button', text: /^Issue #9 古い issue · Closed$/ })).toBeDefined()

  // 子セッションは、頼んだ #13 と、push 先のブランチの PR #41。
  expect((await ui.find({ type: 'Text', text: /◆ 子セッション 13 番/ }))?.text).toBe('◆ 子セッション 13 番（2 件）')
  expect((await ui.find({ type: 'Link', text: /セッションを開く/ }))?.props.href).toBe('https://claude.ai/code/session_KIDSESSION1')
  expect(await ui.find({ type: 'Button', text: /^Issue #13 子に頼む仕事$/ })).toBeDefined()
  expect(await ui.find({ type: 'Button', text: /^PR #41 子の PR$/ })).toBeDefined()

  // 閉じたものは、取り直しても取りに行かない。
  const before = seen.filter(path => path.endsWith('/issues/9')).length
  await ui.press({ key: 'tab-list' })
  await ui.press({ key: 'tab-sessions' })
  expect(seen.filter(path => path.endsWith('/issues/9')).length).toBe(before)

  await ui.press({ key: 'ref:KIDSESSION1:o/r#41' })
  expect((await ui.find({ type: 'Link', text: /#41/ }))?.text).toContain('#41 子の PR')
  expect(await ui.find({ type: 'Text', text: /◆ 子セッションが扱っている PR/ })).toBeDefined()

  await ui.press({ key: 'tab-sessions' })
  await ui.press({ key: 'ref:mine:o/r#14' })
  expect((await ui.find({ type: 'Link', text: /#14/ }))?.text).toContain('#14 並びがおかしい')
  expect(await ui.find({ type: 'Text', text: /★ このセッションが扱っている issue/ })).toBeDefined()
  await ui.unmount()
})

test('サブエージェントに頼んだ文と、子セッションにあとから送った文が名指しした issue も、子セッションのものに数える', async ($, on) => {
  cloud(on)
  on('tool.call', (_, e) =>
    e.tool === 'mcp__claude-code-remote__create_session'
      ? { result: { content: [{ type: 'text', text: '{"session_id":"session_KIDSESSION1"}' }] }, text: '' }
      : { result: {}, text: '' },
  )
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await callTool($)({ tool: 'Agent', description: '調べる', prompt: '#14 の原因を調べて' })
  await callTool($)({ tool: 'mcp__claude-code-remote__create_session', prompt: 'よろしく' })
  await callTool($)({ tool: 'mcp__claude-code-remote__send_message', session_id: 'session_KIDSESSION1', message: '追加で #13 もお願い' })
  // 知らないセッションに送った文は数えない。
  await callTool($)({ tool: 'mcp__claude-code-remote__send_message', session_id: 'session_SOMEONEELSE', message: '#9 を見て' })

  const ui = await mountReady($)
  await ui.press({ key: 'tab-sessions' })
  expect((await ui.find({ type: 'Text', text: /サブエージェント/ }))?.text).toBe('◆ サブエージェント（1 件）')
  expect(await ui.find({ type: 'Button', key: 'ref:agents:o/r#14' })).toBeDefined()
  // 名前を付けていない子セッションは、ID の頭を出す。
  expect((await ui.find({ type: 'Text', text: /◆ 子セッション KIDSESSI/ }))?.text).toBe('◆ 子セッション KIDSESSI（1 件）')
  expect(await ui.find({ type: 'Button', key: 'ref:KIDSESSION1:o/r#13' })).toBeDefined()
  expect(await ui.find({ type: 'Button', text: /#9/ })).toBeUndefined()

  await ui.press({ key: 'tab-issues' })
  expect((await ui.find({ type: 'Text', text: /開いている issue/ }))?.text).toContain('（★ このセッション 1 件・◆ 子セッション 2 件）')
  await ui.unmount()
})

test('何も扱っていなければ、担当タブはその旨を出す', async ($, on) => {
  on('command.register', () => ({ value: { command: 'pr-pane' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('clock.every', () => ({ value: undefined }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('process.run', (_, e) => {
    if (e.argv[0] === 'git') return ran(0, e.argv[1] === 'remote' ? 'git@github.com:o/r.git\n' : 'main\n')
    if (e.argv[1] === 'pr' && e.argv[2] === 'view') return ran(1, '', 'no pull requests found for branch "main"')
    return ran(0, e.argv[1] === 'pr' ? '[]' : '')
  })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

  const ui = await mountReady($)
  await ui.press({ key: 'tab-sessions' })
  expect((await ui.find({ type: 'Text', text: /★ このセッション/ }))?.text).toBe('★ このセッション（0 件）')
  expect(await ui.find({ type: 'Text', text: /まだありません/ })).toBeDefined()
  await ui.press({ key: 'tab-issues' })
  expect(await ui.find({ type: 'Text', text: /開いている issue はありません/ })).toBeDefined()
  await ui.unmount()
})

test('gh が無い場所では、issue も GitHub MCP から取る', async ($, on) => {
  const calls: string[] = []
  on('command.register', () => ({ value: { command: 'pr-pane' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('clock.every', () => ({ value: undefined }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('process.run', (_, e) => {
    if (e.argv[0] !== 'git') throw new Error('spawn gh ENOENT')
    return ran(0, e.argv[1] === 'remote' ? 'http://local_proxy@127.0.0.1:1234/git/o/r\n' : 'main\n')
  })
  on('mcp.call', (_, e) => {
    calls.push(`${e.tool}:${String(e.args.method ?? e.args.state ?? '')}:${String(e.args.after ?? '')}`)
    const reply = (value: unknown) => ({
      value: { content: [{ type: 'text' as const, text: JSON.stringify(value) }], isError: false },
    })
    if (e.tool === 'list_pull_requests') return reply([])
    if (e.tool === 'list_issues') {
      // MCP の一覧は URL を返さず、続きは pageInfo の印で取る。
      return e.args.after === undefined
        ? reply({
            issues: [{ number: 12, title: '一覧が崩れる', state: 'OPEN', user: { login: 'alice' }, labels: [{ name: 'bug' }], assignees: [], comments: 2 }],
            pageInfo: { hasNextPage: true, endCursor: 'c1' },
            totalCount: 2,
          })
        : reply({ issues: [{ number: 11, title: '次のページ', state: 'OPEN', user: { login: 'bob' } }], pageInfo: { hasNextPage: false } })
    }
    if (e.args.method === 'get_comments') return reply([{ user: { login: 'bob' }, created_at: '2026-11-21T00:00:00Z', body: '再現しました' }])
    return reply({
      number: 12, title: '一覧が崩れる', body: '本文', state: 'open', html_url: 'https://github.com/o/r/issues/12',
      user: { login: 'alice' }, assignees: [], created_at: '2026-11-20T01:02:03Z',
    })
  })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

  const ui = await mountReady($)
  await ui.press({ key: 'tab-issues' })
  expect((await ui.find({ type: 'Text', text: /開いている issue/ }))?.text).toContain('開いている issue 2 件')
  expect(calls).toContain('list_issues:OPEN:c1')
  expect((await ui.find({ type: 'Text', text: /^bug/ }))?.text).toBe('bug · alice · コメント 2')

  await ui.press({ key: 'issue:12' })
  expect((await ui.find({ type: 'Link', text: /#12/ }))?.props.href).toBe('https://github.com/o/r/issues/12')
  expect((await ui.findAll({ type: 'Markdown' })).map(md => md.text)).toEqual(['本文', '再現しました'])
  expect((await ui.find({ type: 'Text', text: /^コメント/ }))?.text).toBe('コメント 1 件')
  await ui.unmount()
})
