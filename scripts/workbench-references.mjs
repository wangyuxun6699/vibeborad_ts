import { readFile } from 'node:fs/promises'

const directory = new URL('../backend/compiler-service/template/components/esp32_s3_szp/', import.meta.url)
const filenames = ['esp32_s3_szp.h', 'esp32_s3_szp.c', 'CMakeLists.txt', 'idf_component.yml']
const resource = 'workbench/references/szpi_esp32s3.json'

async function readLibrary() {
  const entries = await Promise.all(filenames.map(async name =>
    ['components/esp32_s3_szp/' + name, await readFile(new URL(name, directory), 'utf8')]))
  return JSON.stringify(Object.fromEntries(entries))
}

export function workbenchReferencesPlugin() {
  return {
    name: 'vibeboard-workbench-references',
    configureServer(server) {
      const path = server.config.base + resource
      server.middlewares.use((req, res, next) => {
        if (req.url?.split('?')[0] !== path || req.method !== 'GET') return next()
        readLibrary().then(contents => {
          res.setHeader('Content-Type', 'application/json; charset=utf-8')
          res.setHeader('Cache-Control', 'no-cache')
          res.end(contents)
        }).catch(next)
      })
    },
    async generateBundle() {
      this.emitFile({ type: 'asset', fileName: resource, source: await readLibrary() })
    },
  }
}
