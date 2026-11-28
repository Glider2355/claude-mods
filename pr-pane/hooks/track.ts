// このセッションと子セッションが「扱っている」issue / PR を、道具の呼び出しとプロンプトから拾う。
// 扱っている = 番号を名指しして読んだ・書いた・作った・頼んだ。一覧を取っただけでは数えない。
// GitHub では issue と PR が 1 つのリポジトリで番号を分け合うので、どちらも "owner/repo#番号" で持つ。
import type { ChildSession, PrListItem } from '../types'

export type Ref = { repo: string; number: number }

// 拾ったもの。numbers はリポジトリが書かれていない番号（今のリポジトリのものとして読む）。
export type Touched = { refs: Ref[]; numbers: number[] }

// 鍵は小文字にする。モデルが道具に渡す owner は、GitHub の返す綴りと大文字小文字が違うことがある。
export const refKey = (repo: string, number: number) => `${repo.toLowerCase()}#${number}`

export function parseKey(key: string): Ref | null {
  const m = /^([^#]+)#(\d+)$/.exec(key)
  return m?.[1] && m[2] ? { repo: m[1], number: Number(m[2]) } : null
}

// issue / PR の URL から鍵を作る。それ以外の URL は ''。
export function urlKey(url: string): string {
  const found = urlRefs(url)[0]
  return found ? refKey(found.repo, found.number) : ''
}

const add = (list: Ref[], repo: string | undefined, number: string | number | undefined) => {
  const n = Number(number)
  if (!repo || !Number.isInteger(n) || n <= 0) return
  if (!list.some(r => refKey(r.repo, r.number) === refKey(repo, n))) list.push({ repo, number: n })
}

const addNumber = (list: number[], number: string | number | undefined) => {
  const n = Number(number)
  if (Number.isInteger(n) && n > 0 && !list.includes(n)) list.push(n)
}

// https://github.com/o/r/issues/5・…/pull/7 と、API の repos/o/r/issues/5・…/pulls/7。
export function urlRefs(text: string): Ref[] {
  const found: Ref[] = []
  for (const m of text.matchAll(/github\.com\/([\w.-]+\/[\w.-]+)\/(?:issues|pull)\/(\d+)/g)) add(found, m[1], m[2])
  for (const m of text.matchAll(/\brepos\/([\w.-]+\/[\w.-]+)\/(?:issues|pulls)\/(\d+)/g)) add(found, m[1], m[2])
  return found
}

// 文の中の #12。色（#333333 は番号としても読める）は、あとで GitHub に無ければ捨てられる。
export function mentionedNumbers(text: string): number[] {
  const found: number[] = []
  for (const m of text.matchAll(/(?<![\w&#/])#([1-9]\d{0,5})(?![\w-])/g)) addNumber(found, m[1])
  return found
}

// これより多くの #番号が並ぶ文は、貼ったログ（docker の「#12 [build 3/7]」、gdb の「#3 0x…」）と見る。
const MENTION_LIMIT = 8

// プロンプトや、子セッションへの頼みごとの文。URL はいつも拾い、#12 はログでなければ拾う。
export function textRefs(text: string): Touched {
  const numbers = mentionedNumbers(text)
  return { refs: urlRefs(text), numbers: numbers.length > MENTION_LIMIT ? [] : numbers }
}

// 番号を取る gh issue / gh pr の下の命令。list や create は番号を取らない（--limit 30 を番号と読まない）。
const GH_NUMBERED =
  /\bgh\s+(?:issue|pr)\s+(?:view|comment|edit|close|reopen|checkout|merge|review|ready|diff|checks|develop|delete|lock|unlock|pin|unpin|transfer|update-branch)\b([^|;&\n]*)/g

// 数を値に取るフラグ。この次の数は番号ではない（gh pr checks 7 --interval 10）。
const NUMBER_FLAGS = ['--interval', '-i', '--limit', '-L', '--milestone', '-m']

export function bashRefs(command: string): Touched {
  const refs = urlRefs(command)
  const numbers: number[] = []
  for (const m of command.matchAll(/\brepos\/\{owner\}\/\{repo\}\/(?:issues|pulls)\/(\d+)/g)) addNumber(numbers, m[1])
  for (const m of command.matchAll(GH_NUMBERED)) {
    const rest = m[1] ?? ''
    const tokens = rest.trim().split(/\s+/)
    const at = tokens.findIndex((t, i) => /^#?\d+$/.test(t) && !NUMBER_FLAGS.includes(tokens[i - 1] ?? ''))
    if (at < 0) continue
    const number = (tokens[at] ?? '').replace('#', '')
    const repo = /(?:^|\s)(?:-R|--repo)[=\s]+([\w.-]+\/[\w.-]+)/.exec(rest)?.[1]
    if (repo) add(refs, repo, number)
    else addNumber(numbers, number)
  }
  // コミットの文の「Fixes #12」。
  if (/\bgit\s+commit\b/.test(command)) for (const n of mentionedNumbers(command)) addNumber(numbers, n)
  return { refs, numbers }
}

// mcp__github__issue_read → { server: 'github', name: 'issue_read' }。
function mcpName(tool: string) {
  const parts = tool.split('__')
  return parts[0] === 'mcp' && parts.length >= 3 ? { server: parts[1] ?? '', name: parts.slice(2).join('__') } : null
}

const isGithubMcp = (tool: string) => /github/i.test(mcpName(tool)?.server ?? '')

// GitHub MCP の道具は、owner・repo と番号を引数に取る。
export function mcpRefs(tool: string, input: Record<string, unknown>): Touched {
  const refs: Ref[] = []
  if (!isGithubMcp(tool)) return { refs, numbers: [] }
  const { owner, repo } = input
  if (typeof owner !== 'string' || typeof repo !== 'string') return { refs, numbers: [] }
  for (const field of ['issue_number', 'issueNumber', 'pullNumber', 'pull_number']) {
    const value = input[field]
    if (typeof value === 'number' || typeof value === 'string') add(refs, `${owner}/${repo}`, value)
  }
  return { refs, numbers: [] }
}

// 作る呼び出しは、答えに作ったものの URL が入る。読む呼び出しの答えは見ない（本文や一覧に、
// 扱っていない issue の URL がいくらでも入る）。
export function isCreate(tool: string, input: Record<string, unknown>): boolean {
  if (tool === 'Bash') {
    return typeof input.command === 'string' && /\bgh\s+(?:pr|issue)\s+create\b/.test(input.command)
  }
  if (!isGithubMcp(tool)) return false
  const name = mcpName(tool)?.name ?? ''
  return name === 'create_pull_request' || name === 'create_issue' || (name === 'issue_write' && input.method === 'create')
}

// 道具の 1 回の呼び出しが名指しした issue / PR。
export function toolRefs(tool: string, input: Record<string, unknown>, resultText: string): Touched {
  const base =
    tool === 'Bash' && typeof input.command === 'string' ? bashRefs(input.command) : mcpRefs(tool, input)
  const refs = [...base.refs]
  if (isCreate(tool, input)) for (const r of urlRefs(resultText)) add(refs, r.repo, r.number)
  return { refs, numbers: base.numbers }
}

export function touchedKeys(touched: Touched, currentRepo: string): string[] {
  const keys = touched.refs.map(r => refKey(r.repo, r.number))
  if (currentRepo !== '') for (const n of touched.numbers) keys.push(refKey(currentRepo, n))
  return [...new Set(keys)]
}

// PR の本文の「Closes #12」「Fixes: #12」「Resolves https://github.com/o/r/issues/12」。
export function closingNumbers(body: string): number[] {
  const found: number[] = []
  const pattern =
    /\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?):?\s+(?:https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/issues\/|#)(\d+)/gi
  for (const m of body.matchAll(pattern)) addNumber(found, m[1])
  return found
}

export type Mark = 'mine' | 'child' | 'other'

// 誰が扱っているかのまとまり。mine はこのセッション、agents はサブエージェント、
// child は create_session で作ったセッション（1 つずつ）。
export type Group = {
  kind: 'mine' | 'agents' | 'child'
  child?: ChildSession
  keys: string[]
}

export type Tracking = {
  // このセッションが作った・名指しした・今のブランチの PR。
  mine: readonly string[]
  // サブエージェントが作った・名指しした。
  agents: readonly string[]
  children: readonly ChildSession[]
}

// 開いている PR の一覧と突き合わせて、まとまりごとの issue / PR を決める。
// - 子セッションの PR は、本文のセッションの URL か、push 先のブランチで見分ける
// - PR が「Closes #12」と書いていれば、その PR を扱っているまとまりが #12 も扱っている
export function groupsOf(tracking: Tracking, prs: readonly PrListItem[]): Group[] {
  const closes = new Map<string, string[]>()
  for (const pr of prs) {
    const found = urlRefs(pr.url)[0]
    if (!found) continue
    closes.set(
      refKey(found.repo, found.number),
      (pr.closes ?? []).map(n => refKey(found.repo, n)),
    )
  }
  const withClosed = (keys: readonly string[]) => {
    const all = [...new Set(keys.map(k => k.toLowerCase()))]
    for (const key of [...all]) for (const issue of closes.get(key) ?? []) if (!all.includes(issue)) all.push(issue)
    return all
  }

  const groups: Group[] = [
    { kind: 'mine', keys: withClosed(tracking.mine) },
    { kind: 'agents', keys: withClosed(tracking.agents) },
  ]
  for (const child of tracking.children) {
    const own = prs
      .filter(pr => pr.sessions.includes(child.id) || (child.branch !== '' && pr.head === child.branch))
      .map(pr => urlKey(pr.url))
      .filter(key => key !== '')
    groups.push({ kind: 'child', child, keys: withClosed([...(child.refs ?? []), ...own]) })
  }
  return groups
}

// 印は、このセッションを先に見る（自分でも子でも扱っていれば ★）。
export function markOf(key: string, groups: readonly Group[]): Mark {
  if (key === '') return 'other'
  if (groups.some(g => g.kind === 'mine' && g.keys.includes(key))) return 'mine'
  if (groups.some(g => g.kind !== 'mine' && g.keys.includes(key))) return 'child'
  return 'other'
}
