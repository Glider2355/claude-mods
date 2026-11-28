// 変えたファイルの道から、GitHub の「Files changed」の左に出るフォルダのツリーを組む。

import type { PrFile } from '../types'

type Dir = { name: string; path: string; dirs: Dir[]; files: PrFile[] }

export type TreeRow =
  | { kind: 'dir'; path: string; name: string; depth: number; isOpen: boolean; fileCount: number }
  | { kind: 'file'; path: string; name: string; depth: number; file: PrFile }

// 大文字と小文字を分けずに並べる。同じなら元の文字で決める（並びを毎回同じにする）。
const byName = (a: string, b: string) => {
  const x = a.toLowerCase()
  const y = b.toLowerCase()
  if (x !== y) return x < y ? -1 : 1
  return a < b ? -1 : a > b ? 1 : 0
}

export const baseName = (path: string) => path.slice(path.lastIndexOf('/') + 1)

// 末尾の / を含む、フォルダの部分。いちばん上のファイルは ''。
export const dirName = (path: string) => path.slice(0, path.lastIndexOf('/') + 1)

function build(files: readonly PrFile[]): Dir {
  const root: Dir = { name: '', path: '', dirs: [], files: [] }
  for (const file of files) {
    const parts = file.path.split('/')
    let at = root
    for (const part of parts.slice(0, -1)) {
      let next = at.dirs.find(d => d.name === part)
      if (!next) {
        next = { name: part, path: at.path === '' ? part : `${at.path}/${part}`, dirs: [], files: [] }
        at.dirs.push(next)
      }
      at = next
    }
    at.files.push(file)
  }
  return tidy(root)
}

// フォルダを先、ファイルを後に、それぞれ名前の順に並べる。中がフォルダ 1 つだけのフォルダは、
// その子とつなげて 1 行にする（a/b/c）。GitHub のツリーと同じ。
function tidy(dir: Dir): Dir {
  const dirs = dir.dirs.map(tidy).map(joined).sort((a, b) => byName(a.name, b.name))
  const files = [...dir.files].sort((a, b) => byName(baseName(a.path), baseName(b.path)))
  return { ...dir, dirs, files }
}

function joined(dir: Dir): Dir {
  const only = dir.dirs[0]
  if (dir.files.length > 0 || dir.dirs.length !== 1 || !only) return dir
  return { ...only, name: `${dir.name}/${only.name}` }
}

const countFiles = (dir: Dir): number => dir.files.length + dir.dirs.reduce((n, d) => n + countFiles(d), 0)

// ツリーの行を上から順に。closed にあるフォルダは畳み、中の行を出さない。
export function treeRows(files: readonly PrFile[], closed: ReadonlySet<string> = new Set()): TreeRow[] {
  const rows: TreeRow[] = []
  const walk = (dir: Dir, depth: number) => {
    for (const child of dir.dirs) {
      const isOpen = !closed.has(child.path)
      rows.push({ kind: 'dir', path: child.path, name: child.name, depth, isOpen, fileCount: countFiles(child) })
      if (isOpen) walk(child, depth + 1)
    }
    for (const file of dir.files) {
      rows.push({ kind: 'file', path: file.path, name: baseName(file.path), depth, file })
    }
  }
  walk(build(files), 0)
  return rows
}

// ファイルを、ツリーで上から読んだ順に。差分の並びをツリーと揃えるのに使う。
export function treeOrder(files: readonly PrFile[]): PrFile[] {
  return treeRows(files).flatMap(row => (row.kind === 'file' ? [row.file] : []))
}

// GitHub のファイルの見出しの ■■■□□。足した行と消した行の割合を 5 つの升で示す。
export function statBlocks(additions: number, deletions: number): { added: number; removed: number; neutral: number } {
  const total = additions + deletions
  if (total <= 0) return { added: 0, removed: 0, neutral: 5 }
  if (total <= 5) return { added: additions, removed: deletions, neutral: 5 - total }
  // 少しでもあれば 1 升は出す。
  let added = additions === 0 ? 0 : Math.max(1, Math.round((additions / total) * 5))
  let removed = deletions === 0 ? 0 : Math.max(1, Math.round((deletions / total) * 5))
  while (added + removed > 5) {
    if (added >= removed) added--
    else removed--
  }
  return { added, removed, neutral: 5 - added - removed }
}
