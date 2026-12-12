import { chmodSync, writeFileSync } from "node:fs";

const executable = new URL("../dist/metalmark", import.meta.url);
writeFileSync(executable, '#!/usr/bin/env node\nimport "./cli.js";\n');
chmodSync(executable, 0o755);
