# claude-mods

Claude Code の mod（見た目や振る舞いを足すプラグイン）の置き場。

| mod | できること |
| --- | --- |
| [pr-pane](./pr-pane) | GitHub の PR と issue を、チャットの横のペインに出し続ける。PR の一覧・概要・説明・差分（左右に並べる / まとめて出す）、issue の一覧・本文・コメント、このセッションと子セッションが扱っている issue / PR（★ / ◆ の印と「担当」タブ） |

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

タブは `PR`・`Issue`・`担当`・`概要`・`説明`・`差分`。概要・説明・差分は、上に出している PR のもの。

- PR: 開いている PR を全部。このセッションが扱っている PR は ★、子セッションが扱っている PR は ◆ を付けて、★・◆・ほかの順に出す。押すとその PR を開く
- Issue: 開いている issue（「閉じた」に切り替えられる。新しいほうから 500 件まで）。ラベル・作った人・担当・コメントの数と、その issue を閉じると書いている PR（`Closes #12`）を出す。PR と同じ ★ / ◆ を付けて先に並べる。押すと、本文とコメント（新しいほうから 50 件）を出す。対応する PR があれば、そこから開ける
- 担当: このセッション・サブエージェント・子セッション（1 つずつ）ごとに、扱っている issue と PR を並べる。閉じたもの・マージ済みのものも出す。押すと開く。子セッションには、そのセッションへのリンクを出す
- 概要: 状態・ブランチ・増減・レビュー・マージの可否・CI のチェック
- 説明: PR の本文（テンプレートの `<!-- -->` は除く）
- 差分: 変えたファイルごとに開く。「左右に並べる」は前を左・後を右に半分ずつ並べ、消した行を赤、足した行を緑の地に。「まとめて出す」は 1 本の差分。大きなファイルは 120 行ずつ出し、「ほか N 行」で続きを出す

### 「扱っている」の決め方

番号か URL で名指ししたものを数える。一覧を取っただけでは数えない。

- ★ このセッション
  - プロンプトに書いた `#12` や issue / PR の URL
  - `gh issue view 12`・`gh pr comment 7`・`gh api repos/o/r/issues/12` など、番号を名指しした `gh` の呼び出しと、GitHub MCP の issue / PR の道具（読む・書く・作る）
  - `gh pr create`・`gh issue create` や GitHub MCP で作ったもの、コミットの文の `#12`
  - 今のブランチの PR
- ◆ 子セッション
  - サブエージェント: その中の道具の呼び出しが名指ししたものと、頼んだ文（Agent のプロンプト）に書いたもの
  - `create_session` で作ったセッション: 頼んだ文（作るときのプロンプトと、あとから `send_message` で送った文）に書いたもの、本文にそのセッションの URL がある PR、`outcome_branch` のブランチの PR
- どちらも、扱っている PR が `Closes #12` と書いていれば、#12 も扱っているものに数える

`create_session` で作ったセッションの中の道具の呼び出しは、こちらからは見えない。そのセッションが頼まれていない issue を読んでも、PR に書かれるまでは出ない。貼ったログの `#1`〜`#30` のように `#番号` が 9 個以上並ぶ文は、番号を拾わない（URL は拾う）。

30 秒ごと（中身が変わったときだけ描き直す）と、`git push`・`gh pr`・`git checkout`/`switch` のあとに取り直す。閉じたら `/pr-pane` で開き直す。描けない画面に当たっても、見出しとタブは残り、「初めの画面に戻す」で戻れる。

GitHub からは、PR は `gh pr`（GraphQL）、`gh api`（REST）、GitHub MCP の順に、issue は `gh api`、GitHub MCP の順に試して取る。読むだけで、GitHub に書き込むことはない。

GitHub Projects のボードは出さない。クラウドのセッションからは、Projects に届く道（GraphQL と、ユーザー・組織の Projects の REST）が閉じていて、GitHub MCP にも Projects の道具が無い。

## 直すとき

```bash
claude plugin test pr-pane
```

```bash
claude plugin validate .
```
