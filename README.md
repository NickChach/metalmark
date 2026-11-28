# Metalmark

Metalmark is a static analysis tool for tracing how changes to TypeScript symbols can affect their dependents. See the [technical whitepaper](whitepaper.md) for the architecture and roadmap.

## Development setup

Use Node.js 26.13.1 with npm. If you use nvm, run `nvm use` in the repository root.

```sh
npm ci
npm run typecheck
npm test
npm run build
npm start -- --help
```

Run `npm run dev -- --help` to invoke the CLI directly from source. The CLI currently provides help. The test suite checks that the pinned TypeScript 7.1 beta compiler can analyze source supplied in memory.
