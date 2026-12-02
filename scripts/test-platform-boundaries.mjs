import assert from 'node:assert/strict'
import { readdir, readFile } from 'node:fs/promises'
import { isBuiltin, createRequire } from 'node:module'
import { posix } from 'node:path'
import { fileURLToPath } from 'node:url'

// The platform workspace already pins TypeScript. Parse source without executing it.
const ts = createRequire(new URL('../apps/platform-api/package.json', import.meta.url))('typescript')
const root = fileURLToPath(new URL('../', import.meta.url))
const frontend = 'src/platform/'
const backend = 'apps/platform-api/src/'
const code = /\.(?:[cm]?[jt]sx?)$/
const layers = {
  domain: ['domain'],
  application: ['domain', 'application'],
  presentation: ['presentation', 'application'],
  http: ['http', 'application', 'domain'],
  adapters: ['adapters', 'application', 'domain'],
  composition: ['composition', 'presentation', 'http', 'application', 'domain', 'adapters'],
}
const sources = ['src', 'backend', 'apps/platform-api/src', 'modules/device-evidence', 'modules/mcp-capabilities', 'modules/huangshan']

async function collect(dir, files) {
  const entries = await readdir(root + dir, {withFileTypes: true})
  await Promise.all(entries.map(async item => {
    if (item.name.startsWith('.') || ['node_modules', 'dist', 'build', '__pycache__'].includes(item.name)) return
    const path = posix.join(dir, item.name)
    if (item.isDirectory()) return collect(path, files)
    if (item.isFile() && code.test(path)) files.set(path, await readFile(root + path, 'utf8'))
  }))
}

function location(file) {
  const prefix = file.startsWith(frontend) ? frontend : file.startsWith(backend) ? backend : null
  if (!prefix) return null
  const name = file.slice(prefix.length)
  return {prefix, layer: /^(?:bootstrap|main)\.[cm]?[jt]sx?$/.test(name) ? 'composition' : name.split('/')[0]}
}

function projectPath(file, spec) {
  const clean = spec.split(/[?#]/)[0]
  if (clean.startsWith('.')) return posix.normalize(posix.join(posix.dirname(file), clean))
  if (clean.startsWith('@/')) return posix.normalize('src/' + clean.slice(2))
  if (clean.startsWith('/')) return posix.normalize(clean).slice(1)
  if (/^(?:src|apps|backend|hardware|packages|modules)\//.test(clean)) return posix.normalize(clean)
  if (/^@vibeboard\/platform-api(?:\/|$)/.test(clean)) return backend + clean.slice('@vibeboard/platform-api'.length).replace(/^\//, '')
  return null
}

function allowedPackage(file, owner, spec) {
  if (owner.prefix === frontend) return ['composition', 'presentation'].includes(owner.layer) && /^(react|react-dom)(\/|$)/.test(spec)
  if (owner.layer === 'http') return spec === 'node:http'
  if (['composition','adapters'].includes(owner.layer) && isBuiltin(spec)) return true
  return (file === backend + 'adapters/postgres.ts' && spec === 'pg') ||
    (file === backend + 'adapters/projectArchive.ts' && spec === 'yauzl') ||
    (file === backend + 'adapters/redis.ts' && spec === 'redis')
}

function check(files) {
  const errors = []
  const graph = new Map()
  for (const [file, text] of files) {
    const owner = location(file)
    if (owner && !layers[owner.layer]) errors.push(file + ': unassigned platform layer')
    const ast = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true)
    function reject(node, reason) {
      const line = ast.getLineAndCharacterOfPosition(node.getStart(ast)).line + 1
      errors.push(file + ':' + line + ' ' + reason)
    }
    function dependency(node, expr) {
      if (!expr || !ts.isStringLiteralLike(expr)) {
        if (owner || file.startsWith('backend/')) reject(node, 'computed dependency cannot be checked')
        return
      }
      const spec = expr.text
      const path = projectPath(file, spec)
      if (owner && (spec.includes('?') || spec.startsWith('virtual:'))) return reject(node, 'loader-specific dependency ' + spec)
      if (!path) {
        if (owner && !allowedPackage(file, owner, spec)) reject(node, 'package outside layer ' + spec)
        return
      }
      const inBrowser = path.startsWith('src/')
      const inService = path.startsWith('backend/') || path.startsWith('apps/platform-api/')
      if (file.startsWith('src/') && (inService || path.startsWith('hardware/'))) return reject(node, 'browser imports implementation ' + spec)
      if ((file.startsWith('backend/') || file.startsWith(backend)) && inBrowser) return reject(node, 'server imports browser source ' + spec)
      if (file.startsWith('modules/') && (inBrowser || inService)) return reject(node, 'shared module imports caller ' + spec)
      if (!owner) return
      const target = location(path)
      if (!target || owner.prefix !== target.prefix || !layers[owner.layer]?.includes(target.layer)) {
        return reject(node, 'layer imports ' + spec)
      }
      if (/\.(?:css|svg|png|webp|jpe?g)$/.test(path) && owner.layer === 'presentation') return
      const candidates = [path, ...['.ts','.tsx','.js','.jsx','.mjs'].flatMap(ext => [path + ext, path + '/index' + ext])]
      const resolved = candidates.find(candidate => files.has(candidate))
      if (!resolved) return reject(node, 'unresolved platform import ' + spec)
      if (!graph.has(file)) graph.set(file, new Set())
      graph.get(file).add(resolved)
    }
    function visit(node) {
      if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier) dependency(node, node.moduleSpecifier)
      if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference)) dependency(node, node.moduleReference.expression)
      if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) dependency(node, node.argument.literal)
      if (ts.isCallExpression(node)) {
        const name = node.expression.getText(ast)
        if (node.expression.kind === ts.SyntaxKind.ImportKeyword || ['require','require.resolve'].includes(name)) dependency(node, node.arguments[0])
        if (owner && name === 'import.meta.glob') reject(node, 'glob import cannot enforce layer boundaries')
        if (owner && ['domain','application','presentation'].includes(owner.layer) &&
            /^(?:(?:globalThis|window)\.)?(?:fetch|localStorage\..+|sessionStorage\..+|navigator\.(?:serial|usb|bluetooth)\..+)$/.test(name)) {
          reject(node, 'use the application port for ' + name)
        }
      }
      ts.forEachChild(node, visit)
    }
    visit(ast)
  }
  const done = new Set()
  const active = new Set()
  function traverse(file, route) {
    if (active.has(file)) { errors.push('cycle: ' + [...route, file].join(' → ')); return }
    if (done.has(file)) return
    active.add(file)
    for (const next of graph.get(file) ?? []) traverse(next, [...route, file])
    active.delete(file)
    done.add(file)
  }
  for (const file of graph.keys()) traverse(file, [])
  return errors
}

// Keep regression examples in memory so a broken checker cannot pass merely because the repository is clean.
const badExamples = [
  [frontend + 'presentation/page.ts', "import('../adapters/http.ts')", 'layer imports'],
  [frontend + 'presentation/page.ts', "import(ref)", 'computed dependency'],
  [frontend + 'application/app.ts', "import x from '../../../../hardware/driver.c?raw'", 'loader-specific'],
  [frontend + 'application/app.ts', "import * as react from 'react'", 'package outside layer'],
  [backend + 'domain/rules.ts', "type Db = import('pg').Pool", 'package outside layer'],
  [backend + 'application/rules.ts', "require('redis')", 'package outside layer'],
  [backend + 'http/route.ts', "import type { Db } from '../adapters/postgres.ts'", 'layer imports'],
  ['backend/existing/tool.mjs', "export * from '../../src/domain/example.js'", 'server imports browser'],
  ['src/components/Example.jsx', "import('../../hardware/a/driver.c?raw')", 'browser imports implementation'],
  [frontend + 'presentation/page.ts', "globalThis.fetch('/api')", 'application port'],
]
for (const [file, source, expected] of badExamples) {
  assert.ok(check(new Map([[file, source]])).some(msg => msg.includes(expected)), 'Missed ' + source)
}
assert.match(check(new Map([
  [frontend + 'application/a.ts', "import('./b.ts')"], [frontend + 'application/b.ts', "export * from './a.ts'"],
])).join('\n'), /cycle/)

const files = new Map()
await Promise.all(sources.map(dir => collect(dir, files)))
const errors = check(files)
if (errors.length) {
  console.error(errors.sort().join('\n'))
  process.exitCode = 1
} else {
  console.log('Platform dependency boundaries passed (' + files.size + ' JS/TS files checked).')
}
