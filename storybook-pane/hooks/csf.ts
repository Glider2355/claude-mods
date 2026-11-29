// Storybook の story ファイル（CSF: *.stories.tsx など）と MDX を、実行せずに文字のまま読む。
// TypeScript のコンパイラは使えないので、括弧と文字列の対応だけを追う。完全ではないが、よく書く形は読める。

export type ArgRow = { name: string; value: string }

export type ArgTypeRow = { name: string; summary: string }

export type ParsedStory = {
  exportName: string
  // Storybook の左に出る名前。name / storyName が無ければ、export の名前から作る（WithIcon → With Icon）。
  name: string
  id: string
  tags: string[]
  args: ArgRow[]
  argTypes: ArgTypeRow[]
  hasPlay: boolean
  hasRender: boolean
  description: string
  // export const ... から、値の終わりまでと、あとから足した Name.args = ... の文。
  source: string
  // 1 から数えた行。
  line: number
}

export type ParsedMeta = {
  title: string
  // meta の id（あれば、title の代わりに id の頭になる）。
  id: string
  component: string
  // component の import 元（'./Button' など）。分からなければ ''。
  componentImport: string
  args: ArgRow[]
  argTypes: ArgTypeRow[]
  tags: string[]
  description: string
  source: string
  line: number
}

export type ParsedCsf = {
  meta: ParsedMeta | null
  stories: ParsedStory[]
}

export type ParsedMdx = {
  title: string
  // <Meta of={ButtonStories} /> の import 元（'./Button.stories' など）。
  of: string
  // 見出しや文章（import と JSX の部品を除いたもの）。Markdown として出す。
  body: string
  // 中で使っている story（<Canvas of={ButtonStories.Primary} /> の Primary）。
  storyRefs: string[]
}

const OPEN: Record<string, string> = { '{': '}', '[': ']', '(': ')' }
const CLOSE = new Set(['}', ']', ')'])
// この文字のあとの ' " ` は、文字列の始まり。それ以外（JSX の文の Don't など）は、ただの文字。
const BEFORE_STRING = new Set(['', '(', ',', '=', ':', '[', '!', '&', '|', '?', '{', '}', ';', '+', '-', '*', '%', '<', '>', '~', '^', '\n'])

function prevSignificant(src: string, i: number): string {
  for (let j = i - 1; j >= 0; j -= 1) {
    const c = src.charAt(j)
    if (c === ' ' || c === '\t' || c === '\r') continue
    if (c === '\n') return '\n'
    // return 'x' や case 'x' のように、語のあとに来る文字列。
    if (/[a-z]/.test(c)) {
      let k = j
      while (k >= 0 && /[a-z]/.test(src.charAt(k))) k -= 1
      const word = src.slice(k + 1, j + 1)
      return ['return', 'case', 'typeof', 'in', 'of', 'export', 'default', 'from', 'import'].includes(word) ? '' : c
    }
    return c
  }
  return ''
}

// i にある文字列（' " `）の、閉じのすぐあと。テンプレートの ${} の中も追う。
function skipString(src: string, i: number): number {
  const quote = src.charAt(i)
  let j = i + 1
  while (j < src.length) {
    const c = src.charAt(j)
    if (c === '\\') {
      j += 2
      continue
    }
    if (quote === '`' && c === '$' && src.charAt(j + 1) === '{') {
      j = skipBalanced(src, j + 1)
      continue
    }
    if (c === quote) return j + 1
    if (c === '\n' && quote !== '`') return j
    j += 1
  }
  return src.length
}

// i にあるコメントの終わりのすぐあと。コメントでなければ i。
function skipComment(src: string, i: number): number {
  if (src.charAt(i) !== '/') return i
  if (src.charAt(i + 1) === '/') {
    // http:// のような、JSX の文の中の // はコメントにしない。
    if (src.charAt(i - 1) === ':') return i
    const end = src.indexOf('\n', i)
    return end < 0 ? src.length : end
  }
  if (src.charAt(i + 1) === '*') {
    const end = src.indexOf('*/', i + 2)
    return end < 0 ? src.length : end + 2
  }
  return i
}

// i にある開き括弧（{ [ (）に対応する閉じのすぐあと。
export function skipBalanced(src: string, i: number): number {
  const stack: string[] = [OPEN[src.charAt(i)] ?? '}']
  let j = i + 1
  while (j < src.length && stack.length > 0) {
    const c = src.charAt(j)
    const skipped = skipComment(src, j)
    if (skipped !== j) {
      j = skipped
      continue
    }
    if ((c === '"' || c === "'" || c === '`') && BEFORE_STRING.has(prevSignificant(src, j))) {
      j = skipString(src, j)
      continue
    }
    if (OPEN[c]) stack.push(OPEN[c])
    else if (CLOSE.has(c)) {
      // 対応しない閉じは、読み違い。そこで止める。
      if (stack[stack.length - 1] === c) stack.pop()
      else return j + 1
    }
    j += 1
  }
  return j
}

// i から始まる式の終わり（括弧の外の , ; か、次の文の始まり）。
function skipExpression(src: string, i: number, stopAtComma: boolean): number {
  let j = i
  while (j < src.length) {
    const c = src.charAt(j)
    const skipped = skipComment(src, j)
    if (skipped !== j) {
      j = skipped
      continue
    }
    if ((c === '"' || c === "'" || c === '`') && BEFORE_STRING.has(prevSignificant(src, j))) {
      j = skipString(src, j)
      continue
    }
    if (OPEN[c]) {
      j = skipBalanced(src, j)
      continue
    }
    if (CLOSE.has(c)) return j
    if (c === ';') return j
    if (stopAtComma && c === ',') return j
    if (c === '\n') {
      // 行の頭に文が来たら、そこで終わり。続きの行（. や演算子で始まる）は続ける。
      const rest = src.slice(j + 1)
      const lead = /^[ \t]*/.exec(rest)?.[0] ?? ''
      const next = rest.slice(lead.length)
      if (lead === '' && /^(export|const|let|var|function|import|type|interface|class|async|[A-Za-z_$][\w$]*\s*\.\s*[\w$]+\s*=[^=])/.test(next)) {
        return j
      }
    }
    j += 1
  }
  return j
}

function lineAt(src: string, i: number): number {
  let line = 1
  for (let j = 0; j < i && j < src.length; j += 1) if (src.charAt(j) === '\n') line += 1
  return line
}

const IDENT = /^[A-Za-z_$][\w$]*/

// { a: 1, b, ...c, render(args) {...} } の、いちばん外の項目。値は文字のまま。
export function objectEntries(text: string): [string, string][] {
  const out: [string, string][] = []
  const body = text.trim()
  if (!body.startsWith('{')) return out
  const end = skipBalanced(body, 0) - 1
  let i = 1
  while (i < end) {
    const skipped = skipComment(body, i)
    if (skipped !== i) {
      i = skipped
      continue
    }
    const c = body.charAt(i)
    if (/\s|,/.test(c)) {
      i += 1
      continue
    }
    let key = ''
    if (body.startsWith('...', i)) {
      const valueEnd = skipExpression(body, i + 3, true)
      out.push([`...${body.slice(i + 3, valueEnd).trim()}`, ''])
      i = valueEnd + 1
      continue
    }
    if (c === '"' || c === "'" || c === '`') {
      const close = skipString(body, i)
      key = body.slice(i + 1, close - 1)
      i = close
    } else if (c === '[') {
      const close = skipBalanced(body, i)
      key = body.slice(i, close)
      i = close
    } else {
      const head = body.slice(i)
      const modifier = /^(async\s+|get\s+|set\s+)(?=[A-Za-z_$])/.exec(head)
      const offset = modifier ? modifier[0].length : 0
      const word = IDENT.exec(head.slice(offset)) ?? /^\d+/.exec(head.slice(offset))
      if (!word) {
        i += 1
        continue
      }
      key = word[0]
      i += offset + word[0].length
    }
    while (i < end && /\s/.test(body.charAt(i))) i += 1
    if (body.charAt(i) === ':') {
      const start = i + 1
      const valueEnd = skipExpression(body, start, true)
      out.push([key, body.slice(start, valueEnd).trim()])
      i = valueEnd + 1
    } else if (body.charAt(i) === '(') {
      // メソッド: render(args) { ... }
      const params = skipBalanced(body, i)
      let j = params
      while (j < end && body.charAt(j) !== '{') j += 1
      const close = j < end ? skipBalanced(body, j) : end
      out.push([key, `function${body.slice(i, close)}`])
      i = close
    } else {
      // { args } のような省略形。
      out.push([key, key])
    }
  }
  return out
}

const entry = (entries: [string, string][], key: string) => entries.find(([k]) => k === key)?.[1]

// 文字列リテラルなら中身、ほかは undefined。
export function stringLiteral(value: string | undefined): string | undefined {
  if (value === undefined) return undefined
  const text = value.trim().replace(/\s+as\s+const$/, '')
  const match = /^(['"`])([\s\S]*)\1$/.exec(text)
  const inner = match?.[2] ?? ''
  if (!match || (match[1] === '`' && inner.includes('${'))) return undefined
  return inner.replace(/\\(['"`\\])/g, '$1').replace(/\\n/g, '\n')
}

function stringArray(value: string | undefined): string[] {
  if (value === undefined) return []
  const text = value.trim()
  if (!text.startsWith('[')) return []
  const out: string[] = []
  const re = /(['"`])((?:\\.|(?!\1).)*)\1/g
  for (let m = re.exec(text); m; m = re.exec(text)) out.push(m[2] ?? '')
  return out
}

// 値を 1 行に縮める。長いものは … で切る。
export function brief(value: string, max = 80): string {
  const one = value.replace(/\s+/g, ' ').trim()
  return one.length > max ? `${one.slice(0, max - 1)}…` : one
}

function argRows(value: string | undefined): ArgRow[] {
  if (value === undefined) return []
  return objectEntries(value).map(([name, v]) => ({ name, value: v === '' ? '' : brief(v) }))
}

function argTypeRows(value: string | undefined): ArgTypeRow[] {
  if (value === undefined) return []
  return objectEntries(value).map(([name, v]) => {
    const parts: string[] = []
    const inner = objectEntries(v)
    if (inner.length === 0) return { name, summary: brief(v) }
    const control = entry(inner, 'control')
    if (control !== undefined) {
      const literal = stringLiteral(control)
      const type = literal ?? stringLiteral(entry(objectEntries(control), 'type'))
      parts.push(control.trim() === 'false' ? 'コントロールなし' : `control ${type ?? brief(control, 30)}`)
    }
    const options = entry(inner, 'options')
    if (options !== undefined) {
      const list = stringArray(options)
      parts.push(`options ${list.length > 0 ? list.join(' | ') : brief(options, 40)}`)
    }
    const action = entry(inner, 'action')
    if (action !== undefined) parts.push(`action ${stringLiteral(action) ?? brief(action, 30)}`)
    const description = stringLiteral(entry(inner, 'description'))
    if (description !== undefined) parts.push(description)
    const type = entry(inner, 'type')
    if (type !== undefined && control === undefined) parts.push(`type ${stringLiteral(type) ?? brief(type, 30)}`)
    return { name, summary: brief(parts.join(' · '), 120) }
  })
}

// parameters.docs.description.{component|story}
function docsDescription(parameters: string | undefined, which: 'component' | 'story'): string {
  if (parameters === undefined) return ''
  const docs = entry(objectEntries(parameters), 'docs')
  if (docs === undefined) return ''
  const description = entry(objectEntries(docs), 'description')
  if (description === undefined) return ''
  return stringLiteral(entry(objectEntries(description), which)) ?? ''
}

// 文のすぐ上の /** ... */ を、説明として読む。
function jsdocBefore(src: string, i: number): string {
  const before = src.slice(0, i).replace(/\s+$/, '')
  if (!before.endsWith('*/')) return ''
  const start = before.lastIndexOf('/**')
  if (start < 0) return ''
  return before
    .slice(start + 3, -2)
    .split('\n')
    .map(line => line.replace(/^\s*\*\s?/, ''))
    .join('\n')
    .trim()
}

// lodash の startCase と同じ分け方。Storybook は export の名前から story の名前をこう作る。
export function storyNameFromExport(key: string): string {
  const words = key
    .replace(/['’]/g, '')
    .match(/[A-Z]{2,}(?=[A-Z][a-z]|[0-9]|\b)|[A-Z]?[a-z]+|[A-Z]|[0-9]+/g)
  if (!words) return key
  return words.map(word => word.charAt(0).toUpperCase() + word.slice(1)).join(' ')
}

// Storybook の sanitize と同じ。
export function sanitize(text: string): string {
  return text
    .toLowerCase()
    .replace(/[ ’–—―′¿'`~!@#$%^&*()_|+\-=?;:'",.<>{}[\]\\/]/gi, '-')
    .replace(/-+/g, '-')
    .replace(/^-+/, '')
    .replace(/-+$/, '')
}

export function toId(kind: string, name?: string): string {
  return name === undefined ? sanitize(kind) : `${sanitize(kind)}--${sanitize(name)}`
}

// 値（= の右）の、オブジェクトの部分。meta.story({...}) や defineMeta({...}) や satisfies も見る。
function objectOf(value: string): string | undefined {
  const text = value.trim().replace(/\s+(satisfies|as)\s+[\s\S]*$/, '')
  if (text.startsWith('{')) return text.slice(0, skipBalanced(text, 0))
  const call = /^[\w$.]+\s*(<[^>]*>)?\s*\(\s*\{/.exec(text)
  if (call) {
    const open = call[0].length - 1
    return text.slice(open, skipBalanced(text, open))
  }
  return undefined
}

type Statement = { start: number; valueStart: number; end: number }

function statementAt(src: string, start: number, valueStart: number): Statement {
  return { start, valueStart, end: skipExpression(src, valueStart, false) }
}

function findDeclaration(src: string, name: string): Statement | undefined {
  const re = new RegExp(`(^|\\n)\\s*(?:export\\s+)?(?:const|let|var)\\s+${name.replace(/\$/g, '\\$')}\\s*(?::[^=]+)?=\\s*`, 'g')
  const m = re.exec(src)
  if (!m) return undefined
  const start = m.index + (m[1] ?? '').length
  return statementAt(src, start, m.index + m[0].length)
}

function importOf(src: string, name: string): string {
  const named = new RegExp(`import\\s+(?:type\\s+)?(?:[\\w$]+\\s*,\\s*)?\\{[^}]*\\b${name}\\b[^}]*\\}\\s*from\\s*['"]([^'"]+)['"]`)
  const def = new RegExp(`import\\s+${name}\\s*(?:,[^;]*)?from\\s*['"]([^'"]+)['"]`)
  const star = new RegExp(`import\\s+\\*\\s+as\\s+${name}\\s+from\\s*['"]([^'"]+)['"]`)
  return named.exec(src)?.[1] ?? def.exec(src)?.[1] ?? star.exec(src)?.[1] ?? ''
}

// Name.args = {...} / Name.storyName = '...' のような、あとから足す文。
function assignments(src: string, name: string): { key: string; value: string; start: number; end: number }[] {
  const out: { key: string; value: string; start: number; end: number }[] = []
  const re = new RegExp(`(^|\\n)${name.replace(/\$/g, '\\$')}\\.([\\w$]+)\\s*=\\s*`, 'g')
  for (let m = re.exec(src); m; m = re.exec(src)) {
    const valueStart = m.index + m[0].length
    const end = skipExpression(src, valueStart, false)
    out.push({ key: m[2] ?? '', value: src.slice(valueStart, end).trim(), start: m.index + (m[1] ?? '').length, end })
  }
  return out
}

const cut = (text: string, max = 6000) => (text.length > max ? `${text.slice(0, max)}\n// …（長いので、ここまで）` : text)

function endOfStatement(src: string, end: number): number {
  return src.charAt(end) === ';' ? end + 1 : end
}

// meta の title が無いときに、Storybook がファイルの道から作る title。
export function autoTitle(relativePath: string, prefix = ''): string {
  const parts = relativePath.split('/').filter(part => part !== '' && part !== '.')
  const file = parts.pop() ?? ''
  const base = file.replace(/\.(stories|story)\.[^.]+$/, '').replace(/\.mdx$/, '').replace(/\.[^.]+$/, '')
  const segments = [...parts]
  // Button/Button.stories.tsx は Button にする。index.stories.tsx も、フォルダの名前にする。
  if (base !== '' && base.toLowerCase() !== 'index' && base !== segments[segments.length - 1]) segments.push(base)
  const title = segments.join('/')
  return [prefix.replace(/\/+$/, ''), title].filter(part => part !== '').join('/')
}

export function parseCsf(src: string, fallbackTitle = ''): ParsedCsf {
  // export default の、オブジェクトか名前。
  let meta: ParsedMeta | null = null
  let metaEntries: [string, string][] = []
  const defaultMatch = /(^|\n)\s*export\s+default\s+/.exec(src)
  let metaStatement: Statement | undefined
  let metaObject: string | undefined
  if (defaultMatch) {
    const valueStart = defaultMatch.index + defaultMatch[0].length
    const statement = statementAt(src, defaultMatch.index + (defaultMatch[1] ?? '').length, valueStart)
    const value = src.slice(valueStart, statement.end)
    metaObject = objectOf(value)
    if (metaObject === undefined) {
      const name = IDENT.exec(value.trim())?.[0]
      const declaration = name ? findDeclaration(src, name) : undefined
      if (declaration) {
        metaStatement = declaration
        metaObject = objectOf(src.slice(declaration.valueStart, declaration.end))
      }
    } else {
      metaStatement = statement
    }
  }
  // CSF の factory（const meta = preview.meta({...})）や Svelte の defineMeta で、export default が無いもの。
  if (metaObject === undefined) {
    const factory = /(^|\n)\s*(?:export\s+)?const\s+(?:[\w$]+|\{[^}]*\})\s*=\s*(?:[\w$]+\.meta|defineMeta)\s*\(/.exec(src)
    if (factory) {
      const start = factory.index + (factory[1] ?? '').length
      const valueStart = src.indexOf('=', start) + 1
      metaStatement = statementAt(src, start, valueStart)
      metaObject = objectOf(src.slice(valueStart, metaStatement.end))
    }
  }
  if (metaObject !== undefined && metaStatement) {
    metaEntries = objectEntries(metaObject)
    const component = (entry(metaEntries, 'component') ?? '').trim()
    const componentName = IDENT.exec(component)?.[0] ?? ''
    const parameters = entry(metaEntries, 'parameters')
    meta = {
      title: stringLiteral(entry(metaEntries, 'title')) ?? fallbackTitle,
      id: stringLiteral(entry(metaEntries, 'id')) ?? '',
      component: componentName,
      componentImport: componentName === '' ? '' : importOf(src, componentName),
      args: argRows(entry(metaEntries, 'args')),
      argTypes: argTypeRows(entry(metaEntries, 'argTypes')),
      tags: stringArray(entry(metaEntries, 'tags')),
      description: docsDescription(parameters, 'component') || jsdocBefore(src, metaStatement.start),
      source: cut(src.slice(metaStatement.start, endOfStatement(src, metaStatement.end))),
      line: lineAt(src, metaStatement.start),
    }
  }

  const include = stringArray(entry(metaEntries, 'includeStories'))
  const exclude = stringArray(entry(metaEntries, 'excludeStories'))
  const kind = meta ? meta.id || meta.title : fallbackTitle

  const stories: ParsedStory[] = []
  const seen = new Set<string>()
  const exportRe = /(^|\n)[ \t]*export\s+(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=\n]+)?=\s*|(^|\n)[ \t]*export\s+(?:async\s+)?function\s+([A-Za-z_$][\w$]*)\s*\(/g
  for (let m = exportRe.exec(src); m; m = exportRe.exec(src)) {
    const exportName = m[2] ?? m[4]
    if (!exportName || exportName.startsWith('__') || seen.has(exportName)) continue
    if (include.length > 0 && !include.includes(exportName)) continue
    if (exclude.includes(exportName)) continue
    const start = m.index + (m[1] ?? m[3] ?? '').length
    let valueStart = m.index + m[0].length
    let end: number
    let value: string
    if (m[4] !== undefined) {
      // export function Name(args) { ... }
      valueStart -= 1
      const params = skipBalanced(src, valueStart)
      let j = params
      while (j < src.length && src.charAt(j) !== '{') j += 1
      end = j < src.length ? skipBalanced(src, j) : src.length
      value = `function${src.slice(valueStart, end)}`
    } else {
      end = skipExpression(src, valueStart, false)
      value = src.slice(valueStart, end).trim()
    }
    // meta を export const meta = ... と書いたもの、Svelte の { Story } は story ではない。
    if (metaStatement && start === metaStatement.start) continue
    if (/^(?:[\w$]+\.meta|defineMeta)\s*\(/.test(value)) continue
    seen.add(exportName)

    const object = objectOf(value)
    const entries = object !== undefined ? objectEntries(object) : []
    const later = assignments(src, exportName)
    const laterValue = (key: string) => later.filter(one => one.key === key).pop()?.value
    const isFunction = object === undefined && (/=>/.test(value.slice(0, 200)) || value.startsWith('function'))
    const isBound = /\.bind\s*\(/.test(value)

    const name =
      stringLiteral(entry(entries, 'name')) ??
      stringLiteral(entry(entries, 'storyName')) ??
      stringLiteral(laterValue('storyName')) ??
      stringLiteral(laterValue('name')) ??
      storyNameFromExport(exportName)
    const argsValue = laterValue('args') ?? entry(entries, 'args')
    const argTypesValue = laterValue('argTypes') ?? entry(entries, 'argTypes')
    const parameters = laterValue('parameters') ?? entry(entries, 'parameters')
    const tags = stringArray(laterValue('tags') ?? entry(entries, 'tags'))
    const hasPlay = entry(entries, 'play') !== undefined || laterValue('play') !== undefined
    const hasRender = entry(entries, 'render') !== undefined || isFunction || isBound
    const tail = later.map(one => src.slice(one.start, endOfStatement(src, one.end))).join('\n')

    stories.push({
      exportName,
      name,
      id: toId(kind, storyNameFromExport(exportName)),
      tags,
      args: argRows(argsValue),
      argTypes: argTypeRows(argTypesValue),
      hasPlay,
      hasRender,
      description: docsDescription(parameters, 'story') || jsdocBefore(src, start),
      source: cut([src.slice(start, endOfStatement(src, end)), tail].filter(part => part !== '').join('\n\n')),
      line: lineAt(src, start),
    })
  }

  return { meta, stories }
}

// MDX の Doc。<Meta title="..." /> か <Meta of={X} />、本文、使っている story。
export function parseMdx(src: string): ParsedMdx {
  const metaTag = /<Meta\b([^>]*?)\/?>/.exec(src)
  const attrs = metaTag?.[1] ?? ''
  const title = /title\s*=\s*(?:"([^"]*)"|'([^']*)'|\{\s*['"`]([^'"`]*)['"`]\s*\})/.exec(attrs)
  const ofName = /of\s*=\s*\{\s*([\w$]+)\s*\}/.exec(attrs)?.[1] ?? ''
  const storyRefs: string[] = []
  const refRe = /of\s*=\s*\{\s*[\w$]+\.([\w$]+)\s*\}/g
  for (let m = refRe.exec(src); m; m = refRe.exec(src)) {
    const ref = m[1] ?? ''
    if (ref !== '' && !storyRefs.includes(ref)) storyRefs.push(ref)
  }

  // import / export の文（何行かにまたがるものも）を除く。
  const kept: string[] = []
  let isSkipping = false
  for (const line of src.split('\n')) {
    const ends = /(from\s+['"][^'"]+['"]|;)\s*$/.test(line) || /^import\s+['"]/.test(line)
    if (!isSkipping && /^(import|export)\s/.test(line)) {
      isSkipping = !ends
      continue
    }
    if (isSkipping) {
      if (ends || /^\s*[})\]]/.test(line)) isSkipping = false
      continue
    }
    kept.push(line)
  }

  const body = kept
    .join('\n')
    .replace(/<Meta\b[^>]*\/?>/g, '')
    // <Canvas of={X.Primary} /> のような部品は、何を出すかだけを 1 行にする。
    .replace(/<(Canvas|Story|Primary|Controls|ArgTypes|Stories|Source|Description|Subtitle|Title)\b([^>]*?)\/>/g, (_all, tag: string, rest: string) => {
      const of = /of\s*=\s*\{\s*([\w$.]+)\s*\}/.exec(rest)?.[1]
      return `\n> ▣ ${tag}${of ? `: ${of}` : ''}\n`
    })
    .replace(/<\/?[A-Z][\w.]*\b[^>]*>/g, '')
    .replace(/\{\/\*[\s\S]*?\*\/\}/g, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim()

  return {
    title: title ? (title[1] ?? title[2] ?? title[3] ?? '') : '',
    of: ofName === '' ? '' : importOf(src, ofName),
    body,
    storyRefs,
  }
}

// .storybook/main の stories: [...]。文字列か { directory, files, titlePrefix }。
export type StoriesSpec = { directory: string; titlePrefix: string }

export function parseMain(src: string): { framework: string; specs: StoriesSpec[] } {
  const config = /(?:export\s+default|module\.exports\s*=|const\s+config\s*(?::[^=]+)?=)\s*/.exec(src)
  const at = config ? config.index + config[0].length : -1
  const object = at >= 0 ? objectOf(src.slice(at)) : undefined
  const entries = object !== undefined ? objectEntries(object) : []
  const frameworkValue = entry(entries, 'framework')
  const framework =
    stringLiteral(frameworkValue) ??
    (frameworkValue !== undefined ? stringLiteral(entry(objectEntries(frameworkValue), 'name')) : undefined) ??
    /['"](@storybook\/[\w-]+)['"]/.exec(frameworkValue ?? '')?.[1] ??
    ''
  const specs: StoriesSpec[] = []
  const storiesValue = entry(entries, 'stories')?.trim() ?? ''
  if (storiesValue.startsWith('[')) {
    const inner = `{${storiesValue.slice(1, skipBalanced(storiesValue, 0) - 1)}}`
    // 配列の要素を、オブジェクトの項目として読む（文字列は key に、オブジェクトは ...に入る）。
    let i = 1
    while (i < inner.length - 1) {
      const c = inner.charAt(i)
      if (c === '"' || c === "'" || c === '`') {
        const close = skipString(inner, i)
        const glob = inner.slice(i + 1, close - 1)
        specs.push({ directory: globBase(glob), titlePrefix: '' })
        i = close
      } else if (c === '{') {
        const close = skipBalanced(inner, i)
        const spec = objectEntries(inner.slice(i, close))
        specs.push({
          directory: (stringLiteral(entry(spec, 'directory')) ?? '.').replace(/\/+$/, ''),
          titlePrefix: stringLiteral(entry(spec, 'titlePrefix')) ?? '',
        })
        i = close
      } else {
        i += 1
      }
    }
  }
  return { framework, specs }
}

// '../src/**/*.stories.@(ts|tsx)' → '../src'
export function globBase(glob: string): string {
  const parts = glob.split('/')
  const base: string[] = []
  for (const part of parts) {
    if (/[*?{}[\]()!+@]/.test(part)) break
    base.push(part)
  }
  // 最後がファイルの名前（拡張子つき）なら、その親。
  if (base.length === parts.length) base.pop()
  return base.join('/') || '.'
}

export const STORY_FILE = /\.(stories|story)\.(tsx?|jsx?|mjs|cjs|mts|cts|svelte|vue)$/
export const MDX_FILE = /\.mdx$/
