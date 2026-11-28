# claude-mods

Claude Code の mod（見た目や振る舞いを足すプラグイン）の置き場。

| mod | できること |
| --- | --- |
| [pr-pane](./pr-pane) | GitHub の PR を、チャットの横のペインに出し続ける。一覧（このセッションで作った PR に ★）・概要・説明・差分（左右に並べる / まとめて出す） |

## 入れ方

ターミナルのセッションのプロンプトで:

```
/plugin install pr-pane --marketplace Glider2355/claude-mods
```

シェルから:

```bash
claude plugin install pr-pane --marketplace Glider2355/claude-mods
```

デスクトップアプリ（`/plugin` が使えないとき）: プロンプトの横の + → Plugins → Add marketplace に `Glider2355/claude-mods` を入れ、Add plugin。

claude.ai（クラウドのセッションでも使う）: プラグインのページの「追加」→「マーケットプレイスを追加」に `Glider2355/claude-mods` を入れる。

## pr-pane

- 一覧: 開いている PR を全部。このセッションで作った PR は ★ を付けて先頭に出す。押すとその PR を開く
- 概要: 状態・ブランチ・増減・レビュー・マージの可否・CI のチェック
- 説明: PR の本文（テンプレートの `<!-- -->` は除く）
- 差分: 変えたファイルごとに開く。「左右に並べる」は消した行を赤、足した行を緑に。「まとめて出す」は言語の色も付く

30 秒ごとと、`git push`・`gh pr`・`git checkout`/`switch` のあとに取り直す。閉じたら `/pr-pane` で開き直す。

GitHub からは `gh pr`（GraphQL）、`gh api`（REST）、GitHub MCP の順に試して取る。読むだけで、GitHub に書き込むことはない。

## 直すとき

```bash
claude plugin test pr-pane
```

```bash
claude plugin validate .
```
