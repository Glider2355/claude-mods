import { expect, test } from 'claude-code/testing'
import type { TestBody } from 'claude-code/testing'

const PANE = {
  plugin: 'pr-pane',
  component: 'Pane',
  requestId: 'pr-pane',
  props: {
    title: 'PR',
    isFocused: false,
    bodyColumns: 40,
    placement: 'dock',
    scroll: { offset: 0, bodyRows: 30 },
    view: {},
  },
} as const

type Surface = 'terminal' | 'desktop'

// テストの環境の型には setTimeout が無いが、動く。
const later = (globalThis as unknown as { setTimeout: (fn: (v?: unknown) => void, ms: number) => void }).setTimeout

// 取得は session.start で始まり、描き直しはそのあとに来る。「取得しています」が消えるまで待つ。
async function mountReady($: Parameters<TestBody>[0], surface: Surface) {
  const ui = await $.ui.mount({ ...PANE, surface })
  for (let i = 0; i < 200 && (await ui.find({ type: 'Text', text: /PR を取得しています/ })); i++) {
    await new Promise(resolve => later(resolve, 5))
  }
  return ui
}

type Node = { type: string; props?: Record<string, unknown>; children?: (Node | string)[] }
const flat = (node: Node | string): string => (typeof node === 'string' ? node : (node.children ?? []).map(flat).join(''))

// 一覧タブの 1 件の上の行（横並びの Box）を、上から順に。印はボタンの外の Text、押せるのは番号と題。
async function listRows(ui: Awaited<ReturnType<typeof mountReady>>) {
  const boxes = (await ui.findAll({ type: 'Box' })) as unknown as Node[]
  return boxes
    .filter(box => (box.children ?? []).some(c => typeof c !== 'string' && c.type === 'Button' && String(c.props?.key).startsWith('pr:')))
    .map(box => (box.children ?? []).filter((c): c is Node => typeof c !== 'string'))
}
const rowText = (row: Node[]) => row.map(flat).join(' ')

const PR_JSON = JSON.stringify({
  number: 42,
  title: 'チャプターの一覧を直す',
  url: 'https://github.com/o/r/pull/42',
  state: 'OPEN',
  isDraft: false,
  headRefName: 'fix/chapters',
  baseRefName: 'main',
  additions: 10,
  deletions: 3,
  changedFiles: 2,
  reviewDecision: 'CHANGES_REQUESTED',
  mergeStateStatus: 'BLOCKED',
  headRefOid: 'abc123',
  body: '<!-- テンプレート -->\n## 変えたこと\n一覧の並びを直した',
  statusCheckRollup: [
    { __typename: 'CheckRun', name: 'Unit', status: 'COMPLETED', conclusion: 'SUCCESS', detailsUrl: 'https://github.com/o/r/runs/1' },
    { __typename: 'CheckRun', name: 'E2E', status: 'COMPLETED', conclusion: 'FAILURE', detailsUrl: 'https://github.com/o/r/runs/2' },
    { __typename: 'CheckRun', name: 'Lint', status: 'IN_PROGRESS', conclusion: null },
  ],
})

const ran = (exitCode: number, stdout: string, stderr = '') => ({
  value: { exitCode, stdout, stderr, isStdoutTruncated: false, isStderrTruncated: false },
})

function engine(on: Parameters<TestBody>[1], answer: (argv: readonly string[]) => ReturnType<typeof ran>) {
  on('command.register', () => ({ value: { command: 'pr-pane' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('clock.every', () => ({ value: undefined }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('process.run', (_, e) => answer(e.argv))
}

test('PR があれば、状態・レビュー・CI をどの画面にも出す', async ($, on) => {
  engine(on, () => ran(0, PR_JSON))
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await mountReady($, surface)
    expect((await ui.find({ type: 'Link', text: /#42/ }))?.text).toContain('#42 チャプターの一覧を直す')
    expect(await ui.find({ type: 'Text', text: /修正依頼あり/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /条件待ち/ })).toBeDefined()
    expect((await ui.find({ type: 'Text', text: /^CI / }))?.text).toBe('CI 1✓ 1✗ 1… 0–')
    await ui.unmount()
  }
})

test('PR がないブランチでは、その旨とブランチ名を出す', async ($, on) => {
  engine(on, argv =>
    argv[0] === 'git'
      ? ran(0, 'feat/new\n')
      : ran(1, '', 'no pull requests found for branch "feat/new"'),
  )
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

  const ui = await mountReady($, 'desktop')
  expect(await ui.find({ type: 'Text', text: /PR はまだありません/ })).toBeDefined()
  expect((await ui.find({ type: 'Text', text: /^ブランチ:/ }))?.text).toBe('ブランチ: feat/new')
  await ui.unmount()
})

test('gh が失敗したら、理由を出す', async ($, on) => {
  engine(on, () => ran(4, '', 'To get started with GitHub CLI, please run:  gh auth login'))
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

  const ui = await mountReady($, 'desktop')
  expect(await ui.find({ type: 'Text', text: /取得できませんでした/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /gh auth login/ })).toBeDefined()
  await ui.unmount()
})

const FILE_LINES = [
  JSON.stringify({ path: 'src/a.ts', status: 'modified', additions: 1, deletions: 1, patch: '@@ -1,1 +1,1 @@\n-old\n+new', cut: false }),
  JSON.stringify({ path: 'img/b.png', status: 'added', additions: 0, deletions: 0, patch: '', cut: false }),
].join('\n')

const ghWithFiles = (argv: readonly string[]) => (argv[1] === 'api' ? ran(0, FILE_LINES) : ran(0, PR_JSON))

test('概要は、状態と CI の下に PR の本文を、テンプレートのコメントを除いて出す', async ($, on) => {
  engine(on, () => ran(0, PR_JSON))
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await mountReady($, surface)
    expect(await ui.find({ type: 'Text', text: /^CI / })).toBeDefined()
    const md = await ui.find({ type: 'Markdown' })
    expect(md?.text).toContain('一覧の並びを直した')
    expect(md?.text).not.toContain('テンプレート')
    await ui.unmount()
  }
})

test('上のタブは PR・Issue・担当の 3 つ。概要と差分は、PR を選んだ先に出す', async ($, on) => {
  engine(on, argv => {
    if (argv[0] === 'git') return ran(0, argv[1] === 'remote' ? 'git@github.com:o/r.git\n' : 'fix/chapters\n')
    if (argv[2] === 'list') return ran(0, LIST_JSON)
    if (argv[1] === 'api') return ran(0, FILE_LINES)
    return ran(0, PR_JSON)
  })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

  const ui = await mountReady($, 'desktop')
  const tabs = async () => (await ui.findAll({ type: 'Button' })).filter(b => String(b.props.key).startsWith('tab-')).map(b => b.text)
  // 初めは、今のブランチの PR の概要。上のタブは PR を選んだままに見せる。
  expect(await tabs()).toEqual(['[PR]', 'Issue', '担当', '[概要]', '差分'])
  expect(await ui.find({ type: 'Link', text: /#42/ })).toBeDefined()

  await ui.press({ key: 'tab-diff' })
  expect(await tabs()).toEqual(['[PR]', 'Issue', '担当', '概要', '[差分]'])
  expect(await ui.find({ type: 'Text', text: /^2 ファイル/ })).toBeDefined()

  // 一覧には、PR の見出しも、概要・差分のタブも出さない。
  await ui.press({ key: 'back-list' })
  expect(await tabs()).toEqual(['[PR]', 'Issue', '担当'])
  expect(await ui.find({ type: 'Link', text: /#42/ })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: /開いている PR 2 件/ })).toBeDefined()

  // 一覧で PR を押すと、その PR の概要が開く。上の PR を押すと一覧に戻る。
  await ui.press({ key: 'pr:42' })
  expect(await tabs()).toEqual(['[PR]', 'Issue', '担当', '[概要]', '差分'])
  await ui.press({ key: 'tab-list' })
  expect(await tabs()).toEqual(['[PR]', 'Issue', '担当'])

  await ui.press({ key: 'tab-issues' })
  expect((await tabs()).slice(0, 3)).toEqual(['PR', '[Issue]', '担当'])
  await ui.unmount()
})

test('差分タブはファイルを並べ、差分のあるファイルを初めから開き、見出しを押すと畳む', async ($, on) => {
  engine(on, ghWithFiles)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await mountReady($, surface)
    await ui.press({ key: 'tab-diff' })
    expect(await ui.find({ type: 'Text', text: /^2 ファイル/ })).toBeDefined()
    // 左右の表示では Code を使わない。
    expect(await ui.find({ type: 'Code' })).toBeUndefined()

    // 差分のある src/a.ts は初めから開いている。バイナリの img/b.png は畳んだまま。
    await ui.press({ key: 'view-unified' })
    expect((await ui.find({ type: 'Code' }))?.text).toContain('+new')
    expect(await ui.find({ type: 'Text', text: /バイナリ/ })).toBeUndefined()

    await ui.press({ key: 'file:img/b.png' })
    expect(await ui.find({ type: 'Text', text: /バイナリ/ })).toBeDefined()

    await ui.press({ key: 'file:src/a.ts' })
    expect(await ui.find({ type: 'Code' })).toBeUndefined()

    // 次の画面のために、初めの状態に戻す。
    await ui.press({ key: 'file:src/a.ts' })
    await ui.press({ key: 'file:img/b.png' })
    await ui.press({ key: 'view-split' })
    await ui.press({ key: 'tab-summary' })
    await ui.unmount()
  }
})

const TREE_LINES = [
  ['pkg/app/src/main.ts', 'modified', 3, 1, '@@ -1,1 +1,1 @@\n-a\n+b'],
  ['pkg/app/src/util/new.ts', 'added', 2, 0, '@@ -0,0 +1,2 @@\n+x\n+y'],
  ['pkg/app/test/main.test.ts', 'removed', 0, 4, '@@ -1,1 +0,0 @@\n-gone'],
  ['README.md', 'modified', 1, 1, '@@ -1,1 +1,1 @@\n-old\n+new'],
]
  .map(([path, status, additions, deletions, patch]) => JSON.stringify({ path, status, additions, deletions, patch, cut: false }))
  .join('\n')

test('差分タブの上にフォルダのツリーを出し、フォルダを畳め、ファイルを押すとその差分へ飛ぶ', async ($, on) => {
  engine(on, argv => (argv[1] === 'api' ? ran(0, TREE_LINES) : ran(0, PR_JSON)))
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

  const ui = await mountReady($, 'desktop')
  await ui.press({ key: 'tab-diff' })
  // ツリーの 1 行は横並びの Box。中の要素の文字を、空白でつないで読む。
  type Drawn = { type: string; props?: Record<string, unknown>; children?: (Drawn | string)[] }
  const textOf = (node: Drawn | string): string =>
    typeof node === 'string' ? node : (node.children ?? []).map(textOf).join('')
  const isTreeButton = (node: Drawn | string) =>
    typeof node !== 'string' && node.type === 'Button' && /^(dir|tree):/.test(String(node.props?.key))
  const treeBoxes = async () =>
    ((await ui.findAll({ type: 'Box' })) as unknown as Drawn[]).filter(box => (box.children ?? []).some(isTreeButton))
  const labels = async () => (await treeBoxes()).map(box => (box.children ?? []).map(textOf).join(' '))
  // 中がフォルダ 1 つだけのフォルダはつなげる。フォルダが先、ファイルが後。段は │ で下げる。
  expect(await labels()).toEqual([
    '▾ pkg/app',
    '│ ▾ src',
    '│ │ ▾ util',
    '│ │ │ + new.ts +2',
    '│ │ ● main.ts +3 −1',
    '│ ▾ test',
    '│ │ − main.test.ts −4',
    '● README.md +1 −1',
  ])
  // 印と増減は、ボタンの外の Text に色を付けて置く（アプリはボタンの中の Text に色を付けない）。
  const mainRow = (await treeBoxes()).find(box => (box.children ?? []).some(c => textOf(c) === 'main.ts'))
  expect((mainRow?.children ?? []).map(c => (typeof c === 'string' ? 'string' : [c.type, c.props?.color ?? null, textOf(c)]))).toEqual([
    ['Text', null, '│ │'],
    ['Text', 'warning', '●'],
    ['Button', null, 'main.ts'],
    ['Text', 'diffAdded', '+3'],
    ['Text', 'diffRemoved', '−1'],
  ])
  // 下の差分も、ツリーと同じ順に並ぶ。
  const heads = (await ui.findAll({ type: 'Button' })).filter(b => String(b.props.key).startsWith('file:')).map(b => b.props.key)
  expect(heads).toEqual(['file:pkg/app/src/util/new.ts', 'file:pkg/app/src/main.ts', 'file:pkg/app/test/main.test.ts', 'file:README.md'])
  // 見出しも同じ。押せるのは道だけで、増減と升（■■■■□）は色の付いた Text。
  expect((await ui.find({ key: 'file:pkg/app/src/main.ts' }))?.text).toBe('▾ pkg/app/src/main.ts')
  const headRow = ((await ui.findAll({ type: 'Box' })) as unknown as Drawn[]).find(box =>
    (box.children ?? []).some(c => typeof c !== 'string' && c.props?.key === 'file:pkg/app/src/main.ts'),
  )
  expect((headRow?.children ?? []).map(textOf).join(' ')).toBe('▾ pkg/app/src/main.ts +3 −1 ■■■■□')
  const colored = (await ui.findAll({ type: 'Text' })).filter(text => /^[■□]+$/.test(text.text)).slice(0, 3)
  expect(colored.map(text => [text.text, text.props.color ?? null])).toEqual([['■■', 'diffAdded'], ['□□□', null], ['■■■', 'diffAdded']])

  await ui.press({ key: 'dir:pkg/app/src' })
  expect(await labels()).toEqual(['▾ pkg/app', '│ ▸ src 2 ファイル', '│ ▾ test', '│ │ − main.test.ts −4', '● README.md +1 −1'])
  await ui.press({ key: 'dir:pkg/app/src' })

  // 畳んだファイルをツリーから押すと、開いて、その見出しまで動かす。テストのエンジンは見出しの
  // 場所を知らず動かせないので、動かせない画面の出し方になる: 選んだファイルだけを出す。
  const fileHeads = async () => (await ui.findAll({ type: 'Button' })).filter(b => String(b.props.key).startsWith('file:')).map(b => b.props.key)
  await ui.press({ key: 'close-all' })
  expect(await ui.find({ type: 'Text', text: /^1 \+ b$/ })).toBeUndefined()
  await ui.press({ key: 'tree:pkg/app/src/main.ts' })
  expect(await ui.find({ type: 'Text', text: /^1 \+ b$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^1 \+ x$/ })).toBeUndefined()
  for (let i = 0; i < 200 && !(await ui.find({ key: 'show-all' })); i++) await new Promise(resolve => later(resolve, 5))
  expect(await fileHeads()).toEqual(['file:pkg/app/src/main.ts'])
  // 別のファイルを押すと、そのファイルに替わる。「すべて出す」で全部のファイルに戻る。
  await ui.press({ key: 'tree:README.md' })
  expect(await fileHeads()).toEqual(['file:README.md'])
  expect(await ui.find({ type: 'Text', text: /^1 \+ new$/ })).toBeDefined()
  await ui.press({ key: 'show-all' })
  expect((await fileHeads()).length).toBe(4)
  expect(await ui.find({ key: 'show-all' })).toBeUndefined()
  await ui.press({ key: 'file:README.md' })
  // 開いているファイルは、ツリーで太字になる。
  const bold = (await ui.findAll({ type: 'Text' })).filter(text => text.props.bold && text.text === 'main.ts')
  expect(bold.length).toBe(2)
  // もう一度押しても閉じない（ツリーは飛ぶだけ。畳むのは見出し）。
  await ui.press({ key: 'tree:pkg/app/src/main.ts' })
  expect(await ui.find({ type: 'Text', text: /^1 \+ b$/ })).toBeDefined()

  await ui.press({ key: 'open-all' })
  expect(await ui.find({ type: 'Text', text: /^1 \+ x$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^1 - gone$/ })).toBeDefined()

  await ui.press({ key: 'toggle-tree' })
  expect(await labels()).toEqual([])
  expect(await ui.find({ key: 'file:README.md' })).toBeDefined()
  await ui.press({ key: 'toggle-tree' })
  expect((await labels()).length).toBe(8)
  await ui.unmount()
})

test('差分の出力が切れたら、切れた最後の行を捨てて一部だと知らせる', async ($, on) => {
  engine(on, argv =>
    argv[1] === 'api'
      ? { value: { ...ran(0, `${FILE_LINES}\n{"path":"c.t`).value, isStdoutTruncated: true } }
      : ran(0, PR_JSON),
  )
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

  const ui = await mountReady($, 'desktop')
  await ui.press({ key: 'tab-diff' })
  expect(await ui.find({ type: 'Text', text: /^2 ファイル/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /一部だけ/ })).toBeDefined()
  await ui.unmount()
})

test('左右に並べると、前の行を左・後の行を右に揃え、消した行は赤・足した行は緑の地にする', async ($, on) => {
  engine(on, ghWithFiles)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await mountReady($, surface)
    await ui.press({ key: 'tab-diff' })
    // 行ごとに Code を置くと枠とコピーボタンが付くので、左右の表示では使わない。
    expect(await ui.find({ type: 'Code' })).toBeUndefined()
    // 1 行は横並びの Box。左の半分と右の半分を、幅 50% ずつの Box で並べる。
    // 半分は「Text 1 つに文字列 1 つ」だけ。アプリの画面で描かれると確かめた形。
    const row = (await ui.findAll({ type: 'Box' })).find(box => box.props.flexDirection === 'row' && /old/.test(box.text))
    type Drawn = { type: string; children: (Drawn | string)[] }
    const halvesOfRow = (row?.children ?? []) as Drawn[]
    expect(halvesOfRow.map(half => half.type)).toEqual(['Box', 'Box'])
    for (const half of halvesOfRow) {
      const inner = half.children as Drawn[]
      expect(inner.map(one => [one.type, one.children.length, typeof one.children[0]])).toEqual([['Text', 1, 'string']])
    }
    // 等幅と地の色は Text に付ける（Box の mono は古いエンジンに無い）。
    expect((await ui.findAll({ type: 'Box' })).some(box => 'mono' in box.props)).toBe(false)
    const sides = (await ui.findAll({ type: 'Text' })).filter(text => text.props.backgroundColor)
    expect(sides.map(text => [text.text, text.props.backgroundColor, text.props.mono])).toEqual([
      ['1 - old', 'diffRemovedDimmed', true],
      ['1 + new', 'diffAddedDimmed', true],
    ])
    await ui.unmount()
  }
})

const LIST_JSON = JSON.stringify([
  {
    number: 42,
    title: 'チャプターの一覧を直す',
    url: 'https://github.com/o/r/pull/42',
    headRefName: 'fix/chapters',
    author: { login: 'alice' },
    isDraft: false,
    reviewDecision: 'APPROVED',
    statusCheckRollup: [{ __typename: 'CheckRun', status: 'COMPLETED', conclusion: 'FAILURE' }],
  },
  {
    number: 7,
    title: '別の PR',
    url: 'https://github.com/o/r/pull/7',
    headRefName: 'feat/other',
    author: { login: 'bob' },
    isDraft: true,
    reviewDecision: '',
    statusCheckRollup: [],
  },
])

test('一覧タブは開いている PR を並べ、押した PR を開き、今のブランチに戻れる', async ($, on) => {
  const viewed: string[][] = []
  engine(on, argv => {
    if (argv[0] === 'git') return ran(0, argv[1] === 'remote' ? 'git@github.com:o/r.git\n' : 'fix/chapters\n')
    if (argv[2] === 'list') return ran(0, LIST_JSON)
    viewed.push([...argv])
    return argv[3] === '7'
      ? ran(0, JSON.stringify({ ...JSON.parse(PR_JSON), number: 7, title: '別の PR' }))
      : ran(0, PR_JSON)
  })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

  const ui = await mountReady($, 'desktop')
  await ui.press({ key: 'tab-list' })
  expect(await ui.find({ type: 'Text', text: /開いている PR 2 件/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /alice · fix\/chapters · 承認済み/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /Draft · bob/ })).toBeDefined()

  await ui.press({ key: 'pr:7' })
  expect((await ui.find({ type: 'Link', text: /#7/ }))?.text).toContain('#7 別の PR')
  expect(viewed.at(-1)).toContain('-R')
  expect(viewed.at(-1)).toContain('o/r')

  await ui.press({ key: 'back-current' })
  expect((await ui.find({ type: 'Link', text: /#42/ }))?.text).toContain('#42')
  expect(viewed.at(-1)?.[3]).toBe('fix/chapters')
  await ui.unmount()
})

test('gh が無い場所（クラウド）では GitHub MCP から取る', async ($, on) => {
  const calls: string[] = []
  on('command.register', () => ({ value: { command: 'pr-pane' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('clock.every', () => ({ value: undefined }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('process.run', (_, e) => {
    if (e.argv[0] !== 'git') throw new Error('spawn gh ENOENT')
    return ran(0, e.argv[1] === 'remote' ? 'http://local_proxy@127.0.0.1:1234/git/o/r\n' : 'fix/chapters\n')
  })
  on('mcp.call', (_, e) => {
    calls.push(`${e.tool}:${String(e.args.method ?? '')}`)
    const reply = (value: unknown) => ({
      value: { content: [{ type: 'text' as const, text: JSON.stringify(value) }], isError: false },
    })
    if (e.tool === 'list_pull_requests') {
      return reply([{ number: 42, title: 'チャプターの一覧を直す', html_url: 'https://github.com/o/r/pull/42', draft: false, head: { ref: 'fix/chapters' }, user: { login: 'alice' } }])
    }
    if (e.args.method === 'get_check_runs') {
      return reply({ total_count: 1, check_runs: [{ name: 'Unit', status: 'completed', conclusion: 'success', html_url: 'https://github.com/o/r/runs/1' }] })
    }
    if (e.args.method === 'get_files') {
      return reply([{ filename: 'src/a.ts', status: 'modified', additions: 1, deletions: 1, patch: '@@ -1,1 +1,1 @@\n-old\n+new' }])
    }
    return reply({
      number: 42, title: 'チャプターの一覧を直す', html_url: 'https://github.com/o/r/pull/42', body: '本文', state: 'open', draft: false, merged: false,
      head: { ref: 'fix/chapters', sha: 'abc' }, base: { ref: 'main' }, additions: 1, deletions: 1, changed_files: 1, mergeable_state: 'clean',
    })
  })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

  const ui = await mountReady($, 'desktop')
  expect((await ui.find({ type: 'Link', text: /#42/ }))?.text).toContain('#42 チャプターの一覧を直す')
  expect((await ui.find({ type: 'Text', text: /^CI / }))?.text).toBe('CI 1✓ 0✗ 0… 0–')
  expect(await ui.find({ type: 'Text', text: /マージできる/ })).toBeDefined()

  await ui.press({ key: 'tab-diff' })
  expect((await ui.find({ type: 'Text', text: /^1 \+ new$/ }))?.text).toBe('1 + new')

  await ui.press({ key: 'tab-list' })
  expect(await ui.find({ type: 'Text', text: /開いている PR 1 件/ })).toBeDefined()
  // MCP の一覧には CI が無いので、PR ごとにチェックを取って印を付ける。
  // 今のブランチの PR なので、● と ★ も付く。
  expect((await listRows(ui)).map(rowText)).toEqual(['● ★ ✓ #42 チャプターの一覧を直す'])
  expect(await ui.find({ type: 'Text', text: /alice · fix\/chapters · CI 1✓ 0✗ 0…$/ })).toBeDefined()
  expect(calls).toContain('pull_request_read:get_files')
  await ui.unmount()
})

test('このセッションで gh pr create した PR と今のブランチの PR は、一覧の先頭に ★ を付けて出し、概要にも出す', async ($, on) => {
  engine(on, argv => {
    if (argv[0] === 'git') return ran(0, argv[1] === 'remote' ? 'git@github.com:o/r.git\n' : 'fix/chapters\n')
    if (argv[2] === 'list') return ran(0, LIST_JSON)
    return argv[3] === '7'
      ? ran(0, JSON.stringify({ ...JSON.parse(PR_JSON), number: 7, title: '別の PR', url: 'https://github.com/o/r/pull/7' }))
      : ran(0, PR_JSON)
  })
  on('tool.call', () => ({
    result: { stdout: 'https://github.com/o/r/pull/7\n', stderr: '', interrupted: false },
    text: 'https://github.com/o/r/pull/7',
  }))
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  // 道具の型を全部ほどくと tsc が深すぎて止まるので、呼び口だけ緩める。
  const callTool = $.tool.call as unknown as (call: { tool: string; command: string }) => Promise<unknown>
  await callTool({ tool: 'Bash', command: 'gh pr create --title t --body b' })

  const ui = await mountReady($, 'desktop')
  await ui.press({ key: 'tab-list' })
  // 作った #7 と、今のブランチ（fix/chapters）の #42 が、このセッションが扱っている PR。
  expect(await ui.find({ type: 'Text', text: /★ このセッション 2 件/ })).toBeDefined()
  const rows = await listRows(ui)
  // ★ と CI の印は色の付いた Text でボタンの外に置く（アプリはボタンの中の Text に色を付けない）。
  // 今出している PR（#42）には ● が付く。チェックの無い PR（#7）には CI の印を出さない。
  expect(rows.map(rowText)).toEqual(['● ★ ✗ #42 チャプターの一覧を直す', '★ #7 別の PR'])
  expect(rows.map(row => row.map(one => [one.type, one.props?.color ?? null]))).toEqual([
    [['Text', null], ['Text', 'claude'], ['Text', 'error'], ['Button', null]],
    [['Text', 'claude'], ['Button', null]],
  ])
  // 下の行に、チェックの結果ごとの数を出す。
  expect(await ui.find({ type: 'Text', text: /alice · fix\/chapters · 承認済み · CI 0✓ 1✗ 0…$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^Draft · bob · feat\/other$/ })).toBeDefined()

  await ui.press({ key: 'pr:7' })
  expect(await ui.find({ type: 'Text', text: /★ このセッションが扱っている PR/ })).toBeDefined()
  await ui.unmount()
})

test('クラウドの中継が gh pr（GraphQL）を断ったら、gh api（REST）で取る', async ($, on) => {
  engine(on, argv => {
    if (argv[0] === 'git') return ran(0, argv[1] === 'remote' ? 'http://local_proxy@127.0.0.1:1234/git/o/r\n' : 'fix/chapters\n')
    if (argv[1] === 'pr') return ran(1, '', 'HTTP 403: GraphQL requests are not allowed (https://api.github.com/graphql)')
    const path = String(argv[2])
    if (path.includes('/pulls?head=')) return ran(0, JSON.stringify([{ number: 42 }]))
    if (path.includes('/check-runs')) {
      return ran(0, JSON.stringify({ check_runs: [{ name: 'Unit', status: 'completed', conclusion: 'failure', html_url: 'https://github.com/o/r/runs/1' }] }))
    }
    if (path.includes('/pulls?state=open')) {
      return ran(0, JSON.stringify({ number: 42, title: 'チャプターの一覧を直す', html_url: 'https://github.com/o/r/pull/42', draft: false, head: 'fix/chapters', sha: 'abc', user: 'alice' }))
    }
    if (path.includes('/files')) return ran(0, FILE_LINES)
    return ran(0, JSON.stringify({
      number: 42, title: 'チャプターの一覧を直す', html_url: 'https://github.com/o/r/pull/42', body: '', state: 'open', draft: false, merged: false,
      head: { ref: 'fix/chapters', sha: 'abc' }, base: { ref: 'main' }, additions: 1, deletions: 1, changed_files: 2, mergeable_state: 'blocked',
    }))
  })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

  const ui = await mountReady($, 'desktop')
  expect((await ui.find({ type: 'Link', text: /#42/ }))?.text).toContain('#42 チャプターの一覧を直す')
  expect((await ui.find({ type: 'Text', text: /^CI / }))?.text).toBe('CI 0✓ 1✗ 0… 0–')
  await ui.press({ key: 'tab-list' })
  expect(await ui.find({ type: 'Text', text: /alice · fix\/chapters/ })).toBeDefined()
  // REST の一覧にも CI が無い。head のコミットのチェックを取って、失敗の ✗ を赤で出す。
  const rows = await listRows(ui)
  expect(rows.map(rowText)).toEqual(['● ★ ✗ #42 チャプターの一覧を直す'])
  expect(rows[0]?.map(one => one.props?.color ?? null)).toEqual([null, 'claude', 'error', null])
  expect(await ui.find({ type: 'Text', text: /CI 0✓ 1✗ 0…$/ })).toBeDefined()
  await ui.press({ key: 'pr:42' })
  await ui.press({ key: 'tab-diff' })
  expect(await ui.find({ type: 'Text', text: /^2 ファイル/ })).toBeDefined()
  await ui.unmount()
})

test('子セッション（サブエージェントか create_session で作ったセッション）の PR は ◆ を付けて、このセッションの ★ の次に出す', async ($, on) => {
  const item = (number: number, head: string, body: string) => ({
    number,
    title: `PR ${number}`,
    url: `https://github.com/o/r/pull/${number}`,
    headRefName: head,
    author: { login: 'claude' },
    isDraft: false,
    reviewDecision: '',
    statusCheckRollup: [],
    body,
  })
  const list = JSON.stringify([
    item(11, 'feat/someone', '人の PR'),
    item(10, 'claude/child-work', '本文にセッションの URL が無い'),
    item(9, 'claude/other', '🤖 Generated\n\nhttps://claude.ai/code/session_CHILDSESS01'),
    item(8, 'claude/sub', 'サブエージェントが作った\n\nhttps://claude.ai/code/session_OWNSESSION01'),
    item(7, 'claude/mine', '前に作った\n\nhttps://claude.ai/code/session_OWNSESSION01'),
  ])
  engine(on, argv => {
    if (argv[0] === 'git') return ran(0, argv[1] === 'remote' ? 'git@github.com:o/r.git\n' : 'fix/chapters\n')
    if (argv[2] === 'list') return ran(0, list)
    const number = Number(argv[3] ?? 42)
    const one = JSON.parse(list).find((pr: { number: number }) => pr.number === number)
    return ran(0, JSON.stringify({ ...JSON.parse(PR_JSON), ...(one ?? {}), number: Number.isNaN(number) ? 42 : number }))
  })
  on('tool.call', (_, e) =>
    e.tool === 'mcp__claude-code-remote__create_session'
      ? { result: { content: [{ type: 'text', text: '{"session_id":"session_CHILDSESS01","status":"running"}' }] }, text: '' }
      : { result: { stdout: 'https://github.com/o/r/pull/8\n', stderr: '', interrupted: false }, text: 'https://github.com/o/r/pull/8' },
  )
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  const callTool = $.tool.call as unknown as (call: Record<string, unknown>) => Promise<unknown>
  await callTool({ tool: 'mcp__claude-code-remote__create_session', prompt: 'やって', outcome_branch: 'claude/child-work' })
  await callTool({ tool: 'Bash', command: 'gh pr create --title t --body b', agentId: 'agent-1' })

  const ui = await mountReady($, 'desktop')
  await ui.press({ key: 'tab-list' })
  expect(await ui.find({ type: 'Text', text: /◆ 子セッション 3 件/ })).toBeDefined()
  const rows = await listRows(ui)
  const buttons = rows.map(rowText)
  expect(buttons.slice(0, 3).every(text => text.startsWith('◆ '))).toBe(true)
  expect(rows.slice(0, 3).every(row => row[0]?.type === 'Text' && row[0].props?.color === 'suggestion')).toBe(true)
  expect(buttons.slice(0, 3).join(' ')).toMatch(/#10.*#9.*#8/)
  // 本文に親のセッションの URL があるだけの PR は、扱うところを見ていないので印を付けない。
  expect(buttons.slice(3).join(' ')).toMatch(/#11.*#7/)
  expect(buttons.slice(3).join(' ')).not.toMatch(/[★◆]/)

  await ui.press({ key: 'pr:9' })
  expect(await ui.find({ type: 'Text', text: /◆ 子セッションが扱っている PR/ })).toBeDefined()
  await ui.unmount()
})

test('大きな差分は 120 行ずつ出し、押すと続きを出す', async ($, on) => {
  const body = Array.from({ length: 150 }, (_, i) => `+line ${i + 1}`).join('\n')
  const big = JSON.stringify({ path: 'big.ts', status: 'added', additions: 150, deletions: 0, patch: `@@ -0,0 +1,150 @@\n${body}`, cut: false })
  engine(on, argv => (argv[1] === 'api' ? ran(0, big) : ran(0, PR_JSON)))
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

  // 出す行の数はセッションの値なので、画面を替えても引き継ぐ。ここではアプリの画面で見る。
  {
    const ui = await mountReady($, 'desktop')
    await ui.press({ key: 'tab-diff' })
    // @@ の 1 行と、足した 119 行。
    expect(await ui.find({ type: 'Text', text: /^119 \+ line 119$/ })).toBeDefined()
    // 番号は左に寄せて右を埋める。行頭に空白を置かない（アプリは色の付いた行で行頭の空白を詰める）。
    expect(await ui.find({ type: 'Text', text: /^1   \+ line 1$/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /line 120$/ })).toBeUndefined()
    expect((await ui.find({ key: 'more-rows:big.ts' }))?.text).toContain('ほか 31 行')
    await ui.press({ key: 'more-rows:big.ts' })
    expect(await ui.find({ type: 'Text', text: /^150 \+ line 150$/ })).toBeDefined()
    expect(await ui.find({ key: 'more-rows:big.ts' })).toBeUndefined()

    await ui.press({ key: 'view-unified' })
    expect((await ui.find({ type: 'Code' }))?.text).toContain('+line 150')
    await ui.press({ key: 'view-split' })
    // 長い差分の下には、ツリーへ戻る道と畳む道がある。
    expect(await ui.find({ key: 'top:big.ts' })).toBeDefined()
    await ui.press({ key: 'close:big.ts' })
    expect(await ui.find({ type: 'Text', text: /line 1$/ })).toBeUndefined()
    await ui.unmount()
  }
})

test('環境は読まない（読めない・答えないエンジンでペインを止めないため）', async ($, on) => {
  let reads = 0
  engine(on, () => ran(0, PR_JSON))
  on('env.get', () => {
    reads++
    return { value: undefined }
  })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

  const ui = await mountReady($, 'desktop')
  expect((await ui.find({ type: 'Link', text: /#42/ }))?.text).toContain('#42')
  await ui.press({ key: 'tab-diff' })
  await ui.press({ key: 'tab-list' })
  expect(reads).toBe(0)
  await ui.unmount()
})

test('差分の行の文字は、入れ子の 3 段目までに置く（アプリは深い要素を描かない）', async ($, on) => {
  engine(on, ghWithFiles)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

  const ui = await mountReady($, 'desktop')
  await ui.press({ key: 'tab-diff' })
  type Drawn = { type: string; children?: (Drawn | string)[] }
  // いちばん外の箱を 0 段目として、文字を持つ要素の深さを測る。
  const depthOf = (node: Drawn | string, text: RegExp, depth = 0): number => {
    if (typeof node === 'string') return -1
    const own = (node.children ?? []).filter((c): c is string => typeof c === 'string').join('')
    if (text.test(own)) return depth
    return Math.max(-1, ...(node.children ?? []).map(child => depthOf(child, text, depth + 1)))
  }
  const tree = (await ui.drawn()) as unknown as Drawn
  expect(depthOf(tree, /^1 - old$/)).toBe(3)
  expect(depthOf(tree, /^1 \+ new$/)).toBe(3)
  expect(depthOf(tree, /^@@ /)).toBe(1)
  // ツリーの行は Box（1）→ 行の Box（2）→ ボタン（3）。開いたファイルの太字の名前だけ 4 段目。
  // 一覧タブのボタンの中の文字（5 段目）より浅い。
  expect(depthOf(tree, /^a\.ts$/)).toBe(4)
  expect(depthOf(tree, /^▾ /)).toBe(3)
  expect(depthOf(tree, /^●$/)).toBe(3)
  await ui.press({ key: 'view-unified' })
  const code = (await ui.drawn()) as unknown as Drawn
  expect((code.children ?? []).some(child => typeof child !== 'string' && child.type === 'Code')).toBe(true)
  await ui.unmount()
})

test('「取得中」のまま残った差分の状態（読み直しや中断のあと）でも、取り直して出す', async ($, on) => {
  engine(on, ghWithFiles)
  // 前の版が取りに行っている途中で読み直された、という状態を置く。このモジュールは取りに行っていない。
  let stored: { value: unknown; version: number } = {
    value: { shape: 'files-1', value: { kind: 'loading', prNumber: 42, headSha: 'abc123' } },
    version: 1,
  }
  const loose = on as unknown as (
    event: string,
    matcher: { plugin: string; key: string },
    hook: (_: unknown, e: { value?: unknown }) => unknown,
  ) => void
  loose('state.get', { plugin: 'pr-pane', key: 'files' }, () => ({ value: { ...stored } }))
  loose('state.set', { plugin: 'pr-pane', key: 'files' }, (_, e) => {
    stored = { value: e.value, version: stored.version + 1 }
    return { value: { isSet: true, version: stored.version } }
  })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

  const ui = await mountReady($, 'desktop')
  await ui.press({ key: 'tab-diff' })
  expect(await ui.find({ type: 'Text', text: /変更したファイルを取得しています/ })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: /^2 ファイル/ })).toBeDefined()
  await ui.unmount()
})

test('作業フォルダがリポジトリでないとき（リポジトリを 2 つ載せたセッション）は、中のリポジトリを選んで出す', async ($, on) => {
  const dir = (name: string, kind: 'dir' | 'file' = 'dir') => ({ name, kind, size: 0, mtimeMs: 0, isLink: false })
  on('command.register', () => ({ value: { command: 'pr-pane' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('clock.every', () => ({ value: undefined }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  // app と docs がリポジトリ。notes はただのフォルダ、.cache と README.md は見ない。
  on('fs.list', () => ({ value: [dir('.cache'), dir('docs'), dir('notes'), dir('app'), dir('README.md', 'file')] }))
  const ghDirs: (string | undefined)[] = []
  on('process.run', (_, e) => {
    const [bin, ...args] = e.argv
    if (bin === 'git') {
      // 作業フォルダそのもの（cwd なし）と notes は、リポジトリではない。
      if (e.init?.cwd !== 'app' && e.init?.cwd !== 'docs') return ran(128, '', 'fatal: not a git repository')
      if (args[0] === 'remote') return ran(0, `git@github.com:o/${e.init?.cwd}.git\n`)
      // docs のほうが新しいコミットを持つ。
      if (args[0] === 'log') return ran(0, e.init?.cwd === 'docs' ? '200\n' : '100\n')
      return ran(0, 'fix/chapters\n')
    }
    ghDirs.push(e.init?.cwd)
    if (args[1] === 'list') return ran(0, LIST_JSON)
    const repo = args[args.indexOf('-R') + 1]
    return ran(0, JSON.stringify({ ...JSON.parse(PR_JSON), title: `${repo} の PR` }))
  })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

  const ui = await mountReady($, 'desktop')
  const repos = async () => (await ui.findAll({ type: 'Button' })).filter(b => String(b.props.key).startsWith('repo:')).map(b => b.text)
  // いちばん上にリポジトリを並べ、いちばん新しいコミットのある docs を出す。git も gh も docs の中で動かす。
  expect(await repos()).toEqual(['o/app', '[o/docs]'])
  expect((await ui.find({ type: 'Link', text: /#42/ }))?.text).toContain('o/docs の PR')
  expect(ghDirs.every(cwd => cwd === 'docs')).toBe(true)

  // 押すと、そのリポジトリに替わる。
  await ui.press({ key: 'repo:app' })
  expect(await repos()).toEqual(['[o/app]', 'o/docs'])
  expect((await ui.find({ type: 'Link', text: /#42/ }))?.text).toContain('o/app の PR')
  expect(ghDirs.at(-1)).toBe('app')
  await ui.unmount()
})

test('作業フォルダがリポジトリなら、リポジトリを選ぶ行は出さない', async ($, on) => {
  const dirs: (string | undefined)[] = []
  on('command.register', () => ({ value: { command: 'pr-pane' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('clock.every', () => ({ value: undefined }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('process.run', (_, e) => {
    dirs.push(e.init?.cwd)
    return e.argv[0] === 'git' ? ran(0, 'true\n') : ran(0, PR_JSON)
  })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

  const ui = await mountReady($, 'desktop')
  expect((await ui.find({ type: 'Link', text: /#42/ }))?.text).toContain('#42')
  expect((await ui.findAll({ type: 'Button' })).some(b => String(b.props.key).startsWith('repo:'))).toBe(false)
  // git も gh も、作業フォルダのまま動かす。
  expect(dirs.length).toBeGreaterThan(0)
  expect(dirs.every(cwd => cwd === undefined)).toBe(true)
  await ui.unmount()
})
