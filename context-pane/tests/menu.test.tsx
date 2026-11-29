import { expect, test } from 'claude-code/testing'

// テストの環境の型には setTimeout が無いが、動く。
const later = (globalThis as unknown as { setTimeout: (fn: (v?: unknown) => void, ms: number) => void }).setTimeout

// session.start でペインを開こうとした結果が、状態に入って描き直されるまで待つ。
async function eventually(check: () => Promise<boolean>) {
  for (let i = 0; i < 100 && !(await check()); i++) {
    await new Promise(resolve => later(resolve, 5))
  }
}

const BAND = {
  plugin: 'context-pane',
  component: 'AbovePrompt',
  props: {
    hasSurvey: false,
    isCollapsed: false,
    isWorking: false,
    maxRows: 5,
    bodyColumns: 80,
    scroll: { offset: 0, bodyRows: 5 },
    view: {},
  },
} as const

test('デスクトップの右クリックのメニューから、ペインを開ける', async ($, on) => {
  const opened: string[] = []
  on('ui.open', (_, e, next) => {
    opened.push(e.id)
    return next(e)
  })

  const ui = await $.ui.mount({ plugin: 'context-pane', surface: 'desktop', component: 'ContextMenu', props: {} })
  expect(await ui.find({ key: 'open-context-pane' })).toBeDefined()
  await ui.press({ key: 'open-context-pane' })

  expect(opened).toContain('context-pane')
  await ui.unmount()
})

test('ペインが閉じているあいだ、デスクトップアプリのプロンプトの上に「開く」が出て、押すと開いて消える', async ($, on) => {
  // エンジンの代わりに、開いているペインを覚える。初めは閉じている（開こうとしても置けない）。
  let isUp = false
  let canPlace = false
  on('ui.open', (_, e, next) => {
    if (!canPlace) {
      return { value: { isPlaced: false as const, reason: 'test: 閉じたまま' } }
    }
    isUp = true
    return next(e)
  })
  on('ui.panes', () => ({
    value: isUp ? [{ id: 'context-pane', title: 'context-pane', isShown: true, isFocused: true, isPlaced: true }] : [],
  }))

  on('session.start', () => ({ cwd: '/repo' }))
  on('command.register', (_, e) => ({ value: { command: e.name } }))
  // セッションの始まりに、ペインを開こうとする（ここでは置けずに閉じたまま）。
  await $.session.start({ cwd: '/repo', surface: 'desktop', isInteractive: true })
  const band = await $.ui.mount({ ...BAND, surface: 'desktop' })
  await eventually(async () => (await band.find({ key: 'reopen-context-pane' })) !== undefined)
  expect(await band.find({ key: 'reopen-context-pane' })).toBeDefined()

  // ターミナルには出さない（/context-pane で開ける）。
  const terminal = await $.ui.mount({ ...BAND, surface: 'terminal' })
  expect(await terminal.find({ key: 'reopen-context-pane' })).toBeUndefined()
  await terminal.unmount()

  canPlace = true
  await band.press({ key: 'reopen-context-pane' })
  expect(isUp).toBe(true)
  expect(await band.find({ key: 'reopen-context-pane' })).toBeUndefined()
  await band.unmount()
})

test('storybook-pane も入っていれば、閉じているペインの「開く」を 1 行に並べ、押すとその mod のコマンドを走らせる', async ($, on) => {
  on('ui.open', () => ({ value: { isPlaced: false as const, reason: 'test: 閉じたまま' } }))
  on('ui.panes', () => ({ value: [] }))
  on('session.start', () => ({ cwd: '/repo' }))
  on('command.register', (_, e) => ({ value: { command: e.name } }))
  // storybook-pane は入っていて（launcher を書いた）、ペインを閉じている。pr-pane は入っていない。
  // ほかの mod の値を読む $.state.get も、このフックに来る（e.plugin がその mod）。
  on('state.get', (_, e, next) => {
    const ref = e as { plugin: string; key: string }
    if (ref.plugin !== 'storybook-pane') return next(e)
    if (ref.key === 'launcher') return { value: { value: 1, version: 1 } }
    if (ref.key === 'isOpen') return { value: { value: { shape: 'open-1', value: false }, version: 1 } }
    return next(e)
  })
  const ran: string[] = []
  on('command.run', (_, e) => {
    ran.push(e.command)
    return { text: '' }
  })
  await $.session.start({ cwd: '/repo', surface: 'desktop', isInteractive: true })

  const band = await $.ui.mount({ ...BAND, surface: 'desktop' })
  await eventually(async () => (await band.find({ key: 'reopen-context-pane' })) !== undefined)
  expect((await band.find({ key: 'reopen-context-pane' }))?.text).toBe('コンテキスト')
  expect((await band.find({ key: 'reopen-storybook-pane' }))?.text).toBe('Storybook')
  await band.press({ key: 'reopen-storybook-pane' })
  expect(ran).toEqual(['storybook-pane'])
  await band.unmount()
})

test('pr-pane も入っていれば、行は pr-pane に任せて、自分では出さない', async ($, on) => {
  on('ui.open', () => ({ value: { isPlaced: false as const, reason: 'test: 閉じたまま' } }))
  on('ui.panes', () => ({ value: [] }))
  on('session.start', () => ({ cwd: '/repo' }))
  on('command.register', (_, e) => ({ value: { command: e.name } }))
  let isPrPane = false
  on('state.get', (_, e, next) => {
    const ref = e as { plugin: string; key: string }
    return isPrPane && ref.plugin === 'pr-pane' && ref.key === 'launcher' ? { value: { value: 1, version: 1 } } : next(e)
  })
  await $.session.start({ cwd: '/repo', surface: 'desktop', isInteractive: true })

  // pr-pane が無いうちは、自分の行を出す。
  const alone = await $.ui.mount({ ...BAND, surface: 'desktop' })
  await eventually(async () => (await alone.find({ key: 'reopen-context-pane' })) !== undefined)
  expect(await alone.find({ key: 'reopen-context-pane' })).toBeDefined()
  await alone.unmount()

  isPrPane = true
  const band = await $.ui.mount({ ...BAND, surface: 'desktop' })
  expect(await band.find({ key: 'reopen-context-pane' })).toBeUndefined()
  await band.unmount()
})
