import type { CatalogApp, Device, Install, Release } from '../domain/model.ts'

export interface PlatformSeed {
  apps: CatalogApp[]
  devices: Device[]
}

export interface DeviceInstalls {
  device: Device | null
  findByKey(key: string): Promise<Install | null>
  active(): Promise<Install | null>
  getRelease(id: string): Promise<Release | null>
  get(id: string): Promise<Install | null>
  save(install: Install): Promise<void>
}

export interface PlatformStore {
  listApps(): Promise<CatalogApp[]>
  listDevices(ownerId: string): Promise<Device[]>
  getRelease(id: string): Promise<Release | null>
  getDevice(id: string): Promise<Device | null>
  getInstall(id: string): Promise<Install | null>
  withDevice<T>(id: string, work: (locked: DeviceInstalls) => Promise<T>): Promise<T>
  close(): Promise<void>
}

export interface CatalogCache {
  read(): Promise<CatalogApp[] | null>
  write(apps: CatalogApp[]): Promise<void>
  close(): Promise<void>
}

// Counts all writes by an authenticated principal in one UTC minute.
export type CountWrites = (identity: string, minute: number) => Promise<number>
// Returns zero on admission, otherwise the seconds until the next window.
export type LimitWrite = (identity: string) => Promise<number>
