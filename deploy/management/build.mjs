// Run on the development/build machine. The runtime needs no package installation.
import { build } from 'esbuild'
import { mkdir, readFile, writeFile, readdir, copyFile, rename } from 'node:fs/promises'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../../', import.meta.url))
const target = process.argv[2] || 'native'
if (!['windows', 'linux-musl-arm64-openssl-3.0.x', 'linux-musl-openssl-3.0.x', 'debian-openssl-3.0.x'].includes(target)) {
  throw new Error('Specify the deployment Prisma binary target.')
}
const out = path.join(root, '.management-build', target)
const ops = path.join(root, 'integrations/device-ops')
const esp = path.join(root, 'integrations/EspLink/backend')
const cli = path.join(ops, 'backend/node_modules/prisma/build/index.js')
await mkdir(path.join(out, 'backend/src'), { recursive: true })
await mkdir(path.join(out, 'schemas'), { recursive: true })

// Both upstream databases use the existing Spark PostgreSQL instance, with separate roles.
for (const [name, original] of [
  ['ota', path.join(esp, 'prisma/schema.prisma')],
  ['staff', path.join(ops, 'backend/prisma/schema.prisma')],
  ['source', path.join(ops, 'backend/prisma/esplink.prisma')],
]) {
  const schema = (await readFile(original, 'utf8')).replace(/provider\s*=\s*"mysql"/, 'provider = "postgresql"')
    .replace(/@db\.DateTime\(/g, '@db.Timestamp(').replace(/^\s*output\s*=.*$/m, '')
    .replace(/provider\s*=\s*"prisma-client-js"/,
      `provider = "prisma-client-js"\n  output = "../clients/${name}"\n  binaryTargets = ["${target}"]`)
  const file = path.join(out, 'schemas', name + '.prisma')
  // Resolve the installed generator explicitly when building outside the upstream checkout.
  const generator = path.join(ops, 'backend/node_modules/@prisma/client/generator-build/index.js')
  await writeFile(file, schema.replace('"prisma-client-js"', JSON.stringify('node "' + generator.replaceAll('\\', '/') + '"')))
  execFileSync(process.execPath, [cli, 'generate', '--schema', file], { stdio: 'inherit', cwd: path.join(ops, 'backend') })
}

// Package a single copy of the native engine for all three generated clients.
const engine = (await readdir(path.join(out, 'clients/ota'))).find(name => /query.engine.*\.(node|dll)$/.test(name))
if (!engine) throw new Error('Generated Prisma query engine missing')
await copyFile(path.join(out, 'clients/ota', engine), path.join(out, engine))
const { unlink } = await import('node:fs/promises')
for (const name of ['ota', 'staff', 'source']) await unlink(path.join(out, 'clients', name, engine))

const upstreamClients = {
  name: 'management-upstream-adapters',
  setup(builder) {
    builder.onResolve({ filter: /^@prisma\/client$/ }, args => ({
      path: '../../clients/' + (args.importer.startsWith(esp) ? 'ota' : 'staff') + '/index.js', external: true,
    }))
    builder.onResolve({ filter: /generated\/esplink$/ }, () => ({ path: '../../clients/source/index.js', external: true }))
    // SiFli boards report a hardware UUID. device-ops otherwise expects a 48-bit ESP MAC.
    builder.onLoad({ filter: /opsQueryService\.js$/ }, async args => {
      const source = await readFile(args.path, 'utf8')
      const marker = 'function macAddress(value) {'
      if (!source.includes(marker)) throw new Error('Check the upstream device identifier contract')
      return { contents: source.replace(marker, marker +
        "\n  if (typeof value === 'string' && /^platform:[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(value)) return value;" +
        "\n  if (typeof value === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value)) return value.toLowerCase();"),
        loader: 'js', resolveDir: path.dirname(args.path) }
    })
  },
}
await build({
  entryPoints: { esplink: path.join(root, 'deploy/management/esplink.cjs'),
    server: path.join(ops, 'backend/src/server.js'), 'staff-init': path.join(ops, 'backend/scripts/init-staff-admin.js') },
  bundle: true, platform: 'node', target: 'node22', format: 'cjs', outExtension: { '.js': '.cjs' },
  nodePaths: [path.join(esp, 'node_modules')], external: ['readline/promises'],
  outdir: path.join(out, 'backend/src'), plugins: [upstreamClients],
})
const frontend = path.join(ops, 'frontend')
const webOut = path.join(out, 'frontend/dist')
execFileSync(process.execPath, [path.join(frontend, 'node_modules/vite/bin/vite.js'), 'build', '--base=/ops/',
  '--outDir', webOut, '--emptyOutDir'], { cwd: frontend, stdio: 'inherit' })
await mkdir(path.join(webOut, 'ops'), { recursive: true })
await rename(path.join(webOut, 'assets'), path.join(webOut, 'ops/assets'))
console.log('Management runtime:', out, 'engine:', engine)
