import { build } from 'esbuild'
import { copyFile } from 'node:fs/promises'
await build({
  entryPoints: ['web/app.tsx'],
  bundle: true,
  platform: 'browser',
  minify: true,
  outdir: 'dist',
  define: { 'process.env.NODE_ENV': '"production"' }
})
await copyFile('web/index.html', 'dist/index.html')
