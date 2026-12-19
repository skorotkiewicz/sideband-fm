// Only the browser demo needs the illustrated story covers.
export async function readerAssets(host: 'browser' | 'desktop' = 'browser') {
  const entry = host === 'desktop' ? './web/desktop.ts' : './web/app.ts';
  const result = await Bun.build({ entrypoints: [entry], minify: true, target: 'browser' });
  if (!result.success) throw new AggregateError(result.logs);
  const assets = new Map<string, Blob>([
    ['/icon.svg', Bun.file('web/favicon.svg')],
    ['/', Bun.file('web/index.html')],
    ['/app.js', result.outputs[0]!],
    ['/app.css', Bun.file('web/app.css')],
    ['/tape.svg', Bun.file('web/tape.svg')],
    [
      '/dm.woff2',
      Bun.file('node_modules/@fontsource-variable/dm-sans/files/dm-sans-latin-wght-normal.woff2'),
    ],
  ]);
  if (host === 'desktop') assets.set('/tower.svg', Bun.file('docs/tower.svg'));
  else for (let i = 0; i < 12; i++) assets.set(`/art/${i}.webp`, Bun.file(`web/art/${i}.webp`));
  return assets;
}
