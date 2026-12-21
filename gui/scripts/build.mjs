import { build } from 'esbuild';
import { access, mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const webSrc = join(root, 'web', 'src');
const outDir = join(root, 'build-output');
const target = (process.argv[2] || 'all').toLowerCase();

async function exists(path) {
    try {
        await access(path);
        return true;
    } catch {
        return false;
    }
}

async function buildWeb() {
    await mkdir(join(outDir, 'web'), { recursive: true });
    await build({
        entryPoints: [join(webSrc, 'main.js')],
        bundle: true,
        format: 'iife',
        target: ['es2020'],
        outfile: join(outDir, 'web', 'app.js'),
        charset: 'utf8',
        logLevel: 'info',
    });
}

async function buildServer() {
    const indexPath = join(outDir, 'web', 'app.js');
    if (!(await exists(indexPath))) {
        await buildWeb();
    }
    const indexHtml = await readFile(join(webSrc, 'index.html'), 'utf8');
    const styleCss = await readFile(join(webSrc, 'style.css'), 'utf8');
    const appJs = await readFile(indexPath, 'utf8');
    const assets = {
        '/index.html': { type: 'text/html; charset=utf-8', body: indexHtml },
        '/style.css': { type: 'text/css; charset=utf-8', body: styleCss },
        '/app.js': { type: 'application/javascript; charset=utf-8', body: appJs },
    };
    const generatedPath = join(root, 'server', 'src', 'assets.generated.ts');
    await writeFile(
        generatedPath,
        `// 由 scripts/build.mjs 自动生成，请勿手动修改\nexport const ASSETS: Record<string, { type: string; body: string }> = ${JSON.stringify(assets)};\n`,
        'utf8'
    );
    await build({
        entryPoints: [join(root, 'server', 'src', 'server.ts')],
        bundle: true,
        platform: 'node',
        format: 'cjs',
        target: 'node20',
        outfile: join(outDir, 'server.cjs'),
        charset: 'utf8',
        logLevel: 'info',
    });
}

async function showSizes() {
    for (const file of ['web/app.js', 'server.cjs']) {
        const p = join(outDir, file);
        if (await exists(p)) {
            const s = await stat(p);
            console.log(`${file}: ${(s.size / 1024).toFixed(1)} KB`);
        }
    }
}

if (target === 'web') {
    await buildWeb();
    await showSizes();
} else if (target === 'server') {
    await buildServer();
    await showSizes();
} else {
    await buildWeb();
    await buildServer();
    await showSizes();
}
