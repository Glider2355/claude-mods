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

export type PrTab = 'list' | 'summary' | 'body' | 'diff'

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
}

// このセッションが create_session で作った子セッション。branch は outcome_branch（無ければ ''）。
export type ChildSession = { id: string; branch: string }

export type PrList =
  | { kind: 'idle' }
  | { kind: 'loading' }
  | { kind: 'error'; message: string; fetchedAt: number }
  | { kind: 'ok'; items: PrListItem[]; isCut: boolean; fetchedAt: number }

export type DiffView = 'split' | 'unified'

declare module 'claude-code' {
  interface PluginState {
    'pr-pane': {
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
    }
  }
}
