export type ReleaseKind = 'runtime' | 'native'

export interface Release {
  id: string
  appId: string
  version: string
  boardId: string
  kind: ReleaseKind
  artifactUrl: string
  sha256: string
}

export interface CatalogApp {
  id: string
  title: string
  summary: string
  releases: Release[]
}

export interface Device {
  id: string
  name: string
  ownerId: string
  boardId: string
}

export const installStatuses = ['queued', 'claimed', 'downloading', 'starting', 'succeeded', 'failed', 'rolled_back'] as const
export type InstallStatus = typeof installStatuses[number]

export interface Install {
  id: string
  deviceId: string
  ownerId: string
  idempotencyKey: string
  requestedReleaseId: string | null
  appId: string
  releaseId: string
  version: string
  sha256: string
  status: InstallStatus
  createdAt: string
  updatedAt: string
  error: string | null
}
