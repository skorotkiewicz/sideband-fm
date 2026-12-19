// Both hosts ship exactly the same artwork, font, stylesheet and reader markup.
export async function readerAssets(entry = './web/app.ts', define?: Record<string, string>) {
  const result = await Bun.build({ entrypoints: [entry], minify: true, target: 'browser', define });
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
  for (let i = 0; i < 12; i++) assets.set(`/art/${i}.webp`, Bun.file(`web/art/${i}.webp`));
  return assets;
}
