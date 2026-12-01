import { createHash } from 'node:crypto'
import type { Authenticate, Principal } from '../application/identity.ts'

export type Credential = Principal & { sha256: string }

export function createAuthenticator(credentials: Credential[]): Authenticate {
  const principals = new Map<string, Principal>()
  for (const credential of credentials) {
    const { sha256, ...principal } = credential
    if (principals.has(sha256)) throw new Error('Duplicate credential digest.')
    principals.set(sha256, principal)
  }
  return token => principals.get(createHash('sha256').update(token, 'utf8').digest('hex')) ?? null
}
