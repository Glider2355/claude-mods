import { atom, read, update } from 'claude-code'
import type { EngineInterface as Engine, Register } from 'claude-code'

import type {
  ChildSession,
  DiffView,
  PrCheckResult,
  PrFile,
  PrFiles,
  PrInfo,
  PrList,
  PrSnapshot,
  PrTab,
} from '../types'
import { createdPrs, errorText, loadFiles, loadList, loadPr, sessionIds } from './github'
import { cutPatch, splitRows } from './split'
import type { Side, SplitRow } from './split'
import { baseName, dirName, statBlocks, treeOrder, treeRows } from './tree'

const PANE = 'pr-pane'
// ペインの下に出す。スクショで、どの版が動いているかが分かる。plugin.json の version と揃える。
const VERSION = '0.4.0'
const TITLE = 'PR'
const REFRESH_MS = 30_000
const FILE_PAGE = 50
// 1 ファイルで一度に出す行。差分の大きいファイルを開いても、描く量（アプリに送る量）を抑える。
const ROW_PAGE = 120
// PR の差分を初めて開いたとき、上から（ツリーの順に）この行数に収まるファイルまでを開いておく。
const AUTO_OPEN_ROWS = 200
// 開いた差分がこれより長いファイルには、下に「ツリーへ」「閉じる」を出す。
const FOOT_ROWS = 20

// 形を変えたらタグを上げる。前の版が残した値を読まずに捨てる。
const snapshot = atom(
  { plugin: 'pr-pane', key: 'snapshot' } as const,
  { kind: 'loading' } as PrSnapshot,
  { shape: 'snapshot-2' },
)
const tab = atom({ plugin: 'pr-pane', key: 'tab' } as const, 'summary' as PrTab, {
  shape: 'tab-2',
})
const files = atom(
  { plugin: 'pr-pane', key: 'files' } as const,
  { kind: 'idle' } as PrFiles,
  { shape: 'files-1' },
)
const openPaths = atom({ plugin: 'pr-pane', key: 'openPaths' } as const, [] as string[], {
  shape: 'open-paths-1',
})
const fileLimit = atom({ plugin: 'pr-pane', key: 'fileLimit' } as const, FILE_PAGE, {
  shape: 'file-limit-1',
})
const rowLimits = atom(
  { plugin: 'pr-pane', key: 'rowLimits' } as const,
  {} as Record<string, number>,
  { shape: 'row-limits-1' },
)
const closedDirs = atom({ plugin: 'pr-pane', key: 'closedDirs' } as const, [] as string[], {
  shape: 'closed-dirs-1',
})
const isTreeHidden = atom({ plugin: 'pr-pane', key: 'isTreeHidden' } as const, false, {
  shape: 'tree-hidden-1',
})
const focused = atom({ plugin: 'pr-pane', key: 'focused' } as const, null as string | null, {
  shape: 'focused-1',
})
const list = atom({ plugin: 'pr-pane', key: 'list' } as const, { kind: 'idle' } as PrList, {
  shape: 'list-4',
})
const created = atom({ plugin: 'pr-pane', key: 'created' } as const, [] as string[], {
  shape: 'created-1',
})
const childCreated = atom({ plugin: 'pr-pane', key: 'childCreated' } as const, [] as string[], {
  shape: 'child-created-1',
})
const children = atom({ plugin: 'pr-pane', key: 'children' } as const, [] as ChildSession[], {
  shape: 'children-1',
})

// 一覧と概要で PR に付ける印。mine はこのセッション、child は子セッション（サブエージェントか、
// create_session で作ったセッション）が作ったもの。
type Origin = 'mine' | 'child' | 'other'

const ORIGIN_MARK: Record<Exclude<Origin, 'other'>, { mark: string; color: string; label: string }> = {
  mine: { mark: '★', color: 'claude', label: 'このセッション' },
  child: { mark: '◆', color: 'suggestion', label: '子セッション' },
}

// PR の URL から "owner/repo#番号" を作る。作った PR と一覧の PR を突き合わせる鍵。
const prKey = (url: string) => {
  const found = createdPrs(url)[0]
  return found ? `${found.repo}#${found.number}` : ''
}
const selected = atom({ plugin: 'pr-pane', key: 'selected' } as const, null as number | null, {
  shape: 'selected-1',
})
const diffView = atom({ plugin: 'pr-pane', key: 'diffView' } as const, 'split' as DiffView, {
  shape: 'diff-view-1',
})

let isRefreshing = false
let isFetchingFiles = false
let isFetchingList = false

// 取り直した中身が前と同じなら書かない。書くとペイン全体（開いた差分も）が描き直され、
// クラウドのセッションではそれがまるごとアプリに送られて重い。
// 比べる相手は今の状態そのもの。モジュールの変数に覚えると、セッションが替わって状態が
// 初めの値に戻ったあとも「同じ」と見て書かず、「取得しています」のままになる。
const withoutTime = (value: object) => JSON.stringify({ ...value, fetchedAt: 0 })
const sameButTime = (a: object, b: object) => withoutTime(a) === withoutTime(b)

async function fetchSnapshot($: Engine): Promise<PrSnapshot> {
  const fetchedAt = Date.now()
  try {
    const found = await loadPr($, await read($, selected))
    return found.kind === 'ok'
      ? { kind: 'ok', pr: found.pr, fetchedAt }
      : { kind: 'none', branch: found.branch, fetchedAt }
  } catch (error) {
    return { kind: 'error', message: errorText(error), fetchedAt }
  }
}

async function fetchFiles($: Engine, pr: PrInfo, force: boolean) {
  const now = await read($, files)
  const isSame = now.kind !== 'idle' && now.prNumber === pr.number && now.headSha === pr.headSha
  // 取り直さないのは、同じ PR の同じ版をもう持っているときだけ。状態が「取得中」でも、この
  // モジュールが取りに行っていなければ（読み直しや中断で残っただけなら）、取りに行く。
  if (isFetchingFiles || (isSame && !force && now.kind === 'ok')) return
  isFetchingFiles = true
  const isNewPr = !(now.kind !== 'idle' && now.prNumber === pr.number)
  if (isNewPr) {
    await update($, openPaths, () => [])
    await update($, fileLimit, () => FILE_PAGE)
    await update($, rowLimits, () => ({}))
    await update($, closedDirs, () => [])
    await update($, focused, () => null)
  }
  await update($, files, (): PrFiles => ({ kind: 'loading', prNumber: pr.number, headSha: pr.headSha }))
  try {
    const got = await loadFiles($, pr)
    // GitHub と同じく、開いたらすぐ差分が見える。大きな PR では初めの何ファイルかだけ。
    if (isNewPr) await update($, openPaths, () => autoOpen(got.files))
    await update($, files, (): PrFiles => ({
      kind: 'ok',
      prNumber: pr.number,
      headSha: pr.headSha,
      files: got.files,
      isListCut: got.isCut || got.files.length < pr.changedFiles,
      fetchedAt: Date.now(),
    }))
  } catch (error) {
    await update($, files, (): PrFiles => ({
      kind: 'error',
      prNumber: pr.number,
      headSha: pr.headSha,
      message: errorText(error),
    }))
  } finally {
    isFetchingFiles = false
  }
}

// 初めに開いておくファイル。ツリーの順に、出す行の合計が AUTO_OPEN_ROWS に収まるところまで。
// 差分の無いファイル（バイナリなど）は開かない。
function autoOpen(all: readonly PrFile[]): string[] {
  const open: string[] = []
  let rows = 0
  for (const file of treeOrder(all)) {
    if (file.patch === '') continue
    rows += Math.min(file.patch.split('\n').length, ROW_PAGE)
    if (rows > AUTO_OPEN_ROWS) break
    open.push(file.path)
  }
  return open
}

// ペインの中で、key の要素（ファイルの見出し）か、いちばん上まで動かす。動いたかを返す。
// key の要素の場所は、画面が描いたあとでエンジンに伝える。伝わる前や、描き直しの前で key が
// まだ無いときは断られるので、少し待って試し直す。場所を伝えない画面や古いエンジンでは false。
async function reveal($: Engine, to: { key: string } | 'start'): Promise<boolean> {
  try {
    for (let i = 0; i < 3; i++) {
      if (i > 0) await $.clock.sleep(200)
      const moved = await $.ui.scroll({ in: PANE, to, block: 'start' })
      if (!moved?.deny) return true
    }
  } catch {
    // 動かせない。
  }
  return false
}

// ツリーで押したファイルの見出しまで動かす。動かせない画面では、そのファイルだけを出す
// （ツリーのすぐ下に差分が来る）。押した手は待たせない。
async function goToFile($: Engine, path: string) {
  try {
    if (await reveal($, { key: `file:${path}` })) {
      // 開いたぶん下が伸びる。画面が伸びたあとの場所を伝えてから、もう一度合わせる。
      await $.clock.sleep(400)
      await reveal($, { key: `file:${path}` })
      return
    }
    await update($, focused, () => path)
  } catch {
    // 動かせなくても、ファイルは開いている。
  }
}

async function writeList($: Engine, next: PrList) {
  if (sameButTime(await read($, list), next)) return
  await update($, list, () => next)
}

async function fetchList($: Engine) {
  if (isFetchingList) return
  isFetchingList = true
  if ((await read($, list)).kind !== 'ok') await update($, list, (): PrList => ({ kind: 'loading' }))
  try {
    const got = await loadList($)
    await writeList($, { kind: 'ok', items: got.items, isCut: got.isCut, fetchedAt: Date.now() })
  } catch (error) {
    await writeList($, { kind: 'error', message: errorText(error), fetchedAt: Date.now() })
  } finally {
    isFetchingList = false
  }
}

async function refresh($: Engine, force = false) {
  if (isRefreshing) return
  isRefreshing = true
  try {
    const next = await fetchSnapshot($)
    if (!sameButTime(await read($, snapshot), next)) await update($, snapshot, () => next)
    const current = await read($, tab)
    if (current === 'list') await fetchList($)
    if (next.kind === 'ok' && current === 'diff') await fetchFiles($, next.pr, force)
  } catch {
    // 待たずに呼ぶ場所が多い。ここで投げると拾う相手がいないので、次の取り直しに任せる。
  } finally {
    isRefreshing = false
  }
}

async function showTab($: Engine, to: PrTab) {
  await update($, tab, () => to)
  if (to === 'list') {
    await fetchList($)
    return
  }
  const snap = await read($, snapshot)
  if (to === 'diff' && snap.kind === 'ok') await fetchFiles($, snap.pr, false)
}

async function choose($: Engine, number: number | null) {
  await update($, selected, () => number)
  await update($, snapshot, (): PrSnapshot => ({ kind: 'loading' }))
  await update($, tab, () => 'summary' as PrTab)
  await refresh($)
}

// どの画面からでも初めの画面に戻す。描けない状態にはまっても、ここから出られる。
async function reset($: Engine) {
  await update($, tab, () => 'summary' as PrTab)
  await update($, openPaths, () => [])
  await update($, rowLimits, () => ({}))
  await update($, fileLimit, () => FILE_PAGE)
  await update($, closedDirs, () => [])
  await update($, isTreeHidden, () => false)
  await update($, focused, () => null)
  await update($, selected, () => null)
  await update($, snapshot, (): PrSnapshot => ({ kind: 'loading' }))
  await refresh($, true)
}

const STATE_LABEL: Record<PrInfo['state'], string> = {
  OPEN: 'Open',
  CLOSED: 'Closed',
  MERGED: 'Merged',
}

const REVIEW_LABEL: Record<string, { text: string; color: string }> = {
  APPROVED: { text: '承認済み', color: 'success' },
  CHANGES_REQUESTED: { text: '修正依頼あり', color: 'error' },
  REVIEW_REQUIRED: { text: 'レビュー待ち', color: 'warning' },
}

const MERGE_LABEL: Record<string, { text: string; color: string }> = {
  CLEAN: { text: 'マージできる', color: 'success' },
  HAS_HOOKS: { text: 'マージできる', color: 'success' },
  UNSTABLE: { text: 'マージできる（失敗したチェックあり）', color: 'warning' },
  BLOCKED: { text: '条件待ち（レビューか必須チェック）', color: 'warning' },
  BEHIND: { text: 'main より古い', color: 'warning' },
  DIRTY: { text: 'main と衝突', color: 'error' },
  DRAFT: { text: 'Draft', color: 'subtle' },
}

const CHECK_MARK: Record<PrCheckResult | 'none', { mark: string; color: string }> = {
  failure: { mark: '✗', color: 'error' },
  pending: { mark: '…', color: 'warning' },
  success: { mark: '✓', color: 'success' },
  skipped: { mark: '–', color: 'subtle' },
  none: { mark: '·', color: 'subtle' },
}

const CHECK_ORDER: PrCheckResult[] = ['failure', 'pending', 'success', 'skipped']

const FILE_STATUS: Record<string, string> = {
  added: '追加',
  removed: '削除',
  renamed: '改名',
  copied: '複製',
}

// ツリーでファイルの前に付ける印。GitHub のツリーの、色の付いた四角の印に当たる。
const FILE_MARK: Record<string, { mark: string; color: string }> = {
  added: { mark: '+', color: 'diffAdded' },
  removed: { mark: '−', color: 'diffRemoved' },
  renamed: { mark: '→', color: 'suggestion' },
  copied: { mark: '→', color: 'suggestion' },
}
const MODIFIED_MARK = { mark: '●', color: 'warning' }

const TABS: PrTab[] = ['list', 'summary', 'body', 'diff']

const TAB_LABEL: Record<PrTab, string> = {
  list: '一覧',
  summary: '概要',
  body: '説明',
  diff: '差分',
}

const SIDE_MARK: Record<Side['kind'], string> = { context: ' ', removed: '-', added: '+', empty: ' ' }

// 地の色。テーマの差分の色に従う。
const SIDE_BACKGROUND: Record<Side['kind'], string | undefined> = {
  context: undefined,
  removed: 'diffRemovedDimmed',
  added: 'diffAddedDimmed',
  empty: undefined,
}

function clockText(at: number) {
  const d = new Date(at)
  const two = (n: number) => String(n).padStart(2, '0')
  return `${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())}`
}

// PR テンプレートの <!-- --> は読む人に要らない。
const stripComments = (body: string) => body.replace(/<!--[\s\S]*?-->/g, '').trim()

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    const started = await next(e)
    await $.command.register({
      name: 'pr-pane',
      description: '今のブランチの PR をペインに出す（閉じたあと開き直す）',
    })
    // 画面がまだ付いていないと断られるが、付いたときに出るので気にしない。
    void $.ui.open({ id: PANE, title: TITLE }).catch(() => undefined)
    // コードを入れ替えて読み直したときは、状態が同じでも描き直す（古い版の絵を残さない）。
    try {
      $.ui.invalidate('ui.render')
    } catch {
      // 描き直しを頼めないエンジンでは、次に状態が変わったときに描き直される。
    }
    void refresh($)
    $.clock.every(REFRESH_MS, () => refresh($))

    return started
  })

  on('command.run', { command: 'pr-pane' }, async $ => {
    await $.ui.open({ id: PANE, title: TITLE })
    void refresh($)

    return { text: 'PR のペインを開きました。' }
  })

  // push や PR の作成のすぐあとは、30 秒を待たずに取り直す。PR を作ったら、このセッションで作ったものとして覚える。
  // { tool: 'Bash' } で絞ると、MCP の道具が多い環境で型が深くなりすぎて tsc が止まる。
  on('tool.call', async ($, e, next) => {
    const ran = await next(e)
    // ここから下は見ているだけ。何が投げても、道具の結果はそのまま返す。
    try {
      const command = e.tool === 'Bash' ? (e as { command?: unknown }).command : undefined
      const isBashCreate = typeof command === 'string' && /\bgh\s+pr\s+create\b/.test(command)
      const isMcpCreate = /create_pull_request$/.test(e.tool)
      if ((isBashCreate || isMcpCreate) && 'result' in ran) {
        const answer = ran as { text?: string; result?: unknown }
        const text = `${answer.text ?? ''}\n${JSON.stringify(answer.result ?? '')}`
        const keys = createdPrs(text).map(f => `${f.repo}#${f.number}`)
        if (keys.length > 0) {
          // サブエージェントの道具の呼び出しには agentId が付く。
          const agentId = (e as { agentId?: unknown }).agentId
          const add = (now: string[]) => [...now, ...keys.filter(k => !now.includes(k))]
          if (typeof agentId === 'string' && agentId !== '') await update($, childCreated, add)
          else await update($, created, add)
        }
      }
      // 子セッションを作ったら、その ID と push 先のブランチを覚える。子の PR の本文には
      // https://claude.ai/code/session_… が入るので、一覧ではそれで見分ける。
      if (/(^|__)create_session$/.test(e.tool) && 'result' in ran) {
        const answer = ran as { text?: string; result?: unknown }
        const id = sessionIds(`${answer.text ?? ''}\n${JSON.stringify(answer.result ?? '')}`)[0]
        const branch = (e as { outcome_branch?: unknown }).outcome_branch
        if (id) {
          await update($, children, now =>
            now.some(c => c.id === id) ? now : [...now, { id, branch: typeof branch === 'string' ? branch : '' }],
          )
        }
      }
      if (
        isMcpCreate ||
        (typeof command === 'string' && /\bgit\s+push\b|\bgh\s+pr\b|\bgit\s+(checkout|switch)\b/.test(command))
      ) {
        void refresh($)
      }
    } catch {
      // 覚え損ねても、次の取り直しで一覧は合う。
    }

    return ran
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text, Button, Link, Markdown, Code } = $.ui.resolve(e)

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
      const snap = await read($, snapshot)
      const current = await read($, tab)
      const chosen = await read($, selected)
      const madeHere = new Set(await read($, created))
      const madeByChild = new Set(await read($, childCreated))
      const kids = await read($, children)
      const childIds = new Set(kids.map(c => c.id))
      const childBranches = new Set(kids.map(c => c.branch).filter(b => b !== ''))
        // 道具の呼び出しで見た作成を先に信じる。本文のセッションの URL は、子セッションを見分ける
      // ためだけに使う（環境は読まない。読めない・答えないエンジンでペインを止めないため）。
      const originOf = (url: string, head: string, sessions: readonly string[]): Origin => {
        const key = prKey(url)
        if (madeHere.has(key)) return 'mine'
        if (madeByChild.has(key)) return 'child'
        if (sessions.some(id => childIds.has(id)) || childBranches.has(head)) return 'child'
        return 'other'
      }
      const refreshButton = (
        <Button key="refresh" plain onPress={() => refresh($, true)}>
          更新
        </Button>
      )

      const tabs = (
        <Box flexDirection="row" gap={2} marginTop={1}>
          {TABS.map(one => (
            <Button
              key={`tab-${one}`}
              plain
              dimColor={one !== current}
              onPress={() => showTab($, one)}
            >
              {one === current ? `[${TAB_LABEL[one]}]` : TAB_LABEL[one]}
            </Button>
          ))}
        </Box>
      )

      const header = () => {
        if (snap.kind === 'loading') return <Text dimColor>PR を取得しています…</Text>
        if (snap.kind === 'ok') {
          return (
            <Box flexDirection="column">
              <Link href={snap.pr.url}>
                #{snap.pr.number} {snap.pr.title}
              </Link>
              {(() => {
                const origin = originOf(snap.pr.url, snap.pr.head, sessionIds(snap.pr.body))
                if (origin === 'other') return null
                const { mark, color, label } = ORIGIN_MARK[origin]
                return (
                  <Text color={color}>
                    {mark} {label}で作った PR
                  </Text>
                )
              })()}
            </Box>
          )
        }
        if (snap.kind === 'none') return <Text>このブランチの PR はまだありません。</Text>
        return <Text color="error">PR を取得できませんでした</Text>
      }

      const backButton =
        chosen !== null ? (
          <Button key="back-current" plain dimColor onPress={() => choose($, null)}>
            ← 今のブランチの PR に戻る
          </Button>
        ) : null

      // 今の PR が要るタブで、PR が取れていないときに出す。
      const missing = (): JSX.Element | null => {
        if (snap.kind === 'none') {
          return (
            <Box flexDirection="column">
              {snap.branch !== '' && <Text dimColor>ブランチ: {snap.branch}</Text>}
              <Text dimColor>ほかの PR は「一覧」から開けます。</Text>
            </Box>
          )
        }
        if (snap.kind === 'error') {
          return (
            <Text dimColor wrap="wrap">
              {snap.message}
            </Text>
          )
        }
        return null
      }

      const prList = async (): Promise<JSX.Element> => {
        const state = await read($, list)
        if (state.kind === 'idle' || state.kind === 'loading') {
          return <Text dimColor>PR の一覧を取得しています…</Text>
        }
        if (state.kind === 'error') {
          return (
            <Box flexDirection="column">
              <Text color="error">一覧を取得できませんでした</Text>
              <Text dimColor wrap="wrap">
                {state.message}
              </Text>
            </Box>
          )
        }
        if (state.items.length === 0) return <Text dimColor>開いている PR はありません。</Text>
        const shownNumber = snap.kind === 'ok' ? snap.pr.number : null
        // このセッション、子セッションで作った PR の順に先に並べる。中の順は GitHub の返した順
        // （新しい順）のまま。
        const origins = new Map(state.items.map(item => [item.number, originOf(item.url, item.head, item.sessions)]))
        const mine = state.items.filter(item => origins.get(item.number) === 'mine')
        const fromChildren = state.items.filter(item => origins.get(item.number) === 'child')
        const others = state.items.filter(item => origins.get(item.number) === 'other')
        const counts = [
          mine.length > 0 ? `★ このセッションで作った ${mine.length} 件` : '',
          fromChildren.length > 0 ? `◆ 子セッションで作った ${fromChildren.length} 件` : '',
        ].filter(Boolean)
        const divider = (label: string) => (
          <Box marginTop={1}>
            <Text dimColor>── {label} ──</Text>
          </Box>
        )
        // 1 件は 2 行。上は横並びの Box で、押せるのは番号と題だけにする。今出している PR の ●、
        // ★ ◆、CI の印は、ボタンの外の Text に置く（アプリはボタンの中の Text に色を付けない）。
        // 2 行とも一覧の列にじかに並べ、印の Text を 4 段目までに収める。
        // CI の印は、チェックをまとめた結果（1 つでも失敗なら ✗、走っていれば …、全部通れば ✓）。
        // チェックの無い PR には印を出さない。下の行に、結果ごとの数を出す。
        const row = (item: (typeof state.items)[number], origin: Origin) => {
          const ci = CHECK_MARK[item.ci]
          const review = REVIEW_LABEL[item.reviewDecision]
          const { success, failure, pending } = item.checks
          return [
            <Box flexDirection="row" gap={1} marginTop={1}>
              {item.number === shownNumber && <Text>●</Text>}
              {origin !== 'other' && <Text color={ORIGIN_MARK[origin].color}>{ORIGIN_MARK[origin].mark}</Text>}
              {item.ci !== 'none' && <Text color={ci.color}>{ci.mark}</Text>}
              <Button key={`pr:${item.number}`} plain onPress={() => choose($, item.number)}>
                #{item.number} {item.title}
              </Button>
            </Box>,
            <Text dimColor wrap="truncate-end">
              {item.isDraft ? 'Draft · ' : ''}
              {item.author !== '' ? `${item.author} · ` : ''}
              {item.head}
              {review ? ` · ${review.text}` : ''}
              {item.ci !== 'none' ? ` · CI ${success}✓ ${failure}✗ ${pending}…` : ''}
            </Text>,
          ]
        }
        return (
          <Box flexDirection="column">
            <Text dimColor>
              開いている PR {state.items.length} 件
              {counts.length > 0 ? `（${counts.join('・')}）` : ''}。押すとその PR を開く
            </Text>
            {state.isCut && <Text color="warning">多すぎるため、一部だけ出しています。</Text>}
            {mine.length > 0 && divider('★ このセッションで作った PR')}
            {mine.flatMap(item => row(item, 'mine'))}
            {fromChildren.length > 0 && divider('◆ 子セッションで作った PR')}
            {fromChildren.flatMap(item => row(item, 'child'))}
            {counts.length > 0 && others.length > 0 && divider('ほかの PR')}
            {others.flatMap(item => row(item, 'other'))}
          </Box>
        )
      }

      const summary = (pr: PrInfo) => {
        const review = REVIEW_LABEL[pr.reviewDecision]
        const merge = pr.state === 'OPEN' ? MERGE_LABEL[pr.mergeState] : undefined
        const checks = [...pr.checks].sort(
          (a, b) => CHECK_ORDER.indexOf(a.result) - CHECK_ORDER.indexOf(b.result),
        )
        const count = (r: PrCheckResult) => pr.checks.filter(c => c.result === r).length
        const stateColor =
          pr.state === 'MERGED' ? 'merged' : pr.state === 'CLOSED' ? 'error' : 'success'
        return (
          <Box flexDirection="column">
            <Box flexDirection="row" gap={1}>
              <Text bold color={stateColor}>
                {pr.isDraft && pr.state === 'OPEN' ? 'Draft' : STATE_LABEL[pr.state]}
              </Text>
              <Text dimColor>
                {pr.head} → {pr.base}
              </Text>
            </Box>
            <Box flexDirection="row" gap={1}>
              <Text color="diffAdded">+{pr.additions}</Text>
              <Text color="diffRemoved">−{pr.deletions}</Text>
              <Text dimColor>{pr.changedFiles} ファイル</Text>
            </Box>
            {review && <Text color={review.color}>レビュー: {review.text}</Text>}
            {merge && <Text color={merge.color}>マージ: {merge.text}</Text>}
            <Box flexDirection="column" marginTop={1}>
              <Text bold>
                CI {count('success')}✓ {count('failure')}✗ {count('pending')}… {count('skipped')}–
              </Text>
              {pr.checks.length === 0 && <Text dimColor>チェックはありません。</Text>}
              {checks.map(check => {
                const { mark, color } = CHECK_MARK[check.result]
                return (
                  <Box flexDirection="row" gap={1}>
                    <Text color={color}>{mark}</Text>
                    {check.url ? (
                      <Link href={check.url}>{check.name}</Link>
                    ) : (
                      <Text wrap="truncate-end">{check.name}</Text>
                    )}
                  </Box>
                )
              })}
            </Box>
          </Box>
        )
      }

      const body = (pr: PrInfo) => {
        const text = stripComments(pr.body)
        return text === '' ? <Text dimColor>説明はありません。</Text> : <Markdown text={text} />
      }

      // 左に前、右に後。1 行を横並びの Box にし、左右の半分を幅 50% ずつの Box に入れる。
      // 空白で桁を埋めて揃えるやり方は、端末でしか揃わない（アプリは桁の数え方が違い、
      // 行が端で切れて右が見えなくなる）。半分ずつの Box なら、どの画面でも左右に並ぶ。
      // 消した行は赤、足した行は緑の地にする。
      //
      // 半分の中は「等幅の Text 1 つに、ただの文字列 1 つ」だけにする。これはアプリの画面で
      // 描かれると確かめた形。Text の中に Text を入れて言語の色を付けた版は、アプリで行が
      // 出なかった（アプリの Code も、言語の色と差分の色を同時には出せない）。言語の色は
      // 「まとめて出す」に任せる。
      const splitPatch = (rows: SplitRow[]): JSX.Element[] => {
        const maxNo = rows.reduce(
          (n, row) => (row.kind === 'line' ? Math.max(n, row.left.no ?? 0, row.right.no ?? 0) : n),
          0,
        )
        const noWidth = String(maxNo).length
        // 番号は左に寄せ、右を空白で埋める。アプリは地の色の付いた行で行頭の空白を詰めるので、
        // 行頭に空白を置くと、足した行・消した行だけ 1 字ずれる。
        const side = (one: Side) => (
          <Box width="50%" flexShrink={1}>
            <Text mono wrap="truncate-end" backgroundColor={SIDE_BACKGROUND[one.kind]}>
              {`${(one.no === null ? '' : String(one.no)).padEnd(noWidth)} ${SIDE_MARK[one.kind]} ${one.text.replace(/\t/g, '  ')}`}
            </Text>
          </Box>
        )
        return rows.map(row =>
          row.kind === 'hunk' ? (
            <Text mono dimColor wrap="truncate-end">
              {row.text}
            </Text>
          ) : (
            <Box flexDirection="row" gap={1}>
              {side(row.left)}
              {side(row.right)}
            </Box>
          ),
        )
      }

      // 差分は、いちばん外の列にじかに並べる要素の並びで返す（ほかのタブは 1 つの要素）。
      type Shown = JSX.Element | (JSX.Element | false)[] | null

      const diff = async (pr: PrInfo): Promise<Shown> => {
        const state = await read($, files)
        const view: DiffView = (await read($, diffView)) === 'unified' ? 'unified' : 'split'
        const filesLink = <Link href={`${pr.url}/files`}>GitHub で差分を見る</Link>
        if (state.kind === 'idle' || state.kind === 'loading') {
          return <Text dimColor>変更したファイルを取得しています…</Text>
        }
        if (state.kind === 'error') {
          return (
            <Box flexDirection="column">
              <Text color="error">差分を取得できませんでした</Text>
              <Text dimColor wrap="wrap">
                {state.message}
              </Text>
              {filesLink}
            </Box>
          )
        }
        const opened = new Set(await read($, openPaths))
        const limit = await read($, fileLimit)
        const rowLimit = await read($, rowLimits)
        const closed = new Set(await read($, closedDirs))
        const isTreeShown = !(await read($, isTreeHidden))
        // 差分はツリーと同じ順に並べる。ツリーが、そのまま下の差分の目次になる。
        const ordered = treeOrder(state.files)
        // 見出しまで動かせない画面で、ツリーから選んだファイル。あれば、そのファイルだけを出す。
        const focus = await read($, focused)
        const only = focus === null ? undefined : ordered.find(file => file.path === focus)
        const toggle = (path: string) =>
          update($, openPaths, paths =>
            paths.includes(path) ? paths.filter(p => p !== path) : [...paths, path],
          )
        const toggleDir = (path: string) =>
          update($, closedDirs, paths =>
            paths.includes(path) ? paths.filter(p => p !== path) : [...paths, path],
          )
        // ツリーのファイルを押したら、その差分を開いて、見出しまで動かす。まだ出していない
        // （「ほか N ファイル」の先の）ファイルなら、そこまで出す。同じ値は書かない（書くたびに
        // ペイン全体が描き直される）。
        const jump = async (path: string) => {
          const index = ordered.findIndex(file => file.path === path)
          if (!opened.has(path)) await update($, openPaths, paths => (paths.includes(path) ? paths : [...paths, path]))
          if (only) {
            if (only.path !== path) await update($, focused, () => path)
            return
          }
          if (index >= limit) await update($, fileLimit, () => Math.ceil((index + 1) / FILE_PAGE) * FILE_PAGE)
          void goToFile($, path)
        }
        const setOpen = async (paths: string[]) => {
          await update($, openPaths, () => paths)
          if (only) await update($, focused, () => null)
        }
        const viewButton = (to: DiffView, label: string) => (
          <Button key={`view-${to}`} plain dimColor={view !== to} onPress={() => update($, diffView, () => to)}>
            {view === to ? `[${label}]` : label}
          </Button>
        )

        // フォルダのツリー。段は │ で下げる（空白や余白で下げると、画面によって詰められる）。
        // フォルダを押すと畳み、ファイルを押すとその差分へ飛ぶ。開いているファイルは太字。
        // 増減は、0 でないほうだけを出す（足しただけのファイルに −0 を付けない）。
        //
        // 1 行は横並びの Box。押せるのは名前だけにして、印と増減はボタンの外の Text に置く。
        // アプリはボタンの中の Text に色を付けない（印も増減も白く出る）。
        const guide = (depth: number) => depth > 0 && <Text dimColor>{'│ '.repeat(depth).trimEnd()}</Text>
        const tree = (
          <Box flexDirection="column" borderStyle="round" borderColor="subtle" paddingX={1}>
            {treeRows(state.files, closed).map(row =>
              row.kind === 'dir' ? (
                <Box flexDirection="row" gap={1}>
                  {guide(row.depth)}
                  <Button key={`dir:${row.path}`} plain onPress={() => toggleDir(row.path)}>
                    {row.isOpen ? '▾' : '▸'} {row.name}
                  </Button>
                  {!row.isOpen && <Text dimColor>{row.fileCount} ファイル</Text>}
                </Box>
              ) : (
                <Box flexDirection="row" gap={1}>
                  {guide(row.depth)}
                  <Text color={(FILE_MARK[row.file.status] ?? MODIFIED_MARK).color}>
                    {(FILE_MARK[row.file.status] ?? MODIFIED_MARK).mark}
                  </Text>
                  <Button key={`tree:${row.path}`} plain onPress={() => jump(row.path)}>
                    {opened.has(row.path) ? <Text bold>{row.name}</Text> : row.name}
                  </Button>
                  {row.file.additions > 0 && <Text color="diffAdded">+{row.file.additions}</Text>}
                  {row.file.deletions > 0 && <Text color="diffRemoved">−{row.file.deletions}</Text>}
                </Box>
              ),
            )}
          </Box>
        )

        // ファイルも行も、同じ 1 本の列にじかに並べる（箱で包まない）。アプリは入れ子が深い要素を
        // 描かないので、行の文字までの深さを浅く保つ。開いたファイルの見出しだけ枠で囲む。
        const fileItems = (file: PrFile): (JSX.Element | false)[] => {
          const isOpen = opened.has(file.path)
          const status = FILE_STATUS[file.status]
          const blocks = statBlocks(file.additions, file.deletions)
          const dir = dirName(file.path)
          // 見出しも横並びの Box。押せるのは道だけで、増減と升はボタンの外に置く（色を付けるため）。
          const parts = [
            <Button key={`file:${file.path}`} plain onPress={() => toggle(file.path)}>
              {isOpen ? '▾' : '▸'} {dir !== '' ? <Text dimColor>{dir}</Text> : ''}
              <Text bold>{baseName(file.path)}</Text>
            </Button>,
            file.additions > 0 && <Text color="diffAdded">+{file.additions}</Text>,
            file.deletions > 0 && <Text color="diffRemoved">−{file.deletions}</Text>,
            <Box flexDirection="row">
              {blocks.added > 0 && <Text color="diffAdded">{'■'.repeat(blocks.added)}</Text>}
              {blocks.removed > 0 && <Text color="diffRemoved">{'■'.repeat(blocks.removed)}</Text>}
              {blocks.neutral > 0 && <Text dimColor>{'□'.repeat(blocks.neutral)}</Text>}
            </Box>,
            status !== undefined && <Text dimColor>{status}</Text>,
          ]
          if (!isOpen) {
            return [
              <Box flexDirection="row" gap={1}>
                {parts}
              </Box>,
            ]
          }
          const head = (
            <Box flexDirection="row" gap={1} marginTop={1} borderStyle="round" borderColor="subtle" paddingX={1}>
              {parts}
            </Box>
          )
          if (file.patch === '') {
            return [head, <Text dimColor>差分が大きすぎるかバイナリのため、ここでは出せません。</Text>]
          }
          const shown = rowLimit[file.path] ?? ROW_PAGE
          // 「まとめて出す」も同じだけの行で切る。
          const rows = splitRows(file.patch)
          const total = view === 'unified' ? file.patch.split('\n').length : rows.length
          const rest = total - shown
          return [
            head,
            ...(view === 'split'
              ? splitPatch(rows.slice(0, shown))
              : [<Code source={cutPatch(file.patch, shown)} format="diff" path={file.path} wrap="truncate-end" />]),
            rest > 0 && (
              <Button
                key={`more-rows:${file.path}`}
                plain
                onPress={() => update($, rowLimits, now => ({ ...now, [file.path]: shown + ROW_PAGE }))}
              >
                ほか {rest} 行（{ROW_PAGE} 行ずつ出す）
              </Button>
            ),
            file.isPatchCut && <Text dimColor>（長いので途中までです）</Text>,
            // 長い差分の下からは、ツリーが見えない。戻る道と、畳む道を置く。
            Math.min(total, shown) >= FOOT_ROWS && (
              <Box flexDirection="row" gap={2}>
                <Button key={`top:${file.path}`} plain dimColor onPress={() => void reveal($, 'start')}>
                  ↑ ツリーへ
                </Button>
                <Button key={`close:${file.path}`} plain dimColor onPress={() => toggle(file.path)}>
                  ▴ {baseName(file.path)} を閉じる
                </Button>
              </Box>
            ),
          ]
        }
        const listed = only ? [only] : ordered.slice(0, limit)
        return [
          <Box flexDirection="row" gap={1} marginTop={1}>
            <Text>{state.files.length} ファイル</Text>
            <Text color="diffAdded">+{pr.additions}</Text>
            <Text color="diffRemoved">−{pr.deletions}</Text>
            {filesLink}
          </Box>,
          <Box flexDirection="row" gap={2}>
            {viewButton('split', '左右に並べる')}
            {viewButton('unified', 'まとめて出す')}
          </Box>,
          <Box flexDirection="row" gap={2}>
            <Button
              key="open-all"
              plain
              dimColor
              onPress={() => setOpen(ordered.slice(0, limit).map(file => file.path))}
            >
              すべて開く
            </Button>
            <Button key="close-all" plain dimColor onPress={() => setOpen([])}>
              すべて閉じる
            </Button>
            <Button key="toggle-tree" plain dimColor onPress={() => update($, isTreeHidden, hidden => !hidden)}>
              {isTreeShown ? 'ツリーを隠す' : 'ツリーを出す'}
            </Button>
          </Box>,
          state.isListCut && <Text color="warning">ファイルが多いため、一部だけ出しています。</Text>,
          isTreeShown && tree,
          only !== undefined && (
            <Box flexDirection="row" gap={2}>
              <Text dimColor>ツリーで選んだファイルだけを出しています</Text>
              <Button key="show-all" plain onPress={() => update($, focused, () => null)}>
                すべて出す（{ordered.length} ファイル）
              </Button>
            </Box>
          ),
          ...listed.flatMap(fileItems),
          only === undefined && ordered.length > limit && (
            <Button key="more-files" plain onPress={() => update($, fileLimit, n => n + FILE_PAGE)}>
              ほか {ordered.length - limit} ファイル（{FILE_PAGE} 件ずつ出す）
            </Button>
          ),
        ]
      }

      const content = async (): Promise<Shown> => {
        if (current === 'list') return prList()
        if (snap.kind !== 'ok') return missing()
        if (current === 'summary') return summary(snap.pr)
        if (current === 'body') return body(snap.pr)
        return diff(snap.pr)
      }

      const fetchedAt = snap.kind === 'loading' ? undefined : snap.fetchedAt

      // タブの中身が描けなくても、見出しとタブは残す。ほかのタブへ移れる。
      let shown: Shown
      try {
        shown = await content()
      } catch (error) {
        shown = failed('この画面を描けませんでした', error)
      }

      return (
        <Box flexDirection="column">
          {header()}
          {backButton}
          {tabs}
          {Array.isArray(shown) ? (
            shown
          ) : (
            <Box flexDirection="column" marginTop={1}>
              {shown}
            </Box>
          )}
          <Box flexDirection="row" gap={1} marginTop={1}>
            {fetchedAt !== undefined && <Text dimColor>{clockText(fetchedAt)} に更新</Text>}
            {refreshButton}
            <Text dimColor>v{VERSION}</Text>
          </Box>
        </Box>
      )
    }

    try {
      return await draw()
    } catch (error) {
      return failed('PR のペインを描けませんでした', error)
    }
  })
}
