import { spawn } from 'node:child_process';
const children = [spawn(process.execPath, ['--watch', 'server/index.mjs'], { stdio: 'inherit' }), spawn(process.execPath, ['scripts/astro.mjs', 'dev', '--root', 'apps/web', '--host', '127.0.0.1', '--port', '5173'], { stdio: 'inherit', env:{...process.env, ASTRO_TELEMETRY_DISABLED:'1'} })];
let closing = false;
function close(code = 0) { if (closing) return; closing = true; children.forEach(p => p.kill()); process.exit(code); }
process.on('SIGINT', () => close()); process.on('SIGTERM', () => close());
children.forEach(p => p.on('exit', code => close(code ?? 0)));
