# appkit-ts

Shared TypeScript foundation for desktop and web applications, split into strict runtime-isolated subpath exports compiled with pure `tsc -b` project references.

## Subpath exports

| Import path | Runtime environment | Optional peer dependencies | Contents |
| --- | --- | --- | --- |
| `appkit-ts/core` | Any JS runtime (zero DOM, Node, Electron, or third-party deps) | None | File headers (`<owner>/<kind>@<version>`), Unicode text cleanup & grapheme truncation, `ai-models@1` catalog resolver, credential masking & error serialization, UTC/time-zone utilities, composite navigation & zoom/shortcut helpers |
| `appkit-ts/i18n` | Any JS runtime (zero DOM, Node, or Electron) | `i18next` | 10-language registry, `flattenCatalogue`, `Message`/`Identifier` builders, isolated `i18next` + `Intl` translator with `parts()`/`segments()` |
| `appkit-ts/counts` | Any JS runtime (zero DOM, Node, or Electron) | `twitter-text` | Word/character counts (with unspaced-script `"unclear"` detection) and X, Bluesky, and Threads platform length counters |
| `appkit-ts/react` | Browser / renderer | `react`, `react-dom`, `@mantine/core`, `@mantine/hooks` | Mantine theme baseline & CSS variables resolver, `AppModal`, `AboutModal`, IME composition guards, `OperationResult`, `RootErrorBoundary`, `ShortPath`, `WholeNumberInput`, external drop guard, `rich()` renderer |
| `appkit-ts/node` | Node.js (built-ins only, zero Electron) | None | Storage-root resolution & `0o700` hardening, atomic file writes, JSONL session logger, sharded content-addressed backup store, obfuscated `api-keys.json` codec & store |
| `appkit-ts/electron` | Electron main process | `electron` | Window bounds recovery, abortable native message dialogs, localized application menu builder, native theme & window background sync, framework storage & single-instance startup, refcounted power blocker, safe external URL & logs folder helpers |

## Consuming from a sibling checkout (`file:../appkit-ts`)

In consuming repositories, add `"appkit-ts": "file:../appkit-ts"` to `package.json`. Running `npm install` inside `appkit-ts` runs `prepare` (`npm run build`) to emit `dist/`; after pulling changes in `appkit-ts`, run `npm run build` in `appkit-ts` (or reinstall).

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
npm test
```

## License

[MIT](./LICENSE) © 2026 Yoshinao Inoguchi
