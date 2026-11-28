import { expect, test } from 'claude-code/testing'

test('デスクトップの右クリックのメニューから、ペインを開ける', async ($, on) => {
  const opened: string[] = []
  on('ui.open', (_, e, next) => {
    opened.push(e.id)
    return next(e)
  })

  const ui = await $.ui.mount({ plugin: 'context-pane', surface: 'desktop', component: 'ContextMenu', props: {} })
  const row = await ui.find({ key: 'open-context-pane' })
  expect(row).toBeDefined()
  await ui.press({ key: 'open-context-pane' })

  expect(opened).toContain('context-pane')
  await ui.unmount()
})
