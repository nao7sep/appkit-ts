# appkit-ts

Shared TypeScript foundation for Electron, React, and Node.js apps. It keeps core logic isolated from UI runtimes.

> **Internal shared foundation (quasi-product):** This repository is published openly for transparency and reproducible source builds of the developer's own applications rather than as a general-purpose third-party framework. It is not published to the npm registry, carries no backwards-compatibility promise across versions, and has no external feature roadmap.

## Subpath exports

| Import path | Runtime environment | Optional peer dependencies | Contents |
| --- | --- | --- | --- |
| `appkit-ts/core` | Any JS runtime (zero DOM, Node, Electron, or third-party deps) | None | File headers (`<owner>/<kind>@<version>`), Unicode text cleanup & grapheme truncation, `ai-models@1` catalog resolver, credential masking & error serialization, UTC/time-zone utilities, composite navigation & zoom/shortcut helpers, OS/NAS junk matching (`os-junk`), retry backoff (`retry`), and log forwarding (`log-forwarder`) |
| `appkit-ts/i18n` | Any JS runtime (zero DOM, Node, or Electron) | `i18next` | 10-language registry, `Message`/`Identifier` builders, isolated `i18next` + `Intl` translator with `parts()` |
| `appkit-ts/counts` | Any JS runtime (zero DOM, Node, or Electron) | `twitter-text` | Word/character counts (with unspaced-script `"unclear"` detection) and X, Bluesky, and Threads platform length counters |
| `appkit-ts/react` | Browser / renderer | `react`, `react-dom`, `@mantine/core` | Mantine theme baseline & CSS variables resolver, `AppModal`, `AboutModal`, `ShortcutsModal`, IME composition guards, `OperationResult`, `RootErrorBoundary`, `ShortPath`, `WholeNumberInput`, external drop guard, `rich()` renderer |
| `appkit-ts/node` | Node.js (built-ins only, zero Electron) | None | Storage-root resolution & `0o700` hardening, retryable atomic file writes (`writeFileAtomic`, `renameWithRetry`), pinned pure-GPLv3 FFmpeg/ffprobe bundler & `appkit-fetch-ffmpeg` CLI, JSONL session logger, sharded content-addressed backup store, obfuscated `api-keys.json` codec & store |
| `appkit-ts/electron` | Electron main process | `electron` | Window bounds recovery, abortable native message dialogs, localized application menu builder, native theme & window background sync, framework storage & single-instance startup, refcounted power blocker, safe external URL & logs folder helpers |
| `appkit-ts/web-admin` | Cloudflare Workers (`nodejs_compat`) and Node.js 26+ (zero `node:fs`) | None | Shared admin login (`scrypt` + RFC 6238 TOTP with atomic replay protection + opaque hashed cookie sessions + strict `Origin` check), optional `ADMIN_API_TOKEN`, versioned AES-256-GCM field encryption, and 32-byte CSPRNG client API keys (`admin_users`, `admin_sessions`, `auth_attempt_counters`, `api_keys`) |

For consuming applications that invoke FFmpeg, `appkit-ts/node` exposes `ensureBundledFfmpeg` and the `appkit-fetch-ffmpeg` CLI (`darwin-arm64` via `martin-riedl.de`, `win32-x64` via `GyanD/codexffmpeg`) to fetch SHA-256-verified pure-GPLv3 FFmpeg `9.1` binaries at build time; `appkit-ts` itself ships no FFmpeg binaries and remains MIT-licensed.

## Consuming from a sibling checkout (`file:../appkit-ts`)

Requires Node.js `^22.22.2 || ^24.15.0 || >=26.0.0`. In consuming repositories, add `"appkit-ts": "file:../appkit-ts"` to `package.json`. Running `npm install` inside `appkit-ts` runs `prepare` (`npm run build`) to emit `dist/`; after pulling changes in `appkit-ts`, run `npm run build` in `appkit-ts` (or reinstall).

Because `npm` symlinks `file:` dependencies and `appkit-ts` keeps React, Mantine, `i18next`, and `electron` installed in its own `devDependencies` for testing, configure consumers as follows:

1. **Vite / `electron-vite` renderer — deduplicate shared singleton packages:**
   ```ts
   // vite.config.ts / electron.vite.config.ts (renderer)
   export default defineConfig({
     resolve: {
       dedupe: ["react", "react-dom", "@mantine/core", "@mantine/hooks", "i18next"],
     },
   });
   ```

2. **`electron-vite` `main` & `preload` — bundle `appkit-ts` so Electron packaging does not chase symlinked files:**
   ```ts
   // electron.vite.config.ts (main & preload)
   plugins: [externalizeDepsPlugin({ exclude: ["appkit-ts"] })]
   ```

3. **Vitest — inline `appkit-ts` so test mocks (such as `vi.mock("electron")`) intercept imports across the symlink:**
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

## Development

```bash
npm install
npm run build
npm run typecheck
npm test
```

See [CHANGELOG.md](CHANGELOG.md) for release history.

## License

[MIT License](LICENSE) © 2026 Yoshinao Inoguchi

## Links

- **GitHub:** [nao7sep/appkit-ts](https://github.com/nao7sep/appkit-ts)
- **Developer:** Yoshinao Inoguchi
- **Email:** [yoshinao@inoguchi.com](mailto:yoshinao@inoguchi.com)
- **X:** [@nao7sep](https://x.com/nao7sep)
