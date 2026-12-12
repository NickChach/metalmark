# Metalmark visualiser

Run these commands from the Metalmark repository root after installing both sets of dependencies.

## Work on the interface

```sh
npm run dev --prefix visualiser
npm run check --prefix visualiser
```

The Next.js development server opens the sample report with hot reload. The check runs ESLint, generates route types and checks TypeScript.

## Try a local project

```sh
npm run build
./dist/metalmark -visualiser -project ./tsconfig.json -port 0
```

Open the loopback URL printed by the CLI. Use `-sample` in place of `-project` for the demo. Reload the page after editing project files.
Rebuild after changing the interface.

Next.js exports the page to `visualiser/out` and the build copies its entry page, favicon and static assets into `dist/visualiser`.
The first build may need network access for the Google Fonts used by the interface. The package serves those fonts locally.

The browser requests `/api/project` and then `/api/comparison`. The CLI fixes the project path at startup and computes each report
in a worker. The explorer remains available if Git has no commit or comparison fails. Run `npm run audit -- phase-iii` to test the
packed CLI with Chromium.
