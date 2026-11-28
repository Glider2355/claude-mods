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

// patch の先頭 max 行だけにする。途中で切った最後の hunk は、@@ の行数を残した行に合わせて
// 書き直す（合わないと diff として読めず、ただの文字として出る）。
export function cutPatch(patch: string, max: number): string {
  const lines = patch.split('\n')
  if (lines.length <= max) return patch
  const kept = lines.slice(0, max)
  let header = -1
  for (let i = kept.length - 1; i >= 0; i--) {
    if (HUNK.test(kept[i] ?? '')) {
      header = i
      break
    }
  }
  if (header < 0) return kept.join('\n')
  let oldCount = 0
  let newCount = 0
  for (const line of kept.slice(header + 1)) {
    if (line.startsWith('\\')) continue
    if (line[0] !== '+') oldCount++
    if (line[0] !== '-') newCount++
  }
  const m = HUNK.exec(kept[header] ?? '')
  if (m) kept[header] = `@@ -${m[1]},${oldCount} +${m[2]},${newCount} @@${m[3]}`
  return kept.join('\n')
}
