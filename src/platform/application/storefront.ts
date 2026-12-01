export interface StoreApp {
  id: string
  title: string
  summary: string
  boards: string[]
}

export interface PlayerDevice {
  id: string
  name: string
  boardId: string
}

export type InstallStatus = 'queued' | 'claimed' | 'downloading' | 'starting'
  | 'succeeded' | 'failed' | 'rolled_back'

export interface Installation {
  id: string
  appId: string
  deviceId: string
  version: string
  status: InstallStatus
  error: string | null
}

export interface PlayerSession {
  devices: PlayerDevice[]
  install(appId: string, deviceId: string, requestId: string, signal: AbortSignal): Promise<Installation>
  readInstallation(id: string, signal: AbortSignal): Promise<Installation>
}

export interface Storefront {
  listApps(signal: AbortSignal): Promise<StoreApp[]>
  connect(accessToken: string, signal: AbortSignal): Promise<PlayerSession>
}

export function isFinalStatus(status: InstallStatus) {
  return status === 'succeeded' || status === 'failed' || status === 'rolled_back'
}

// A lost POST response can still leave a queued installation on the server.
export function createInstallAction(session: PlayerSession, nextRequestId: () => string) {
  const intents = new Map<string, string>()
  return async (appId: string, deviceId: string, signal: AbortSignal) => {
    const key = JSON.stringify([appId, deviceId])
    const requestId = intents.get(key) ?? nextRequestId()
    intents.set(key, requestId)
    const installation = await session.install(appId, deviceId, requestId, signal)
    intents.delete(key)
    return installation
  }
}
