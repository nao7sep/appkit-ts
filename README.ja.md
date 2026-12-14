# appkit-ts

[English](README.md)

コア処理・多言語化・文字数カウント・React / Mantine・Node.js・Electron を実行環境ごとに厳密分離して提供する共通 TypeScript 基盤ライブラリーです。

> **内部共通基盤（準プロダクト）：** このリポジトリは、汎用的なサードパーティー向けフレームワークではなく、開発者自身のアプリケーションの透明性と再現可能なソースビルドのために公開しています。npm レジストリーへは公開しておらず、バージョン間の後方互換性保証や外部向けロードマップはありません。

## サブパスエクスポート

| インポートパス | 実行環境 | 任意ピア依存関係 | 主な内容 |
| --- | --- | --- | --- |
| `appkit-ts/core` | 任意の JS ランタイム（DOM・Node・Electron・外部依存なし） | なし | ファイルヘッダー（`<owner>/<kind>@<version>`）、Unicode テキスト整形・書記素単位の省略、`ai-models@1` カタログ解決、認証情報マスクとエラー直列化、UTC／タイムゾーンユーティリティー、複合ナビゲーション・ズーム／ショートカット補助 |
| `appkit-ts/i18n` | 任意の JS ランタイム（DOM・Node・Electron なし） | `i18next` | 10 言語レジストリー、`flattenCatalogue`、`Message`／`Identifier` ビルダー、独立した `i18next`＋`Intl` 翻訳器（`parts()`／`segments()` 対応） |
| `appkit-ts/counts` | 任意の JS ランタイム（DOM・Node・Electron なし） | `twitter-text` | 単語数・文字数カウント（分かち書きのない言語での `"unclear"` 判定を含む）と X・Bluesky・Threads の投稿長カウント |
| `appkit-ts/react` | ブラウザー／レンダラー | `react`, `react-dom`, `@mantine/core`, `@mantine/hooks` | Mantine テーマ基準・CSS 変数リゾルバー、`AppModal`、`AboutModal`、IME 変換ガード、`OperationResult`、`RootErrorBoundary`、`ShortPath`、`WholeNumberInput`、外部ドロップガード、`rich()` レンダラー |
| `appkit-ts/node` | Node.js（組み込みモジュールのみ、Electron なし） | なし | ストレージルート解決と `0o700` 保護、リトライ対応アトミック書き込み（`writeFileAtomic`、`renameWithRetry`、一時ファイル掃除）、純 GPLv3 FFmpeg／ffprobe バンドラーと `appkit-fetch-ffmpeg` CLI、JSONL セッションロガー、内容アドレス指定バックアップストア、難読化 `api-keys.json` コーデック／ストア |
| `appkit-ts/electron` | Electron メインプロセス | `electron` | ウインドウ位置・サイズ復元、中断可能なネイティブメッセージダイアログ、多言語アプリメニュービルダー、ネイティブテーマ・ウインドウ背景同期、フレームワーク格納先と単一インスタンス起動、参照カウント式スリープ防止、安全な外部 URL・ログフォルダー起動ヘルパー |

FFmpeg を利用するアプリ向けに、`appkit-ts/node` はビルド時に SHA-256 検証済みの純 GPLv3 FFmpeg `9.1` バイナリーを取得する `ensureBundledFfmpeg` と `appkit-fetch-ffmpeg` CLI（`darwin-arm64` は `martin-riedl.de`、`win32-x64` は `GyanD/codexffmpeg`）を提供しています。`appkit-ts` 自体は FFmpeg バイナリーを同梱しておらず、MIT ライセンスのままです。

## 隣接チェックアウトからの利用（`file:../appkit-ts`）

Node.js `^22.22.2 || ^24.15.0 || >=26.0.0` が必要です。利用側リポジトリの `package.json` に `"appkit-ts": "file:../appkit-ts"` を記述します。`appkit-ts` 側で `npm install` を実行すると `prepare`（`npm run build`）が走り `dist/` が生成されます。`appkit-ts` を更新した後は `appkit-ts` 内で `npm run build` を再実行してください。

`npm` は `file:` 依存関係をシンボリックリンクで参照し、`appkit-ts` 自身もテスト用に React・Mantine・`i18next`・`electron` を `devDependencies` に持っているため、利用側では次のように設定します。

1. **Vite / `electron-vite` レンダラー — シングルトンパッケージの重複排除：**
   ```ts
   // vite.config.ts / electron.vite.config.ts (renderer)
   export default defineConfig({
     resolve: {
       dedupe: ["react", "react-dom", "@mantine/core", "@mantine/hooks", "i18next"],
     },
   });
   ```

2. **`electron-vite` `main`・`preload` — パッケージング時にシンボリックリンク先を追わないよう `appkit-ts` をバンドル：**
   ```ts
   // electron.vite.config.ts (main & preload)
   plugins: [externalizeDepsPlugin({ exclude: ["appkit-ts"] })]
   ```

3. **Vitest — モック（`vi.mock("electron")` など）がシンボリックリンク越しのインポートにも効くようインライン化：**
   ```ts
   // vitest.config.ts
   export default defineConfig({
     resolve: {
       dedupe: ["react", "react-dom", "@mantine/core", "@mantine/hooks", "i18next", "electron"],
     },
     test: {
       server: {
         deps: {
           inline: [/appkit-ts/],
         },
       },
     },
   });
   ```

## 開発

```bash
npm install
npm run build
npm run typecheck
npm test
```

変更履歴は [CHANGELOG.md](CHANGELOG.md)（英語）をご覧ください。

## License

[MIT License](LICENSE) © 2026 Yoshinao Inoguchi

## Links

- **Repository:** [nao7sep/appkit-ts](https://github.com/nao7sep/appkit-ts)
- **Developer:** Yoshinao Inoguchi
- **Email:** [yoshinao@inoguchi.com](mailto:yoshinao@inoguchi.com)
- **X:** [@nao7sep](https://x.com/nao7sep)
