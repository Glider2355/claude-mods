import { atom, read, update } from 'claude-code'
import type { EngineInterface as Engine, Register } from 'claude-code'

import type {
  ChildSession,
  DiffView,
  IssueDetail,
  IssueFilter,
  IssueItem,
  IssueList,
  PrCheckResult,
  PrFile,
  PrFiles,
  PrInfo,
  PrList,
  PrListItem,
  PrSnapshot,
  PrTab,
  RefInfo,
  RepoDir,
} from '../types'
import {
  COMMENT_LIMIT,
  ciSummary,
  countChecks,
  createdPrs,
  currentRepo,
  errorText,
  loadFiles,
  loadIssue,
  loadIssues,
  loadList,
  loadPr,
  loadRef,
  newestDir,
  repoDirs,
  sessionIds,
  setWorkDir,
} from './github'
import { LAUNCHER, launcherRow } from './launcher'
import { cutPatch, splitRows } from './split'
import type { Side, SplitRow } from './split'
import { closingNumbers, groupsOf, markOf, parseKey, textRefs, toolRefs, touchedKeys, urlKey } from './track'
import type { Group, Mark, Tracking } from './track'
import { baseName, dirName, statBlocks, treeOrder, treeRows } from './tree'

const PANE = 'pr-pane'
// ペインの下に出す。スクショで、どの版が動いているかが分かる。plugin.json の version と揃える。
const VERSION = '0.9.0'
const TITLE = 'PR・Issue'

// ペインが開いているか。閉じているあいだだけ、デスクトップアプリのプロンプトの上に「開く」ボタンを出す。
const isOpen = atom({ plugin: 'pr-pane', key: 'isOpen' } as const, true as boolean, { shape: 'open-1' })

// ペインを開き、開いているかをエンジンの記録から読み直す。
async function openPane($: Engine, focus = false) {
  try {
    await $.ui.open(focus ? { id: PANE, title: TITLE, focus } : { id: PANE, title: TITLE })
  } finally {
    const isUp = (await $.ui.panes()).some(pane => pane.id === PANE)
    await update($, isOpen, () => isUp)
  }
}
const REFRESH_MS = 30_000
const FILE_PAGE = 50
// 「担当」で、1 回の取り直しで名前を取りに行く issue / PR の数。
const REF_BATCH = 20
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
  shape: 'tab-3',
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

// このセッションが名指しした issue / PR と、サブエージェントが名指しした（か、頼まれた）issue / PR。
// 鍵は小文字の "owner/repo#番号"。
const touched = atom({ plugin: 'pr-pane', key: 'touched' } as const, [] as string[], {
  shape: 'touched-1',
})
const childTouched = atom({ plugin: 'pr-pane', key: 'childTouched' } as const, [] as string[], {
  shape: 'child-touched-1',
})
const branchPr = atom({ plugin: 'pr-pane', key: 'branchPr' } as const, '', { shape: 'branch-pr-1' })
// 今のリポジトリ（小文字の "owner/repo"）。分からなければ ''。
const repoName = atom({ plugin: 'pr-pane', key: 'repo' } as const, '', { shape: 'repo-1' })
const issues = atom({ plugin: 'pr-pane', key: 'issues' } as const, { kind: 'idle' } as IssueList, {
  shape: 'issues-1',
})
const issueFilter = atom({ plugin: 'pr-pane', key: 'issueFilter' } as const, 'open' as IssueFilter, {
  shape: 'issue-filter-1',
})
const issue = atom({ plugin: 'pr-pane', key: 'issue' } as const, null as number | null, {
  shape: 'issue-1',
})
const issueDetail = atom(
  { plugin: 'pr-pane', key: 'issueDetail' } as const,
  { kind: 'idle' } as IssueDetail,
  { shape: 'issue-detail-1' },
)
const refInfo = atom({ plugin: 'pr-pane', key: 'refInfo' } as const, {} as Record<string, RefInfo>, {
  shape: 'ref-info-1',
})
const repoDirList = atom({ plugin: 'pr-pane', key: 'repoDirs' } as const, [] as RepoDir[], {
  shape: 'repo-dirs-1',
})
const repoDir = atom({ plugin: 'pr-pane', key: 'repoDir' } as const, '', { shape: 'repo-dir-1' })

// issue と PR に付ける印。mine はこのセッション、child は子セッション（サブエージェントか、
// create_session で作ったセッション）が扱っているもの。
const MARK: Record<Exclude<Mark, 'other'>, { mark: string; color: string; label: string }> = {
  mine: { mark: '★', color: 'claude', label: 'このセッション' },
  child: { mark: '◆', color: 'suggestion', label: '子セッション' },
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
let isFetchingIssues = false
let isFetchingRefs = false
let fetchingIssue: number | null = null
// 名前を取りに行って失敗した回数。3 回で諦める（読めないリポジトリの番号を取り続けない）。
const refTries = new Map<string, number>()

// 取り直した中身が前と同じなら書かない。書くとペイン全体（開いた差分も）が描き直され、
// クラウドのセッションではそれがまるごとアプリに送られて重い。
// 比べる相手は今の状態そのもの。モジュールの変数に覚えると、セッションが替わって状態が
// 初めの値に戻ったあとも「同じ」と見て書かず、「取得しています」のままになる。
const withoutTime = (value: object) => JSON.stringify({ ...value, fetchedAt: 0 })
const sameButTime = (a: object, b: object) => withoutTime(a) === withoutTime(b)

// GitHub から取る前に、選んであるリポジトリのフォルダを git と gh に伝える。選んだものは状態に
// 持つので、コードを読み直したあとでも合う。
async function useDir($: Engine) {
  setWorkDir(await read($, repoDir))
}

// 作業フォルダの中のリポジトリを調べ、出すリポジトリを決める。選んであるものが無くなっていたら
// （初めてのときも）、いちばん新しいコミットのあるリポジトリにする。
async function findDirs($: Engine) {
  const found = await repoDirs($)
  if (JSON.stringify(await read($, repoDirList)) !== JSON.stringify(found)) await update($, repoDirList, () => found)
  const chosen = await read($, repoDir)
  if (found.some(one => one.dir === chosen)) return
  const pick = found.length <= 1 ? (found[0]?.dir ?? '') : await newestDir($, found)
  if (pick !== chosen) await update($, repoDir, () => pick)
}

async function fetchSnapshot($: Engine): Promise<PrSnapshot> {
  const fetchedAt = Date.now()
  await useDir($)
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
  await useDir($)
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
    await useDir($)
    const got = await loadList($)
    await writeList($, { kind: 'ok', items: got.items, isCut: got.isCut, fetchedAt: Date.now() })
  } catch (error) {
    await writeList($, { kind: 'error', message: errorText(error), fetchedAt: Date.now() })
  } finally {
    isFetchingList = false
  }
}

async function fetchIssues($: Engine) {
  if (isFetchingIssues) return
  isFetchingIssues = true
  try {
    // 取っている間に「開いている / 閉じた」を切り替えたら、切り替えたほうを取り直す。
    for (let round = 0; round < 3; round++) {
      const filter = await read($, issueFilter)
      const now = await read($, issues)
      if (now.kind !== 'ok' || now.filter !== filter) await update($, issues, (): IssueList => ({ kind: 'loading' }))
      let next: IssueList
      try {
        await useDir($)
        const got = await loadIssues($, filter)
        next = { kind: 'ok', filter, items: got.items, isCut: got.isCut, fetchedAt: Date.now() }
      } catch (error) {
        next = { kind: 'error', message: errorText(error), fetchedAt: Date.now() }
      }
      if ((await read($, issueFilter)) !== filter) continue
      if (!sameButTime(await read($, issues), next)) await update($, issues, () => next)
      return
    }
  } finally {
    isFetchingIssues = false
  }
}

async function fetchIssue($: Engine, number: number) {
  if (fetchingIssue === number) return
  fetchingIssue = number
  const now = await read($, issueDetail)
  if (!(now.kind === 'ok' && now.number === number)) {
    await update($, issueDetail, (): IssueDetail => ({ kind: 'loading', number }))
  }
  let next: IssueDetail
  try {
    await useDir($)
    const got = await loadIssue($, number)
    next = { kind: 'ok', number, issue: got.issue, comments: got.comments, fetchedAt: Date.now() }
  } catch (error) {
    next = { kind: 'error', number, message: errorText(error), fetchedAt: Date.now() }
  } finally {
    if (fetchingIssue === number) fetchingIssue = null
  }
  // 取っている間に別の issue を選んでいたら、書かない。
  if ((await read($, issue)) !== number) return
  if (!sameButTime(await read($, issueDetail), next)) await update($, issueDetail, () => next)
}

// 作った PR の鍵は GitHub の綴りのまま持っている（前の版から）。突き合わせるときに小文字にする。
async function readTracking($: Engine): Promise<Tracking> {
  const lower = (keys: readonly string[]) => keys.map(key => key.toLowerCase())
  const branch = await read($, branchPr)
  return {
    mine: [...lower(await read($, created)), ...(await read($, touched)), ...(branch !== '' ? [branch] : [])],
    agents: [...lower(await read($, childCreated)), ...(await read($, childTouched))],
    children: await read($, children),
  }
}

// 一覧の PR に、今出している PR を足す。一覧をまだ取っていなくても、今の PR の印と
// 「Closes #12」は分かる。
function withShown(items: readonly PrListItem[], snap: PrSnapshot): PrListItem[] {
  if (snap.kind !== 'ok' || items.some(item => item.number === snap.pr.number)) return [...items]
  const pr = snap.pr
  return [
    ...items,
    {
      number: pr.number,
      title: pr.title,
      url: pr.url,
      head: pr.head,
      author: '',
      isDraft: pr.isDraft,
      reviewDecision: pr.reviewDecision,
      ci: ciSummary(pr.checks),
      checks: countChecks(pr.checks),
      sessions: sessionIds(pr.body),
      closes: closingNumbers(pr.body),
    },
  ]
}

// 「担当」に出す issue / PR のうち、一覧に無いもの（閉じたもの・一覧に入りきらないもの）の
// 名前と状態を取る。閉じたものと無いものは変わらないので、一度取ったら取り直さない。
async function fetchRefs($: Engine, force: boolean) {
  if (isFetchingRefs) return
  isFetchingRefs = true
  try {
    const prState = await read($, list)
    const prs = withShown(prState.kind === 'ok' ? prState.items : [], await read($, snapshot))
    const issueState = await read($, issues)
    const listed = new Set([
      ...(prState.kind === 'ok' ? prState.items.map(item => urlKey(item.url)) : []),
      ...(issueState.kind === 'ok' ? issueState.items.map(item => urlKey(item.url)) : []),
    ])
    const known = await read($, refInfo)
    const found: Record<string, RefInfo> = {}
    await useDir($)
    let fetched = 0
    for (const key of new Set(groupsOf(await readTracking($), prs).flatMap(group => group.keys))) {
      if (listed.has(key)) continue
      const have = known[key]
      if (have && !force && (have.kind === 'missing' || have.state !== 'OPEN')) continue
      if (!have && (refTries.get(key) ?? 0) >= 3) continue
      const ref = parseKey(key)
      const [owner, name] = ref?.repo.split('/') ?? []
      if (!ref || !owner || !name) continue
      if (fetched++ >= REF_BATCH) break
      try {
        found[key] = await loadRef($, { owner, name }, ref.number)
      } catch {
        refTries.set(key, (refTries.get(key) ?? 0) + 1)
      }
    }
    const changed = Object.keys(found).filter(key => JSON.stringify(known[key]) !== JSON.stringify(found[key]))
    if (changed.length > 0) await update($, refInfo, now => ({ ...now, ...found }))
  } catch {
    // 名前が取れなくても、番号は出る。次の取り直しに任せる。
  } finally {
    isFetchingRefs = false
  }
}

// タブごとに、そのタブが出すものを取る。
async function fetchForTab($: Engine, current: PrTab, force: boolean) {
  if (current === 'list') await fetchList($)
  if (current === 'issues') {
    // PR の一覧は、issue に「対応する PR」と印を出すのに使う。
    await Promise.all([fetchIssues($), fetchList($)])
    const chosen = await read($, issue)
    if (chosen !== null) await fetchIssue($, chosen)
  }
  if (current === 'sessions') {
    await Promise.all([fetchList($), (await read($, issueFilter)) === 'open' ? fetchIssues($) : undefined])
    await fetchRefs($, force)
  }
  const snap = await read($, snapshot)
  if (current === 'diff' && snap.kind === 'ok') await fetchFiles($, snap.pr, force)
}

async function refresh($: Engine, force = false) {
  if (isRefreshing) return
  isRefreshing = true
  try {
    await findDirs($)
    await useDir($)
    const repo = await currentRepo($)
    const name = repo ? `${repo.owner}/${repo.name}`.toLowerCase() : ''
    if ((await read($, repoName)) !== name) await update($, repoName, () => name)
    const next = await fetchSnapshot($)
    if (!sameButTime(await read($, snapshot), next)) await update($, snapshot, () => next)
    // 今のブランチの PR は、このセッションが扱っているものに数える。取れなかったときは前のまま。
    if ((await read($, selected)) === null && next.kind !== 'error' && next.kind !== 'loading') {
      const key = next.kind === 'ok' ? urlKey(next.pr.url) : ''
      if ((await read($, branchPr)) !== key) await update($, branchPr, () => key)
    }
    await fetchForTab($, await read($, tab), force)
  } catch {
    // 待たずに呼ぶ場所が多い。ここで投げると拾う相手がいないので、次の取り直しに任せる。
  } finally {
    isRefreshing = false
  }
}

async function showTab($: Engine, to: PrTab) {
  await update($, tab, () => to)
  await fetchForTab($, to, false)
}

// null は issue の一覧に戻る。
async function chooseIssue($: Engine, number: number | null) {
  await update($, issue, () => number)
  await update($, tab, () => 'issues' as PrTab)
  if (number !== null) await fetchIssue($, number)
}

async function showIssues($: Engine, filter: IssueFilter) {
  await update($, issueFilter, () => filter)
  await fetchIssues($)
}

// プロンプトや道具の呼び出しが名指しした issue / PR を覚える。増えたら true。
// 状態の名前は、検証が読めるようにその場に書く（引数で渡さない）。
const merged = (keys: string[]) => (now: string[]) => [...now, ...keys.filter(key => !now.includes(key))]

async function noteMine($: Engine, keys: string[]) {
  const now = await read($, touched)
  if (keys.every(key => now.includes(key))) return false
  await update($, touched, merged(keys))
  return true
}

async function noteChild($: Engine, keys: string[]) {
  const now = await read($, childTouched)
  if (keys.every(key => now.includes(key))) return false
  await update($, childTouched, merged(keys))
  return true
}

// リポジトリの書かれていない番号（#12）は、今のリポジトリのものとして読む。
async function keysOf($: Engine, seen: { refs: { repo: string; number: number }[]; numbers: number[] }) {
  if (seen.refs.length === 0 && seen.numbers.length === 0) return []
  await useDir($)
  const repo = seen.numbers.length > 0 ? await currentRepo($) : null
  return touchedKeys(seen, repo ? `${repo.owner}/${repo.name}` : '')
}

async function choose($: Engine, number: number | null) {
  await update($, selected, () => number)
  await update($, snapshot, (): PrSnapshot => ({ kind: 'loading' }))
  await update($, tab, () => 'summary' as PrTab)
  await refresh($)
}

// 出すリポジトリを替える。前のリポジトリの PR・issue・差分を残さない。
async function chooseDir($: Engine, dir: string) {
  if ((await read($, repoDir)) === dir) return
  await update($, repoDir, () => dir)
  await update($, selected, () => null)
  await update($, issue, () => null)
  await update($, focused, () => null)
  await update($, snapshot, (): PrSnapshot => ({ kind: 'loading' }))
  await update($, list, (): PrList => ({ kind: 'idle' }))
  await update($, issues, (): IssueList => ({ kind: 'idle' }))
  await update($, issueDetail, (): IssueDetail => ({ kind: 'idle' }))
  await update($, files, (): PrFiles => ({ kind: 'idle' }))
  await refresh($, true)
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
  await update($, issue, () => null)
  await update($, issueFilter, () => 'open' as IssueFilter)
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

// 上のタブは 3 つ。list は PR の一覧、issues は issue の一覧、sessions はこのセッションと子セッションが
// 扱っているもの。
const TOP_TABS: PrTab[] = ['list', 'issues', 'sessions']
// PR を 1 つ選んだ先のタブ。summary は状態・CI・説明、diff は差分。一覧で PR を押すと summary が開く。
const PR_TABS: PrTab[] = ['summary', 'diff']

const TAB_LABEL: Record<PrTab, string> = {
  list: 'PR',
  issues: 'Issue',
  sessions: '担当',
  summary: '概要',
  diff: '差分',
}

const isPrView = (one: PrTab) => PR_TABS.includes(one)
// PR を選んだ先にいるあいだも、上のタブは PR を選んだままに見せる。
const topOf = (one: PrTab): PrTab => (isPrView(one) ? 'list' : one)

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
    // ほかの mod と「開く」ボタンを 1 行にまとめるために、この仕組みを持っていることを書いておく。
    void Promise.resolve($.state.set({ plugin: 'pr-pane', key: 'launcher' }, LAUNCHER)).catch(() => undefined)
    // 画面がまだ付いていないと断られるが、付いたときに出るので気にしない。
    void openPane($).catch(() => undefined)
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

  // デスクトップアプリで、会話の上を右クリックしたメニューから開けるようにする（/pr-pane と打たなくてよい）。
  // クラウドのセッションでは、アプリがこのメニューを mod に聞かないので出ない。そこでは下のボタンを使う。
  on('ui.render', { component: 'ContextMenu' }, ($, e) => {
    const { Button, Text } = $.ui.resolve(e)

    return (
      <Button key="open-pr-pane" onPress={() => void openPane($, true).then(() => { void refresh($) }).catch(() => undefined)}>
        PR のペインを開く <Text dimColor>今のブランチの PR と issue</Text>
      </Button>
    )
  })

  // ペインを閉じているあいだ、デスクトップアプリのプロンプトのすぐ上に「開く」ボタンを出す。
  // ほかの mod（pr-pane・context-pane・storybook-pane）も入っていれば、どれか 1 つが、閉じているペインのボタンを 1 行に並べる。
  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (e.surface !== 'desktop' || e.props.hasSurvey) return next(e)
    const row = await launcherRow($, $.ui.resolve(e), 'pr-pane', await read($, isOpen), () => {
      void openPane($, true).then(() => { void refresh($) }).catch(() => undefined)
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

  on('command.run', { command: 'pr-pane' }, async $ => {
    await openPane($)
    void refresh($)

    return { text: 'PR のペインを開きました。' }
  })

  // プロンプトが名指しした issue / PR（URL か #12）を、このセッションが扱っているものに数える。
  // 見ているだけで、プロンプトはそのまま通す。スラッシュコマンドの行は読まない。
  on('prompt.submit', async ($, e, next) => {
    if (!e.command) {
      void keysOf($, textRefs(e.text))
        .then(keys => noteMine($, keys))
        .then(isNew => (isNew ? refresh($) : undefined))
        .catch(() => undefined)
    }

    return next(e)
  })

  // push や PR の作成のすぐあとは、30 秒を待たずに取り直す。道具の呼び出しが名指しした issue / PR を、
  // このセッション（サブエージェントの中なら子セッション）が扱っているものとして覚える。
  // { tool: 'Bash' } で絞ると、MCP の道具が多い環境で型が深くなりすぎて tsc が止まる。
  on('tool.call', async ($, e, next) => {
    const ran = await next(e)
    // ここから下は見ているだけ。何が投げても、道具の結果はそのまま返す。
    try {
      const input = e as unknown as Record<string, unknown>
      const command = e.tool === 'Bash' ? input.command : undefined
      const isBashCreate = typeof command === 'string' && /\bgh\s+pr\s+create\b/.test(command)
      const isMcpCreate = /create_pull_request$/.test(e.tool)
      const answer = 'result' in ran ? (ran as { text?: string; result?: unknown }) : null
      const text = answer ? `${answer.text ?? ''}\n${JSON.stringify(answer.result ?? '')}` : ''
      // サブエージェントの道具の呼び出しには agentId が付く。
      const isInAgent = typeof input.agentId === 'string' && input.agentId !== ''
      let isNew = false

      if ((isBashCreate || isMcpCreate) && answer) {
        const keys = createdPrs(text).map(f => `${f.repo}#${f.number}`)
        if (keys.length > 0) {
          if (isInAgent) await update($, childCreated, merged(keys))
          else await update($, created, merged(keys))
        }
      }
      if (answer) {
        const keys = await keysOf($, toolRefs(e.tool, input, text))
        isNew = isInAgent ? await noteChild($, keys) : await noteMine($, keys)
        // サブエージェントに頼んだ文が名指しした issue / PR は、子セッションが扱っているものに数える。
        if (e.tool === 'Agent' && typeof input.prompt === 'string') {
          isNew = (await noteChild($, await keysOf($, textRefs(input.prompt)))) || isNew
        }
      }
      // 子セッションを作ったら、その ID・push 先のブランチ・頼んだ文が名指しした issue / PR を覚える。
      // 子の PR の本文には https://claude.ai/code/session_… が入るので、一覧ではそれで見分ける。
      if (/(^|__)create_session$/.test(e.tool) && answer) {
        const id = sessionIds(text)[0]
        const branch = typeof input.outcome_branch === 'string' ? input.outcome_branch : ''
        const title = typeof input.title === 'string' ? input.title : ''
        const refs = typeof input.prompt === 'string' ? await keysOf($, textRefs(input.prompt)) : []
        if (id) {
          await update($, children, now => (now.some(c => c.id === id) ? now : [...now, { id, branch, title, refs }]))
          isNew = true
        }
      }
      // あとから子セッションに送った文も読む。
      if (/(^|__)send_message$/.test(e.tool) && answer && typeof input.message === 'string') {
        const id = sessionIds(String(input.session_id ?? ''))[0]
        const refs = await keysOf($, textRefs(input.message))
        const child = (await read($, children)).find(c => c.id === id)
        if (child && refs.some(key => !(child.refs ?? []).includes(key))) {
          await update($, children, now =>
            now.map(c => (c.id === id ? { ...c, refs: [...new Set([...(c.refs ?? []), ...refs])] } : c)),
          )
          isNew = true
        }
      }
      if (
        isNew ||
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
      // 道具の呼び出しとプロンプトで見たものを信じる。本文のセッションの URL は、子セッションを
      // 見分けるためだけに使う（環境は読まない。読めない・答えないエンジンでペインを止めないため）。
      const prState = await read($, list)
      const prItems = withShown(prState.kind === 'ok' ? prState.items : [], snap)
      const groups: Group[] = groupsOf(await readTracking($), prItems)
      const markFor = (url: string): Mark => markOf(urlKey(url), groups)
      const badge = (mark: Mark) => {
        if (mark === 'other') return ''
        const { mark: sign, color } = MARK[mark]
        return <Text color={color}>{sign} </Text>
      }
      // 見出しの下に出す 1 行。
      const markLine = (mark: Mark, what: string) => {
        if (mark === 'other') return null
        const { mark: sign, color, label } = MARK[mark]
        return (
          <Text color={color}>
            {sign} {label}が扱っている {what}
          </Text>
        )
      }
      const divider = (label: string) => (
        <Box marginTop={1}>
          <Text dimColor>── {label} ──</Text>
        </Box>
      )
      // その issue を閉じると書いている、開いている PR。
      const prsFor = (issueUrl: string) => {
        const key = urlKey(issueUrl)
        return prItems.filter(pr => {
          const at = parseKey(urlKey(pr.url))
          return at !== null && (pr.closes ?? []).some(n => `${at.repo}#${n}` === key)
        })
      }

      const refreshButton = (
        <Button key="refresh" plain onPress={() => refresh($, true)}>
          更新
        </Button>
      )

      const tabRow = (ones: PrTab[], isOn: (one: PrTab) => boolean, marginTop: number) => (
        <Box flexDirection="row" gap={2} marginTop={marginTop}>
          {ones.map(one => (
            <Button key={`tab-${one}`} plain dimColor={!isOn(one)} onPress={() => showTab($, one)}>
              {isOn(one) ? `[${TAB_LABEL[one]}]` : TAB_LABEL[one]}
            </Button>
          ))}
        </Box>
      )
      // リポジトリを 2 つ以上載せたセッションでは、いちばん上で出すリポジトリを選ぶ。
      const dirs = await read($, repoDirList)
      const dirNow = await read($, repoDir)
      const repoRow = dirs.length > 1 && (
        <Box flexDirection="row" gap={2} marginBottom={1}>
          {dirs.map(one => (
            <Button key={`repo:${one.dir}`} plain dimColor={one.dir !== dirNow} onPress={() => chooseDir($, one.dir)}>
              {one.dir === dirNow ? `[${one.repo}]` : one.repo}
            </Button>
          ))}
        </Box>
      )
      // 上のタブ。PR を選んだ先（概要・差分）にいるときに PR を押すと、一覧に戻る。
      const tabs = tabRow(TOP_TABS, one => one === topOf(current), 0)
      // PR を選んだ先のタブ。
      const prTabs = tabRow(PR_TABS, one => one === current, 1)

      const header = () => {
        if (snap.kind === 'loading') return <Text dimColor>PR を取得しています…</Text>
        if (snap.kind === 'ok') {
          return (
            <Box flexDirection="column">
              <Link href={snap.pr.url}>
                #{snap.pr.number} {snap.pr.title}
              </Link>
              {markLine(markFor(snap.pr.url), 'PR')}
            </Box>
          )
        }
        if (snap.kind === 'none') return <Text>このブランチの PR はまだありません。</Text>
        return <Text color="error">PR を取得できませんでした</Text>
      }

      // PR を選んだ先の、いちばん上の行。一覧へ戻る道と、一覧で選んだ PR を見ているときは
      // 今のブランチの PR へ戻る道。
      const backRow = (
        <Box flexDirection="row" gap={2} marginTop={1}>
          <Button key="back-list" plain dimColor onPress={() => showTab($, 'list')}>
            ← PR の一覧
          </Button>
          {chosen !== null && (
            <Button key="back-current" plain dimColor onPress={() => choose($, null)}>
              今のブランチの PR へ
            </Button>
          )}
        </Box>
      )

      // 今の PR が要るタブで、PR が取れていないときに出す。
      const missing = (): JSX.Element | null => {
        if (snap.kind === 'none') {
          return (
            <Box flexDirection="column">
              {snap.branch !== '' && <Text dimColor>ブランチ: {snap.branch}</Text>}
              <Text dimColor>ほかの PR は「← PR の一覧」から開けます。</Text>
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
        const state = prState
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
        // このセッション、子セッションが扱っている PR の順に先に並べる。中の順は GitHub の返した順
        // （新しい順）のまま。
        const marks = new Map(state.items.map(item => [item.number, markFor(item.url)]))
        const mine = state.items.filter(item => marks.get(item.number) === 'mine')
        const fromChildren = state.items.filter(item => marks.get(item.number) === 'child')
        const others = state.items.filter(item => marks.get(item.number) === 'other')
        const counts = [
          mine.length > 0 ? `★ このセッション ${mine.length} 件` : '',
          fromChildren.length > 0 ? `◆ 子セッション ${fromChildren.length} 件` : '',
        ].filter(Boolean)
        // 1 件は 2 行。上は横並びの Box で、押せるのは番号と題だけにする。今出している PR の ●、
        // ★ ◆、CI の印は、ボタンの外の Text に置く（アプリはボタンの中の Text に色を付けない）。
        // 2 行とも一覧の列にじかに並べ、印の Text を 4 段目までに収める。
        // CI の印は、チェックをまとめた結果（1 つでも失敗なら ✗、走っていれば …、全部通れば ✓）。
        // チェックの無い PR には印を出さない。下の行に、結果ごとの数を出す。
        const row = (item: (typeof state.items)[number], mark: Mark) => {
          const ci = CHECK_MARK[item.ci]
          const review = REVIEW_LABEL[item.reviewDecision]
          const { success, failure, pending } = item.checks
          return [
            <Box flexDirection="row" gap={1} marginTop={1}>
              {item.number === shownNumber && <Text>●</Text>}
              {mark !== 'other' && <Text color={MARK[mark].color}>{MARK[mark].mark}</Text>}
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
            {mine.length > 0 && divider('★ このセッションが扱っている PR')}
            {mine.flatMap(item => row(item, 'mine'))}
            {fromChildren.length > 0 && divider('◆ 子セッションが扱っている PR')}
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

      const dateText = (iso: string) => iso.slice(0, 10)

      const issueRow = (item: IssueItem, mark: Mark) => {
        const linked = prsFor(item.url)
        const facts = [
          item.labels.join(', '),
          item.author,
          item.assignees.length > 0 ? `担当 ${item.assignees.join(', ')}` : '',
          item.comments > 0 ? `コメント ${item.comments}` : '',
          linked.length > 0 ? `PR ${linked.map(pr => `#${pr.number}`).join(' ')} が対応` : '',
        ].filter(Boolean)
        return (
          <Box flexDirection="column" marginTop={1}>
            <Button key={`issue:${item.number}`} plain onPress={() => chooseIssue($, item.number)}>
              {badge(mark)}#{item.number} {item.title}
            </Button>
            {facts.length > 0 && (
              <Text dimColor wrap="truncate-end">
                {facts.join(' · ')}
              </Text>
            )}
          </Box>
        )
      }

      const issueList = async (): Promise<JSX.Element> => {
        const filter = await read($, issueFilter)
        const state = await read($, issues)
        const word = filter === 'open' ? '開いている' : '閉じた'
        const filterButton = (to: IssueFilter, label: string) => (
          <Button key={`issues-${to}`} plain dimColor={filter !== to} onPress={() => showIssues($, to)}>
            {filter === to ? `[${label}]` : label}
          </Button>
        )
        const filters = (
          <Box flexDirection="row" gap={2}>
            {filterButton('open', '開いている')}
            {filterButton('closed', '閉じた')}
          </Box>
        )
        if (state.kind === 'error') {
          return (
            <Box flexDirection="column">
              {filters}
              <Text color="error">issue の一覧を取得できませんでした</Text>
              <Text dimColor wrap="wrap">
                {state.message}
              </Text>
            </Box>
          )
        }
        if (state.kind !== 'ok' || state.filter !== filter) {
          return (
            <Box flexDirection="column">
              {filters}
              <Text dimColor>issue の一覧を取得しています…</Text>
            </Box>
          )
        }
        if (state.items.length === 0) {
          return (
            <Box flexDirection="column">
              {filters}
              <Text dimColor>{word} issue はありません。</Text>
            </Box>
          )
        }
        // PR の一覧と同じく、このセッション、子セッションが扱っている issue の順に先に並べる。
        const marks = new Map(state.items.map(item => [item.number, markFor(item.url)]))
        const mine = state.items.filter(item => marks.get(item.number) === 'mine')
        const fromChildren = state.items.filter(item => marks.get(item.number) === 'child')
        const others = state.items.filter(item => marks.get(item.number) === 'other')
        const counts = [
          mine.length > 0 ? `★ このセッション ${mine.length} 件` : '',
          fromChildren.length > 0 ? `◆ 子セッション ${fromChildren.length} 件` : '',
        ].filter(Boolean)
        return (
          <Box flexDirection="column">
            {filters}
            <Text dimColor>
              {word} issue {state.items.length} 件
              {counts.length > 0 ? `（${counts.join('・')}）` : ''}。押すとその issue を開く
            </Text>
            {state.isCut && <Text color="warning">多すぎるため、新しいほうの一部だけ出しています。</Text>}
            {mine.length > 0 && divider('★ このセッションが扱っている issue')}
            {mine.map(item => issueRow(item, 'mine'))}
            {fromChildren.length > 0 && divider('◆ 子セッションが扱っている issue')}
            {fromChildren.map(item => issueRow(item, 'child'))}
            {counts.length > 0 && others.length > 0 && divider('ほかの issue')}
            {others.map(item => issueRow(item, 'other'))}
          </Box>
        )
      }

      // 選んだ issue。差分と同じく、いちばん外の列にじかに並べる（本文とコメントを浅く保つ）。
      const issueView = async (number: number): Promise<Shown> => {
        const state = await read($, issueDetail)
        const back = (
          <Box marginTop={1}>
            <Button key="back-issues" plain dimColor onPress={() => chooseIssue($, null)}>
              ← issue の一覧に戻る
            </Button>
          </Box>
        )
        if (state.kind === 'error' && state.number === number) {
          return [
            back,
            <Text color="error">issue #{number} を取得できませんでした</Text>,
            <Text dimColor wrap="wrap">
              {state.message}
            </Text>,
          ]
        }
        if (state.kind !== 'ok' || state.number !== number) {
          return [back, <Text dimColor>issue #{number} を取得しています…</Text>]
        }
        const { issue: one, comments } = state
        const text = stripComments(one.body)
        const total = Math.max(one.comments, comments.length)
        return [
          back,
          <Link href={one.url}>
            #{one.number} {one.title}
          </Link>,
          <Box flexDirection="row" gap={1}>
            <Text bold color={one.state === 'OPEN' ? 'success' : 'merged'}>
              {one.state === 'OPEN' ? 'Open' : 'Closed'}
            </Text>
            <Text dimColor>{[one.author, dateText(one.createdAt)].filter(Boolean).join(' · ')}</Text>
          </Box>,
          markLine(markFor(one.url), 'issue') ?? false,
          one.labels.length > 0 && (
            <Text dimColor wrap="wrap">
              ラベル: {one.labels.join(', ')}
            </Text>
          ),
          one.assignees.length > 0 && (
            <Text dimColor wrap="wrap">
              担当: {one.assignees.join(', ')}
            </Text>
          ),
          ...prsFor(one.url).map(pr => (
            <Button key={`issue-pr:${pr.number}`} plain onPress={() => choose($, pr.number)}>
              → 対応する PR #{pr.number} {pr.title}
            </Button>
          )),
          <Box flexDirection="column" marginTop={1}>
            {text === '' ? <Text dimColor>説明はありません。</Text> : <Markdown text={text} />}
          </Box>,
          <Box marginTop={1}>
            <Text bold>コメント {total} 件</Text>
          </Box>,
          total > comments.length && (
            <Text dimColor>
              新しいほうの {comments.length} 件（{COMMENT_LIMIT} 件まで）。ほかは GitHub で。
            </Text>
          ),
          ...comments.flatMap(comment => [
            <Box marginTop={1}>
              <Text dimColor>{[comment.author, dateText(comment.createdAt)].filter(Boolean).join(' · ')}</Text>
            </Box>,
            comment.body.trim() === '' ? <Text dimColor>（本文なし）</Text> : <Markdown text={comment.body} />,
          ]),
        ]
      }

      // このセッションと子セッションが扱っている issue / PR を、まとまりごとに出す。
      const sessionsTab = async (): Promise<JSX.Element> => {
        type Known = { title: string; url: string; isPr: boolean; state: 'OPEN' | 'CLOSED' | 'MERGED' }
        const repo = await read($, repoName)
        const infos = await read($, refInfo)
        const issueState = await read($, issues)
        const detail = await read($, issueDetail)
        // 名前と状態は、新しく取ったものを後から重ねる。
        const known = new Map<string, Known>()
        for (const [key, info] of Object.entries(infos)) if (info.kind === 'ok') known.set(key, info)
        if (detail.kind === 'ok') {
          const { title, url, state } = detail.issue
          known.set(urlKey(url), { title, url, isPr: false, state })
        }
        if (issueState.kind === 'ok') {
          for (const { title, url, state } of issueState.items) known.set(urlKey(url), { title, url, isPr: false, state })
        }
        for (const { title, url } of prItems) known.set(urlKey(url), { title, url, isPr: true, state: 'OPEN' })
        if (snap.kind === 'ok') {
          const { title, url, state } = snap.pr
          known.set(urlKey(url), { title, url, isPr: true, state })
        }
        const STATE_NOTE: Record<Known['state'], string> = { OPEN: '', CLOSED: ' · Closed', MERGED: ' · Merged' }

        const item = (group: string, key: string): JSX.Element | null => {
          const at = parseKey(key)
          if (!at) return null
          const info = known.get(key)
          const isHere = at.repo === repo
          const name = isHere ? `#${at.number}` : `${at.repo}#${at.number}`
          if (!info) {
            // 今のリポジトリに無い番号は、#12 と書いただけの別のもの。出さない。
            if (isHere && infos[key]?.kind === 'missing') return null
            return <Link href={`https://github.com/${at.repo}/issues/${at.number}`}>{name}</Link>
          }
          const label = `${info.isPr ? 'PR' : 'Issue'} ${name} ${info.title}${STATE_NOTE[info.state]}`
          if (!isHere) return <Link href={info.url}>{label}</Link>
          return (
            <Button
              key={`ref:${group}:${key}`}
              plain
              onPress={() => (info.isPr ? choose($, at.number) : chooseIssue($, at.number))}
            >
              {label}
            </Button>
          )
        }

        const out: JSX.Element[] = []
        for (const group of groups) {
          const id = group.kind === 'child' ? (group.child?.id ?? '') : group.kind
          const rows = group.keys.map(key => item(id, key)).filter((row): row is JSX.Element => row !== null)
          if (group.kind === 'mine') {
            out.push(<Text color={MARK.mine.color}>★ このセッション（{rows.length} 件）</Text>)
            if (rows.length === 0) {
              out.push(
                <Text dimColor wrap="wrap">
                  まだありません。issue や PR を番号か URL で名指しして読む・書く・作る・頼むと、ここに出ます。
                </Text>,
              )
            }
          } else if (group.kind === 'agents') {
            if (rows.length === 0) continue
            out.push(
              <Box marginTop={1}>
                <Text color={MARK.child.color}>◆ サブエージェント（{rows.length} 件）</Text>
              </Box>,
            )
          } else {
            const child = group.child
            if (!child) continue
            out.push(
              <Box flexDirection="column" marginTop={1}>
                <Text color={MARK.child.color}>
                  ◆ 子セッション {child.title || child.id.slice(0, 8)}（{rows.length} 件）
                </Text>
                <Link href={`https://claude.ai/code/session_${child.id}`}>セッションを開く</Link>
                {child.branch !== '' && <Text dimColor>ブランチ {child.branch}</Text>}
              </Box>,
            )
            if (rows.length === 0) out.push(<Text dimColor>まだありません。PR ができると、ここに出ます。</Text>)
          }
          out.push(...rows)
        }
        return <Box flexDirection="column">{out}</Box>
      }

      const content = async (): Promise<Shown> => {
        if (current === 'list') return prList()
        if (current === 'issues') {
          const chosenIssue = await read($, issue)
          return chosenIssue === null ? issueList() : issueView(chosenIssue)
        }
        if (current === 'sessions') return sessionsTab()
        if (snap.kind !== 'ok') return missing()
        if (current === 'diff') return diff(snap.pr)
        // 概要: 状態と CI の下に、説明（PR の本文）を続ける。どれも、いちばん外の列にじかに並べる。
        return [
          <Box flexDirection="column" marginTop={1}>
            {summary(snap.pr)}
          </Box>,
          divider('説明'),
          body(snap.pr),
        ]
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
          {repoRow}
          {tabs}
          {isPrView(current) && backRow}
          {isPrView(current) && header()}
          {isPrView(current) && snap.kind === 'ok' && prTabs}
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
