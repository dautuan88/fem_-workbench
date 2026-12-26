const esbuild = require('esbuild');

const production = process.argv.includes('--production');
const watch = process.argv.includes('--watch');

const problemMatcherPlugin = (label) => ({
  name: `esbuild-problem-matcher-${label}`,
  setup(build) {
    build.onStart(() => {
      if (watch) console.log(`[${label}] build started`);
    });
    build.onEnd((result) => {
      for (const { text, location } of result.errors) {
        console.error(`✘ [${label}] ${text}`);
        if (location) {
          console.error(`    ${location.file}:${location.line}:${location.column}`);
        }
      }
      if (watch) console.log(`[${label}] build finished`);
    });
  },
});

async function main() {
  const extensionCtx = await esbuild.context({
    entryPoints: ['src/extension.ts'],
    bundle: true,
    format: 'cjs',
    minify: production,
    sourcemap: !production,
    sourcesContent: false,
    platform: 'node',
    outfile: 'dist/extension.js',
    external: ['vscode'],
    logLevel: 'warning',
    plugins: [problemMatcherPlugin('extension')],
  });

  const webviewCtx = await esbuild.context({
    entryPoints: ['src/webview/index.ts'],
    bundle: true,
    format: 'iife',
    minify: production,
    sourcemap: !production,
    sourcesContent: false,
    platform: 'browser',
    outfile: 'dist/webview.js',
    loader: {
      '.glsl': 'text',
      '.svg': 'text',
    },
    define: {
      'process.env.NODE_ENV': production ? '"production"' : '"development"',
      global: 'window',
    },
    logLevel: 'warning',
    plugins: [problemMatcherPlugin('webview')],
  });

  const cssCtx = await esbuild.context({
    entryPoints: ['src/webview/styles.css'],
    bundle: true,
    minify: production,
    outfile: 'dist/webview.css',
    logLevel: 'warning',
    plugins: [problemMatcherPlugin('css')],
  });

  if (watch) {
    await Promise.all([extensionCtx.watch(), webviewCtx.watch(), cssCtx.watch()]);
  } else {
    await Promise.all([extensionCtx.rebuild(), webviewCtx.rebuild(), cssCtx.rebuild()]);
    await Promise.all([extensionCtx.dispose(), webviewCtx.dispose(), cssCtx.dispose()]);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
