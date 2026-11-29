import { atom, read, update } from 'claude-code'
import type { EngineInterface as Engine, Register, SessionUsage } from 'claude-code'

import type { Entry, EntryKind, Filter, Sort, Span, Tab, Usage } from '../types'
import {
  addHit,
  afterCompact,
  bar,
  countOf,
  estimateTokens,
  fileHit,
  formatTokens,
  memoryHit,
  percentText,
  readTokens,
  reloadHit,
  seedHits,
  shortPath,
  shown,
  skillDir,
  skillHit,
  skillName,
  skillOf,
  tokensOf,
  totals,
} from './count'
import { LAUNCHER, launcherRow } from './launcher'
import type { Hit } from './count'

const PANE = 'context-pane'
// ペインの下に出す。スクショで、どの版が動いているかが分かる。plugin.json の version と揃える。
const VERSION = '0.4.0'
const TITLE = 'コンテキスト'

// ペインが開いているか。閉じているあいだだけ、デスクトップアプリのプロンプトの上に「開く」ボタンを出す。
const isOpen = atom({ plugin: 'context-pane', key: 'isOpen' } as const, true as boolean, { shape: 'open-1' })

// ペインを開き、開いているかをエンジンの記録から読み直す。
async function openPane($: Engine, focus = false) {
  try {
    await $.ui.open(focus ? { id: PANE, title: TITLE, focus } : { id: PANE, title: TITLE })
  } finally {
    const isUp = (await $.ui.panes()).some(pane => pane.id === PANE)
    await update($, isOpen, () => isUp)
  }
}
// 「読んだもの」で一度に出す行。
const PAGE = 30
// 道具の呼び出しのあとに内訳を取り直すときの、あいだの長さ。
const USAGE_GAP_MS = 10_000
// 「常駐」「内訳」で出す行の上限。
const TOP = 12

// 形を変えたらタグを上げる。前の版が残した値を読まずに捨てる。
const entries = atom({ plugin: 'context-pane', key: 'entries' } as const, [] as Entry[], {
  shape: 'entries-1',
})
const usage = atom({ plugin: 'context-pane', key: 'usage' } as const, { kind: 'idle' } as Usage, {
  shape: 'usage-1',
})
const tab = atom({ plugin: 'context-pane', key: 'tab' } as const, 'reads' as Tab, { shape: 'tab-1' })
const filter = atom({ plugin: 'context-pane', key: 'filter' } as const, 'all' as Filter, {
  shape: 'filter-1',
})
const span = atom({ plugin: 'context-pane', key: 'span' } as const, 'live' as Span, { shape: 'span-1' })
const sort = atom({ plugin: 'context-pane', key: 'sort' } as const, 'tokens' as Sort, { shape: 'sort-1' })
const limit = atom({ plugin: 'context-pane', key: 'limit' } as const, PAGE, { shape: 'limit-1' })
const compactions = atom({ plugin: 'context-pane', key: 'compactions' } as const, 0, {
  shape: 'compactions-1',
})
const isSeeded = atom({ plugin: 'context-pane', key: 'isSeeded' } as const, false, { shape: 'seeded-1' })
const isMemorySeeded = atom({ plugin: 'context-pane', key: 'isMemorySeeded' } as const, false, {
  shape: 'memory-seeded-1',
})
const cwd = atom({ plugin: 'context-pane', key: 'cwd' } as const, '', { shape: 'cwd-1' })

const KIND: Record<EntryKind, { label: string; color: string }> = {
  skill: { label: 'Skill', color: 'claude' },
  memory: { label: 'メモリ', color: 'warning' },
  md: { label: 'md', color: 'suggestion' },
  file: { label: 'ほか', color: 'subtle' },
}
const TAB_LABEL: Record<Tab, string> = { reads: '読んだもの', always: '常駐', breakdown: '内訳' }
const FILTERS: Filter[] = ['all', 'skill', 'memory', 'md', 'file']
const SPAN_LABEL: Record<Span, string> = { live: '今のウィンドウ', total: '累計' }
const SORT_LABEL: Record<Sort, string> = { tokens: 'トークン順', count: '回数順' }

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error)).slice(0, 300)

// 走っている Skill の呼び出し。本文（skill.prompt）は呼び出しの途中で来るので、ここに預かり、
// 呼び出しが終わってから、メインのぶんかサブエージェントのぶんかを決めて数える。
type Flight = { skill: string; hits: { name: string; dir: string; tokens: number }[] }
const flights: Flight[] = []
// フックで数えた道具の呼び出し。会話を読み返して数えるときに、二重に数えない。
const seenIds = new Set<string>()
let isRefreshing = false
let lastUsageAt = 0

const sameSkill = (a: string, b: string) => {
  const [x, y] = [skillName(a), skillName(b)]
  return x === y || x.split(':').pop() === y.split(':').pop()
}

function flightFor(skill: string): Flight | undefined {
  return flights.find(flight => sameSkill(flight.skill, skill)) ?? (flights.length === 1 ? flights[0] : undefined)
}

function usageOf(answer: SessionUsage, fetchedAt: number): Usage {
  const context = answer.context
  const breakdown = context.breakdown
  const window = context.window > 0 ? context.window : (breakdown?.rawMaxTokens ?? 0)
  const tokens = context.tokens ?? breakdown?.totalTokens ?? 0
  const skills = breakdown?.skills
  const byTokens = (a: { tokens: number }, b: { tokens: number }) => b.tokens - a.tokens

  return {
    kind: 'ok',
    tokens,
    window,
    percent: context.percent ?? (window > 0 ? Math.round((tokens / window) * 100) : 0),
    model: breakdown?.modelLabel ?? breakdown?.model ?? '',
    categories: (breakdown?.categories ?? []).map(row => ({ name: row.name, tokens: row.tokens, kind: row.kind })),
    memoryFiles: (breakdown?.memoryFiles ?? [])
      .map(file => ({ path: file.path, type: file.type, tokens: file.tokens }))
      .sort(byTokens),
    skillListing: skills
      ? {
          total: skills.totalSkills,
          included: skills.includedSkills,
          tokens: skills.tokens,
          skills: skills.skillFrontmatter
            .map(skill => ({ name: skill.name, tokens: skill.tokens }))
            .sort(byTokens)
            .slice(0, 60),
        }
      : null,
    tools: (breakdown?.messageBreakdown?.toolCallsByType ?? [])
      .map(tool => ({ name: tool.name, callTokens: tool.callTokens, resultTokens: tool.resultTokens }))
      .sort((a, b) => b.callTokens + b.resultTokens - (a.callTokens + a.resultTokens))
      .slice(0, 30),
    attachments: (breakdown?.messageBreakdown?.attachmentsByType ?? [])
      .map(one => ({ name: one.name, tokens: one.tokens }))
      .sort(byTokens)
      .slice(0, 20),
    fetchedAt,
  }
}

// 取った時刻のほかが同じなら、描き直さない。
const sameUsage = (a: Usage, b: Usage) =>
  JSON.stringify({ ...a, fetchedAt: 0 }) === JSON.stringify({ ...b, fetchedAt: 0 })

// 常駐するファイル（CLAUDE.md など）で、読み込みを見ていないもの（mod が載る前に読み込まれた）を、
// 1 回として数える。トークンは、エンジンの見積もり。
async function seedMemory($: Engine, now: Usage): Promise<void> {
  if (now.kind !== 'ok' || now.memoryFiles.length === 0 || (await read($, isMemorySeeded))) return
  const at = await $.clock.now()
  await update($, entries, list =>
    now.memoryFiles
      .map(file => memoryHit(file.path, file.tokens, false, at))
      .filter(hit => !list.some(entry => entry.id === hit.id))
      .reduce<Entry[]>(addHit, list),
  )
  await update($, isMemorySeeded, () => true)
}

// ウィンドウの内訳を取り直す。数えるのはエンジンの中で、モデルへの問い合わせは無い（summary）。
async function refreshUsage($: Engine): Promise<void> {
  if (isRefreshing) return
  isRefreshing = true
  try {
    const at = await $.clock.now()
    lastUsageAt = at
    const next = usageOf(await $.session.usage({ breakdown: 'summary' }), at)
    if (!sameUsage(await read($, usage), next)) await update($, usage, () => next)
    await seedMemory($, next)
  } catch (error) {
    // 前に取れた内訳があれば、それを出したままにする。
    const message = errorText(error)
    const at = await $.clock.now().catch(() => 0)
    const failed: Usage = { kind: 'error', message, fetchedAt: at }
    await update($, usage, now => (now.kind === 'ok' ? now : failed)).catch(() => undefined)
  } finally {
    isRefreshing = false
  }
}

// mod が載る前の会話（途中から入れた・再開した）を読み返して、Read とスキルの呼び出しを数える。1 回だけ。
async function seed($: Engine): Promise<void> {
  if (await read($, isSeeded)) return
  const rows = await $.session.messages()
  const hits = seedHits(rows, seenIds, await $.clock.now())
  if (await read($, isSeeded)) return
  await update($, isSeeded, () => true)
  if (hits.length > 0) await update($, entries, list => hits.reduce<Entry[]>(addHit, list))
}

const catchUp = ($: Engine) =>
  seed($)
    .catch(() => undefined)
    .then(() => refreshUsage($))

async function note($: Engine, hits: Hit[]): Promise<void> {
  if (hits.length === 0) return
  await update($, entries, list => hits.reduce<Entry[]>(addHit, list))
  if ((await $.clock.now()) - lastUsageAt > USAGE_GAP_MS) void refreshUsage($)
}

// 読み込まれたファイルのトークン。エンジンの見積もりがあればそれ、無ければ中身から見積もる。
async function memoryTokens($: Engine, path: string): Promise<number> {
  const now = await read($, usage)
  const known = now.kind === 'ok' ? now.memoryFiles.find(file => file.path === path) : undefined
  if (known) return known.tokens
  try {
    return estimateTokens(await $.fs.read(path))
  } catch {
    return 0
  }
}

async function showTab($: Engine, one: Tab): Promise<void> {
  await update($, tab, () => one)
  if (one !== 'reads') void refreshUsage($)
}

async function showFilter($: Engine, one: Filter): Promise<void> {
  await update($, filter, () => one)
  await update($, limit, () => PAGE)
}

async function reset($: Engine): Promise<void> {
  await update($, tab, () => 'reads' as Tab)
  await update($, filter, () => 'all' as Filter)
  await update($, limit, () => PAGE)
}

function clock(ms: number): string {
  const d = new Date(ms)
  const two = (n: number) => String(n).padStart(2, '0')
  return `${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())}`
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    const started = await next(e)
    await $.command.register({
      name: 'context-pane',
      description: '読んだスキル・md と、コンテキストウィンドウの内訳をペインに出す（閉じたあと開き直す）',
    })
    // ほかの mod と「開く」ボタンを 1 行にまとめるために、この仕組みを持っていることを書いておく。
    void Promise.resolve($.state.set({ plugin: 'context-pane', key: 'launcher' }, LAUNCHER)).catch(() => undefined)
    // 画面がまだ付いていないと断られるが、付いたときに出るので気にしない。
    void openPane($).catch(() => undefined)
    // コードを入れ替えて読み直したときは、状態が同じでも描き直す（古い版の絵を残さない）。
    try {
      $.ui.invalidate('ui.render')
    } catch {
      // 描き直しを頼めないエンジンでは、次に状態が変わったときに描き直される。
    }
    void update($, cwd, () => e.cwd).catch(() => undefined)
    void catchUp($)

    return started
  })

  // デスクトップアプリで、会話の上を右クリックしたメニューから開けるようにする（/context-pane と打たなくてよい）。
  // クラウドのセッションでは、アプリがこのメニューを mod に聞かないので出ない。そこでは下のボタンを使う。
  on('ui.render', { component: 'ContextMenu' }, ($, e) => {
    const { Button, Text } = $.ui.resolve(e)

    return (
      <Button key="open-context-pane" onPress={() => void openPane($, true).then(() => { void catchUp($) }).catch(() => undefined)}>
        コンテキストのペインを開く <Text dimColor>読んだもの・ウィンドウの使用量</Text>
      </Button>
    )
  })

  // ペインを閉じているあいだ、デスクトップアプリのプロンプトのすぐ上に「開く」ボタンを出す。
  // ほかの mod（pr-pane・context-pane・storybook-pane）も入っていれば、どれか 1 つが、閉じているペインのボタンを 1 行に並べる。
  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (e.surface !== 'desktop' || e.props.hasSurvey) return next(e)
    const row = await launcherRow($, $.ui.resolve(e), 'context-pane', await read($, isOpen), () => {
      void openPane($, true).then(() => { void catchUp($) }).catch(() => undefined)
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

  on('command.run', { command: 'context-pane' }, async $ => {
    await openPane($)
    void catchUp($)

    return { text: 'コンテキストのペインを開きました。' }
  })

  // Read と Skill の呼び出しを数える。見ているだけで、入力も結果もそのまま通す。
  // { tool: 'Read' } で絞ると、MCP の道具が多い環境で型が深くなりすぎるので、絞らずに名前で見る。
  on('tool.call', async ($, e, next) => {
    const input = e as unknown as Record<string, unknown>
    const skill = e.tool === 'Skill' && typeof input.skill === 'string' ? input.skill : null
    const flight: Flight | null = skill === null ? null : { skill, hits: [] }
    if (flight) flights.push(flight)

    let ran
    try {
      ran = await next(e)
    } finally {
      if (flight) flights.splice(flights.indexOf(flight), 1)
    }

    // ここから下は見ているだけ。何が投げても、道具の結果はそのまま返す。
    try {
      const answer = 'result' in ran ? (ran as { text?: string; result?: unknown; isError?: boolean }) : null
      if (!answer || answer.isError === true) return ran
      // サブエージェントの道具の呼び出しには agentId が付く。
      const isInAgent = typeof input.agentId === 'string' && input.agentId !== ''
      const at = await $.clock.now()

      if (e.tool === 'Read' && typeof input.file_path === 'string') {
        seenIds.add(e.tool_use_id)
        await note($, [fileHit(input.file_path, readTokens(answer.text, answer.result), isInAgent, at)])
      }
      if (flight) {
        seenIds.add(e.tool_use_id)
        const record = (typeof answer.result === 'object' && answer.result !== null ? answer.result : {}) as Record<
          string,
          unknown
        >
        // 別のエージェントで走ったスキルの本文は、メインのウィンドウに入らない。
        const isSub = isInAgent || record.status === 'forked'
        // 本文が来なかったら（skill.prompt を出さないエンジン）、呼び出しの結果から 1 回を数える。
        const hits =
          flight.hits.length > 0
            ? flight.hits
            : [{ name: flight.skill, dir: '', tokens: estimateTokens(answer.text ?? '') }]
        await note(
          $,
          hits.map(hit => skillHit(hit.name, hit.dir, hit.tokens, isSub, at)),
        )
      }
    } catch {
      // 数え損ねても、会話は進む。
    }

    return ran
  })

  // スキル（と .md のコマンド）の本文が、モデルに渡るところ。Skill の道具でも、/名前 と打っても、ここを通る。
  on('skill.prompt', async ($, e, next) => {
    const out = await next(e)
    try {
      const hit = { name: e.skill, dir: skillDir(e.path, out.text), tokens: estimateTokens(out.text) }
      const flight = flightFor(e.skill)
      if (flight) flight.hits.push(hit)
      // /名前 と打ったもの。メインの会話に入る。
      else await note($, [skillHit(hit.name, hit.dir, hit.tokens, false, await $.clock.now())])
    } catch {
      // 数え損ねても、スキルはそのまま渡す。
    }

    return out
  })

  // CLAUDE.md・rules などを、エンジンが読み込んだとき（始まり・フォルダに入った・圧縮のあと）。
  on('classic.InstructionsLoaded', async ($, e, next) => {
    const out = await next(e)
    try {
      const isInAgent = typeof e.agent_id === 'string' && e.agent_id !== ''
      const hit = memoryHit(e.file_path, await memoryTokens($, e.file_path), isInAgent, await $.clock.now())
      await update($, entries, list => (e.load_reason === 'compact' ? reloadHit(list, hit) : addHit(list, hit)))
    } catch {
      // 数え損ねても、読み込みは進む。
    }

    return out
  })

  // 圧縮のあとは、それまでに読んだものが要約に置き換わる。「今のウィンドウ」を数え直す。
  on('classic.PostCompact', async ($, e, next) => {
    const out = await next(e)
    try {
      if (typeof e.agent_id !== 'string' || e.agent_id === '') {
        await update($, entries, afterCompact)
        await update($, compactions, n => n + 1)
        void refreshUsage($)
      }
    } catch {
      // 数え直せなくても、圧縮は進む。
    }

    return out
  })

  // /clear で会話が空になったら、数えたものも空にする。
  on('session.end', async ($, e, next) => {
    try {
      if (e.reason === 'clear') {
        seenIds.clear()
        await update($, entries, () => [])
        await update($, compactions, () => 0)
        await update($, isSeeded, () => true)
        await update($, isMemorySeeded, () => false)
        await update($, usage, () => ({ kind: 'idle' }) as Usage)
      }
    } catch {
      // 空にできなくても、/clear は進む。
    }

    return next(e)
  })

  // ターンが終わるたびに、エンジンがウィンドウを測る。そのときに内訳を取り直す。
  on('session.measure', ($, e, next) => {
    void catchUp($)

    return next(e)
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text, Button, Progress } = $.ui.resolve(e)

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
      const list = await read($, entries)
      const snap = await read($, usage)
      const current = await read($, tab)
      const here = await read($, cwd)
      const columns = Math.max(24, Math.min(e.props.bodyColumns ?? 40, 120))
      const barWidth = columns >= 60 ? 24 : columns >= 36 ? 16 : 10
      const window = snap.kind === 'ok' ? snap.window : 0

      const divider = (label: string) => (
        <Box marginTop={1}>
          <Text dimColor>── {label} ──</Text>
        </Box>
      )
      // 棒と数字の 1 行。数字は、棒のすぐ右に並べる。
      const meter = (value: number, max: number, color: string, figures: string, note = '') => {
        const [filled, rest] = bar(value, max, barWidth)
        return (
          <Box flexDirection="row">
            <Text color={color}>{filled}</Text>
            <Text dimColor>{rest}</Text>
            <Text> {figures}</Text>
            {note !== '' && <Text dimColor> {note}</Text>}
          </Box>
        )
      }
      const choice = <T extends string>(key: string, one: T, isOn: boolean, label: string, onPress: () => Promise<unknown>) => (
        <Button key={`${key}-${one}`} plain dimColor={!isOn} onPress={onPress}>
          {isOn ? `[${label}]` : label}
        </Button>
      )

      const gauge =
        snap.kind === 'ok' && snap.window > 0 ? (
          <Progress
            label={snap.model === '' ? 'コンテキスト' : `コンテキスト（${snap.model}）`}
            value={Math.min(snap.tokens, snap.window)}
            max={snap.window}
            valueText={`${formatTokens(snap.tokens)} / ${formatTokens(snap.window)}（${snap.percent}%）`}
          />
        ) : snap.kind === 'error' ? (
          <Text color="error" wrap="wrap">
            ウィンドウの内訳を取れませんでした: {snap.message}
          </Text>
        ) : (
          <Text dimColor>ウィンドウの大きさは、最初の応答のあとに出ます。</Text>
        )

      const tabs = (
        <Box flexDirection="row" gap={2} marginTop={1}>
          {(['reads', 'always', 'breakdown'] as Tab[]).map(one =>
            choice('tab', one, one === current, TAB_LABEL[one], () => showTab($, one)),
          )}
        </Box>
      )

      const reads = async () => {
        const kind = await read($, filter)
        const range = await read($, span)
        const order = await read($, sort)
        const max = await read($, limit)
        const squeezed = await read($, compactions)
        const rows = shown(list, kind, range, order)
        const sum = totals(rows, range)
        const top = rows.reduce((most, entry) => Math.max(most, tokensOf(entry, range)), 0)
        const share = percentText(sum.tokens, window)

        return (
          <Box flexDirection="column">
            <Box flexDirection="row" gap={2} marginTop={1}>
              {FILTERS.map(one =>
                choice('filter', one, one === kind, one === 'all' ? 'すべて' : KIND[one].label, () => showFilter($, one)),
              )}
            </Box>
            <Box flexDirection="row" gap={2}>
              {(['live', 'total'] as Span[]).map(one =>
                choice('span', one, one === range, SPAN_LABEL[one], () => update($, span, () => one)),
              )}
              <Text dimColor>│</Text>
              {(['tokens', 'count'] as Sort[]).map(one =>
                choice('sort', one, one === order, SORT_LABEL[one], () => update($, sort, () => one)),
              )}
            </Box>
            <Box marginTop={1} flexDirection="column">
              <Text>
                {sum.items} 件・{sum.count} 回・{formatTokens(sum.tokens)} トークン
                {share === '' ? '' : `（ウィンドウの ${share}）`}
              </Text>
              {sum.subCount > 0 && (
                <Text dimColor>
                  ほかにサブエージェントが {sum.subCount} 回・{formatTokens(sum.subTokens)}（メインのウィンドウの外）
                </Text>
              )}
              {range === 'live' && squeezed > 0 && (
                <Text dimColor>圧縮 {squeezed} 回。その前に読んだぶんは「累計」に。</Text>
              )}
            </Box>
            {rows.length === 0 && (
              <Box marginTop={1}>
                <Text dimColor wrap="wrap">
                  {list.length === 0
                    ? 'まだ何も読んでいません。スキルを呼ぶか、ファイルを Read で読むと、ここに並びます。'
                    : range === 'live' && squeezed > 0 && shown(list, kind, 'total', order).length > 0
                      ? '圧縮のあとは、まだ読んでいません。'
                      : 'この絞り込みに当たるものはありません。'}
                </Text>
              </Box>
            )}
            {rows.slice(0, max).map(entry => {
              const owner = skillOf(entry, list)
              const title = entry.kind === 'skill' ? entry.name : shortPath(entry.path, here)
              const tokens = tokensOf(entry, range)
              return (
                <Box flexDirection="column" marginTop={1}>
                  <Box flexDirection="row" gap={1}>
                    <Text color={KIND[entry.kind].color}>{KIND[entry.kind].label}</Text>
                    <Text wrap="truncate-start">{title}</Text>
                    {owner !== '' && <Text dimColor>（{owner}）</Text>}
                  </Box>
                  {/* サブエージェントだけが読んだものは、メインのウィンドウを使っていないので、棒を出さない。 */}
                  {countOf(entry, range) > 0 &&
                    meter(
                      tokens,
                      top,
                      KIND[entry.kind].color,
                      `×${countOf(entry, range)} ${formatTokens(tokens)}`,
                      percentText(tokens, window),
                    )}
                  {entry.subCount > 0 && (
                    <Text dimColor>
                      サブエージェント ×{entry.subCount} {formatTokens(entry.subTokens)}
                    </Text>
                  )}
                </Box>
              )
            })}
            {rows.length > max && (
              <Box marginTop={1}>
                <Button key="more" plain onPress={() => update($, limit, n => n + PAGE)}>
                  ほか {rows.length - max} 件
                </Button>
              </Box>
            )}
          </Box>
        )
      }

      // いつもウィンドウに載っているもの。エンジンの見積もりを、そのまま出す。
      const always = () => {
        if (snap.kind !== 'ok') return <Text dimColor>内訳を取得しています…</Text>
        const listing = snap.skillListing
        const memoryTop = snap.memoryFiles.reduce((most, file) => Math.max(most, file.tokens), 0)
        const memorySum = snap.memoryFiles.reduce((sum, file) => sum + file.tokens, 0)
        const skillTop = listing ? listing.skills.reduce((most, skill) => Math.max(most, skill.tokens), 0) : 0
        const loads = (path: string) => list.find(entry => entry.id === `memory:${path}`)?.count ?? 0
        const calls = (name: string) =>
          list.find(entry => entry.kind === 'skill' && sameSkill(entry.name, name))?.count ?? 0

        return (
          <Box flexDirection="column">
            {divider(`CLAUDE.md など ${snap.memoryFiles.length} 件・${formatTokens(memorySum)}`)}
            {snap.memoryFiles.length === 0 && <Text dimColor>読み込まれているファイルはありません。</Text>}
            {snap.memoryFiles.slice(0, TOP).map(file => (
              <Box flexDirection="column">
                <Box flexDirection="row" gap={1}>
                  <Text color={KIND.memory.color}>{file.type}</Text>
                  <Text wrap="truncate-start">{shortPath(file.path, here)}</Text>
                </Box>
                {meter(
                  file.tokens,
                  memoryTop,
                  KIND.memory.color,
                  `${loads(file.path) > 1 ? `×${loads(file.path)} ` : ''}${formatTokens(file.tokens)}`,
                  percentText(file.tokens, window),
                )}
              </Box>
            ))}
            {snap.memoryFiles.length > TOP && <Text dimColor>ほか {snap.memoryFiles.length - TOP} 件</Text>}
            {divider(
              listing
                ? `スキルの一覧 ${listing.included} / ${listing.total} 件・${formatTokens(listing.tokens)}`
                : 'スキルの一覧',
            )}
            {!listing && <Text dimColor>一覧に載っているスキルはありません。</Text>}
            {listing && (
              <Text dimColor wrap="wrap">
                名前と説明だけが、いつも載る。本文は、呼んだときに「読んだもの」に入る。
              </Text>
            )}
            {listing?.skills.slice(0, TOP).map(skill => (
              <Box flexDirection="column">
                <Text wrap="truncate-end">{skill.name}</Text>
                {meter(
                  skill.tokens,
                  skillTop,
                  KIND.skill.color,
                  formatTokens(skill.tokens),
                  calls(skill.name) > 0 ? `呼んだ ×${calls(skill.name)}` : '',
                )}
              </Box>
            ))}
            {listing && listing.skills.length > TOP && (
              <Text dimColor>ほか {listing.included - TOP} 件（軽いもの）</Text>
            )}
          </Box>
        )
      }

      // /context と同じ内訳。
      const breakdown = () => {
        if (snap.kind !== 'ok') return <Text dimColor>内訳を取得しています…</Text>
        const used = snap.categories.filter(row => row.kind === 'used' && row.tokens > 0)
        const rest = snap.categories.filter(row => row.kind !== 'used' && row.kind !== 'deferred' && row.tokens > 0)
        const usedTop = used.reduce((most, row) => Math.max(most, row.tokens), 0)
        const toolTop = snap.tools.reduce((most, tool) => Math.max(most, tool.callTokens + tool.resultTokens), 0)
        const attachTop = snap.attachments.reduce((most, one) => Math.max(most, one.tokens), 0)

        return (
          <Box flexDirection="column">
            {divider('ウィンドウの内訳')}
            {used.length === 0 && <Text dimColor>このエンジンは、内訳を出しません。</Text>}
            {used.map(row => (
              <Box flexDirection="column">
                <Text wrap="truncate-end">{row.name}</Text>
                {meter(row.tokens, usedTop, 'claude', formatTokens(row.tokens), percentText(row.tokens, window))}
              </Box>
            ))}
            {rest.map(row => (
              <Text dimColor>
                {row.name} {formatTokens(row.tokens)} {percentText(row.tokens, window)}
              </Text>
            ))}
            {snap.tools.length > 0 && divider('道具ごと（呼び出し + 結果）')}
            {snap.tools.slice(0, TOP).map(tool => (
              <Box flexDirection="column">
                <Text wrap="truncate-end">{tool.name}</Text>
                {meter(
                  tool.callTokens + tool.resultTokens,
                  toolTop,
                  'suggestion',
                  formatTokens(tool.callTokens + tool.resultTokens),
                  percentText(tool.callTokens + tool.resultTokens, window),
                )}
              </Box>
            ))}
            {snap.attachments.length > 0 && divider('エンジンが付けたもの')}
            {snap.attachments.slice(0, TOP).map(one => (
              <Box flexDirection="column">
                <Text wrap="truncate-end">{one.name}</Text>
                {meter(one.tokens, attachTop, 'warning', formatTokens(one.tokens), percentText(one.tokens, window))}
              </Box>
            ))}
          </Box>
        )
      }

      const body = current === 'reads' ? await reads() : current === 'always' ? always() : breakdown()

      return (
        <Box flexDirection="column">
          {gauge}
          {tabs}
          {body}
          <Box flexDirection="row" gap={2} marginTop={1}>
            <Button key="refresh" plain onPress={() => catchUp($)}>
              更新
            </Button>
            <Text dimColor>
              {snap.kind === 'idle' ? '' : `${clock(snap.fetchedAt)} `}トークンは概算・v{VERSION}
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
