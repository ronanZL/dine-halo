import { downSQL as d26 } from '../src/platform/migrations/026-shift-policy.ts'
import { downSQL as d22 } from '../src/platform/migrations/022-shifts.ts'
import { downSQL as d23 } from '../src/platform/migrations/023-sources.ts'
import { downSQL as d24 } from '../src/platform/migrations/024-cloud.ts'
import { downSQL as d25 } from '../src/platform/migrations/025-ops.ts'
export const later =
  d26 + d25 + d24 + d23 + d22 + "DELETE FROM kysely_migration WHERE name>'021_payments';"
