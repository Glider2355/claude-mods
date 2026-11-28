import type { Entry, EntryKind, Filter, Sort, Span } from '../types'

// 覚えておく数の上限。超えたら、いちばん前に読んだものから捨てる。
export const MAX_ENTRIES = 400

// トークンの概算。エンジンは道具の結果のトークンを数えて渡さないので、文字から見積もる。
// 英数字と記号は 4 文字で 1、アクセント付きの文字などは 2 文字で 1、かな・漢字は 1 文字で 1。
export function estimateTokens(text: string): number {
  let ascii = 0
  let mid = 0
  let wide = 0
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i)
    if (code < 0x80) ascii++
    else if (code < 0x2e80) mid++
    else wide++
  }
  return Math.ceil(ascii / 4 + mid / 2 + wide)
}

// Read の結果のトークン。画像は文が無いので、出した大きさ（幅 × 高さ ÷ 750）から見積もる。
export function readTokens(text: string | undefined, result: unknown): number {
  const fromText = estimateTokens(text ?? '')
  if (typeof result !== 'object' || result === null) return fromText
  const record = result as { type?: unknown; file?: { dimensions?: Record<string, unknown> } }
  if (record.type !== 'image') return fromText
  const size = record.file?.dimensions ?? {}
  const width = Number(size.displayWidth ?? size.originalWidth)
  const height = Number(size.displayHeight ?? size.originalHeight)
  if (!(width > 0) || !(height > 0)) return fromText
  return Math.max(fromText, Math.ceil((width * height) / 750))
}

export const baseName = (path: string) => path.slice(path.lastIndexOf('/') + 1)

export const dirName = (path: string) => {
  const at = path.lastIndexOf('/')
  return at <= 0 ? '' : path.slice(0, at)
}

export const kindOfPath = (path: string): EntryKind => (/\.(md|mdx|markdown)$/i.test(path) ? 'md' : 'file')

// 読んだ 1 回。
export type Hit = {
  id: string
  kind: EntryKind
  name: string
  path: string
  tokens: number
  isSub: boolean
  at: number
}

export const fileHit = (path: string, tokens: number, isSub: boolean, at: number): Hit => ({
  id: `file:${path}`,
  kind: kindOfPath(path),
  name: baseName(path),
  path,
  tokens,
  isSub,
  at,
})

// CLAUDE.md・rules などの読み込み。同じファイルを Read で読んだぶんとは分けて数える。
export const memoryHit = (path: string, tokens: number, isSub: boolean, at: number): Hit => ({
  id: `memory:${path}`,
  kind: 'memory',
  name: baseName(path),
  path,
  tokens,
  isSub,
  at,
})

export const skillName = (name: string) => name.trim().replace(/^\//, '')

export const skillHit = (name: string, dir: string, tokens: number, isSub: boolean, at: number): Hit => ({
  id: `skill:${skillName(name)}`,
  kind: 'skill',
  name: skillName(name),
  path: dir,
  tokens,
  isSub,
  at,
})

// スキルの本文のあるフォルダ。本文の頭の「Base directory for this skill:」か、SKILL.md の道から取る。
export function skillDir(path: string | undefined, text: string): string {
  const found = /^Base directory for this skill: (.+)$/m.exec(text.slice(0, 2000))
  if (found?.[1]) return found[1].trim()
  return path ? dirName(path) : ''
}

const blank = (hit: Hit): Entry => ({
  id: hit.id,
  kind: hit.kind,
  name: hit.name,
  path: hit.path,
  count: 0,
  tokens: 0,
  liveCount: 0,
  liveTokens: 0,
  subCount: 0,
  subTokens: 0,
  lastAt: hit.at,
})

function put(list: readonly Entry[], hit: Hit, change: (entry: Entry) => Entry): Entry[] {
  const at = list.findIndex(entry => entry.id === hit.id)
  const before = at < 0 ? blank(hit) : list[at]!
  // スキルのフォルダは、あとから分かることがある。
  const after = { ...change(before), path: hit.path || before.path, lastAt: Math.max(before.lastAt, hit.at) }
  const next = at < 0 ? [...list, after] : list.map((entry, i) => (i === at ? after : entry))
  if (next.length <= MAX_ENTRIES) return next
  const oldest = next.reduce((min, entry) => (entry.lastAt < min.lastAt ? entry : min))
  return next.filter(entry => entry !== oldest)
}

export function addHit(list: readonly Entry[], hit: Hit): Entry[] {
  const tokens = Math.max(0, Math.round(hit.tokens))
  return put(list, hit, entry =>
    hit.isSub
      ? { ...entry, subCount: entry.subCount + 1, subTokens: entry.subTokens + tokens }
      : {
          ...entry,
          count: entry.count + 1,
          tokens: entry.tokens + tokens,
          liveCount: entry.liveCount + 1,
          liveTokens: entry.liveTokens + tokens,
        },
  )
}

// 圧縮のあとの読み直し。回数は 1 つ増えるが、今のウィンドウに載っているのは、この 1 回ぶんだけ。
export function reloadHit(list: readonly Entry[], hit: Hit): Entry[] {
  if (hit.isSub) return addHit(list, hit)
  const tokens = Math.max(0, Math.round(hit.tokens))
  return put(list, hit, entry => ({
    ...entry,
    count: entry.count + 1,
    tokens: entry.tokens + tokens,
    liveCount: 1,
    liveTokens: tokens,
  }))
}

// 圧縮のあと。道具で読んだものとスキルの本文は、要約に置き換わってウィンドウから消える。
// CLAUDE.md などは圧縮のあとも載り続けるので、1 回ぶんを残す。
export function afterCompact(list: readonly Entry[]): Entry[] {
  return list.map(entry => {
    if (entry.kind !== 'memory' || entry.liveCount === 0) return { ...entry, liveCount: 0, liveTokens: 0 }
    return { ...entry, liveCount: 1, liveTokens: Math.round(entry.liveTokens / entry.liveCount) }
  })
}

export const countOf = (entry: Entry, span: Span) => (span === 'live' ? entry.liveCount : entry.count)

export const tokensOf = (entry: Entry, span: Span) => (span === 'live' ? entry.liveTokens : entry.tokens)

// 出す行。今のウィンドウでは、圧縮で消えたもの（メインもサブも 0）は出さない。
export function shown(list: readonly Entry[], filter: Filter, span: Span, sort: Sort): Entry[] {
  const rows = list.filter(
    entry => (filter === 'all' || entry.kind === filter) && (countOf(entry, span) > 0 || entry.subCount > 0),
  )
  const byTokens = (a: Entry, b: Entry) => tokensOf(b, span) - tokensOf(a, span) || b.subTokens - a.subTokens
  const byCount = (a: Entry, b: Entry) => countOf(b, span) - countOf(a, span) || b.subCount - a.subCount
  const [first, second] = sort === 'tokens' ? [byTokens, byCount] : [byCount, byTokens]
  return [...rows].sort((a, b) => first(a, b) || second(a, b) || a.name.localeCompare(b.name))
}

export type Totals = { items: number; count: number; tokens: number; subCount: number; subTokens: number }

export function totals(rows: readonly Entry[], span: Span): Totals {
  return rows.reduce(
    (sum, entry) => ({
      items: sum.items + (countOf(entry, span) > 0 ? 1 : 0),
      count: sum.count + countOf(entry, span),
      tokens: sum.tokens + tokensOf(entry, span),
      subCount: sum.subCount + entry.subCount,
      subTokens: sum.subTokens + entry.subTokens,
    }),
    { items: 0, count: 0, tokens: 0, subCount: 0, subTokens: 0 },
  )
}

// そのファイルが、どのスキルのものか。呼んだスキルのフォルダの中か、道の skills/名前/ から決める。
export function skillOf(entry: Entry, list: readonly Entry[]): string {
  if (entry.kind === 'skill') return ''
  const owner = list.find(one => one.kind === 'skill' && one.path !== '' && entry.path.startsWith(`${one.path}/`))
  if (owner) return owner.name
  return /\/skills\/([^/]+)\/[^/]/.exec(entry.path)?.[1] ?? ''
}

// 1234 → "1.2k"、123456 → "123k"、1234567 → "1.2M"。
export function formatTokens(tokens: number): string {
  const n = Math.max(0, Math.round(tokens))
  if (n < 1000) return String(n)
  if (n < 9950) return `${(n / 1000).toFixed(1)}k`
  if (n < 999_500) return `${Math.round(n / 1000)}k`
  return `${(n / 1_000_000).toFixed(1)}M`
}

// ウィンドウに占める割合。ウィンドウの大きさが分からなければ ''。
export function percentText(tokens: number, window: number): string {
  if (!(window > 0)) return ''
  const percent = (tokens / window) * 100
  if (tokens > 0 && percent < 0.1) return '<0.1%'
  return percent < 10 ? `${percent.toFixed(1)}%` : `${Math.round(percent)}%`
}

// 棒。[塗ったぶん, 残り] を返す。0 でなければ、1 升は塗る。
export function bar(value: number, max: number, width: number): [string, string] {
  const filled = value > 0 && max > 0 ? Math.min(width, Math.max(1, Math.round((value / max) * width))) : 0
  return ['█'.repeat(filled), '░'.repeat(width - filled)]
}

// 作業フォルダの中は、そこからの道。外は、終わりの 3 つ。
export function shortPath(path: string, cwd: string): string {
  if (cwd !== '' && cwd !== '/' && path.startsWith(`${cwd}/`)) return path.slice(cwd.length + 1)
  const parts = path.split('/').filter(part => part !== '')
  return parts.length <= 3 ? path : `…/${parts.slice(-3).join('/')}`
}

// $.session.messages() の行のうち、ここで読むところ。
export type SeedUse = {
  tool_use_id: string
  tool: string
  input: Record<string, unknown>
  result?: unknown
  text?: string
  isError?: true
}

export type SeedRow = { role: 'user' | 'assistant'; text: string; toolUses: readonly SeedUse[] }

const BODY_MARK = 'Base directory for this skill:'
// スキルの本文は、呼び出しのすぐあとの行に入る。その先の何行までを探すか。
const BODY_REACH = 4

// mod が載る前の会話から、Read とスキルの呼び出しを拾う。seen は、もうフックで数えた呼び出し。
export function seedHits(rows: readonly SeedRow[], seen: ReadonlySet<string>, at: number): Hit[] {
  const hits: Hit[] = []
  const usedBodies = new Set<number>()

  rows.forEach((row, index) => {
    if (row.role !== 'assistant') return
    for (const use of row.toolUses) {
      // 結果がまだ無い呼び出しは、フックが数える。
      if (seen.has(use.tool_use_id) || use.isError === true || use.text === undefined) continue

      if (use.tool === 'Read' && typeof use.input.file_path === 'string') {
        hits.push(fileHit(use.input.file_path, readTokens(use.text, use.result), false, at))
        continue
      }
      if (use.tool !== 'Skill') continue

      const record = (typeof use.result === 'object' && use.result !== null ? use.result : {}) as Record<string, unknown>
      const name = typeof record.commandName === 'string' ? record.commandName : use.input.skill
      if (typeof name !== 'string' || name === '') continue
      // 別のエージェントで走ったスキルの本文は、メインのウィンドウに入らない。
      const isForked = record.status === 'forked'
      let body = -1
      for (let i = index + 1; i <= index + BODY_REACH && i < rows.length; i++) {
        if (rows[i]!.role === 'user' && !usedBodies.has(i) && rows[i]!.text.includes(BODY_MARK)) {
          body = i
          break
        }
      }
      if (body >= 0) usedBodies.add(body)
      const text = body >= 0 ? rows[body]!.text : use.text
      hits.push(skillHit(name, skillDir(undefined, text), estimateTokens(text), isForked, at))
    }
  })

  return hits
}
