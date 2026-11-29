// プロンプトの上の「開く」ボタンを、この repo の mod（pr-pane・context-pane・storybook-pane）で 1 行にまとめる。
// 3 つの mod に同じこのファイルを置く。直すときは 3 つとも同じに直す。
//
// プロンプトの上の帯は、mod ごとに 1 行ずつ縦に積まれる。そこで、入っている mod のうち ORDER で先頭のものだけが行を出し、
// 閉じているペインのボタンを横に並べる。ほかの mod は行を出さない。
// 入っているかどうかは、各 mod が始まりに書く `launcher` の値で見る（この仕組みを持たない古い版は、数えずに自分の行を出させる）。
// ほかの mod のペインは、その mod のスラッシュコマンドを走らせて開く（エンジンが空いてから走る）。
import type { ElementTable, EngineInterface as Engine } from 'claude-code'

export type LauncherMod = 'pr-pane' | 'context-pane' | 'storybook-pane'

// この仕組みの版。各 mod は session.start で、自分の `launcher` にこれを書く。
export const LAUNCHER = 1

const ORDER: LauncherMod[] = ['pr-pane', 'context-pane', 'storybook-pane']
const LABEL: Record<LauncherMod, string> = {
  'pr-pane': 'PR',
  'context-pane': 'コンテキスト',
  'storybook-pane': 'Storybook',
}

type Seen = { isPresent: boolean; isOpen: boolean }

// isOpen は atom の shape 'open-1' で書かれている（{ shape, value }）。書かれていなければ、開いているものとみなす。
const openOf = (held: { shape: string; value: boolean } | undefined) => (held?.shape === 'open-1' ? held.value : true)
const presentOf = (held: number | undefined) => typeof held === 'number' && held >= 1

// 描く途中で読むので、どれかが変わると描き直される。$.state の plugin と key は、文字のまま書く決まり。
async function seen($: Engine): Promise<Record<LauncherMod, Seen>> {
  const [prLauncher, prOpen, contextLauncher, contextOpen, storybookLauncher, storybookOpen] = await Promise.all([
    $.state.get({ plugin: 'pr-pane', key: 'launcher' }),
    $.state.get({ plugin: 'pr-pane', key: 'isOpen' }),
    $.state.get({ plugin: 'context-pane', key: 'launcher' }),
    $.state.get({ plugin: 'context-pane', key: 'isOpen' }),
    $.state.get({ plugin: 'storybook-pane', key: 'launcher' }),
    $.state.get({ plugin: 'storybook-pane', key: 'isOpen' }),
  ])
  return {
    'pr-pane': { isPresent: presentOf(prLauncher.value), isOpen: openOf(prOpen.value) },
    'context-pane': { isPresent: presentOf(contextLauncher.value), isOpen: openOf(contextOpen.value) },
    'storybook-pane': { isPresent: presentOf(storybookLauncher.value), isOpen: openOf(storybookOpen.value) },
  }
}

// self が行を出す番なら、その行。出さないなら null（呼ぶ側は next(e) を返す）。
// selfIsOpen は self の isOpen（自分の atom から読んだもの。書く前の初めの値も含めて正しい）。
export async function launcherRow(
  $: Engine,
  ui: ElementTable<'desktop'>,
  self: LauncherMod,
  selfIsOpen: boolean,
  openSelf: () => void,
): Promise<JSX.Element | null> {
  const all = await seen($)
  all[self] = { isPresent: true, isOpen: selfIsOpen }
  const present = ORDER.filter(mod => all[mod].isPresent)
  if (present[0] !== self) return null
  const closed = present.filter(mod => !all[mod].isOpen)
  if (closed.length === 0) return null
  const { Box, Text, Button } = ui

  return (
    <Box flexDirection="row" gap={1} flexWrap="wrap" alignItems="center">
      <Text dimColor>ペインを開く</Text>
      {closed.map(mod => (
        <Button
          key={`reopen-${mod}`}
          onPress={() => {
            if (mod === self) openSelf()
            else void Promise.resolve($.command.run({ command: mod })).catch(() => undefined)
          }}
        >
          {LABEL[mod]}
        </Button>
      ))}
    </Box>
  )
}
