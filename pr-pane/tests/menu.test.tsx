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
  plugin: 'pr-pane',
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

  const ui = await $.ui.mount({ plugin: 'pr-pane', surface: 'desktop', component: 'ContextMenu', props: {} })
  expect(await ui.find({ key: 'open-pr-pane' })).toBeDefined()
  await ui.press({ key: 'open-pr-pane' })

  expect(opened).toContain('pr-pane')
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
    value: isUp ? [{ id: 'pr-pane', title: 'pr-pane', isShown: true, isFocused: true, isPlaced: true }] : [],
  }))

  on('session.start', () => ({ cwd: '/repo' }))
  on('command.register', (_, e) => ({ value: { command: e.name } }))
  // セッションの始まりに、ペインを開こうとする（ここでは置けずに閉じたまま）。
  await $.session.start({ cwd: '/repo', surface: 'desktop', isInteractive: true })
  const band = await $.ui.mount({ ...BAND, surface: 'desktop' })
  await eventually(async () => (await band.find({ key: 'reopen-pr-pane' })) !== undefined)
  expect(await band.find({ key: 'reopen-pr-pane' })).toBeDefined()

  // ターミナルには出さない（/pr-pane で開ける）。
  const terminal = await $.ui.mount({ ...BAND, surface: 'terminal' })
  expect(await terminal.find({ key: 'reopen-pr-pane' })).toBeUndefined()
  await terminal.unmount()

  canPlace = true
  await band.press({ key: 'reopen-pr-pane' })
  expect(isUp).toBe(true)
  expect(await band.find({ key: 'reopen-pr-pane' })).toBeUndefined()
  await band.unmount()
})
