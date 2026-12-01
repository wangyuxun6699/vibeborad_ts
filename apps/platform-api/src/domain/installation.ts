import { Problem } from './errors.ts'
import type { Install, InstallStatus, Release } from './model.ts'

export const identifierPattern = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/
export const sha256Pattern = /^[a-f0-9]{64}$/
export const stableVersionPattern = /^(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})(?:\+[\w.-]+)?$/
export const versionPattern = /^[A-Za-z0-9][A-Za-z0-9.+_-]{0,127}$/

// The catalog may have multiple published versions for the same board.
// Only stable numeric versions participate in automatic selection.
export function latestCompatible(releases: Release[], boardId: string): Release | null {
  const candidates = releases.filter(r => r.boardId === boardId && stableVersionPattern.test(r.version))
  candidates.sort((a, b) => {
    const parts = (r: Release) => r.version.split('+')[0].split('.').map(Number)
    const left = parts(a)
    const right = parts(b)
    return right[0] - left[0] || right[1] - left[1] || right[2] - left[2] || a.id.localeCompare(b.id, 'en')
  })
  return candidates[0] ?? null
}

export interface DeviceReport {
  status: 'downloading' | 'starting' | 'succeeded' | 'failed' | 'rolled_back'
  version?: string
  sha256?: string
  error?: string
}

const next: Record<InstallStatus, readonly InstallStatus[]> = {
  queued: ['claimed'],
  claimed: ['downloading', 'starting', 'succeeded', 'failed', 'rolled_back'],
  downloading: ['starting', 'succeeded', 'failed', 'rolled_back'],
  starting: ['succeeded', 'failed', 'rolled_back'],
  succeeded: [], failed: [], rolled_back: [],
}

export function applyReport(job: Install, report: DeviceReport, timestamp: string): Install {
  if (report.status === 'succeeded' && (report.version !== job.version || report.sha256 !== job.sha256)) {
    throw new Problem('evidence_mismatch', 'Startup evidence must match the target version and SHA-256.')
  }
  if (job.status === report.status) return job
  if (!next[job.status].includes(report.status)) {
    throw new Problem('invalid_transition', 'This installation cannot accept that status.')
  }
  const reportsFailure = report.status === 'failed' || report.status === 'rolled_back'
  return { ...job, status: report.status, updatedAt: timestamp, error: reportsFailure ? report.error || null : null }
}
