// Keep Monaco's relative worker and language-module URLs intact.
import { createRequire } from 'node:module'
import { readdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

const require = createRequire(import.meta.url)
const root = dirname(require.resolve('monaco-editor/package.json'))
const mount = 'vendor/monaco/'
const types = { js: 'text/javascript', css: 'text/css', ttf: 'font/ttf' }

export function localEditorPlugin() {
  const assets = new Map()
  function visit(relative) {
    for (const entry of readdirSync(join(root, 'min', relative), { withFileTypes: true })) {
      if (entry.name.startsWith('.')) continue
      const name = relative + '/' + entry.name
      if (entry.isDirectory()) visit(name)
      else assets.set(mount + name, join(root, 'min', name))
    }
  }
  visit('vs')
  for (const notice of ['LICENSE', 'ThirdPartyNotices.txt']) assets.set(mount + notice, join(root, notice))
  return {
    name: 'local-monaco-assets',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const pathname = req.url.split('?')[0]
        if (!pathname.startsWith(server.config.base)) return next()
        const path = pathname.slice(server.config.base.length)
        if (!assets.has(path)) return next()
        res.setHeader('Content-Type', types[path.split('.').pop()] || 'application/octet-stream')
        res.end(readFileSync(assets.get(path)))
      })
    },
    generateBundle() {
      for (const [fileName, path] of assets) this.emitFile({ type:'asset', fileName, source:readFileSync(path) })
    },
  }
}
