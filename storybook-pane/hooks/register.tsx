import { atom, read, update } from 'claude-code'
import type { EngineInterface as Engine, Register } from 'claude-code'

import type { Catalog, Server, StoryFile, View } from '../types'
import { brief, MDX_FILE, parseCsf, parseMdx, STORY_FILE } from './csf'
import type { ArgRow, ParsedCsf, ParsedStory } from './csf'
import { LAUNCHER, launcherRow } from './launcher'
import { checkServer, DEFAULT_URL, normalize, relative, rescanFile, scan } from './scan'

const PANE = 'storybook-pane'
// ペインの下に出す。スクショで、どの版が動いているかが分かる。plugin.json の version と揃える。
const VERSION = '0.1.0'
const TITLE = 'Storybook'
// ペインを開いているあいだ、起動している Storybook を確かめ直す間隔。
const SERVER_EVERY_MS = 30_000
// ファイルが多いときは、フォルダを畳んでおく。
const OPEN_ALL_UNDER = 40
// 探したときに出す行の上限。
const MAX_HITS = 80

// 形を変えたらタグを上げる。前の版が残した値を読まずに捨てる。
const isOpen = atom({ plugin: 'storybook-pane', key: 'isOpen' } as const, true as boolean, { shape: 'open-1' })
const catalog = atom({ plugin: 'storybook-pane', key: 'catalog' } as const, { kind: 'idle' } as Catalog, {
  shape: 'catalog-1',
})
const server = atom({ plugin: 'storybook-pane', key: 'server' } as const, { kind: 'unknown' } as Server, {
  shape: 'server-1',
})
const view = atom({ plugin: 'storybook-pane', key: 'view' } as const, { kind: 'list' } as View, { shape: 'view-1' })
const query = atom({ plugin: 'storybook-pane', key: 'query' } as const, '', { shape: 'query-1' })
const onlyTouched = atom({ plugin: 'storybook-pane', key: 'onlyTouched' } as const, false as boolean, {
  shape: 'only-touched-1',
})
const touched = atom({ plugin: 'storybook-pane', key: 'touched' } as const, [] as string[], { shape: 'touched-1' })
const toggled = atom({ plugin: 'storybook-pane', key: 'toggled' } as const, [] as string[], { shape: 'toggled-1' })
const urlOverride = atom({ plugin: 'storybook-pane', key: 'url' } as const, '', { shape: 'url-1' })
const showMeta = atom({ plugin: 'storybook-pane', key: 'showMeta' } as const, false as boolean, {
  shape: 'show-meta-1',
})

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error)).slice(0, 300)

// ペインを開き、開いているかをエンジンの記録から読み直す。
async function openPane($: Engine, focus = false) {
  try {
    await $.ui.open(focus ? { id: PANE, title: TITLE, focus } : { id: PANE, title: TITLE })
  } finally {
    const isUp = (await $.ui.panes()).some(pane => pane.id === PANE)
    await update($, isOpen, () => isUp)
  }
}

let cwd = ''
let isScanning = false
let isChecking = false
let rescanTimer: (() => void) | null = null

function urlOf(now: Catalog, override: string): string {
  if (override !== '') return override
  return (now.kind === 'ok' ? now.projects[0]?.url : undefined) ?? DEFAULT_URL
}

async function refreshServer($: Engine): Promise<void> {
  if (isChecking) return
  isChecking = true
  try {
    const url = urlOf(await read($, catalog), await read($, urlOverride))
    const next = await checkServer($, url, await $.clock.now())
    const before = await read($, server)
    // 確かめた時刻のほかが同じなら、描き直さない。
    const same = JSON.stringify({ ...before, checkedAt: 0 }) === JSON.stringify({ ...next, checkedAt: 0 })
    if (!same) await update($, server, () => next)
  } finally {
    isChecking = false
  }
}

async function rescan($: Engine): Promise<void> {
  if (isScanning || cwd === '') return
  isScanning = true
  try {
    const at = await $.clock.now()
    const before = await read($, catalog)
    if (before.kind !== 'ok') await update($, catalog, () => ({ kind: 'scanning', startedAt: at }) as Catalog)
    const next = await scan($, cwd, at)
    await update($, catalog, () => next)
  } finally {
    isScanning = false
  }
  await refreshServer($).catch(() => undefined)
}

// git checkout などのあとに、まとめて 1 回だけ探し直す。
function rescanSoon($: Engine): void {
  rescanTimer?.()
  void Promise.resolve(
    $.clock.after(1500, () => {
      rescanTimer = null
      void rescan($).catch(() => undefined)
    }),
  )
    .then(cancel => {
      rescanTimer = typeof cancel === 'function' ? cancel : null
    })
    .catch(() => undefined)
}

async function touch($: Engine, paths: string[]): Promise<void> {
  await update($, touched, list => [...new Set([...list, ...paths.map(normalize)])])
}

// Claude が書き換えたファイル。story のファイルなら読み直し、component なら、それを使う story に印を付ける。
async function noteWrite($: Engine, path: string): Promise<void> {
  const target = normalize(path)
  const now = await read($, catalog)
  if (STORY_FILE.test(target) || MDX_FILE.test(target)) {
    await touch($, [target])
    const next = await rescanFile($, now, target)
    await update($, catalog, () => next)
    return
  }
  if (now.kind !== 'ok') return
  const users = now.files.filter(file => file.componentPath !== '' && normalize(file.componentPath) === target)
  if (users.length > 0) await touch($, [target, ...users.map(file => file.path)])
}

const isTouched = (file: StoryFile, marks: string[]) =>
  marks.includes(file.path) || (file.componentPath !== '' && marks.includes(normalize(file.componentPath)))

const storyUrl = (base: string, id: string) => `${base.replace(/\/+$/, '')}/?path=/story/${id}`
const docsUrl = (base: string, componentId: string) => `${base.replace(/\/+$/, '')}/?path=/docs/${componentId}--docs`

const LANGUAGE: Record<string, string> = {
  ts: 'typescript',
  tsx: 'tsx',
  mts: 'typescript',
  cts: 'typescript',
  js: 'javascript',
  jsx: 'jsx',
  mjs: 'javascript',
  cjs: 'javascript',
  vue: 'vue',
  svelte: 'svelte',
}
const languageOf = (path: string) => LANGUAGE[/\.([\w]+)$/.exec(path)?.[1] ?? ''] ?? 'tsx'

// title を / で分けたツリー。葉は、同じ title のファイル（CSF と、その MDX）。
type Leaf = { title: string; name: string; files: StoryFile[] }
type Folder = { prefix: string; name: string; folders: Folder[]; leaves: Leaf[] }

function treeOf(files: StoryFile[]): Folder {
  const root: Folder = { prefix: '', name: '', folders: [], leaves: [] }
  for (const file of files) {
    const parts = file.title.split('/').map(part => part.trim()).filter(part => part !== '')
    const name = parts.pop() ?? file.title
    let folder = root
    for (const part of parts) {
      const prefix = folder.prefix === '' ? part : `${folder.prefix}/${part}`
      let next = folder.folders.find(one => one.prefix === prefix)
      if (!next) {
        next = { prefix, name: part, folders: [], leaves: [] }
        folder.folders.push(next)
      }
      folder = next
    }
    const leaf = folder.leaves.find(one => one.title === file.title)
    if (leaf) leaf.files.push(file)
    else folder.leaves.push({ title: file.title, name, files: [file] })
  }
  return root
}

const leafCount = (folder: Folder): number =>
  folder.leaves.length + folder.folders.reduce((sum, one) => sum + leafCount(one), 0)

// 開くファイル（CSF を先に）。
const mainFile = (leaf: Leaf): StoryFile | undefined => leaf.files.find(file => file.kind === 'csf') ?? leaf.files[0]

function clock(ms: number): string {
  const d = new Date(ms)
  const two = (n: number) => String(n).padStart(2, '0')
  return `${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())}`
}

async function reset($: Engine): Promise<void> {
  await update($, view, () => ({ kind: 'list' }) as View)
  await update($, query, () => '')
  await update($, onlyTouched, () => false)
}

const show = ($: Engine, next: View) => update($, view, () => next)

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    const started = await next(e)
    cwd = e.cwd
    await $.command.register({
      name: 'storybook-pane',
      description: 'Storybook の story の一覧・args・コードをペインに出す（閉じたあと開き直す。URL を付けると、その Storybook を見る）',
      argumentHint: '[URL]',
    })
    // ほかの mod と「開く」ボタンを 1 行にまとめるために、この仕組みを持っていることを書いておく。
    void Promise.resolve($.state.set({ plugin: 'storybook-pane', key: 'launcher' }, LAUNCHER)).catch(() => undefined)
    // 画面がまだ付いていないと断られるが、付いたときに出るので気にしない。
    void openPane($).catch(() => undefined)
    // コードを入れ替えて読み直したときは、状態が同じでも描き直す（古い版の絵を残さない）。
    try {
      $.ui.invalidate('ui.render')
    } catch {
      // 描き直しを頼めないエンジンでは、次に状態が変わったときに描き直される。
    }
    void rescan($).catch(() => undefined)
    // ペインを開いているあいだだけ、起動している Storybook を確かめ直す。
    void Promise.resolve(
      $.clock.every(SERVER_EVERY_MS, async () => {
        // 探している途中は、どの URL を見るかがまだ分からない。探し終えたときに確かめる。
        if ((await read($, isOpen)) && (await read($, catalog)).kind === 'ok') await refreshServer($)
      }),
    ).catch(() => undefined)

    return started
  })

  // デスクトップアプリで、会話の上を右クリックしたメニューから開けるようにする。
  on('ui.render', { component: 'ContextMenu' }, ($, e) => {
    const { Button, Text } = $.ui.resolve(e)

    return (
      <Button key="open-storybook-pane" onPress={() => void openPane($, true).then(() => rescan($)).catch(() => undefined)}>
        Storybook のペインを開く <Text dimColor>story の一覧・args・コード</Text>
      </Button>
    )
  })

  // ペインを閉じているあいだ、デスクトップアプリのプロンプトのすぐ上に「開く」ボタンを出す。
  // pr-pane・context-pane も入っていれば、どれか 1 つが、閉じているペインのボタンを 1 行に並べる。
  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (e.surface !== 'desktop' || e.props.hasSurvey) return next(e)
    const row = await launcherRow($, $.ui.resolve(e), 'storybook-pane', await read($, isOpen), () => {
      void openPane($, true).then(() => rescan($)).catch(() => undefined)
    })

    return row ?? next(e)
  })

  on('ui.close', async ($, e, next) => {
    const closed = await next(e)
    if (e.id === PANE) {
      await Promise.resolve(update($, isOpen, () => false)).catch(() => undefined)
    }

    return closed
  })

  on('command.run', { command: 'storybook-pane' }, async ($, e) => {
    const arg = (e.args ?? '').trim()
    if (/^https?:\/\//.test(arg)) await update($, urlOverride, () => arg.replace(/\/+$/, ''))
    else if (arg === 'auto' || arg === 'reset') await update($, urlOverride, () => '')
    await openPane($)
    void rescan($).catch(() => undefined)

    return {
      text: /^https?:\/\//.test(arg)
        ? `Storybook のペインを開きました（${arg} を見ます）。`
        : 'Storybook のペインを開きました。',
    }
  })

  // Claude が story や component を書き換えたら、そのファイルだけを読み直して印を付ける。
  // { tool: 'Write' } で絞ると、MCP の道具が多い環境で型が深くなりすぎるので、絞らずに名前で見る。
  on('tool.call', async ($, e, next) => {
    const ran = await next(e)
    try {
      const input = e as unknown as Record<string, unknown>
      const answer = ran as { isError?: boolean }
      if (answer.isError === true) return ran
      if (['Write', 'Edit', 'MultiEdit', 'NotebookEdit'].includes(e.tool) && typeof input.file_path === 'string') {
        await noteWrite($, input.file_path)
      } else if (e.tool === 'Bash' && typeof input.command === 'string') {
        const command = input.command
        if (/\bgit\s+(checkout|switch|pull|merge|rebase|reset|stash|restore|clone)\b|(^|[;&|]\s*)(rm|mv|cp)\s/.test(command)) {
          rescanSoon($)
        }
        // Storybook を起動したら、少し待ってから確かめる。
        if (/storybook/.test(command)) {
          void Promise.resolve($.clock.after(8000, () => void refreshServer($).catch(() => undefined))).catch(
            () => undefined,
          )
        }
      }
    } catch {
      // 読み直せなくても、道具の結果はそのまま返す。
    }

    return ran
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text, Button, Input, Link, Code, Markdown } = $.ui.resolve(e)

    // 描く途中で何が投げても、ペインを空にしない。理由と、初めの画面に戻すボタンを出す。
    const failed = (what: string, error: unknown) => (
      <Box flexDirection="column">
        <Text color="error">{what}</Text>
        <Text dimColor wrap="wrap">
          {errorText(error)}
        </Text>
        <Button key="reset" plain onPress={() => reset($)}>
          初めの画面に戻す
        </Button>
      </Box>
    )

    const draw = async (): Promise<JSX.Element> => {
      const now = await read($, catalog)
      const live = await read($, server)
      const current = await read($, view)
      const marks = await read($, touched)
      const override = await read($, urlOverride)
      const base = live.kind === 'up' ? live.url : urlOf(now, override)
      const columns = Math.max(24, Math.min(e.props.bodyColumns ?? 40, 160))
      const root = now.kind === 'ok' ? now.root : cwd
      const short = (path: string) => relative(path, root)

      const divider = (label: string) => (
        <Box marginTop={1}>
          <Text dimColor>── {label} ──</Text>
        </Box>
      )

      // 上: どの Storybook か、起動しているか。
      const header = () => {
        const project = now.kind === 'ok' ? now.projects[0] : undefined
        const about = [
          project?.version ? `Storybook ${project.version}` : 'Storybook',
          project?.framework ? project.framework.replace(/^@storybook\//, '') : '',
        ].filter(part => part !== '')
        return (
          <Box flexDirection="column">
            <Box flexDirection="row" gap={1} flexWrap="wrap">
              <Text bold>{about.join(' · ')}</Text>
              {live.kind === 'up' && <Text color="success">● 起動中</Text>}
              {live.kind === 'down' && <Text dimColor>○ 止まっています</Text>}
              {live.kind === 'unknown' && <Text dimColor>… 確かめています</Text>}
              <Link href={base} label={base.replace(/^https?:\/\//, '')} />
            </Box>
            {live.kind === 'down' && project?.command && (
              <Text dimColor wrap="wrap">
                {project.command} で起動すると、ここから story を開けます
              </Text>
            )}
            {now.kind === 'ok' && now.projects.length > 1 && (
              <Text dimColor wrap="wrap">
                .storybook が {now.projects.length} 個: {now.projects.map(one => short(one.root)).join('・')}
              </Text>
            )}
          </Box>
        )
      }

      // ここまでが、どの画面にも出すもの。ここから、一覧・ファイル・story の 3 つ。
      const list = async () => {
        if (now.kind === 'idle' || now.kind === 'scanning') return <Text dimColor>story を探しています…</Text>
        if (now.kind === 'error') {
          return (
            <Text color="error" wrap="wrap">
              story を探せませんでした: {now.message}
            </Text>
          )
        }
        const text = (await read($, query)).trim().toLowerCase()
        const isOnlyTouched = await read($, onlyTouched)
        const flips = await read($, toggled)
        const files = isOnlyTouched ? now.files.filter(file => isTouched(file, marks)) : now.files
        const storyCount = now.files.reduce((sum, file) => sum + file.stories.length, 0)
        const docsCount = new Set(
          now.files.filter(file => file.kind === 'mdx' || file.tags.includes('autodocs')).map(file => file.title),
        ).size
        const touchedCount = new Set(now.files.filter(file => isTouched(file, marks)).map(file => file.title)).size
        const components = new Set(now.files.filter(file => file.kind === 'csf').map(file => file.title)).size

        if (now.files.length === 0) {
          return (
            <Box flexDirection="column" marginTop={1}>
              <Text wrap="wrap">story が見つかりません。</Text>
              <Text dimColor wrap="wrap">
                {short(root)} の下で *.stories.* と、Storybook の MDX と、.storybook を探しました（node_modules などは見ません）。
              </Text>
            </Box>
          )
        }

        const filters = (
          <Box flexDirection="row" gap={2}>
            <Button key="only-all" plain dimColor={isOnlyTouched} onPress={() => update($, onlyTouched, () => false)}>
              {isOnlyTouched ? 'すべて' : '[すべて]'}
            </Button>
            <Button key="only-touched" plain dimColor={!isOnlyTouched} onPress={() => update($, onlyTouched, () => true)}>
              {isOnlyTouched ? `[★ 触った ${touchedCount}]` : `★ 触った ${touchedCount}`}
            </Button>
          </Box>
        )

        const isFlipped = (key: string) => flips.includes(key)
        const flip = (key: string) =>
          update($, toggled, keys => (keys.includes(key) ? keys.filter(one => one !== key) : [...keys, key]))
        const openAll = now.files.length <= OPEN_ALL_UNDER || isOnlyTouched

        const storyRow = (file: StoryFile, story: StoryFile['stories'][number], indent: number) => {
          const isMissing = live.kind === 'up' && !live.ids.includes(story.id)
          return (
            <Box flexDirection="row" gap={1} paddingLeft={indent}>
              <Button
                key={`story-${file.path}-${story.exportName}`}
                plain
                onPress={() => show($, { kind: 'story', path: file.path, exportName: story.exportName })}
              >
                {story.name}
              </Button>
              {story.hasPlay && <Text color="suggestion">▶ play</Text>}
              {isMissing && <Text color="warning">Storybook に無い</Text>}
            </Box>
          )
        }

        const leafRow = (leaf: Leaf, indent: number) => {
          const file = mainFile(leaf)
          const key = `c:${leaf.title}`
          const isExpanded = isFlipped(key)
          const stories = leaf.files.flatMap(one => one.stories.map(story => ({ file: one, story })))
          const hasDocs = leaf.files.some(one => one.kind === 'mdx' || one.tags.includes('autodocs'))
          const error = leaf.files.find(one => one.error !== '')?.error ?? ''
          return (
            <Box flexDirection="column">
              <Box flexDirection="row" gap={1} paddingLeft={indent}>
                <Button key={`leaf-${leaf.title}`} plain onPress={() => flip(key)}>
                  {stories.length > 0 ? (isExpanded ? '▾' : '▸') : ' '} {leaf.name}
                </Button>
                <Text dimColor>{stories.length > 0 ? `${stories.length}` : 'docs'}</Text>
                {hasDocs && stories.length > 0 && <Text dimColor>docs</Text>}
                {leaf.files.some(one => isTouched(one, marks)) && <Text color="warning">★</Text>}
                {error !== '' && <Text color="error">読めない</Text>}
                <Button key={`about-${leaf.title}`} plain dimColor onPress={() => (file ? show($, { kind: 'file', path: file.path }) : undefined)}>
                  概要
                </Button>
              </Box>
              {isExpanded && stories.map(one => storyRow(one.file, one.story, indent + 4))}
            </Box>
          )
        }

        const folderRows = (folder: Folder, depth: number): JSX.Element[] =>
          folder.folders.flatMap(one => {
            const key = `f:${one.prefix}`
            const isExpanded = openAll !== isFlipped(key)
            return [
              <Box flexDirection="row" gap={1} paddingLeft={depth * 2}>
                <Button key={`folder-${one.prefix}`} plain onPress={() => flip(key)}>
                  {isExpanded ? '▾' : '▸'} {one.name}
                </Button>
                <Text dimColor>{leafCount(one)}</Text>
              </Box>,
              ...(isExpanded ? [...folderRows(one, depth + 1), ...one.leaves.map(leaf => leafRow(leaf, depth * 2 + 2))] : []),
            ]
          })

        // 探しているときは、ツリーではなく、当たった component と story を並べる。
        const hits = () => {
          const rows: JSX.Element[] = []
          for (const file of files) {
            if (rows.length >= MAX_HITS) break
            const isTitleHit = file.title.toLowerCase().includes(text) || file.component.toLowerCase().includes(text)
            if (isTitleHit) {
              rows.push(
                <Box flexDirection="row" gap={1}>
                  <Button key={`hit-${file.path}`} plain onPress={() => show($, { kind: 'file', path: file.path })}>
                    {file.title}
                  </Button>
                  <Text dimColor>{file.kind === 'mdx' ? 'docs' : `${file.stories.length}`}</Text>
                  {isTouched(file, marks) && <Text color="warning">★</Text>}
                </Box>,
              )
            }
            for (const story of file.stories) {
              if (rows.length >= MAX_HITS) break
              if (!isTitleHit && !story.name.toLowerCase().includes(text) && !story.exportName.toLowerCase().includes(text)) continue
              rows.push(
                <Box flexDirection="row" gap={1} paddingLeft={isTitleHit ? 4 : 0}>
                  <Button
                    key={`hit-${file.path}-${story.exportName}`}
                    plain
                    onPress={() => show($, { kind: 'story', path: file.path, exportName: story.exportName })}
                  >
                    {isTitleHit ? story.name : `${file.title} › ${story.name}`}
                  </Button>
                  {story.hasPlay && <Text color="suggestion">▶ play</Text>}
                </Box>,
              )
            }
          }
          return rows.length === 0 ? [<Text dimColor>「{text}」に当たるものはありません。</Text>] : rows
        }

        const tree = treeOf(files)

        return (
          <Box flexDirection="column">
            <Box marginTop={1}>
              <Text>
                コンポーネント {components}・story {storyCount}・docs {docsCount}
                {live.kind === 'up' ? `（Storybook に ${live.count}）` : ''}
              </Text>
            </Box>
            <Box marginTop={1}>
              <Input
                key="query"
                placeholder="名前で探す（title・story）"
                value={await read($, query)}
                onInput={value => void update($, query, () => value)}
                onSubmit={value => void update($, query, () => value)}
              />
            </Box>
            {filters}
            <Box flexDirection="column" marginTop={1}>
              {files.length === 0 && (
                <Text dimColor wrap="wrap">
                  このセッションで書き換えた story・component はまだありません。
                </Text>
              )}
              {text !== '' ? hits() : [...folderRows(tree, 0), ...tree.leaves.map(leaf => leafRow(leaf, 0))]}
            </Box>
            {now.isTruncated && (
              <Text dimColor wrap="wrap">
                フォルダが多いので、途中までを探しました。
              </Text>
            )}
          </Box>
        )
      }

      // args の表。名前を揃えて、値を右に。継いだものは薄く。
      const argsTable = (rows: (ArgRow & { from?: string })[]) => {
        const width = Math.min(Math.max(...rows.map(row => row.name.length), 4) + 2, Math.floor(columns / 2))
        return rows.map(row => (
          <Box flexDirection="row">
            <Box width={width} flexShrink={0}>
              <Text color={row.from === 'meta' ? undefined : 'claude'} dimColor={row.from === 'meta'} wrap="truncate-end">
                {row.name}
              </Text>
            </Box>
            <Text dimColor={row.from === 'meta'} wrap="wrap">
              {row.value === '' ? '（省略形）' : row.value}
              {row.from === 'meta' ? '  ← meta' : ''}
            </Text>
          </Box>
        ))
      }

      const readParsed = async (path: string): Promise<{ src: string; parsed: ParsedCsf }> => {
        const src = await $.fs.read(path)
        const file = now.kind === 'ok' ? now.files.find(one => one.path === path) : undefined
        return { src, parsed: parseCsf(src, file?.title ?? '') }
      }

      const back = (
        <Button key="back" plain onPress={() => show($, { kind: 'list' })}>
          ← 一覧
        </Button>
      )

      const filePlace = (file: StoryFile, line?: number) => (
        <Text dimColor wrap="truncate-start">
          {short(file.path)}
          {line ? `:${line}` : ''}
        </Text>
      )

      // ファイル（component）1 つの概要。meta・argTypes・story の一覧・MDX の本文。
      const fileView = async (path: string) => {
        const file = now.kind === 'ok' ? now.files.find(one => one.path === path) : undefined
        if (!file) {
          return (
            <Box flexDirection="column" marginTop={1}>
              {back}
              <Text dimColor>このファイルは一覧にありません（消えたか、名前が変わった）。</Text>
            </Box>
          )
        }
        const siblings = now.kind === 'ok' ? now.files.filter(one => one.title === file.title && one.path !== file.path) : []
        const mdx = file.kind === 'mdx' ? file : siblings.find(one => one.kind === 'mdx')
        const csf = file.kind === 'csf' ? file : siblings.find(one => one.kind === 'csf')
        const hasDocs = mdx !== undefined || (csf?.tags.includes('autodocs') ?? false)
        const isMetaShown = await read($, showMeta)
        const parsed = csf ? (await readParsed(csf.path)).parsed : null
        const meta = parsed?.meta ?? null
        const docs = mdx ? parseMdx(await $.fs.read(mdx.path)) : null

        return (
          <Box flexDirection="column" marginTop={1}>
            {back}
            <Box flexDirection="row" gap={1} marginTop={1} flexWrap="wrap">
              <Text bold>{file.title}</Text>
              {isTouched(file, marks) && <Text color="warning">★ 触った</Text>}
              {file.tags.map(tag => (
                <Text dimColor>#{tag}</Text>
              ))}
            </Box>
            {filePlace(csf ?? file, meta?.line)}
            {meta?.component && (
              <Text dimColor wrap="truncate-start">
                component {meta.component}
                {csf?.componentPath ? `（${short(csf.componentPath)}）` : meta.componentImport ? `（${meta.componentImport}）` : ''}
              </Text>
            )}
            {hasDocs && (
              <Box marginTop={1}>
                <Link href={docsUrl(base, file.componentId)} label="Docs を Storybook で開く" />
              </Box>
            )}
            {meta?.description && (
              <Box marginTop={1}>
                <Markdown text={meta.description} />
              </Box>
            )}
            {parsed && parsed.stories.length > 0 && divider(`story ${parsed.stories.length}`)}
            {parsed?.stories.map(story => (
              <Box flexDirection="column">
                <Box flexDirection="row" gap={1}>
                  <Button
                    key={`file-story-${story.exportName}`}
                    plain
                    onPress={() => show($, { kind: 'story', path: csf?.path ?? file.path, exportName: story.exportName })}
                  >
                    {story.name}
                  </Button>
                  {story.hasPlay && <Text color="suggestion">▶ play</Text>}
                  {story.hasRender && <Text dimColor>render</Text>}
                </Box>
                {story.args.length > 0 && (
                  <Box paddingLeft={2}>
                    <Text dimColor wrap="truncate-end">
                      {brief(story.args.map(arg => `${arg.name}: ${arg.value}`).join(', '), columns - 4)}
                    </Text>
                  </Box>
                )}
              </Box>
            ))}
            {meta && meta.args.length > 0 && divider('meta の args（全 story に効く）')}
            {meta && meta.args.length > 0 && argsTable(meta.args)}
            {meta && meta.argTypes.length > 0 && divider('argTypes')}
            {meta && meta.argTypes.length > 0 && argsTable(meta.argTypes.map(row => ({ name: row.name, value: row.summary })))}
            {docs && divider(`MDX（${short(mdx?.path ?? '')}）`)}
            {docs && <Markdown text={docs.body === '' ? '（本文なし）' : docs.body} />}
            {meta && (
              <Box marginTop={1}>
                <Button key="toggle-meta" plain dimColor onPress={() => update($, showMeta, value => !value)}>
                  {isMetaShown ? 'meta のコードを隠す' : 'meta のコードを出す'}
                </Button>
              </Box>
            )}
            {meta && isMetaShown && csf && (
              <Code source={meta.source} language={languageOf(csf.path)} path={csf.path} startLine={meta.line} />
            )}
          </Box>
        )
      }

      // story 1 つ。args（meta から継いだものも）・argTypes・説明・コード・Storybook で開くリンク。
      const storyView = async (path: string, exportName: string) => {
        const file = now.kind === 'ok' ? now.files.find(one => one.path === path) : undefined
        const { parsed } = await readParsed(path)
        const index = parsed.stories.findIndex(one => one.exportName === exportName)
        const story: ParsedStory | undefined = parsed.stories[index]
        if (!file || !story) {
          return (
            <Box flexDirection="column" marginTop={1}>
              {back}
              <Text dimColor>この story は見つかりません（消えたか、名前が変わった）。</Text>
            </Box>
          )
        }
        const meta = parsed.meta
        const own = new Set(story.args.map(arg => arg.name))
        const args = [
          ...story.args.map(arg => ({ ...arg, from: 'story' })),
          ...(meta?.args ?? []).filter(arg => !own.has(arg.name)).map(arg => ({ ...arg, from: 'meta' })),
        ]
        const argTypes = [
          ...story.argTypes,
          ...(meta?.argTypes ?? []).filter(row => !story.argTypes.some(one => one.name === row.name)),
        ]
        const tags = [...new Set([...(meta?.tags ?? []), ...story.tags])]
        const isMissing = live.kind === 'up' && !live.ids.includes(story.id)
        const prev = parsed.stories[index - 1]
        const after = parsed.stories[index + 1]
        const isMetaShown = await read($, showMeta)

        return (
          <Box flexDirection="column" marginTop={1}>
            <Box flexDirection="row" gap={2}>
              {back}
              <Button
                key="to-file"
                plain
                dimColor
                onPress={() => show($, { kind: 'file', path })}
              >
                {file.title}
              </Button>
            </Box>
            <Box flexDirection="row" gap={1} marginTop={1} flexWrap="wrap">
              <Text bold>{story.name}</Text>
              {story.hasPlay && <Text color="suggestion">▶ play</Text>}
              {isTouched(file, marks) && <Text color="warning">★ 触った</Text>}
              {tags.map(tag => (
                <Text dimColor>#{tag}</Text>
              ))}
            </Box>
            <Text dimColor wrap="truncate-end">
              id {story.id}
            </Text>
            {filePlace(file, story.line)}
            <Box flexDirection="row" gap={2} marginTop={1} flexWrap="wrap">
              <Link href={storyUrl(base, story.id)} label="Storybook で開く" />
              {(tags.includes('autodocs') || (now.kind === 'ok' && now.files.some(one => one.kind === 'mdx' && one.title === file.title))) && (
                <Link href={docsUrl(base, file.componentId)} label="Docs" />
              )}
            </Box>
            {live.kind === 'down' && <Text dimColor>（Storybook が止まっているので、開いても出ません）</Text>}
            {isMissing && (
              <Text color="warning" wrap="wrap">
                起動している Storybook に、この id はありません。名前の付け方が違うか、まだ読み込まれていません。
              </Text>
            )}
            {story.description !== '' && (
              <Box marginTop={1}>
                <Markdown text={story.description} />
              </Box>
            )}
            {divider(`args ${args.length}`)}
            {args.length === 0 ? <Text dimColor>args はありません。</Text> : argsTable(args)}
            {argTypes.length > 0 && divider('argTypes')}
            {argTypes.length > 0 && argsTable(argTypes.map(row => ({ name: row.name, value: row.summary })))}
            {divider('コード')}
            <Code source={story.source} language={languageOf(path)} path={path} startLine={story.line} />
            {meta && (
              <Box>
                <Button key="toggle-meta" plain dimColor onPress={() => update($, showMeta, value => !value)}>
                  {isMetaShown ? 'meta のコードを隠す' : 'meta のコードも出す'}
                </Button>
              </Box>
            )}
            {meta && isMetaShown && (
              <Code source={meta.source} language={languageOf(path)} path={path} startLine={meta.line} />
            )}
            <Box flexDirection="row" gap={2} marginTop={1}>
              {prev && (
                <Button key="prev" plain onPress={() => show($, { kind: 'story', path, exportName: prev.exportName })}>
                  ‹ {prev.name}
                </Button>
              )}
              {after && (
                <Button key="next" plain onPress={() => show($, { kind: 'story', path, exportName: after.exportName })}>
                  {after.name} ›
                </Button>
              )}
            </Box>
          </Box>
        )
      }

      const body =
        current.kind === 'story'
          ? await storyView(current.path, current.exportName)
          : current.kind === 'file'
            ? await fileView(current.path)
            : await list()

      return (
        <Box flexDirection="column">
          {header()}
          {body}
          <Box flexDirection="row" gap={2} marginTop={1}>
            <Button key="refresh" plain onPress={() => rescan($)}>
              更新
            </Button>
            <Text dimColor>
              {now.kind === 'ok' ? `${clock(now.scannedAt)} ` : ''}v{VERSION}
            </Text>
          </Box>
        </Box>
      )
    }

    try {
      return await draw()
    } catch (error) {
      return failed('ペインを描けませんでした。', error)
    }
  })
}
