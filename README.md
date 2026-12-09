# appkit-ts

Shared TypeScript foundation for desktop and web applications, split into strict runtime-isolated subpath exports compiled with pure `tsc -b` project references.

## Subpath exports

| Import path | Runtime environment | Contents |
| --- | --- | --- |
| `appkit-ts/core` | Any JS runtime (zero DOM, Node, or Electron) | i18n registry & `i18next` translator, file headers (`<owner>/<kind>@<version>`), Unicode text cleanup & grapheme truncation, `ai-models@1` catalog resolver, credential masking & error serialization, UTC/time-zone utilities, composite navigation & zoom/shortcut helpers |
| `appkit-ts/counts` | Any JS runtime (optional `twitter-text`) | Word/character counts (with unspaced-script `"unclear"` detection) and X, Bluesky, and Threads platform length counters |
| `appkit-ts/react` | Browser / renderer (React 19 + Mantine 9) | Mantine theme baseline & CSS variables resolver, `AppModal`, `AboutModal`, IME composition guards, `OperationResult`, `RootErrorBoundary`, `ShortPath`, `WholeNumberInput`, external drop guard, `rich()` renderer |
| `appkit-ts/node` | Node.js (built-ins only, zero Electron) | Storage-root resolution & `0o700` hardening, atomic file writes, JSONL session logger, sharded content-addressed backup store, obfuscated `api-keys.json` codec & store |
| `appkit-ts/electron` | Electron main process | Window bounds recovery, abortable native message dialogs, localized application menu builder, native theme & window background sync, framework storage & single-instance startup, refcounted power blocker, safe external URL & logs folder helpers |

## Development

```bash
npm install
npm run build
npm test
```

## License

[MIT](./LICENSE) © 2026 Yoshinao Inoguchi
