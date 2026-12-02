import { importManagementHistory } from './postgres.ts'
import { createEspLinkClient } from './esplink.ts'

// Import only immutable metadata. Assignment, state and device evidence belong to the original jobs.
const gateway = createEspLinkClient(process.env.ESPLINK_URL!, process.env.ESPLINK_SERVICE_TOKEN!, process.env.PLATFORM_FLEET_ORIGIN!)
await importManagementHistory(process.env.DATABASE_URL!, gateway)
