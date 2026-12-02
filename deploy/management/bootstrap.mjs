import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { parseEnv } from 'node:util'

const [directory, databaseContainer, operationsContainer] = process.argv.slice(2)
if (!operationsContainer) throw new Error('Usage: node bootstrap.mjs <private-directory> <db-container> <ops-container>')
const config = parseEnv(readFileSync(path.join(directory, 'management.env'), 'utf8'))
const psql = ['psql', '-X', '-v', 'ON_ERROR_STOP=1', '-U', 'vibeboard', '-d', 'vibeboard']
const environment = ['MGMT_OTA_PASSWORD', 'MGMT_STAFF_PASSWORD', 'MGMT_READER_PASSWORD'].flatMap(name => ['-e', name])
execFileSync('docker', ['exec', '-i', ...environment, databaseContainer, ...psql], {
  env: { ...process.env, ...config }, input: readFileSync(new URL('roles.sql', import.meta.url)), stdio: ['pipe', 'inherit', 'inherit'],
})
const count = execFileSync('docker', ['exec', databaseContainer, ...psql, '-Atc',
  'SELECT count(*) FROM device_ops.staff_accounts'], { encoding: 'utf8' }).trim()
if (count === '0') {
  execFileSync('docker', ['exec', '-i', operationsContainer, 'node', 'backend/src/staff-init.cjs'], {
    input: readFileSync(path.join(directory, 'first-admin.json')), stdio: ['pipe', 'inherit', 'inherit'],
  })
}
