// 一覧に出す story 1 つ。中身（args・コード）は、選んだときにファイルを読み直して出す。
export type StoryRow = {
  exportName: string
  name: string
  id: string
  tags: string[]
  hasPlay: boolean
}

// story のファイル 1 つ（CSF）か、MDX の Doc 1 つ。
export type StoryFile = {
  // 絶対の道。
  path: string
  kind: 'csf' | 'mdx'
  // Storybook の左のツリーに出る title（Example/Button）。
  title: string
  // story の id の頭（example-button）。Docs の id は `${componentId}--docs`。
  componentId: string
  // meta の component（Button）。分からなければ ''。
  component: string
  // component のファイルの絶対の道。分からなければ ''。
  componentPath: string
  stories: StoryRow[]
  tags: string[]
  // MDX が <Meta of={...} /> で付いている story のファイルの絶対の道。
  of: string
  // 読めなかったときの理由。
  error: string
  // どの Storybook（.storybook のある所）のものか。どれにも入らなければ ''。
  project: string
  mtimeMs: number
}

// .storybook のある所 1 つ。
export type Project = {
  root: string
  configDir: string
  framework: string
  version: string
  // 起動するコマンド（pnpm storybook など）。分からなければ ''。
  command: string
  // 起動したときの URL（package.json の -p から。無ければ 6006）。
  url: string
}

export type Catalog =
  | { kind: 'idle' }
  | { kind: 'scanning'; startedAt: number }
  | {
      kind: 'ok'
      files: StoryFile[]
      projects: Project[]
      root: string
      scannedAt: number
      // 数え切れずに途中でやめた（フォルダが多すぎる）。
      isTruncated: boolean
    }
  | { kind: 'error'; message: string; scannedAt: number }

// 起動している Storybook。index.json が読めたかどうか。
export type Server =
  | { kind: 'unknown' }
  | { kind: 'up'; url: string; count: number; ids: string[]; version: string; checkedAt: number }
  | { kind: 'down'; url: string; checkedAt: number; message: string }

export type View =
  | { kind: 'list' }
  | { kind: 'file'; path: string }
  | { kind: 'story'; path: string; exportName: string }

declare module 'claude-code' {
  interface PluginState {
    'storybook-pane': {
      // ペインが開いているか。閉じているあいだ、デスクトップアプリのプロンプトの上に「開く」を出す。
      isOpen: Shaped<boolean>
      // ほかの mod と、プロンプトの上の「開く」ボタンを 1 行にまとめる仕組みの版。
      launcher: number
      catalog: Shaped<Catalog>
      server: Shaped<Server>
      view: Shaped<View>
      query: Shaped<string>
      onlyTouched: Shaped<boolean>
      // このセッションで Claude が書き換えた story のファイル（と、その component）。絶対の道。
      touched: Shaped<string[]>
      // 既定から開け閉めを入れ替えたツリーのフォルダ（title の頭）。
      toggled: Shaped<string[]>
      // /storybook-pane <URL> で決めた URL。'' なら package.json から。
      url: Shaped<string>
      // 詳しい画面で、meta のコードも出すか。
      showMeta: Shaped<boolean>
    }
    // プロンプトの上の「開く」ボタンを 1 行にまとめるために読む、ほかの mod の値。書くのはその mod だけ。
    'pr-pane': {
      isOpen: Shaped<boolean>
      launcher: number
    }
    'context-pane': {
      isOpen: Shaped<boolean>
      launcher: number
    }
  }
}
