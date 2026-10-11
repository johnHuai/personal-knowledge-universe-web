import { readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { zipSync } from 'fflate';

export async function createObsidianArchive() {
  // Obsidian evaluates main.js with its own require; it does not resolve local
  // modules relative to the plugin directory. Bundle every internal dependency.
  const result = await build({
    entryPoints: [fileURLToPath(new URL('../plugins/obsidian-knowledge-universe/main.js', import.meta.url))],
    bundle: true,
    external: ['obsidian'],
    platform: 'browser',
    format: 'cjs',
    target: 'es2021',
    write: false,
    metafile: true,
    logLevel: 'silent',
  });
  for (const output of Object.values(result.metafile.outputs)) {
    if (output.imports.some(item => item.external && item.path !== 'obsidian')) {
      throw new Error('Plugin bundle contains an unsupported runtime dependency.');
    }
  }
  const files = { 'knowledge-universe/main.js': result.outputFiles[0].contents };
  for (const name of ['manifest.json', 'styles.css', 'README.md']) {
    files[`knowledge-universe/${name}`] = new Uint8Array(readFileSync(new URL(`../plugins/obsidian-knowledge-universe/${name}`, import.meta.url)));
  }
  return zipSync(files, { level: 9 });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const archive = await createObsidianArchive();
  const output = new URL('../public/downloads/', import.meta.url);
  mkdirSync(output, { recursive: true });
  writeFileSync(new URL('knowledge-universe-obsidian.zip', output), archive);
  console.log('Obsidian plugin bundled and packaged.');
}
