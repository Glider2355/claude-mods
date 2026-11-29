// 作業フォルダから story のファイルと .storybook を探し、一覧（Catalog）を作る。起動している Storybook も確かめる。
import type { EngineInterface as Engine } from 'claude-code'

import type { Catalog, Project, Server, StoryFile } from '../types'
import { autoTitle, MDX_FILE, parseCsf, parseMain, parseMdx, STORY_FILE, toId } from './csf'
import type { ParsedCsf, ParsedMdx, StoriesSpec } from './csf'

// 探すフォルダの上限と深さ。大きな repo でも、ここで止める。
const MAX_DIRS = 4000
const MAX_DEPTH = 12
const MAX_FILES = 1500
// 一度に並べて読むフォルダの数。
const BATCH = 24
const SKIP = new Set([
  'node_modules',
  'dist',
  'build',
  'out',
  'coverage',
  'storybook-static',
  'vendor',
  'target',
  'venv',
  '__pycache__',
  'tmp',
])

export const DEFAULT_URL = 'http://localhost:6006'

const slash = (path: string) => path.replace(/\\/g, '/')

export function dirname(path: string): string {
  const p = slash(path).replace(/\/+$/, '')
  const at = p.lastIndexOf('/')
  return at <= 0 ? (at === 0 ? '/' : '.') : p.slice(0, at)
}

export function join(...parts: string[]): string {
  return normalize(parts.filter(part => part !== '').join('/'))
}

export function normalize(path: string): string {
  const p = slash(path)
  const isAbsolute = p.startsWith('/')
  const drive = /^[A-Za-z]:/.exec(p)?.[0] ?? ''
  const out: string[] = []
  for (const part of p.slice(drive.length).split('/')) {
    if (part === '' || part === '.') continue
    if (part === '..') {
      if (out.length > 0 && out[out.length - 1] !== '..') out.pop()
      else if (!isAbsolute && drive === '') out.push('..')
      continue
    }
    out.push(part)
  }
  const body = out.join('/')
  return `${drive}${isAbsolute || drive !== '' ? '/' : ''}${body}` || '.'
}

// base の下なら、base からの道。下でなければ、そのまま。
export function relative(path: string, base: string): string {
  const p = normalize(path)
  const b = normalize(base).replace(/\/+$/, '')
  if (p === b) return '.'
  return p.startsWith(`${b}/`) ? p.slice(b.length + 1) : p
}

const isUnder = (path: string, dir: string) => normalize(path).startsWith(`${normalize(dir).replace(/\/+$/, '')}/`)

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error)).slice(0, 300)

type Found = { path: string; mtimeMs: number }

async function walk($: Engine, root: string): Promise<{ files: Found[]; configDirs: string[]; isTruncated: boolean }> {
  const files: Found[] = []
  const configDirs: string[] = []
  let queue: { dir: string; depth: number }[] = [{ dir: root, depth: 0 }]
  let seen = 0

  while (queue.length > 0 && seen < MAX_DIRS && files.length < MAX_FILES) {
    const batch = queue.slice(0, BATCH)
    queue = queue.slice(BATCH)
    seen += batch.length
    const listed = await Promise.all(
      batch.map(async one => ({ one, entries: await $.fs.list(one.dir).catch(() => []) })),
    )
    for (const { one, entries } of listed) {
      for (const item of entries) {
        const path = join(one.dir, item.name)
        if (item.kind === 'dir') {
          if (item.name === '.storybook') configDirs.push(path)
          else if (!SKIP.has(item.name) && !item.name.startsWith('.') && one.depth < MAX_DEPTH) {
            queue.push({ dir: path, depth: one.depth + 1 })
          }
        } else if (item.kind === 'file' && (STORY_FILE.test(item.name) || MDX_FILE.test(item.name))) {
          files.push({ path, mtimeMs: item.mtimeMs })
        }
      }
    }
  }
  return { files: files.slice(0, MAX_FILES), configDirs, isTruncated: queue.length > 0 || files.length >= MAX_FILES }
}

type Spec = StoriesSpec & { absolute: string }
type ProjectInfo = Project & { specs: Spec[] }

async function readJson($: Engine, path: string): Promise<Record<string, unknown> | null> {
  try {
    const value: unknown = JSON.parse(await $.fs.read(path))
    return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : null
  } catch {
    return null
  }
}

const record = (value: unknown): Record<string, string> =>
  typeof value === 'object' && value !== null ? (value as Record<string, string>) : {}

async function projectOf($: Engine, configDir: string): Promise<ProjectInfo> {
  const root = dirname(configDir)
  const entries = await $.fs.list(configDir).catch(() => [])
  const mainName = entries.find(item => /^main\.(ts|js|mjs|cjs|mts|cts)$/.test(item.name))?.name
  const main = mainName ? parseMain(await $.fs.read(join(configDir, mainName)).catch(() => '')) : { framework: '', specs: [] }

  const pkg = (await readJson($, join(root, 'package.json'))) ?? {}
  const deps = { ...record(pkg.dependencies), ...record(pkg.devDependencies) }
  const version = (deps.storybook ?? deps['@storybook/react'] ?? deps['@storybook/vue3'] ?? deps['@storybook/core'] ?? '')
    .replace(/^[\^~>=<\s]+/, '')
  const scripts = record(pkg.scripts)
  const scriptName = Object.keys(scripts).find(name => /storybook\s+dev|start-storybook/.test(scripts[name] ?? ''))
  const script = scriptName ? (scripts[scriptName] ?? '') : ''
  const port = /(?:-p|--port)[ =](\d+)/.exec(script)?.[1] ?? '6006'
  const names = new Set((await $.fs.list(root).catch(() => [])).map(item => item.name))
  const runner = names.has('pnpm-lock.yaml')
    ? 'pnpm'
    : names.has('yarn.lock')
      ? 'yarn'
      : names.has('bun.lockb') || names.has('bun.lock')
        ? 'bun run'
        : 'npm run'

  return {
    root,
    configDir,
    framework: main.framework,
    version,
    command: scriptName ? `${runner} ${scriptName}` : '',
    url: `http://localhost:${port}`,
    specs: main.specs.map(spec => ({ ...spec, absolute: join(configDir, spec.directory) })),
  }
}

const EXTENSIONS = ['', '.tsx', '.ts', '.jsx', '.js', '.mjs', '.vue', '.svelte', '/index.tsx', '/index.ts', '/index.jsx', '/index.js']

// './Button' のような import を、ファイルの絶対の道にする。見つからなければ ''。
export async function resolveImport($: Engine, from: string, spec: string): Promise<string> {
  if (!spec.startsWith('.')) return ''
  const base = join(dirname(from), spec)
  for (const ext of EXTENSIONS) {
    const path = `${base}${ext}`
    const isFile = await $.fs
      .stat(path)
      .then(stat => stat.kind === 'file')
      .catch(() => false)
    if (isFile) return path
  }
  return ''
}

function fallbackTitle(path: string, project: ProjectInfo | undefined, root: string): string {
  const spec = project?.specs.find(one => isUnder(path, one.absolute))
  if (spec) return autoTitle(relative(path, spec.absolute), spec.titlePrefix)
  return autoTitle(relative(path, project?.root ?? root))
}

function projectFor(path: string, projects: ProjectInfo[]): ProjectInfo | undefined {
  // いちばん深い（近い）もの。
  return projects
    .filter(project => isUnder(path, project.root))
    .sort((a, b) => b.root.length - a.root.length)[0]
}

export function csfFile(path: string, mtimeMs: number, parsed: ParsedCsf, title: string, project: string): StoryFile {
  const meta = parsed.meta
  return {
    path,
    kind: 'csf',
    title,
    componentId: toId(meta?.id || title),
    component: meta?.component ?? '',
    componentPath: '',
    stories: parsed.stories.map(story => ({
      exportName: story.exportName,
      name: story.name,
      id: story.id,
      tags: story.tags,
      hasPlay: story.hasPlay,
    })),
    tags: meta?.tags ?? [],
    of: '',
    error: meta === null && parsed.stories.length === 0 ? 'export default（meta）が見つかりません' : '',
    project,
    mtimeMs,
  }
}

function mdxFile(path: string, mtimeMs: number, parsed: ParsedMdx, title: string, project: string): StoryFile {
  return {
    path,
    kind: 'mdx',
    title,
    componentId: toId(title),
    component: '',
    componentPath: '',
    stories: [],
    tags: [],
    of: '',
    error: '',
    project,
    mtimeMs,
  }
}

type Context = { projects: ProjectInfo[]; root: string }

// 1 つのファイルを読む。MDX が story のものでなければ（<Meta も @storybook も無い）null。
async function readOne($: Engine, found: Found, context: Context): Promise<{ file: StoryFile; ofSpec: string } | null> {
  const project = projectFor(found.path, context.projects)
  const projectRoot = project?.root ?? ''
  const fallback = fallbackTitle(found.path, project, context.root)
  let src: string
  try {
    src = await $.fs.read(found.path)
  } catch (error) {
    const file = csfFile(found.path, found.mtimeMs, { meta: null, stories: [] }, fallback, projectRoot)
    return { file: { ...file, kind: MDX_FILE.test(found.path) ? 'mdx' : 'csf', error: errorText(error) }, ofSpec: '' }
  }

  if (MDX_FILE.test(found.path)) {
    if (!/<Meta\b|@storybook\//.test(src)) return null
    const parsed = parseMdx(src)
    return { file: mdxFile(found.path, found.mtimeMs, parsed, parsed.title || fallback, projectRoot), ofSpec: parsed.of }
  }

  try {
    const parsed = parseCsf(src, fallback)
    const file = csfFile(found.path, found.mtimeMs, parsed, parsed.meta?.title || fallback, projectRoot)
    const componentPath = parsed.meta?.componentImport
      ? await resolveImport($, found.path, parsed.meta.componentImport)
      : ''
    return { file: { ...file, componentPath }, ofSpec: '' }
  } catch (error) {
    const file = csfFile(found.path, found.mtimeMs, { meta: null, stories: [] }, fallback, projectRoot)
    return { file: { ...file, error: errorText(error) }, ofSpec: '' }
  }
}

// <Meta of={...} /> の MDX に、付いている story のファイルの title と id を写す。
async function attach($: Engine, read: { file: StoryFile; ofSpec: string }[]): Promise<StoryFile[]> {
  const files = read.map(one => one.file)
  for (const one of read) {
    if (one.ofSpec === '') continue
    const target = await resolveImport($, one.file.path, one.ofSpec)
    const csf = files.find(file => file.path === target)
    if (csf) Object.assign(one.file, { of: csf.path, title: csf.title, componentId: csf.componentId })
  }
  return files.sort((a, b) => a.title.localeCompare(b.title) || a.kind.localeCompare(b.kind))
}

export async function scan($: Engine, root: string, at: number): Promise<Catalog> {
  try {
    const found = await walk($, root)
    const projects = await Promise.all(found.configDirs.map(dir => projectOf($, dir)))
    const context = { projects, root }
    const read: { file: StoryFile; ofSpec: string }[] = []
    for (let i = 0; i < found.files.length; i += BATCH) {
      const batch = await Promise.all(found.files.slice(i, i + BATCH).map(one => readOne($, one, context)))
      for (const one of batch) if (one) read.push(one)
    }
    return {
      kind: 'ok',
      files: await attach($, read),
      projects: projects.map(({ specs: _specs, ...project }) => project),
      root,
      scannedAt: at,
      isTruncated: found.isTruncated,
    }
  } catch (error) {
    return { kind: 'error', message: errorText(error), scannedAt: at }
  }
}

// 書き換えられた 1 つのファイルだけを、読み直す。消えていれば一覧から外す。
export async function rescanFile($: Engine, catalog: Catalog, path: string): Promise<Catalog> {
  if (catalog.kind !== 'ok') return catalog
  const target = normalize(path)
  const rest = catalog.files.filter(file => file.path !== target)
  const stat = await $.fs.stat(target).catch(() => undefined)
  if (!stat || stat.kind !== 'file') return { ...catalog, files: rest }
  // projects の specs は一覧に持っていないので、.storybook/main を読み直す。
  const projects = await Promise.all(catalog.projects.map(project => projectOf($, project.configDir)))
  const one = await readOne($, { path: target, mtimeMs: stat.mtimeMs }, { projects, root: catalog.root })
  if (!one) return { ...catalog, files: rest }
  const read = [...rest.map(file => ({ file, ofSpec: '' })), one]
  return { ...catalog, files: await attach($, read) }
}

// 起動している Storybook の index.json を読む。3 秒で答えなければ、止まっているとみなす。
export async function checkServer($: Engine, url: string, at: number): Promise<Server> {
  const base = url.replace(/\/+$/, '')
  try {
    const answer = await Promise.race([
      $.http.fetch(`${base}/index.json`),
      $.clock.sleep(3000).then(() => {
        throw new Error('3 秒で答えがありません')
      }),
    ])
    if (!answer.ok) return { kind: 'down', url: base, checkedAt: at, message: `HTTP ${answer.status}` }
    const body: unknown = JSON.parse(answer.text)
    const index = typeof body === 'object' && body !== null ? (body as Record<string, unknown>) : {}
    const entries = (index.entries ?? index.stories ?? {}) as Record<string, unknown>
    const ids = Object.keys(entries)
    return {
      kind: 'up',
      url: base,
      count: ids.length,
      ids: ids.slice(0, 5000),
      version: typeof index.v === 'number' ? `index v${index.v}` : '',
      checkedAt: at,
    }
  } catch (error) {
    return { kind: 'down', url: base, checkedAt: at, message: errorText(error) }
  }
}
