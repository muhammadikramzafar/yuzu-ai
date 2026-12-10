# @yuzu-ai/core (Node.js and Cloudflare Workers)

Work in progress for Yuzu 0.3: a Node.js core that behaves exactly like the PHP core in
`packages/php-core`. The contract is [`spec/v0.3.md`](../../spec/v0.3.md); each package's decisions
are in `spec/v0.3-notes/`.

Private until 1.0: nothing is published to npm.

- Node 22.13 or later (`node:sqlite`); also runs on Cloudflare Workers (everything under `src/`
  except `src/runtime/node/` and `src/adapters/`).
- Plain ESM JavaScript with `// @ts-check` and JSDoc; `types/` holds the generated `.d.ts` files
  (`npm run types`), committed.
- `resources/` holds byte-for-byte copies made by `php tools/sync-spec.php`: never edit them here.

Development (from the repository root):

```sh
npm ci --ignore-scripts
npm test -w @yuzu-ai/core           # node:test unit tests and fixture runners
npm run typecheck -w @yuzu-ai/core  # tsc --noEmit, strict checkJs
npm run types -w @yuzu-ai/core      # regenerate types/
node tools/check-runtime-imports.mjs
```

Installation and usage docs arrive with the adapters (`docs/install/node.md`).
