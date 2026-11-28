import { expect, test } from 'claude-code/testing'

test('デスクトップの右クリックのメニューから、ペインを開ける', async ($, on) => {
  const opened: string[] = []
  on('ui.open', (_, e, next) => {
    opened.push(e.id)
    return next(e)
  })

  const ui = await $.ui.mount({ plugin: 'pr-pane', surface: 'desktop', component: 'ContextMenu', props: {} })
  const row = await ui.find({ key: 'open-pr-pane' })
  expect(row).toBeDefined()
  await ui.press({ key: 'open-pr-pane' })

  expect(opened).toContain('pr-pane')
  await ui.unmount()
})
