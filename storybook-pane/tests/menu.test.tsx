import { expect, test } from 'claude-code/testing'
import type { TestBody } from 'claude-code/testing'

// テストの環境の型には setTimeout が無いが、動く。
const later = (globalThis as unknown as { setTimeout: (fn: (v?: unknown) => void, ms: number) => void }).setTimeout

// session.start でペインを開こうとした結果が、状態に入って描き直されるまで待つ。
async function eventually(check: () => Promise<boolean>) {
  for (let i = 0; i < 100 && !(await check()); i++) {
    await new Promise(resolve => later(resolve, 5))
  }
}

const BAND = {
  plugin: 'storybook-pane',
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

// story の無いフォルダ。Storybook も動いていない。
function engine(on: Parameters<TestBody>[1]) {
  on('session.start', () => ({ cwd: '/repo' }))
  on('command.register', (_, e) => ({ value: { command: e.name } }))
  on('clock.every', () => ({ value: undefined }))
  on('clock.now', () => ({ value: 1_700_000_000_000 }))
  on('clock.sleep', () => ({ value: undefined }))
  on('fs.list', () => ({ value: [] }))
  on('http.fetch', () => {
    throw new Error('connect ECONNREFUSED')
  })
}

test('デスクトップの右クリックのメニューから、ペインを開ける', async ($, on) => {
  engine(on)
  const opened: string[] = []
  on('ui.open', (_, e) => {
    opened.push(e.id)
    return { value: { isPlaced: true as const } }
  })
  on('ui.panes', () => ({ value: [] }))

  const ui = await $.ui.mount({ plugin: 'storybook-pane', surface: 'desktop', component: 'ContextMenu', props: {} })
  await ui.press({ key: 'open-storybook-pane' })
  expect(opened).toContain('storybook-pane')
  await ui.unmount()
})

test('ペインが閉じているあいだ、デスクトップアプリのプロンプトの上に「開く」が出て、押すと開いて消える', async ($, on) => {
  engine(on)
  let isUp = false
  let canPlace = false
  on('ui.open', (_, e, next) => {
    if (!canPlace) return { value: { isPlaced: false as const, reason: 'test: 閉じたまま' } }
    isUp = true
    return next(e)
  })
  on('ui.panes', () => ({
    value: isUp ? [{ id: 'storybook-pane', title: 'Storybook', isShown: true, isFocused: true, isPlaced: true }] : [],
  }))
  await $.session.start({ cwd: '/repo', surface: 'desktop', isInteractive: true })

  const band = await $.ui.mount({ ...BAND, surface: 'desktop' })
  await eventually(async () => (await band.find({ key: 'reopen-storybook-pane' })) !== undefined)
  expect((await band.find({ key: 'reopen-storybook-pane' }))?.text).toBe('Storybook')

  // ターミナルには出さない（/storybook-pane で開ける）。
  const terminal = await $.ui.mount({ ...BAND, surface: 'terminal' })
  expect(await terminal.find({ key: 'reopen-storybook-pane' })).toBeUndefined()
  await terminal.unmount()

  canPlace = true
  await band.press({ key: 'reopen-storybook-pane' })
  expect(isUp).toBe(true)
  expect(await band.find({ key: 'reopen-storybook-pane' })).toBeUndefined()
  await band.unmount()
})

test('pr-pane が入っていれば、storybook-pane のボタンは pr-pane の行に並ぶので、自分の行は出さない', async ($, on) => {
  engine(on)
  on('ui.open', () => ({ value: { isPlaced: false as const, reason: 'test: 閉じたまま' } }))
  on('ui.panes', () => ({ value: [] }))
  on('state.get', (_, e, next) => {
    const ref = e as { plugin: string; key: string }
    return ref.plugin === 'pr-pane' && ref.key === 'launcher' ? { value: { value: 1, version: 1 } } : next(e)
  })
  await $.session.start({ cwd: '/repo', surface: 'desktop', isInteractive: true })
  await new Promise(resolve => later(resolve, 50))

  const shared = await $.ui.mount({ ...BAND, surface: 'desktop' })
  expect(await shared.find({ key: 'reopen-storybook-pane' })).toBeUndefined()
  await shared.unmount()
})