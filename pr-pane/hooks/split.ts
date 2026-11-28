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
