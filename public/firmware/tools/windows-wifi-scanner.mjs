import { execFile } from 'node:child_process'
import { createServer } from 'node:http'
import { promisify } from 'node:util'
import { pathToFileURL } from 'node:url'

const host = '127.0.0.1'
const port = 18762
const origins = new Set(['https://ldcx.tech', 'https://vibeboard.ldcx.tech'])
const run = promisify(execFile)

export function parseWifiNames(output) {
  const names = new Set()
  for (const line of output.split(/\r?\n/)) {
    const name = /^\s*SSID\s+\d+\s*:\s?(.*)$/i.exec(line)?.[1]
    if (name?.trim() && !/[\x00-\x1f\x7f]/.test(name) && Buffer.byteLength(name) <= 32) names.add(name)
  }
  return [...names].slice(0, 64)
}

async function windowsScan() {
  const { stdout } = await run('powershell.exe', [
    '-NoProfile', '-NonInteractive', '-Command',
    '[Console]::OutputEncoding = [Text.Encoding]::UTF8; netsh.exe wlan show networks; exit $LASTEXITCODE',
  ], { timeout: 8000, maxBuffer: 256 * 1024, windowsHide: true, encoding: 'utf8' })
  return parseWifiNames(stdout)
}

export function createWifiScanner(scan = windowsScan) {
  let pending
  return createServer({ requestTimeout: 10000, headersTimeout: 5000, maxHeaderSize: 8192 }, async (req, res) => {
    const origin = req.headers.origin
    if (!origins.has(origin) || req.headers.host !== `${host}:${port}`) {
      res.writeHead(403).end()
      return
    }
    const headers = {
      'Access-Control-Allow-Origin': origin,
      'Access-Control-Allow-Methods': 'GET, OPTIONS',
      'Access-Control-Allow-Private-Network': 'true',
      'Cache-Control': 'no-store',
      Vary: 'Origin',
    }
    if (req.url !== '/wifi/scan' || !['GET', 'OPTIONS'].includes(req.method)) {
      res.writeHead(404, headers).end()
      return
    }
    if (req.method === 'OPTIONS') {
      res.writeHead(204, headers).end()
      return
    }
    try {
      pending ??= scan().finally(() => { pending = undefined })
      const networks = await pending
      res.writeHead(200, { ...headers, 'Content-Type': 'application/json; charset=utf-8' })
      res.end(JSON.stringify({ networks }))
    } catch {
      res.writeHead(503, { ...headers, 'Content-Type': 'application/json; charset=utf-8' })
      res.end(JSON.stringify({ error: 'wifi_scan_unavailable' }))
    }
  })
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.platform !== 'win32') {
    console.error('This Wi-Fi scanner runs on Windows.')
    process.exitCode = 1
  } else {
    createWifiScanner().on('error', error => {
      console.error(error.code === 'EADDRINUSE' ? 'The VibeBoard Wi-Fi scanner port is already in use.' : 'Unable to start the Wi-Fi scanner.')
      process.exitCode = 1
    }).listen(port, host, () => console.log('VibeBoard Wi-Fi scanner is ready. Keep this window open during setup.'))
  }
}
