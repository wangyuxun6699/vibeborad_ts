import type { BoardId } from '../domain/fleetFirmware.ts'

export type BoardCheck = { boardId: BoardId, hardwareId: string, version: string, attempt: string, console: boolean }
export type FleetRelease = { id: string, board_id: BoardId, version: string, sha256: string, crc32: string, size: number }
export type FleetUpdatePhase = 'claimed' | 'downloading' | 'starting'
export type UsbDevice = { id: string, name: string, projectRevision: string }
export type UsbFlash = { boardId: BoardId, deviceId: string, projectId: string,
  revision: string, flashId: string, hardwareId: string | null, otaVersion: string | null }
export type FleetDevice = {
  id: string, boardId: BoardId, name: string, version: string,
  desiredVersion: string | null, lastSeen: string, failure: string | null,
  desiredReleaseId: string | null, desiredProjectId: string | null,
  updateStage: FleetUpdatePhase | 'queued' | 'confirmed' | null,
  projectId: string | null, pendingProjectId: string | null,
  projectSource: 'usb' | 'ota' | null, projectRevision: string,
  usbOtaVersion: string | null, usbBootConfirmed: boolean,
  status: 'failed' | 'offline' | 'updating' | 'online'
}

type PublicRelease = { id: string, version: string, sha256: string, size: number }
export type PublishedFleetImage = (projectId: string, version: string) => Promise<Buffer>
export type FleetConsole = { session: string, expiresAt: string, connected: boolean }
export type ConsoleChunk = { seq: string, message: string }

export interface FleetStore {
  start(key: string, board: BoardId, name: string): Promise<{ id: string, token: string }>
  status(key: string, id: string): Promise<{ deviceId: string | null }>
  list(key: string): Promise<FleetDevice[]>
  findUsbDevice(key: string, boardId: BoardId, hardwareId: string): Promise<UsbDevice | null>
  recordUsbFlash(key: string, flash: UsbFlash): Promise<UsbDevice>
  check(token: string, input: BoardCheck): Promise<{ release: FleetRelease | null, console: string | null }>
  report(token: string, id: string, status: string, version?: string, digest?: string, error?: string,
    console?: { session: string, message: string }): Promise<void>
  openConsole(key: string, deviceId: string): Promise<FleetConsole>
  closeConsole(key: string, deviceId: string, session: string): Promise<void>
  readConsole(key: string, deviceId: string, session: string, after: string):
    Promise<{ console: FleetConsole | null, chunks: ConsoleChunk[] }>
  writeConsole(token: string, session: string | null, message: string): Promise<string | null>
  publish(key: string, id: string, image: Buffer, projectId: string | null, requestedVersion?: string,
    fromCatalog?: boolean): Promise<PublicRelease>
  release(id: string, image?: boolean): Promise<FleetRelease & { image?: Buffer }>
}
