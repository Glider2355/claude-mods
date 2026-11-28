// GitHub の unified diff（patch）を、左（前）と右（後）の行に組み直す。

export type SideKind = 'context' | 'removed' | 'added' | 'empty'

export type Side = { no: number | null; text: string; kind: SideKind }

export type SplitRow =
  | { kind: 'hunk'; text: string }
  | { kind: 'line'; left: Side; right: Side }

const EMPTY: Side = { no: null, text: '', kind: 'empty' }

const HUNK = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@(.*)$/

export function splitRows(patch: string): SplitRow[] {
  const rows: SplitRow[] = []
  let oldNo = 0
  let newNo = 0
  let isInHunk = false
  let removed: Side[] = []
  let added: Side[] = []

  // 消した行と足した行は、並んだ順に左右で組にする。
  const flush = () => {
    const n = Math.max(removed.length, added.length)
    for (let i = 0; i < n; i++) {
      rows.push({ kind: 'line', left: removed[i] ?? EMPTY, right: added[i] ?? EMPTY })
    }
    removed = []
    added = []
  }

  for (const line of patch.split('\n')) {
    const hunk = HUNK.exec(line)
    if (hunk) {
      flush()
      oldNo = Number(hunk[1])
      newNo = Number(hunk[2])
      isInHunk = true
      rows.push({ kind: 'hunk', text: line })
      continue
    }
    if (!isInHunk || line.startsWith('\\')) continue
    const mark = line[0]
    const text = line.slice(1)
    if (mark === '-') {
      removed.push({ no: oldNo++, text, kind: 'removed' })
    } else if (mark === '+') {
      added.push({ no: newNo++, text, kind: 'added' })
    } else {
      flush()
      rows.push({
        kind: 'line',
        left: { no: oldNo++, text, kind: 'context' },
        right: { no: newNo++, text, kind: 'context' },
      })
    }
  }
  flush()

  return rows
}

// 全角の字は 2 桁を取る。揃えるときは字数でなく桁で数える。
function charWidth(code: number) {
  if (
    (code >= 0x1100 && code <= 0x115f) ||
    (code >= 0x2e80 && code <= 0xa4cf) ||
    (code >= 0xac00 && code <= 0xd7a3) ||
    (code >= 0xf900 && code <= 0xfaff) ||
    (code >= 0xfe30 && code <= 0xfe4f) ||
    (code >= 0xff00 && code <= 0xff60) ||
    (code >= 0xffe0 && code <= 0xffe6) ||
    (code >= 0x1f300 && code <= 0x1faff) ||
    (code >= 0x20000 && code <= 0x3fffd)
  ) {
    return 2
  }
  return 1
}

export function displayWidth(text: string) {
  let width = 0
  for (const ch of text) width += charWidth(ch.codePointAt(0) ?? 0)
  return width
}

// 桁 width に収め、足りない分は空白で埋める。収まらなければ末尾を … にする。
export function fit(raw: string, width: number) {
  const text = raw.replace(/\t/g, '  ')
  if (displayWidth(text) <= width) return text + ' '.repeat(width - displayWidth(text))
  let out = ''
  let used = 0
  for (const ch of text) {
    const w = charWidth(ch.codePointAt(0) ?? 0)
    if (used + w > width - 1) break
    out += ch
    used += w
  }
  return `${out}…${' '.repeat(width - 1 - used)}`
}
