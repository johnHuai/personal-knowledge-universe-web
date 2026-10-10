import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
// Resolve from the web workspace: npm may hoist Astro or install it locally,
// and the CLI filename is owned by Astro's package metadata.
const require = createRequire(new URL('../apps/web/package.json', import.meta.url));
const packagePath = require.resolve('astro/package.json');
const { bin } = JSON.parse(readFileSync(packagePath, 'utf8'));
const cli = resolve(dirname(packagePath), typeof bin === 'string' ? bin : bin.astro);
const child=spawn(process.execPath,[cli,...process.argv.slice(2)],{stdio:'inherit',env:{...process.env,ASTRO_TELEMETRY_DISABLED:'1'}});
child.on('exit',code=>process.exit(code??0));
process.on('SIGINT',()=>child.kill('SIGINT'));
process.on('SIGTERM',()=>child.kill('SIGTERM'));
