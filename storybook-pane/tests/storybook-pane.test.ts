import { expect, test } from 'claude-code/testing'
import type { TestBody } from 'claude-code/testing'

const PANE = {
  plugin: 'storybook-pane',
  component: 'Pane',
  requestId: 'storybook-pane',
  props: {
    title: 'Storybook',
    isFocused: false,
    bodyColumns: 60,
    placement: 'dock',
    scroll: { offset: 0, bodyRows: 40 },
    view: {},
  },
} as const

type Dollar = Parameters<TestBody>[0]
type On = Parameters<TestBody>[1]

// テストの環境の型には setTimeout が無いが、動く。
const later = (globalThis as unknown as { setTimeout: (fn: (v?: unknown) => void, ms: number) => void }).setTimeout
const settle = (ms = 30) => new Promise(resolve => later(resolve, ms))

const MAIN = `import type { StorybookConfig } from '@storybook/react-vite';
const config: StorybookConfig = {
  stories: ['../src/**/*.mdx', '../src/**/*.stories.@(ts|tsx)'],
  framework: { name: '@storybook/react-vite', options: {} },
};
export default config;
`

const BUTTON_STORIES = `import type { Meta, StoryObj } from '@storybook/react';
import { fn } from '@storybook/test';
import { Button } from './Button';

/** 押すと何かが起きる。 */
const meta = {
  title: 'Example/Button',
  component: Button,
  tags: ['autodocs'],
  argTypes: {
    size: { control: { type: 'select' }, options: ['small', 'large'] },
  },
  args: { onClick: fn(), label: 'Button' },
} satisfies Meta<typeof Button>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Primary: Story = {
  args: { primary: true, label: "Don't press" },
};

export const WithIcon: Story = {
  render: (args) => <p>Don't <Button {...args} /></p>,
  play: async ({ canvasElement }) => {},
};
`

const HEADER_STORIES = `import { Header } from './Header';
export default { component: Header };
const Template = (args) => <Header {...args} />;
export const LoggedIn = Template.bind({});
LoggedIn.args = { user: { name: 'Jane' } };
`

const BUTTON_MDX = `import { Meta, Canvas } from '@storybook/blocks';
import * as ButtonStories from './Button.stories';

<Meta of={ButtonStories} />

# ボタン

使い方の説明。

<Canvas of={ButtonStories.Primary} />
`

const PACKAGE = JSON.stringify({
  scripts: { storybook: 'storybook dev -p 6007' },
  devDependencies: { storybook: '^8.6.0' },
})

type Tree = Record<string, string>

const BASE: Tree = {
  '/repo/package.json': PACKAGE,
  '/repo/pnpm-lock.yaml': '',
  '/repo/.storybook/main.ts': MAIN,
  '/repo/src/components/Button.tsx': 'export const Button = () => null',
  '/repo/src/components/Button.stories.tsx': BUTTON_STORIES,
  '/repo/src/components/Button.mdx': BUTTON_MDX,
  '/repo/src/Header.stories.tsx': HEADER_STORIES,
  '/repo/src/Header.tsx': 'export const Header = () => null',
  // node_modules の中は探さない。
  '/repo/node_modules/lib/Other.stories.tsx': 'export default { title: "Lib/Other" }; export const A = {};',
}

const entryOf = (name: string, kind: 'dir' | 'file') => ({ name, kind, size: 0, mtimeMs: 1, isLink: false })

// fs と http を、files の中身で答える。
function engine(on: On, files: Tree, isUp = true) {
  on('command.register', (_, e) => ({ value: { command: e.name } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('ui.panes', () => ({
    value: [{ id: 'storybook-pane', title: 'Storybook', isShown: true, isFocused: false, isPlaced: true }],
  }))
  on('clock.every', () => ({ value: undefined }))
  on('clock.now', () => ({ value: 1_700_000_000_000 }))
  on('clock.after', () => ({ value: undefined }))
  on('clock.sleep', async () => {
    await settle(200)
    return { value: undefined }
  })
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('fs.list', (_, e) => {
    const dir = `${(e.path ?? '/repo').replace(/\/+$/, '')}/`
    const names = new Map<string, 'dir' | 'file'>()
    for (const path of Object.keys(files)) {
      if (!path.startsWith(dir)) continue
      const rest = path.slice(dir.length).split('/')
      names.set(rest[0] ?? '', rest.length > 1 ? 'dir' : 'file')
    }
    return { value: [...names].map(([name, kind]) => entryOf(name, kind)) }
  })
  on('fs.read', (_, e) => {
    const text = files[e.path]
    if (text === undefined) throw new Error(`ENOENT: ${e.path}`)
    return { value: text }
  })
  on('fs.stat', (_, e) => {
    if (files[e.path] !== undefined) return { value: { kind: 'file', size: 1, mtimeMs: 2, isLink: false } }
    if (Object.keys(files).some(path => path.startsWith(`${e.path}/`))) {
      return { value: { kind: 'dir', size: 0, mtimeMs: 0, isLink: false } }
    }
    throw new Error(`stat ${e.path} failed: ENOENT`)
  })
  const fetched: string[] = []
  on('http.fetch', (_, e) => {
    fetched.push(e.url)
    if (!isUp) throw new Error('connect ECONNREFUSED')
    const entries = {
      'example-button--primary': { id: 'example-button--primary', type: 'story' },
      'example-button--with-icon': { id: 'example-button--with-icon', type: 'story' },
      'example-button--docs': { id: 'example-button--docs', type: 'docs' },
      'header--logged-in': { id: 'header--logged-in', type: 'story' },
    }
    return { value: { status: 200, ok: true, headers: {}, text: JSON.stringify({ v: 5, entries }) } }
  })
  return { fetched }
}

async function start($: Dollar) {
  await $.session.start({ cwd: '/repo', surface: 'desktop', isInteractive: true })
  await settle(300)
}

// ペインに出ている文を、Text ごとに 1 行にしたもの。
const textOf = async (ui: { findAll: (query: { type: 'Text' }) => Promise<readonly { text: string }[]> }) =>
  (await ui.findAll({ type: 'Text' })).map(node => node.text).join('\n')

test('story を title のツリーに並べ、起動している Storybook を見つける', async ($, on) => {
  const { fetched } = engine(on, BASE)
  await start($)
  // package.json の -p 6007 を見る。
  expect(fetched[0]).toBe('http://localhost:6007/index.json')

  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({ ...PANE, surface })
    const text = await textOf(ui)
    expect(text).toContain('Storybook 8.6.0 · react-vite')
    expect(text).toContain('● 起動中')
    expect(text).toContain('コンポーネント 2・story 3・docs 1')
    // Example フォルダと、title の無い Header（.storybook/main の ../src から作る）。
    expect(await ui.find({ key: 'folder-Example' })).toBeDefined()
    expect((await ui.find({ key: 'leaf-Header' }))?.text).toContain('Header')
    expect((await ui.find({ key: 'leaf-Example/Button' }))?.text).toContain('Button')
    // node_modules の中のものは出さない。
    expect(await ui.find({ key: 'leaf-Lib/Other' })).toBeUndefined()
    await ui.unmount()
  }
})

test('story を選ぶと、meta から継いだ args・argTypes・コード・Storybook のリンクを出す', async ($, on) => {
  engine(on, BASE)
  await start($)
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })

  await ui.press({ key: 'leaf-Example/Button' })
  await ui.press({ key: 'story-/repo/src/components/Button.stories.tsx-Primary' })
  const text = await textOf(ui)
  expect(text).toContain('id example-button--primary')
  expect(text).toContain('src/components/Button.stories.tsx:18')
  // story の args が先、meta から継いだものはあと（上書きされた label は 1 回だけ）。
  expect(text).toContain('"Don\'t press"')
  expect(text).toContain('fn()')
  expect(text.match(/^label$/gm)?.length).toBe(1)
  expect(text).toContain('control select · options small | large')
  const link = await ui.find({ type: 'Link', text: /Storybook で開く/ })
  expect(link?.props.href).toBe('http://localhost:6007/?path=/story/example-button--primary')
  const code = await ui.find({ type: 'Code' })
  expect(String(code?.props.source)).toContain('export const Primary: Story')

  // 次の story へ。
  await ui.press({ key: 'next' })
  expect(await textOf(ui)).toContain('▶ play')
  await ui.press({ key: 'back' })
  expect(await ui.find({ key: 'folder-Example' })).toBeDefined()
  await ui.unmount()
})

test('概要に、MDX の本文と story の一覧を出す', async ($, on) => {
  engine(on, BASE)
  await start($)
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'about-Example/Button' })
  const markdown = (await ui.findAll({ type: 'Markdown' })).map(node => String(node.props.text)).join('\n')
  expect(markdown).toContain('押すと何かが起きる。')
  expect(markdown).toContain('# ボタン')
  expect(markdown).toContain('▣ Canvas: ButtonStories.Primary')
  expect(markdown).not.toContain('import')
  expect((await ui.find({ type: 'Link', text: /Docs/ }))?.props.href).toBe(
    'http://localhost:6007/?path=/docs/example-button--docs',
  )
  expect(await ui.find({ key: 'file-story-WithIcon' })).toBeDefined()
  await ui.unmount()
})

test('名前で探すと、当たった story を並べる', async ($, on) => {
  engine(on, BASE)
  await start($)
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.input({ key: 'query', text: 'logged', kind: 'change' })
  expect((await ui.find({ key: 'hit-/repo/src/Header.stories.tsx-LoggedIn' }))?.text).toContain('Header › Logged In')
  expect(await ui.find({ key: 'folder-Example' })).toBeUndefined()
  await ui.unmount()
})

test('Claude が component を書き換えると、それを使う story に印を付け、story のファイルは読み直す', async ($, on) => {
  const files: Tree = { ...BASE }
  engine(on, files)
  on('tool.call', () => ({ result: {} }))
  await start($)
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect((await ui.find({ key: 'only-touched' }))?.text).toContain('★ 触った 0')

  await $.tool.call({ tool: 'Edit', file_path: '/repo/src/components/Button.tsx', old_string: 'a', new_string: 'b' })
  await settle()
  // Button.tsx を使う Example/Button に印。数は component（title）ごと。
  expect((await ui.find({ key: 'only-touched' }))?.text).toContain('★ 触った 1')
  expect(await textOf(ui)).toContain('★')

  // 新しい story のファイルを書くと、一覧に足す。
  files['/repo/src/components/Card.stories.tsx'] = "export default { title: 'Example/Card' };\nexport const Basic = {};\n"
  await $.tool.call({
    tool: 'Write',
    file_path: '/repo/src/components/Card.stories.tsx',
    content: files['/repo/src/components/Card.stories.tsx'],
  })
  await settle()
  expect((await ui.find({ key: 'leaf-Example/Card' }))?.text).toContain('Card')
  expect((await ui.find({ key: 'only-touched' }))?.text).toContain('★ 触った 2')
  await ui.press({ key: 'only-touched' })
  expect(await ui.find({ key: 'leaf-Header' })).toBeUndefined()
  expect(await ui.find({ key: 'leaf-Example/Card' })).toBeDefined()
  await ui.unmount()
})

test('Storybook が止まっていれば、起動のコマンドを出す', async ($, on) => {
  engine(on, BASE, false)
  await start($)
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  const text = await textOf(ui)
  expect(text).toContain('○ 止まっています')
  expect(text).toContain('pnpm storybook で起動すると')
  await ui.unmount()
})

test('/storybook-pane <URL> で、見る Storybook を変える', async ($, on) => {
  const { fetched } = engine(on, BASE)
  await start($)
  await $.command.run({
    command: 'storybook-pane',
    args: 'http://localhost:9009/',
    origin: { kind: 'person' },
    presentation: 'normal',
  } as never)
  await settle(300)
  expect(fetched.at(-1)).toBe('http://localhost:9009/index.json')
})

test('story が無いフォルダでは、そう言う', async ($, on) => {
  engine(on, { '/repo/README.md': '# hi' })
  await start($)
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await textOf(ui)).toContain('story が見つかりません。')
  await ui.unmount()
})
