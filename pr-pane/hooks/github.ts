// PR を GitHub から取る。順に試す。
// 1. gh pr（GraphQL）: 手元。レビューの判定まで取れる
// 2. gh api（REST）: クラウドのコンテナ。中継が GraphQL を断り、REST だけ通す
// 3. GitHub MCP: gh が無い場所
import type { EngineInterface as Engine } from 'claude-code'

import type { PrCheck, PrCheckCounts, PrCheckResult, PrFile, PrInfo, PrListItem } from '../types'

export const PATCH_LIMIT = 20_000
// 一覧は開いている PR を全部出す。MCP で取るときだけ、ページを回しすぎないよう上限を置く。
const LIST_LIMIT = 1000
// REST と MCP の一覧には CI が無いので、PR ごとにチェックを取りに行く。上からこの件数まで、
// 一度にこの数ずつ。終わっているチェックは、この時間は取り直さない（30 秒ごとの取り直しで
// PR の数だけ gh を起こさないため）。
const CI_LIST_LIMIT = 30
const CI_BATCH = 6
const CI_KEEP_MS = 5 * 60_000

// デスクトップアプリから起動すると PATH に Homebrew が入らないことがある。
const GH_CANDIDATES = ['gh', '/opt/homebrew/bin/gh', '/usr/local/bin/gh']
// クラウドセッションは github、手元のプラグイン版は plugin:github:github で出ている。
const MCP_SERVERS = ['github', 'plugin:github:github']

const PR_FIELDS = [
  'number',
  'title',
  'url',
  'body',
  'state',
  'isDraft',
  'headRefName',
  'headRefOid',
  'baseRefName',
  'additions',
  'deletions',
  'changedFiles',
  'reviewDecision',
  'mergeStateStatus',
  'statusCheckRollup',
].join(',')

const LIST_FIELDS = [
  'number',
  'title',
  'url',
  'headRefName',
  'author',
  'isDraft',
  'reviewDecision',
  'statusCheckRollup',
  'body',
].join(',')

export const errorText = (error: unknown) =>
  error instanceof Error ? error.message : String(error)

// この取り方がこの場所で使えない（gh が無い・ログインしていない・中継が断った）。次の取り方を試す。
class Unusable extends Error {}

const UNUSABLE =
  /gh auth login|not logged in|authentication|bad credentials|HTTP 40[13]|forbidden|graphql|none of the git remotes|could not determine|not a git repository/i

type Ran = { exitCode: number; stdout: string; stderr: string; isStdoutTruncated: boolean }

async function runGh($: Engine, args: string[], timeoutMs = 20_000): Promise<Ran> {
  let lastError: unknown
  for (const gh of GH_CANDIDATES) {
    try {
      return await $.process.run([gh, ...args], { timeoutMs })
    } catch (error) {
      lastError = error
    }
  }
  throw new Unusable(`gh を起動できません: ${errorText(lastError)}`)
}

const firstLine = (ran: Ran) => ran.stderr.trim().split('\n')[0] || `gh が ${ran.exitCode} で終了`

function ghFailure(ran: Ran) {
  const message = firstLine(ran)
  return UNUSABLE.test(ran.stderr) ? new Unusable(message) : new Error(message)
}

async function git($: Engine, args: string[]) {
  return $.process
    .run(['git', ...args], { timeoutMs: 10_000 })
    .then((r: { exitCode: number; stdout: string }) => (r.exitCode === 0 ? r.stdout.trim() : ''))
    .catch(() => '')
}

export async function currentBranch($: Engine) {
  return git($, ['branch', '--show-current'])
}

export type Repo = { owner: string; name: string }

// git@github.com:o/r.git・https://github.com/o/r・クラウドの中継（http://…/git/o/r）のどれも末尾の 2 つで決まる。
export function parseRemote(url: string): Repo | null {
  const m = /[:/]([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/.exec(url.trim())
  const owner = m?.[1]
  const name = m?.[2]
  return owner && name ? { owner, name } : null
}

export async function currentRepo($: Engine) {
  return parseRemote(await git($, ['remote', 'get-url', 'origin']))
}

const repoArgs = (repo: Repo | null) => (repo ? ['-R', `${repo.owner}/${repo.name}`] : [])

const needRepo = (repo: Repo | null): Repo => {
  if (!repo) throw new Unusable('リポジトリの場所（git remote の origin）が分かりません')
  return repo
}

// 使えない取り方は飛ばし、使える取り方の答えか失敗を返す。どれも使えなければ理由を並べる。
async function firstUsable<T>(ways: { name: string; run: () => Promise<T> }[]): Promise<T> {
  const reasons: string[] = []
  for (const way of ways) {
    try {
      return await way.run()
    } catch (error) {
      if (!(error instanceof Unusable)) throw error
      reasons.push(`${way.name}: ${error.message}`)
    }
  }
  throw new Error(`GitHub から取れません（${reasons.join(' / ')}）`)
}

type Json = Record<string, unknown>

async function restGet($: Engine, path: string): Promise<unknown> {
  const ran = await runGh($, ['api', path])
  if (ran.exitCode !== 0) throw ghFailure(ran)
  return JSON.parse(ran.stdout)
}

// 1 行に 1 つの JSON（gh api --paginate --jq）を読む。出力が 4 MiB で切られたら、切れた最後の行を捨てる。
function jsonLines(stdout: string, isCut: boolean): Json[] {
  const lines = stdout.split('\n').filter(line => line.trim() !== '')
  if (isCut) lines.pop()
  return lines.map(line => JSON.parse(line) as Json)
}

async function restPages($: Engine, path: string, jq: string, timeoutMs = 120_000) {
  const ran = await runGh($, ['api', path, '--paginate', '--jq', jq], timeoutMs)
  if (ran.exitCode !== 0) throw ghFailure(ran)
  return { rows: jsonLines(ran.stdout, ran.isStdoutTruncated), isCut: ran.isStdoutTruncated }
}

async function mcpJson($: Engine, tool: string, args: Json): Promise<unknown> {
  let lastError: unknown
  for (const server of MCP_SERVERS) {
    try {
      const result = await $.mcp.call(server, tool, args)
      const text = result.content
        .map(block => (block.type === 'text' ? block.text : ''))
        .join('')
      if (result.isError) throw new Error(text.split('\n')[0] || `${tool} が失敗`)
      return JSON.parse(text)
    } catch (error) {
      lastError = error
    }
  }
  throw new Unusable(errorText(lastError))
}

// MCP は配列をそのまま返すことも、{ check_runs: [...] } のように包んで返すこともある。
function asArray(value: unknown): Json[] {
  if (Array.isArray(value)) return value as Json[]
  if (value && typeof value === 'object') {
    for (const key of ['check_runs', 'items', 'pull_requests', 'files']) {
      const inner = (value as Json)[key]
      if (Array.isArray(inner)) return inner as Json[]
    }
  }
  return []
}

const obj = (value: unknown): Json => (value && typeof value === 'object' ? (value as Json) : {})

type RawCheck = {
  __typename?: string
  name?: string
  context?: string
  status?: string
  conclusion?: string | null
  state?: string
  detailsUrl?: string
  targetUrl?: string
}

function checkResult(raw: RawCheck): PrCheckResult {
  if (raw.__typename === 'StatusContext') {
    if (raw.state === 'SUCCESS') return 'success'
    if (raw.state === 'PENDING' || raw.state === 'EXPECTED') return 'pending'
    return 'failure'
  }
  if (raw.status !== 'COMPLETED') return 'pending'
  switch (raw.conclusion) {
    case 'SUCCESS':
      return 'success'
    case 'SKIPPED':
    case 'NEUTRAL':
      return 'skipped'
    default:
      return 'failure'
  }
}

const toChecks = (rollup: unknown): PrCheck[] =>
  (Array.isArray(rollup) ? (rollup as RawCheck[]) : []).map(one => ({
    name: one.name ?? one.context ?? '(名前なし)',
    result: checkResult(one),
    url: one.detailsUrl ?? one.targetUrl,
  }))

export function ciSummary(checks: PrCheck[]): PrCheckResult | 'none' {
  for (const result of ['failure', 'pending', 'success'] as const) {
    if (checks.some(c => c.result === result)) return result
  }
  return checks.length > 0 ? 'skipped' : 'none'
}

export function countChecks(checks: PrCheck[]): PrCheckCounts {
  const counts: PrCheckCounts = { success: 0, failure: 0, pending: 0, skipped: 0 }
  for (const check of checks) counts[check.result]++
  return counts
}

export function toPrInfo(raw: Json): PrInfo {
  return {
    number: Number(raw.number),
    title: String(raw.title ?? ''),
    url: String(raw.url ?? ''),
    body: String(raw.body ?? ''),
    state: (raw.state as PrInfo['state']) ?? 'OPEN',
    isDraft: raw.isDraft === true,
    head: String(raw.headRefName ?? ''),
    headSha: String(raw.headRefOid ?? ''),
    base: String(raw.baseRefName ?? ''),
    additions: Number(raw.additions ?? 0),
    deletions: Number(raw.deletions ?? 0),
    changedFiles: Number(raw.changedFiles ?? 0),
    reviewDecision: String(raw.reviewDecision ?? ''),
    mergeState: String(raw.mergeStateStatus ?? ''),
    checks: toChecks(raw.statusCheckRollup),
  }
}

const upper = (v: unknown) => (typeof v === 'string' ? v.toUpperCase() : undefined)

const restChecks = (runs: Json[]): PrCheck[] =>
  runs.map(run => ({
    name: String(run.name ?? '(名前なし)'),
    result: checkResult({ status: upper(run.status), conclusion: upper(run.conclusion) ?? null }),
    url: typeof run.html_url === 'string' ? run.html_url : undefined,
  }))

// REST の形（gh api と MCP が返す）を gh pr の形に寄せる。REST にはレビューの判定がないので空にする。
function restToPrInfo(raw: Json, runs: Json[]): PrInfo {
  const head = obj(raw.head)
  const base = obj(raw.base)
  return {
    number: Number(raw.number),
    title: String(raw.title ?? ''),
    url: String(raw.html_url ?? raw.url ?? ''),
    body: String(raw.body ?? ''),
    state: raw.merged === true || raw.merged_at ? 'MERGED' : raw.state === 'closed' ? 'CLOSED' : 'OPEN',
    isDraft: raw.draft === true,
    head: String(head.ref ?? ''),
    headSha: String(head.sha ?? ''),
    base: String(base.ref ?? ''),
    additions: Number(raw.additions ?? 0),
    deletions: Number(raw.deletions ?? 0),
    changedFiles: Number(raw.changed_files ?? 0),
    reviewDecision: '',
    mergeState: upper(raw.mergeable_state) ?? '',
    checks: restChecks(runs),
  }
}

const restToListItem = (raw: Json): PrListItem => ({
  sessions: Array.isArray(raw.sessions) ? sessionIds(raw.sessions.join(' ')) : sessionIds(String(raw.body ?? '')),
  number: Number(raw.number),
  title: String(raw.title ?? ''),
  url: String(raw.html_url ?? raw.url ?? ''),
  head: String(obj(raw.head).ref ?? raw.head ?? ''),
  author: String(obj(raw.user).login ?? raw.user ?? ''),
  isDraft: raw.draft === true,
  reviewDecision: '',
  ci: 'none',
  checks: countChecks([]),
})

// PR の head のコミット。gh api の一覧は sha に、MCP の一覧は head.sha に入れて返す。
const headSha = (raw: Json) => String(raw.sha ?? obj(raw.head).sha ?? '')

// 取ったチェックを、コミット（無ければ PR の番号）ごとに覚える。
const ciCache = new Map<string, { at: number; checks: PrCheck[] }>()

// 一覧の上から CI_LIST_LIMIT 件に、CI の結果を付ける。取れなかった PR は 'none' のまま
// （一覧そのものは出す）。まだ走っているチェックのある PR は、毎回取り直す。
async function withCi(
  rows: Json[],
  load: (raw: Json) => Promise<Json[]>,
): Promise<PrListItem[]> {
  const items = rows.map(restToListItem)
  const now = Date.now()
  const one = async (index: number) => {
    const raw = rows[index]
    const item = items[index]
    if (!raw || !item) return
    const key = headSha(raw) || `pr:${item.number}`
    const kept = ciCache.get(key)
    const isFresh = kept !== undefined && now - kept.at < CI_KEEP_MS && !kept.checks.some(c => c.result === 'pending')
    let checks = isFresh ? kept.checks : undefined
    if (!checks) {
      try {
        checks = restChecks(await load(raw))
        ciCache.set(key, { at: now, checks })
      } catch {
        return
      }
    }
    items[index] = { ...item, ci: ciSummary(checks), checks: countChecks(checks) }
  }
  const count = Math.min(items.length, CI_LIST_LIMIT)
  for (let start = 0; start < count; start += CI_BATCH) {
    await Promise.all(Array.from({ length: Math.min(CI_BATCH, count - start) }, (_, i) => one(start + i)))
  }
  return items
}

export type PrLookup = { kind: 'ok'; pr: PrInfo } | { kind: 'none'; branch: string }

// selected が null なら今のブランチの PR、番号なら一覧で選んだ PR。
export async function loadPr($: Engine, selected: number | null): Promise<PrLookup> {
  const repo = await currentRepo($)
  const branch = selected === null ? await currentBranch($) : ''

  return firstUsable<PrLookup>([
    {
      name: 'gh pr',
      run: async () => {
        const target = selected !== null ? [String(selected)] : branch !== '' ? [branch] : []
        const ran = await runGh($, [
          'pr',
          'view',
          ...target,
          '--json',
          PR_FIELDS,
          ...(target.length > 0 ? repoArgs(repo) : []),
        ])
        if (ran.exitCode === 0) return { kind: 'ok', pr: toPrInfo(JSON.parse(ran.stdout)) }
        if (/no (open )?pull requests? found/i.test(ran.stderr)) return { kind: 'none', branch }
        throw ghFailure(ran)
      },
    },
    {
      name: 'gh api',
      run: async () => {
        const { owner, name } = needRepo(repo)
        const base = `repos/${owner}/${name}`
        let number = selected
        if (number === null) {
          const found = asArray(
            await restGet($, `${base}/pulls?head=${owner}:${encodeURIComponent(branch)}&state=all&per_page=1`),
          )[0]
          if (!found) return { kind: 'none', branch }
          number = Number(found.number)
        }
        const raw = obj(await restGet($, `${base}/pulls/${number}`))
        const sha = String(obj(raw.head).sha ?? '')
        const runs = sha
          ? await restGet($, `${base}/commits/${sha}/check-runs?per_page=100`)
              .then(asArray)
              .catch(() => [])
          : []
        return { kind: 'ok', pr: restToPrInfo(raw, runs) }
      },
    },
    {
      name: 'GitHub MCP',
      run: async () => {
        const { owner, name } = needRepo(repo)
        let number = selected
        if (number === null) {
          const found = await mcpJson($, 'list_pull_requests', {
            owner,
            repo: name,
            head: `${owner}:${branch}`,
            state: 'all',
            perPage: 1,
          })
          const first = asArray(found)[0]
          if (!first) return { kind: 'none', branch }
          number = Number(first.number)
        }
        const args = { owner, repo: name, pullNumber: number }
        const raw = obj(await mcpJson($, 'pull_request_read', { method: 'get', ...args }))
        const runs = await mcpJson($, 'pull_request_read', { method: 'get_check_runs', ...args })
          .then(asArray)
          .catch(() => [])
        return { kind: 'ok', pr: restToPrInfo(raw, runs) }
      },
    },
  ])
}

// gh api が返すファイルの行。パッチは長いと切り、切ったことを cut で知らせる。
const FILES_JQ =
  `.[] | {path: .filename, status, additions, deletions, ` +
  `patch: ((.patch // "") | .[0:${PATCH_LIMIT}]), cut: ((.patch // "") | length > ${PATCH_LIMIT})}`

const toFile = (raw: Json): PrFile => ({
  path: String(raw.path ?? ''),
  status: String(raw.status ?? ''),
  additions: Number(raw.additions ?? 0),
  deletions: Number(raw.deletions ?? 0),
  patch: String(raw.patch ?? ''),
  isPatchCut: raw.cut === true,
})

export const parseFileLines = (stdout: string, isCut: boolean): PrFile[] =>
  jsonLines(stdout, isCut).map(toFile)

export async function loadFiles(
  $: Engine,
  pr: PrInfo,
): Promise<{ files: PrFile[]; isCut: boolean }> {
  const repo = await currentRepo($)

  return firstUsable([
    {
      name: 'gh api',
      run: async () => {
        const path = repo ? `repos/${repo.owner}/${repo.name}` : 'repos/{owner}/{repo}'
        const got = await restPages($, `${path}/pulls/${pr.number}/files?per_page=100`, FILES_JQ)
        return { files: got.rows.map(toFile), isCut: got.isCut }
      },
    },
    {
      name: 'GitHub MCP',
      run: async () => {
        const { owner, name } = needRepo(repo)
        const list: PrFile[] = []
        // GitHub は 1 つの PR に 3000 ファイルまでしか返さない。
        for (let page = 1; page <= 30; page++) {
          const rows = asArray(
            await mcpJson($, 'pull_request_read', {
              method: 'get_files',
              owner,
              repo: name,
              pullNumber: pr.number,
              perPage: 100,
              page,
            }),
          )
          for (const raw of rows) {
            const patch = String(raw.patch ?? '')
            list.push({
              path: String(raw.filename ?? raw.path ?? ''),
              status: String(raw.status ?? ''),
              additions: Number(raw.additions ?? 0),
              deletions: Number(raw.deletions ?? 0),
              patch: patch.slice(0, PATCH_LIMIT),
              isPatchCut: patch.length > PATCH_LIMIT,
            })
          }
          if (rows.length < 100) break
        }
        return { files: list, isCut: false }
      },
    },
  ])
}

// 本文は長いので、中のセッションの ID だけを持ってくる。
const LIST_JQ =
  '.[] | {number, title, html_url, draft, head: .head.ref, sha: .head.sha, user: .user.login, sessions: [(.body // "") | scan("session_[A-Za-z0-9]+")]}'

// チェックは名前と結果だけを持ってくる（1 つが数 KB ある）。
const RUNS_JQ = '.check_runs[] | {name, status, conclusion, html_url}'

// 開いている PR を全部。
export async function loadList($: Engine): Promise<{ items: PrListItem[]; isCut: boolean }> {
  const repo = await currentRepo($)

  return firstUsable([
    {
      name: 'gh pr',
      run: async () => {
        const ran = await runGh(
          $,
          ['pr', 'list', '--state', 'open', '--json', LIST_FIELDS, '--limit', String(LIST_LIMIT), ...repoArgs(repo)],
          60_000,
        )
        if (ran.exitCode !== 0) throw ghFailure(ran)
        const items = (JSON.parse(ran.stdout) as Json[]).map(raw => ({
          number: Number(raw.number),
          title: String(raw.title ?? ''),
          url: String(raw.url ?? ''),
          head: String(raw.headRefName ?? ''),
          author: String(obj(raw.author).login ?? ''),
          isDraft: raw.isDraft === true,
          reviewDecision: String(raw.reviewDecision ?? ''),
          ci: ciSummary(toChecks(raw.statusCheckRollup)),
          checks: countChecks(toChecks(raw.statusCheckRollup)),
          sessions: sessionIds(String(raw.body ?? '')),
        }))
        return { items, isCut: items.length >= LIST_LIMIT }
      },
    },
    {
      name: 'gh api',
      run: async () => {
        const { owner, name } = needRepo(repo)
        const base = `repos/${owner}/${name}`
        const got = await restPages($, `${base}/pulls?state=open&per_page=100`, LIST_JQ)
        const items = await withCi(got.rows, async raw => {
          const sha = headSha(raw)
          if (sha === '') return []
          const runs = await restPages($, `${base}/commits/${sha}/check-runs?per_page=100`, RUNS_JQ, 30_000)
          // jq を通さない答え（{ check_runs: [...] }）でも読む。
          return runs.rows.flatMap(row => (Array.isArray(row.check_runs) ? (row.check_runs as Json[]) : [row]))
        })
        return { items, isCut: got.isCut }
      },
    },
    {
      name: 'GitHub MCP',
      run: async () => {
        const { owner, name } = needRepo(repo)
        const all: Json[] = []
        let isCut = true
        for (let page = 1; page <= LIST_LIMIT / 100; page++) {
          const rows = asArray(
            await mcpJson($, 'list_pull_requests', { owner, repo: name, state: 'open', perPage: 100, page }),
          )
          all.push(...rows)
          if (rows.length < 100) {
            isCut = false
            break
          }
        }
        const items = await withCi(all, raw =>
          mcpJson($, 'pull_request_read', {
            method: 'get_check_runs',
            owner,
            repo: name,
            pullNumber: Number(raw.number),
          }).then(asArray),
        )
        return { items, isCut }
      },
    },
  ])
}

// gh pr create の出力や GitHub MCP の作成の答えから、作った PR を拾う。
export function createdPrs(text: string): { repo: string; number: number }[] {
  const found: { repo: string; number: number }[] = []
  for (const m of text.matchAll(/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)/g)) {
    const repo = m[1]
    const number = Number(m[2])
    if (repo && !found.some(f => f.repo === repo && f.number === number)) found.push({ repo, number })
  }
  return found
}

// Claude Code のセッションの ID を、前置き（session_ / cse_）を除いた形で拾う。PR の本文の
// https://claude.ai/code/session_… も、環境の cse_… も、create_session の答えも同じ形になる。
export function sessionIds(text: string): string[] {
  const found: string[] = []
  for (const m of text.matchAll(/\b(?:session|cse)_([A-Za-z0-9]{8,})/g)) {
    const id = m[1]
    if (id && !found.includes(id)) found.push(id)
  }
  return found
}
