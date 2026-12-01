export { listCapabilities } from '../../../modules/mcp-capabilities/index.mjs'

export function runHealth() {
  return {
    status: 'ok',
    service: 'vibeboard-mcp-server',
    transport: 'stdio',
  }
}
