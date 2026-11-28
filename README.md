# claude-mods

Claude Code の mod（見た目や振る舞いを足すプラグイン）の置き場。

| mod | できること |
| --- | --- |
| [pr-pane](./pr-pane) | GitHub の PR を、チャットの横のペインに出し続ける。一覧（このセッションで作った PR に ★、子セッションで作った PR に ◆）・概要・説明・差分（フォルダのツリーと、ファイルごとの差分。左右に並べる / まとめて出す） |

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

- 一覧: 開いている PR を全部。このセッションで作った PR は ★、子セッションで作った PR は ◆ を付けて、★・◆・ほかの順に出す。押すとその PR を開く
  - ★: このセッションの `gh pr create` や GitHub MCP の作成で作った PR
  - ◆: サブエージェントが作った PR と、このセッションが `create_session` で作ったセッションの PR（本文にそのセッションの URL があるか、`outcome_branch` のブランチの PR）
- 概要: 状態・ブランチ・増減・レビュー・マージの可否・CI のチェック
- 説明: PR の本文（テンプレートの `<!-- -->` は除く）
- 差分: GitHub の「Files changed」と同じ並び。上にフォルダのツリー、下にファイルごとの差分
  - ツリー: フォルダが先、ファイルが後。中がフォルダ 1 つだけのフォルダは `a/b/c` とつなげる。ファイルの前の印は `+` 追加・`●` 変更・`−` 削除・`→` 改名。フォルダを押すと畳み、ファイルを押すとその差分を開いてそこへ飛ぶ。「ツリーを隠す」で隠せる
  - ファイル: 見出しに道・増減・`■■■□□`（足した行と消した行の割合）。見出しを押すと開く・畳む。「すべて開く」「すべて閉じる」もある。初めは、上から 200 行に収まるファイルまでを開いておく
  - 「左右に並べる」は前を左・後を右に半分ずつ並べ、消した行を赤、足した行を緑の地に。「まとめて出す」は 1 本の差分。大きなファイルは 120 行ずつ出し、「ほか N 行」で続きを出す。長い差分の下に「↑ ツリーへ」と「閉じる」

30 秒ごと（中身が変わったときだけ描き直す）と、`git push`・`gh pr`・`git checkout`/`switch` のあとに取り直す。閉じたら `/pr-pane` で開き直す。描けない画面に当たっても、見出しとタブは残り、「初めの画面に戻す」で戻れる。

GitHub からは `gh pr`（GraphQL）、`gh api`（REST）、GitHub MCP の順に試して取る。読むだけで、GitHub に書き込むことはない。

## 直すとき

```bash
claude plugin test pr-pane
```

```bash
claude plugin validate .
```
