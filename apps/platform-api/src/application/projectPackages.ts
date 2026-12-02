import type { CatalogApp } from '../domain/model.ts'

export const maxPackageBytes = 128 * 1024 * 1024
export const packageStorageBytes = 1024 * 1024 * 1024
export const packageIdPattern = /^pkg-[a-f0-9]{64}$/

export interface ProjectPackage {
  id: string
  title: string
  summary: string
  target: string
  boardId: 'szpi_esp32s3' | null
  version: string | null
  firmwareSha256: string | null
  sourceFiles: number
  size: number
}

export interface ProjectPackageStore {
  list(): Promise<ProjectPackage[]>
  save(project: ProjectPackage, zip: Buffer, image: Buffer | null, app?: CatalogApp): Promise<boolean>
  archive(id: string): Promise<Buffer | null>
  image(id: string, version: string): Promise<Buffer | null>
}

export type InspectPackage = (zip: Buffer) => Promise<{ project: ProjectPackage, image: Buffer | null }>

export function packageCatalogApp(project: ProjectPackage, api?: string): CatalogApp | undefined {
  const { id, title, summary, boardId, version, firmwareSha256 } = project
  if (!api || !boardId || !version || !firmwareSha256) return undefined
  return { id, title, summary, releases: [{ id, appId: id, kind: 'native', boardId, version, sha256: firmwareSha256,
    artifactUrl: api + 'project-packages/' + id + '/' + version + '.bin' }] }
}
