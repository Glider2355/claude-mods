# claude-mods

Claude Code の mod（見た目や振る舞いを足すプラグイン）の置き場。

| mod | できること |
| --- | --- |
| [pr-pane](./pr-pane) | GitHub の PR と issue を、チャットの横のペインに出し続ける。PR の一覧・概要・説明・差分（フォルダのツリーと、ファイルごとの差分。左右に並べる / まとめて出す）、issue の一覧・本文・コメント、このセッションと子セッションが扱っている issue / PR（★ / ◆ の印と「担当」タブ） |
| [context-pane](./context-pane) | スキル・CLAUDE.md・md などのファイルを何回読み、コンテキストウィンドウをどれだけ使っているかを、チャットの横のペインに出し続ける。`/context` と同じ内訳（常駐するもの・道具ごと）も並べる |
| [storybook-pane](./storybook-pane) | Storybook の story を、チャットの横のペインに出し続ける。title のツリー、story ごとの args（meta から継いだものも）・argTypes・コード、MDX の本文、起動している Storybook でその story を開くリンク。Claude が書き換えた story と component に印（★）を付ける |

## 入れ方

ターミナルのセッションのプロンプトで（`pr-pane` のところは、入れる mod の名前）:

```
/plugin install pr-pane --marketplace Glider2355/claude-mods
```

```
/plugin install context-pane --marketplace Glider2355/claude-mods
```

```
/plugin install storybook-pane --marketplace Glider2355/claude-mods
```

シェルから:

```bash
claude plugin install pr-pane --marketplace Glider2355/claude-mods
```

```bash
claude plugin install context-pane --marketplace Glider2355/claude-mods
```

```bash
claude plugin install storybook-pane --marketplace Glider2355/claude-mods
```

デスクトップアプリ（`/plugin` が使えないとき）: プロンプトの横の + → Plugins → Add marketplace に `Glider2355/claude-mods` を入れ、Add plugin。

claude.ai（クラウドのセッションでも使う）: プラグインのページの「追加」→「マーケットプレイスを追加」に `Glider2355/claude-mods` を入れる。

## デスクトップアプリから開く

デスクトップアプリでは、ペインを閉じているあいだ、プロンプトのすぐ上に `ペインを開く  PR  コンテキスト  Storybook` のボタンが 1 行に並ぶ（閉じているペインのぶんだけ）。押すと開き、そのボタンは消える。`/pr-pane`・`/context-pane`・`/storybook-pane` と打たなくてよい。

プロンプトの上の帯は mod ごとに 1 行ずつ縦に積まれるので、入っている mod のうち 1 つ（pr-pane → context-pane → storybook-pane の順で先のもの）だけが行を出し、ほかの mod のボタンもそこに並べる。ほかの mod のボタンは、その mod のスラッシュコマンドを走らせて開く（Claude が答えている途中なら、答え終わってから開く）。この仕組みは pr-pane 0.9.0・context-pane 0.4.0・storybook-pane 0.1.0 から。それより前の版は、自分の行を別に出す。

会話の上を右クリックしたメニューにも同じ行を足しているが、クラウドのセッションでは、アプリがこのメニューを mod に聞かないので出ない。

## pr-pane

上のタブは `PR`・`Issue`・`担当` の 3 つ。PR を 1 つ選んだ先に `概要`（状態・CI・説明）と `差分` が出る。初めは、今のブランチの PR の概要を出す。「← PR の一覧」か上の `PR` で一覧に戻る。

リポジトリを 2 つ以上載せたクラウドのセッションは、それらを収めたフォルダ（git のリポジトリではない）で始まる。そのときは、すぐ下のフォルダから GitHub のリポジトリを探し、いちばん上に並べる。初めは、いちばん新しいコミットのあるリポジトリを出す。押すと、そのリポジトリの PR と issue に替わる。

- PR: 開いている PR を全部。このセッションが扱っている PR は ★、子セッションが扱っている PR は ◆ を付けて、★・◆・ほかの順に出す。押すとその PR を開く
  - CI: チェックをまとめた印（`✗` 失敗・`…` 実行中・`✓` 成功。チェックが無ければ印なし）と、結果ごとの数（`CI 3✓ 1✗ 0…`）。クラウドのセッションでは PR ごとにチェックを取りに行くので、上から 30 件まで
- Issue: 開いている issue（「閉じた」に切り替えられる。新しいほうから 500 件まで）。ラベル・作った人・担当・コメントの数と、その issue を閉じると書いている PR（`Closes #12`）を出す。PR と同じ ★ / ◆ を付けて先に並べる。押すと、本文とコメント（新しいほうから 50 件）を出す。対応する PR があれば、そこから開ける
- 担当: このセッション・サブエージェント・子セッション（1 つずつ）ごとに、扱っている issue と PR を並べる。閉じたもの・マージ済みのものも出す。押すと開く。子セッションには、そのセッションへのリンクを出す
- 概要（PR を選んだ先）: 状態・ブランチ・増減・レビュー・マージの可否・CI のチェックと、その下に説明（PR の本文。テンプレートの `<!-- -->` は除く）
- 差分（PR を選んだ先）: GitHub の「Files changed」と同じ並び。上にフォルダのツリー、下にファイルごとの差分
  - ツリー: フォルダが先、ファイルが後。中がフォルダ 1 つだけのフォルダは `a/b/c` とつなげる。ファイルの前の印は `+` 追加・`●` 変更・`−` 削除・`→` 改名。フォルダを押すと畳み、ファイルを押すとその差分を開いてそこへ飛ぶ（飛べない画面では、そのファイルだけをツリーのすぐ下に出す。「すべて出す」で戻る）。「ツリーを隠す」で隠せる
  - ファイル: 見出しに道・増減・`■■■□□`（足した行と消した行の割合）。見出しを押すと開く・畳む。「すべて開く」「すべて閉じる」もある。初めは、上から 200 行に収まるファイルまでを開いておく
  - 「左右に並べる」は前を左・後を右に半分ずつ並べ、消した行を赤、足した行を緑の地に。「まとめて出す」は 1 本の差分。大きなファイルは 120 行ずつ出し、「ほか N 行」で続きを出す。長い差分の下に「↑ ツリーへ」と「閉じる」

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

## context-pane

「何を何回読んで、ウィンドウのどれだけを使っているか」を出す。上に、今のウィンドウの使用量（`84k / 200k（42%）`）。タブは `読んだもの`・`常駐`・`内訳` の 3 つ。

- 読んだもの: 読んだもの 1 つにつき 1 件。回数（`×3`）・トークン・ウィンドウに占める割合と、いちばん重いものを端までにした棒を出す。種類は 4 つで、絞り込める
  - `Skill`: スキル（と `.md` のコマンド）の本文。Skill の道具で呼んでも、`/名前` と打っても数える
  - `メモリ`: CLAUDE.md・rules など、エンジンが自分で読み込むファイル。始まり・フォルダに入ったとき・圧縮のあとの読み込みを 1 回ずつ数える
  - `md`: Read で読んだ `.md`・`.mdx`・`.markdown`。スキルのフォルダの中のファイルには、`（スキルの名前）` を付ける
  - `ほか`: Read で読んだ、ほかのファイル
  - `今のウィンドウ` は最後の圧縮（`/compact`・自動）よりあとに読んだぶん、`累計` はこのセッションで読んだぶん全部。`トークン順`・`回数順` に並べ替えられる
  - サブエージェントが読んだぶんは、そのサブエージェントのウィンドウに入るので、メインの数には足さず、`サブエージェント ×2 1.4k` と分けて出す
- 常駐: いつもウィンドウに載っているもの。CLAUDE.md などのファイルごとのトークンと、スキルの一覧（名前と説明。本文ではない）のスキルごとのトークン。呼んだスキルには `呼んだ ×2` を付ける
- 内訳: `/context` と同じ分け方（システムプロンプト・道具・メッセージ・空き）と、道具ごと（呼び出し + 結果）、エンジンが付けたもの（リマインダーなど）のトークン

mod を途中から入れたセッションや、再開したセッションでは、初めに会話を 1 回読み返して、それまでの Read とスキルの呼び出しを数える。`/clear` で空に戻す。閉じたら `/context-pane` で開き直す。

### 数え方

- 「読んだもの」のトークンは概算。エンジンは道具の結果のトークンを数えて渡さないので、モデルに渡った文から見積もる（英数字と記号は 4 文字で 1、かな・漢字は 1 文字で 1）。画像は、出した大きさから見積もる
- トークンは、読んだ回ごとに、その回にモデルに渡った文から見積もって足す。同じファイルを読み直しても、渡った文が短ければ、回数だけが増える
- 「常駐」と「内訳」、上の使用量は、エンジンの見積もり（`/context` と同じ値）。ターンが終わるたびと、「更新」を押したときに取り直す。数えるのはエンジンの中で、モデルへの問い合わせは増えない
- 数えるのは、Read の道具・スキルの本文・エンジンが読み込むファイルだけ。Bash の `cat` や MCP の道具で読んだファイルは、ファイルごとには出ない（「内訳」の道具ごとの数には入る）
- 圧縮のあとは、道具で読んだものとスキルの本文を「今のウィンドウ」から外す。圧縮のほかにエンジンが古い道具の結果を片付けることがあっても、ここからは見えない

読むだけで、会話にも道具の結果にも手を入れない。

## storybook-pane

作業フォルダの下の `*.stories.*`（CSF 2・3 と、CSF の factory の `meta.story()`）と、Storybook の MDX（`<Meta` か `@storybook/` を含む `.mdx`）と、`.storybook` を探して並べる。Storybook を実行せずに、ファイルを文字のまま読む。

- 上: Storybook の版と framework（`.storybook/main` と `package.json` から）、起動しているか（`● 起動中` / `○ 止まっています`）と、その URL。止まっていれば起動のコマンド（`pnpm storybook` など）を出す
- 一覧: Storybook の左と同じ title のツリー（`Example/Button`）。フォルダを押すと開け閉めし、component を押すとその story が並ぶ。`▶ play` は play 関数のある story。数は story の数、`docs` は autodocs か MDX のあるもの
  - 名前で探す（title・component・story の名前）。`★ 触った` で、このセッションで Claude が書き換えた story と、書き換えた component を使う story だけにする
  - title の無いファイルは、Storybook と同じく、`.storybook/main` の `stories` のフォルダからの道で title を作る
- story（押した先）: 名前・tags・id・ファイルと行、`Storybook で開く` と `Docs` のリンク、説明（`/** */` か `parameters.docs.description.story`）、args（story のものが先、meta から継いだものは `← meta` を付けて薄く）、argTypes（control・options・action）、story のコード（`Name.args = ...` のような、あとから足した文も）、meta のコード（押すと出る）、前後の story へのボタン
- 概要（component の「概要」）: component とそのファイル、説明、story の一覧と args、meta の args・argTypes、MDX の本文（`<Canvas of={...} />` は `▣ Canvas: ...` の 1 行にする）

起動している Storybook は、`package.json` の `storybook dev -p 6007` の番号の `http://localhost:<番号>`（無ければ 6006）の `index.json` を読んで確かめる。ペインを開いているあいだは 30 秒ごとと、`storybook` を含む Bash のあとに確かめ直す。別の URL を見るときは `/storybook-pane http://localhost:9009`、元に戻すときは `/storybook-pane auto`（このセッションのあいだだけ覚える）。起動している Storybook に無い id の story には `Storybook に無い` と出す。

Claude が Write / Edit で story のファイルを書き換えると、そのファイルだけを読み直す。`git checkout`・`git pull`・`rm`・`mv` などのあとは、全体を探し直す。「更新」でも探し直す。

- `node_modules`・`dist`・`build`・`storybook-static`・`.` で始まるフォルダ（`.storybook` は別）は探さない。フォルダは 4000 個・深さ 12・ファイルは 1500 個まで
- ペインに Web ページは埋め込めないので、Storybook の画面（描いた component）は出せない。リンクから、ブラウザの Storybook で開く
- クラウドのセッションでは、コンテナの中で起動した Storybook（`localhost`）は、手元のブラウザからは開けない。ペインの `● 起動中` と `Storybook に無い` の印は、コンテナの中から確かめたもの
- 文字のまま読むので、args を関数で組み立てる・ほかのファイルから story を読み込む、のような書き方は、値をそのまま（`{...base}` など）出す

## 直すとき

```bash
claude plugin test pr-pane
```

```bash
claude plugin test context-pane
```

```bash
claude plugin test storybook-pane
```

```bash
claude plugin validate .
```
