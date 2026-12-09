# appkit-ts

Shared TypeScript foundation for desktop and web applications, split into strict runtime-isolated subpath exports compiled with pure `tsc -b` project references.

## Subpath exports

| Import path | Runtime environment | Optional peer dependencies | Contents |
| --- | --- | --- | --- |
| `appkit-ts/core` | Any JS runtime (zero DOM, Node, Electron, or third-party deps) | None | File headers (`<owner>/<kind>@<version>`), Unicode text cleanup & grapheme truncation, `ai-models@1` catalog resolver, credential masking & error serialization, UTC/time-zone utilities, composite navigation & zoom/shortcut helpers |
| `appkit-ts/i18n` | Any JS runtime (zero DOM, Node, or Electron) | `i18next` | 10-language registry, `flattenCatalogue`, `Message`/`Identifier` builders, isolated `i18next` + `Intl` translator with `parts()`/`segments()` |
| `appkit-ts/counts` | Any JS runtime (zero DOM, Node, or Electron) | `twitter-text` | Word/character counts (with unspaced-script `"unclear"` detection) and X, Bluesky, and Threads platform length counters |
| `appkit-ts/react` | Browser / renderer | `react`, `react-dom`, `@mantine/core`, `@mantine/hooks`, `lucide-react` | Mantine theme baseline & CSS variables resolver, `AppModal`, `AboutModal`, IME composition guards, `OperationResult`, `RootErrorBoundary`, `ShortPath`, `WholeNumberInput`, external drop guard, `rich()` renderer |
| `appkit-ts/node` | Node.js (built-ins only, zero Electron) | None | Storage-root resolution & `0o700` hardening, atomic file writes, JSONL session logger, sharded content-addressed backup store, obfuscated `api-keys.json` codec & store |
| `appkit-ts/electron` | Electron main process | `electron` | Window bounds recovery, abortable native message dialogs, localized application menu builder, native theme & window background sync, framework storage & single-instance startup, refcounted power blocker, safe external URL & logs folder helpers |

## Consuming from a sibling checkout (`file:../appkit-ts`)

In consuming repositories, add `"appkit-ts": "file:../appkit-ts"` to `package.json`. Running `npm install` triggers `prepare` (`npm run build`) automatically when `dist/` is built locally.

Because `npm` symlinks `file:` dependencies and `appkit-ts` keeps React, Mantine, and `i18next` installed in its own `devDependencies` for testing, Vite and `electron-vite` consumers **must deduplicate shared singleton packages** so bundlers never load two copies of React or Mantine contexts:

```ts
// vite.config.ts / electron.vite.config.ts (renderer)
export default defineConfig({
  resolve: {
    dedupe: ["react", "react-dom", "@mantine/core", "@mantine/hooks", "i18next"],
  },
});
```

If TypeScript in a consuming repo resolves types across the symlink and hits duplicate `@types/react` instances, map `react` / `react-dom` (or enable `preserveSymlinks` consistently) so a single copy of React's types is used.

## Development

```bash
npm install
npm run build
npm test
```

## License

[MIT](./LICENSE) © 2026 Yoshinao Inoguchi
