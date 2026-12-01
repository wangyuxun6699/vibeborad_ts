export type ProblemCode =
  | 'invalid_input' | 'payload_too_large' | 'unauthenticated' | 'permission_denied' | 'not_found'
  | 'incompatible_release' | 'device_busy' | 'idempotency_conflict'
  | 'invalid_transition' | 'evidence_mismatch' | 'unavailable'

export class Problem extends Error {
  readonly code: ProblemCode
  constructor(code: ProblemCode, message: string) {
    super(message)
    this.code = code
  }
}
