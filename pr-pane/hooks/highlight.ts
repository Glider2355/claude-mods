// 差分の 1 行に、言語の色を付けるための切り分け。
//
// アプリの Code は「言語の色」か「差分の色（赤・緑）」のどちらかしか出せないので、左右に並べる
// 表示では行を自分で切り分け、Text の中の Text で色を付ける。1 行だけを見るので、行をまたぐ
// コメントや文字列は追わない（差分は途中の行しか無く、どのみち前の行は見えない）。

export type TokenKind = 'keyword' | 'string' | 'comment' | 'number' | 'type'

export type Token = { text: string; kind?: TokenKind }

type Language = {
  // 行の終わりまでのコメントの始まり。
  lineComment: string[]
  // 1 行の中で閉じるコメント。
  blockComment?: [string, string]
  quotes: string[]
  keywords: Set<string>
  // 大文字で始まる名前を型として色を付けるか。
  hasTypes: boolean
  isCaseInsensitive?: boolean
}

const words = (text: string) => new Set(text.split(/\s+/).filter(Boolean))

const C_LIKE: Language = {
  lineComment: ['//'],
  blockComment: ['/*', '*/'],
  quotes: ['"', "'", '`'],
  keywords: words(`
    abstract as async await break case catch class const continue debugger declare default defer delete do else
    enum export extends final finally fn for from func function go if impl implements import in instanceof
    interface let match mut namespace new of override package private protected pub public readonly return
    satisfies static struct super switch this throw trait try type typeof var void while yield true false null
    undefined nil self keyof infer never unknown any chan fallthrough goto fun sealed suspend
  `),
  hasTypes: true,
}

const HASH: Language = {
  lineComment: ['#'],
  quotes: ['"', "'"],
  keywords: words(`
    and as assert async await break case class continue def del do done elif else end ensure esac except exit
    export fi finally for from function global if import in is lambda local nil None not or pass raise require
    rescue return self then True False try unless until while with yield true false
  `),
  hasTypes: true,
}

// 設定のファイル。鍵の名前に色を付けないよう、言葉は真偽と空だけにする。
const CONFIG: Language = {
  lineComment: ['#'],
  quotes: ['"', "'"],
  keywords: words('true false null yes no on off'),
  hasTypes: false,
}

const JSON_LIKE: Language = {
  lineComment: ['//'],
  quotes: ['"'],
  keywords: words('true false null'),
  hasTypes: false,
}

const SQL: Language = {
  lineComment: ['--'],
  blockComment: ['/*', '*/'],
  quotes: ["'", '"'],
  keywords: words(`
    select from where and or not null is in as on join left right inner outer full cross group by order having
    limit offset insert into values update set delete create alter drop table index view function trigger
    primary key foreign references unique default constraint begin commit rollback returning with union all
    distinct case when then else end exists between like if policy grant revoke to using check enable row level
    security true false
  `),
  hasTypes: false,
  isCaseInsensitive: true,
}

const CSS: Language = {
  lineComment: [],
  blockComment: ['/*', '*/'],
  quotes: ['"', "'"],
  keywords: words('important media import supports keyframes from to and not only'),
  hasTypes: false,
}

const MARKUP: Language = {
  lineComment: [],
  blockComment: ['<!--', '-->'],
  quotes: ['"', "'"],
  keywords: new Set(),
  hasTypes: false,
}

const BY_EXTENSION: Record<string, Language> = {}
const register = (language: Language, extensions: string) => {
  for (const ext of extensions.split(' ')) BY_EXTENSION[ext] = language
}
register(C_LIKE, 'ts tsx mts cts js jsx mjs cjs java kt kts swift go rs c h cc cpp hpp cs php dart scala groovy gradle proto')
register(HASH, 'py rb sh bash zsh fish pl r tf dockerfile makefile mk')
register(CONFIG, 'yml yaml toml ini conf cfg env gitignore')
register(JSON_LIKE, 'json jsonc json5 lock')
register(SQL, 'sql')
register(CSS, 'css scss less')
register(MARKUP, 'html htm xml svg vue svelte')

function languageOf(path: string): Language | undefined {
  const name = (path.split('/').pop() ?? '').toLowerCase()
  const ext = name.includes('.') ? (name.split('.').pop() ?? '') : name
  return BY_EXTENSION[ext] ?? BY_EXTENSION[name.replace(/^\./, '')]
}

const IDENT = /[A-Za-z_$][\w$]*/y
const NUMBER = /0[xX][\da-fA-F_]+|\d[\d_]*(?:\.\d+)?(?:[eE][+-]?\d+)?/y
const IDENT_CHAR = /[\w$]/

// Markdown は行の形で見る。見出しと、`…` のコード。
function markdown(line: string): Token[] {
  if (/^\s{0,3}#{1,6}\s/.test(line)) return [{ text: line, kind: 'keyword' }]
  const out: Token[] = []
  let last = 0
  for (const m of line.matchAll(/`[^`]+`/g)) {
    if (m.index > last) out.push({ text: line.slice(last, m.index) })
    out.push({ text: m[0], kind: 'string' })
    last = m.index + m[0].length
  }
  if (last < line.length) out.push({ text: line.slice(last) })
  return out
}

export function highlight(line: string, path: string): Token[] {
  if (line === '') return []
  if (/\.(md|mdx|markdown)$/i.test(path)) return markdown(line)
  const language = languageOf(path)
  if (!language) return [{ text: line }]

  const out: Token[] = []
  let plain = ''
  const push = (text: string, kind?: TokenKind) => {
    if (kind === undefined) {
      plain += text
      return
    }
    if (plain !== '') out.push({ text: plain })
    plain = ''
    out.push({ text, kind })
  }

  let i = 0
  while (i < line.length) {
    const rest = line.slice(i)
    if (language.lineComment.some(mark => rest.startsWith(mark))) {
      push(rest, 'comment')
      break
    }
    if (language.blockComment && rest.startsWith(language.blockComment[0])) {
      const end = line.indexOf(language.blockComment[1], i + language.blockComment[0].length)
      const stop = end < 0 ? line.length : end + language.blockComment[1].length
      push(line.slice(i, stop), 'comment')
      i = stop
      continue
    }
    const ch = line[i] ?? ''
    if (language.quotes.includes(ch)) {
      // 閉じる引用符まで。\\ で逃がした字は飛ばす。閉じていなければ行の終わりまで。
      let j = i + 1
      while (j < line.length && line[j] !== ch) j += line[j] === '\\' ? 2 : 1
      const stop = Math.min(line.length, j + 1)
      push(line.slice(i, stop), 'string')
      i = stop
      continue
    }
    const before = i > 0 ? (line[i - 1] ?? '') : ''
    if (!IDENT_CHAR.test(before)) {
      NUMBER.lastIndex = i
      const number = /\d/.test(ch) ? NUMBER.exec(line) : null
      if (number) {
        push(number[0], 'number')
        i += number[0].length
        continue
      }
      IDENT.lastIndex = i
      const ident = IDENT.exec(line)
      if (ident) {
        const word = ident[0]
        const key = language.isCaseInsensitive ? word.toLowerCase() : word
        // a.type や rows.map のような、点のあとの名前は言葉として扱わない。
        if (before !== '.' && language.keywords.has(key)) push(word, 'keyword')
        else if (language.hasTypes && /^[A-Z][A-Za-z\d]*[a-z][A-Za-z\d]*$/.test(word)) push(word, 'type')
        else push(word)
        i += word.length
        continue
      }
    }
    push(ch)
    i += 1
  }
  if (plain !== '') out.push({ text: plain })
  return out
}
