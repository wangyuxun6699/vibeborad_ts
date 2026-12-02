import { execFile } from 'node:child_process'
import { createServer } from 'node:http'
import { parseArgs, promisify } from 'node:util'
import { pathToFileURL } from 'node:url'

const host = '127.0.0.1'
const port = 18762
const siteOrigin = 'https://ldcx.tech'
const run = promisify(execFile)
const scanErrors = new Set(['location_required', 'wifi_disabled', 'scan_unavailable'])

function wifiNames(values) {
  return [...new Set(values.filter(name => typeof name === 'string' && name.trim() &&
    !/[\x00-\x1f\x7f]/.test(name) && Buffer.byteLength(name) <= 32))].slice(0, 64)
}

export function parseWindowsWifiNames(output) {
  return wifiNames(output.split(/\r?\n/).map(line => /^\s*SSID\s+\d+\s*:\s?(.*)$/i.exec(line)?.[1]))
}

export function parseMacWifiNames(output) {
  const result = JSON.parse(output)
  if (!Array.isArray(result?.networks)) throw new Error(result?.error || 'scan_unavailable')
  return wifiNames(result.networks)
}

// JavaScript for Automation bridges to CoreWLAN without requiring Xcode tools.
const macScanScript = `
function run() {
  ObjC.import('Foundation');
  ObjC.import('CoreLocation');
  ObjC.import('CoreWLAN');
  const reply = function (error) { return JSON.stringify({ error: error }); };
  const wifi = $.CWWiFiClient.sharedWiFiClient.interface;
  if (!wifi || wifi.isNil() || !wifi.powerOn) return reply('wifi_disabled');
  if (!$.CLLocationManager.locationServicesEnabled) return reply('location_required');
  if ($.CLLocationManager.authorizationStatus === 0) {
    const location = $.CLLocationManager.alloc.init;
    location.requestWhenInUseAuthorization;
    for (let i = 0; i < 12 && $.CLLocationManager.authorizationStatus === 0; i++) {
      $.NSRunLoop.currentRunLoop.runUntilDate($.NSDate.dateWithTimeIntervalSinceNow(0.5));
    }
  }
  const status = $.CLLocationManager.authorizationStatus;
  if (status === 1 || status === 2) return reply('location_required');
  const results = wifi.scanForNetworksWithNameError(null, Ref());
  if (!results || results.isNil()) return reply(status === 0 ? 'location_required' : 'scan_unavailable');
  const entries = results.allObjects;
  const networks = [];
  for (let i = 0; i < entries.count; i++) {
    const name = ObjC.unwrap(entries.objectAtIndex(i).ssid);
    if (typeof name === 'string') networks.push(name);
  }
  if (entries.count && !networks.length) return reply('location_required');
  return JSON.stringify({ networks: networks });
}`

async function scanWifi() {
  const options = { timeout: 18_000, maxBuffer: 256 * 1024, windowsHide: true, encoding: 'utf8' }
  if (process.platform === 'win32') {
    const { stdout } = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
      '[Console]::OutputEncoding = [Text.Encoding]::UTF8; netsh.exe wlan show networks; exit $LASTEXITCODE'], options)
    return parseWindowsWifiNames(stdout)
  }
  const { stdout } = await run('/usr/bin/osascript', ['-l', 'JavaScript', '-e', macScanScript], options)
  return parseMacWifiNames(stdout)
}

export function createWifiScanner(scan = scanWifi, devOrigin) {
  let pending
  const server = createServer({ requestTimeout: 10_000, headersTimeout: 5000, maxHeaderSize: 8192 }, async (req, res) => {
    const origin = req.headers.origin
    if (!origin || (origin !== siteOrigin && origin !== devOrigin) || req.headers.host !== `${host}:${server.address()?.port}`) {
      res.writeHead(403).end()
      return
    }
    const headers = {
      'Access-Control-Allow-Origin': origin,
      'Access-Control-Allow-Methods': 'GET, OPTIONS',
      'Cache-Control': 'no-store',
      'Content-Type': 'application/json; charset=utf-8',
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
      pending ??= Promise.resolve().then(scan).finally(() => { pending = undefined })
      const networks = await pending
      res.writeHead(200, headers).end(JSON.stringify({ networks }))
    } catch (error) {
      const code = scanErrors.has(error?.message) ? error.message : 'scan_unavailable'
      res.writeHead(503, headers).end(JSON.stringify({ error: code }))
    }
  })
  return server
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const { values } = parseArgs({ options: { 'dev-origin': { type: 'string' } } })
    const devOrigin = values['dev-origin']
    if (devOrigin) {
      const url = new URL(devOrigin)
      if (url.origin !== devOrigin || url.protocol !== 'http:' || !['localhost', host].includes(url.hostname)) {
        throw new Error('--dev-origin must be a loopback HTTP origin.')
      }
    }
    if (!['win32', 'darwin'].includes(process.platform)) throw new Error('This Wi-Fi scanner runs on Windows and macOS.')
    createWifiScanner(scanWifi, devOrigin).on('error', error => {
      console.error(error.code === 'EADDRINUSE' ? 'The Wi-Fi scanner is already running or the port is in use.' : 'Unable to start the Wi-Fi scanner.')
      process.exitCode = 1
    }).listen(port, host, () => console.log('VibeBoard Wi-Fi scanner is ready. Keep this window open during setup.'))
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}
