const express = require('express')
const { createHash, timingSafeEqual } = require('node:crypto')
const db = require('../../integrations/EspLink/backend/src/config/database')
const releases = require('../../integrations/EspLink/backend/src/services/firmwareReleaseService')
const { previewOtaDecision } = require('../../integrations/EspLink/backend/src/services/otaCheckService')

const token = process.env.ESPLINK_SERVICE_TOKEN
if (!token || token.length < 32) throw new Error('Missing EspLink service credential')
const hash = value => createHash('sha256').update(value).digest()
const expected = hash('Bearer ' + token)
const uuid = /^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/
const version = /^(?:0|[1-9]\d{0,5})(?:\.(?:0|[1-9]\d{0,5})){2}$/
const app = express()
app.disable('x-powered-by')
app.get('/health', async (_req, res) => {
  try {
    await db.firmwareRelease.count()
    res.json({ status: 'ok', service: 'EspLink' })
  } catch { res.sendStatus(503) }
})
app.post('/fleet/release', (req, res, next) => {
  if (!timingSafeEqual(expected, hash(req.get('Authorization') || ''))) return res.sendStatus(401)
  next()
}, express.json({ limit: '4kb' }), async (req, res) => {
  const { source, deviceId, release, operation, runningVersion, artifact } = req.body || {}
  const catalog = source === 'catalog'
  const identifier = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/
  if ((!catalog && source !== 'fleet') || !(catalog ? identifier : uuid).test(deviceId) ||
      !uuid.test(release?.id) || !identifier.test(release.board_id) || !version.test(runningVersion) ||
      !/^[a-f0-9]{64}$/.test(release.sha256) || !['publish', 'check'].includes(operation) ||
      (catalog ? (!/^[A-Za-z0-9][A-Za-z0-9.+_-]{0,127}$/.test(release.version) ||
        release.size !== null || typeof artifact !== 'string' || !artifact.startsWith('https://')) :
        (!version.test(release.version) || !Number.isInteger(release.size) || release.size < 1 ||
        artifact !== process.env.PLATFORM_FLEET_ORIGIN + '/api/v1/fleet/artifacts/' + release.id + '.bin'))) {
    return res.sendStatus(400)
  }
  // The board never supplies the channel. The authenticated fleet transaction selects both IDs.
  const channel = hash(source + '/' + deviceId + '/' + release.id).toString('hex').slice(0, 32)
  // Named/pinned runtime revisions have no SemVer ordering. EspLink evaluates just this
  // installation's channel; the original label and digest remain immutable on both sides.
  const numeric = version.test(release.version) ? release.version : '0.0.0'
  const where = { board_type: release.board_id, version: numeric, channel }
  try {
    let row = await db.firmwareRelease.findFirst({ where })
    if (!row) {
      // Also imports an already pending pre-migration release on its first authenticated check.
      try {
        row = await releases.createRelease({ ...where, artifact_url: artifact, sha256: release.sha256,
          size_bytes: release.size, release_notes: release.version, force_update: true })
      } catch (error) {
        if (error.code !== 'P2002' && error.code !== 40900) throw error
        row = await db.firmwareRelease.findFirst({ where })
      }
    }
    if (!row || row.sha256 !== release.sha256 || row.size_bytes !== release.size || row.artifact_url !== artifact ||
        row.release_notes !== release.version) {
      return res.sendStatus(409)
    }
    const preview = await previewOtaDecision({ ...where, firmware_version: runningVersion })
    const available = preview.update_available && preview.ota.release_id === row.id
    return res.json({ releaseId: release.id, available })
  } catch (error) {
    console.error('EspLink release operation failed', error.code || error.name)
    return res.sendStatus(503)
  }
})
app.listen(8088, process.env.HOST || '127.0.0.1')
