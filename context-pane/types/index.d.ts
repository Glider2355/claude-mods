// skill: スキル（と .md のコマンド）の本文。memory: CLAUDE.md・rules などの、エンジンが自分で読み込むファイル。
// md: Read で読んだ .md。file: Read で読んだ、ほかのファイル。
export type EntryKind = 'skill' | 'memory' | 'md' | 'file'

// 読んだもの 1 つ。数とトークンは、メインの会話（count / tokens）とサブエージェント（sub…）に分けて持つ。
// サブエージェントが読んだぶんは、そのサブエージェントのウィンドウに入り、メインのウィンドウは使わない。
export type Entry = {
  // skill は "skill:名前"、ほかは "file:絶対の道"。
  id: string
  kind: EntryKind
  // skill は名前、ほかはファイルの名前。
  name: string
  // ファイルの絶対の道。skill は本文のあるフォルダ（分からなければ ''）。
  path: string
  // このセッションでメインの会話が読んだ回数と、そのトークン（概算）。
  count: number
  tokens: number
  // そのうち、最後の圧縮（/compact・自動）よりあとのぶん。今のウィンドウに入っているもの。
  liveCount: number
  liveTokens: number
  subCount: number
  subTokens: number
  // 最後に読んだ時刻（$.clock.now() のミリ秒）。
  lastAt: number
}

export type Tab = 'reads' | 'always' | 'breakdown'

export type Filter = 'all' | EntryKind

// live は今のウィンドウ（最後の圧縮よりあと）、total はこのセッションの累計。
export type Span = 'live' | 'total'

export type Sort = 'tokens' | 'count'

export type NamedTokens = { name: string; tokens: number }

export type UsageCategory = { name: string; tokens: number; kind: string }

export type UsageMemoryFile = { path: string; type: string; tokens: number }

export type UsageTool = { name: string; callTokens: number; resultTokens: number }

// スキルの一覧（名前と説明）。本文ではなく、いつもウィンドウに載っているぶん。
export type UsageSkillListing = { total: number; included: number; tokens: number; skills: NamedTokens[] }

// $.session.usage({ breakdown }) から、ペインに出すぶんだけを抜いたもの。
export type Usage =
  | { kind: 'idle' }
  | { kind: 'error'; message: string; fetchedAt: number }
  | {
      kind: 'ok'
      // 使っているトークンとウィンドウの大きさ。直近の応答の値（無ければ内訳の見積もり）。
      tokens: number
      window: number
      percent: number
      model: string
      categories: UsageCategory[]
      memoryFiles: UsageMemoryFile[]
      skillListing: UsageSkillListing | null
      tools: UsageTool[]
      attachments: NamedTokens[]
      fetchedAt: number
    }

declare module 'claude-code' {
  interface PluginState {
    'context-pane': {
      // ペインが開いているか。閉じているあいだ、デスクトップアプリのプロンプトの上に「開く」を出す。
      isOpen: Shaped<boolean>
      // ほかの mod と、プロンプトの上の「開く」ボタンを 1 行にまとめる仕組みの版（hooks/launcher.tsx）。
      launcher: number
      entries: Shaped<Entry[]>
      usage: Shaped<Usage>
      tab: Shaped<Tab>
      filter: Shaped<Filter>
      span: Shaped<Span>
      sort: Shaped<Sort>
      // 「読んだもの」で出す行の数。
      limit: Shaped<number>
      // このセッションで起きた圧縮の回数。
      compactions: Shaped<number>
      // mod が載る前の会話（途中から入れた・再開した）を、もう数えたかどうか。
      isSeeded: Shaped<boolean>
      // 常駐するファイル（CLAUDE.md など）のうち、読み込みを見ていないものを、もう 1 回として数えたかどうか。
      isMemorySeeded: Shaped<boolean>
      // 作業フォルダ。道を短く出すのに使う。
      cwd: Shaped<string>
    }
    // プロンプトの上の「開く」ボタンを 1 行にまとめるために読む、ほかの mod の値。書くのはその mod だけ。
    'pr-pane': {
      isOpen: Shaped<boolean>
      launcher: number
    }
    'storybook-pane': {
      isOpen: Shaped<boolean>
      launcher: number
    }
  }
}
