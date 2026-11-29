export type PrCheckResult = 'success' | 'failure' | 'pending' | 'skipped'

export type PrCheck = { name: string; result: PrCheckResult; url?: string }

// チェックの結果ごとの数。
export type PrCheckCounts = Record<PrCheckResult, number>

export type PrInfo = {
  number: number
  title: string
  url: string
  body: string
  state: 'OPEN' | 'CLOSED' | 'MERGED'
  isDraft: boolean
  head: string
  headSha: string
  base: string
  additions: number
  deletions: number
  changedFiles: number
  reviewDecision: string
  mergeState: string
  checks: PrCheck[]
}

export type PrSnapshot =
  | { kind: 'loading' }
  | { kind: 'none'; branch: string; fetchedAt: number }
  | { kind: 'error'; message: string; fetchedAt: number }
  | { kind: 'ok'; pr: PrInfo; fetchedAt: number }

// list・issues・sessions は上のタブ。summary（状態・CI・説明）と diff は、PR を 1 つ選んだ先のタブ。
export type PrTab = 'list' | 'issues' | 'sessions' | 'summary' | 'diff'

export type PrFile = {
  path: string
  status: string
  additions: number
  deletions: number
  patch: string
  isPatchCut: boolean
}

export type PrFiles =
  | { kind: 'idle' }
  | { kind: 'loading'; prNumber: number; headSha: string }
  | { kind: 'error'; prNumber: number; headSha: string; message: string }
  | {
      kind: 'ok'
      prNumber: number
      headSha: string
      files: PrFile[]
      isListCut: boolean
      fetchedAt: number
    }

export type PrListItem = {
  number: number
  title: string
  url: string
  head: string
  author: string
  isDraft: boolean
  reviewDecision: string
  // チェックをまとめた 1 つの結果。チェックが無いか、取っていなければ 'none'。
  ci: PrCheckResult | 'none'
  checks: PrCheckCounts
  // 本文に書かれた Claude Code のセッションの ID（session_ を除いた形）。
  sessions: string[]
  // 本文の「Closes #12」の番号。前の版が残した一覧には無い。
  closes?: number[]
}

// このセッションが create_session で作った子セッション。branch は outcome_branch（無ければ ''）。
// title は付けた名前、refs は頼んだ文（作るときのプロンプトと、あとから送った文）が名指しした
// issue / PR（"owner/repo#番号"）。前の版が残した値には無い。
export type ChildSession = { id: string; branch: string; title?: string; refs?: string[] }

export type IssueState = 'OPEN' | 'CLOSED'

export type IssueItem = {
  number: number
  title: string
  url: string
  state: IssueState
  author: string
  labels: string[]
  assignees: string[]
  comments: number
  updatedAt: string
}

export type IssueFilter = 'open' | 'closed'

export type IssueList =
  | { kind: 'idle' }
  | { kind: 'loading' }
  | { kind: 'error'; message: string; fetchedAt: number }
  | { kind: 'ok'; filter: IssueFilter; items: IssueItem[]; isCut: boolean; fetchedAt: number }

export type IssueInfo = IssueItem & { body: string; createdAt: string }

export type IssueComment = { author: string; createdAt: string; url: string; body: string }

export type IssueDetail =
  | { kind: 'idle' }
  | { kind: 'loading'; number: number }
  | { kind: 'error'; number: number; message: string; fetchedAt: number }
  | { kind: 'ok'; number: number; issue: IssueInfo; comments: IssueComment[]; fetchedAt: number }

// 番号で名指しされた issue / PR の、名前と状態。「担当」で一覧に無いもの（閉じたもの）を出すのに使う。
// missing は GitHub に無いか、このセッションからは読めないもの。
export type RefInfo =
  | { kind: 'ok'; title: string; url: string; isPr: boolean; state: 'OPEN' | 'CLOSED' | 'MERGED' }
  | { kind: 'missing' }

export type PrList =
  | { kind: 'idle' }
  | { kind: 'loading' }
  | { kind: 'error'; message: string; fetchedAt: number }
  | { kind: 'ok'; items: PrListItem[]; isCut: boolean; fetchedAt: number }

export type DiffView = 'split' | 'unified'

// 作業フォルダの中の、1 つのリポジトリ。dir は作業フォルダからの道（'' は作業フォルダそのもの）、
// repo は "owner/name"（作業フォルダそのもののときは '')。
export type RepoDir = { dir: string; repo: string }

declare module 'claude-code' {
  interface PluginState {
    'pr-pane': {
      // ペインが開いているか。閉じているあいだ、デスクトップアプリのプロンプトの上に「開く」を出す。
      isOpen: Shaped<boolean>
      // ほかの mod と、プロンプトの上の「開く」ボタンを 1 行にまとめる仕組みの版（hooks/launcher.tsx）。
      launcher: number
      snapshot: Shaped<PrSnapshot>
      tab: Shaped<PrTab>
      files: Shaped<PrFiles>
      openPaths: Shaped<string[]>
      fileLimit: Shaped<number>
      // 開いたファイルごとの、出す行の数。無いファイルは ROW_PAGE 行。
      rowLimits: Shaped<Record<string, number>>
      // 差分のツリーで畳んだフォルダ（ツリーの行の path）。無いフォルダは開いている。
      closedDirs: Shaped<string[]>
      isTreeHidden: Shaped<boolean>
      // 見出しまで動かせない画面で、ツリーから選んだファイルの道。null なら全部のファイルを出す。
      focused: Shaped<string | null>
      list: Shaped<PrList>
      // null は「今のブランチの PR」。一覧で選んだら番号が入る。
      selected: Shaped<number | null>
      diffView: Shaped<DiffView>
      // このセッションで作った PR。"owner/repo#番号" で持つ。
      created: Shaped<string[]>
      // このセッションのサブエージェントが作った PR。"owner/repo#番号" で持つ。
      childCreated: Shaped<string[]>
      children: Shaped<ChildSession[]>
      // このセッションが名指しした（読んだ・書いた・頼まれた）issue / PR。"owner/repo#番号"。
      touched: Shaped<string[]>
      // サブエージェントが名指しした、またはサブエージェントに頼んだ issue / PR。
      childTouched: Shaped<string[]>
      // 今のブランチの PR（"owner/repo#番号"）。無ければ ''。
      branchPr: Shaped<string>
      // 今のリポジトリ（小文字の "owner/repo"）。分からなければ ''。
      repo: Shaped<string>
      issues: Shaped<IssueList>
      issueFilter: Shaped<IssueFilter>
      // 一覧で選んだ issue の番号。null は一覧。
      issue: Shaped<number | null>
      issueDetail: Shaped<IssueDetail>
      refInfo: Shaped<Record<string, RefInfo>>
      // 作業フォルダがリポジトリでないとき（リポジトリを 2 つ以上載せたセッション）の、中のリポジトリ。
      repoDirs: Shaped<RepoDir[]>
      // そのうち、今出しているリポジトリのフォルダ。'' は作業フォルダそのもの。
      repoDir: Shaped<string>
    }
    // プロンプトの上の「開く」ボタンを 1 行にまとめるために読む、ほかの mod の値。書くのはその mod だけ。
    'context-pane': {
      isOpen: Shaped<boolean>
      launcher: number
    }
    'storybook-pane': {
      isOpen: Shaped<boolean>
      launcher: number
    }
  }
}
