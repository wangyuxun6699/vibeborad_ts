import { createHash } from 'node:crypto'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const appsDir = fileURLToPath(new URL('../hardware/rv1126b/apps/', import.meta.url))
const hash = bytes => createHash('sha256').update(bytes).digest('hex')

function buildCatalog() {
  const entries = []
  const assets = new Map()
  for (const dir of readdirSync(appsDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    if (!dir.isDirectory() || dir.name.startsWith('.')) continue
    const read = (name, encoding) => readFileSync(join(appsDir, dir.name, name), encoding)
    const manifest = JSON.parse(read('manifest.json', 'utf8'))
    if (manifest.boardId !== 'rv1126b-aura' || !manifest.id || !manifest.version || !manifest.name ||
        !Array.isArray(manifest.viewport) || manifest.viewport.join('x') !== '480x360' ||
        entries.some(entry => entry.id === manifest.id)) {
      throw new Error('Invalid Aura catalog entry: ' + dir.name)
    }
    const files = Object.fromEntries(['index.html', 'style.css', 'app.js'].map(name => [name, read(name, 'utf8')]))
    const source = JSON.stringify({ format: 'vibeboard.web-app.v1', manifest, files })
    const sha256 = hash(source)
    const path = 'rv1126b/' + sha256 + '.json'
    const previewPath = 'rv1126b/' + sha256 + '.html'
    const image = read('preview.png')
    const coverPath = 'rv1126b/' + hash(image) + '.png'
    const preview = files['index.html']
      .replace('<head>', '<head><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'; script-src \'unsafe-inline\'">')
      .replace('<link rel="stylesheet" href="./style.css">', () => '<style>' + files['style.css'] + '</style>')
      .replace('<script src="./app.js"></script>', () => '<script>' + files['app.js'] + '</script>')
    assets.set(path, ['application/json', source])
    assets.set(previewPath, ['text/html; charset=utf-8', preview])
    assets.set(coverPath, ['image/png', image])
    entries.push({ ...manifest, sha256, path, previewPath, coverPath })
  }
  assets.set('rv1126b/catalog.json', ['application/json', JSON.stringify(entries)])
  return { entries, assets }
}

export function auraStorePlugin() {
  const { entries, assets } = buildCatalog()
  return {
    name: 'vibeboard-aura-store',
    resolveId(id) {
      if (id === 'virtual:aura-catalog') return '\0' + id
    },
    load(id) {
      if (id === '\0virtual:aura-catalog') return 'export default ' + JSON.stringify(entries)
    },
    configureServer(server) {
      server.watcher.add(appsDir)
      server.watcher.on('all', (event, file) => {
        if (file.startsWith(appsDir) && !file.split('/').pop().startsWith('._')) server.restart()
      })
      server.middlewares.use((req, res, next) => {
        const asset = assets.get(req.url.split('?')[0].slice(1))
        if (!asset) return next()
        res.setHeader('Content-Type', asset[0])
        res.end(asset[1])
      })
    },
    generateBundle() {
      for (const [fileName, [, source]] of assets) this.emitFile({ type: 'asset', fileName, source })
    },
  }
}
