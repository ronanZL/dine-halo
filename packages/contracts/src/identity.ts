import { Type as T, type Static } from 'typebox'

export type EmployeeRole = 'server' | 'cashier' | 'manager' | 'owner' | 'kitchen' | 'expo'
export type PinLength = 4 | 6
export type DevicePolicy = {
  events: string[]
  allowContinue: boolean
  home: 'floor' | 'quick' | 'pickup' | 'front'
  mode: 'idle' | 'complete'
}

export function defaultDevicePolicy(home: DevicePolicy['home']): {
  policy: DevicePolicy
  idleSeconds: 30 | 60 | 120 | 300 | 600 | 900
} {
  return {
    policy: {
      home,
      mode: home === 'floor' ? 'complete' : 'idle',
      allowContinue: true,
      events: ['send', 'firePortion', 'saveExit', 'moveTable', 'mergeTables', 'cash', 'pickup'],
    },
    idleSeconds: home === 'floor' ? 60 : home === 'pickup' ? 120 : 300,
  }
}

// No client-supplied identity, role or terminal. Pairing is checked separately.
export const PinLoginSchema = T.Object(
  { pin: T.String({ pattern: '^[0-9]{4}([0-9]{2})?$' }) },
  { additionalProperties: false },
)
export type PinLogin = Static<typeof PinLoginSchema>
export type SessionView = {
  employeeId: string
  displayName: string
  role: EmployeeRole
  stations?: string[]
  deviceId: string
  expiresAt: number
  idleSeconds?: number
  draftId?: string
  policy?: DevicePolicy
}

const strict = { additionalProperties: false }
const header = { v: T.Literal(1) }
const id = T.String({ pattern: '^[a-zA-Z0-9_-]{1,64}$' })
const pin = PinLoginSchema.properties.pin
const name = T.String({ minLength: 1, maxLength: 48, pattern: '\\S' })
const reason = T.String({ minLength: 1, maxLength: 160, pattern: '\\S' })
const newPin = { newPin: pin, confirm: pin }
const role = T.Union([
  T.Literal('manager'),
  T.Literal('cashier'),
  T.Literal('server'),
  T.Literal('expo'),
])
const kitchen = {
  role: T.Literal('kitchen'),
  stations: T.Array(T.String({ minLength: 1, maxLength: 48, pattern: '^\\S+$' }), {
    minItems: 1,
    maxItems: 32,
    uniqueItems: true,
  }),
}
const admin = { ...header, reason, adminPin: pin }
const setPin = { ...newPin, temporary: T.Boolean() }
const seconds = T.Union([
  T.Literal(30),
  T.Literal(60),
  T.Literal(120),
  T.Literal(300),
  T.Literal(600),
  T.Literal(900),
])
const policy = T.Object(
  {
    home: T.Union([T.Literal('floor'), T.Literal('quick'), T.Literal('pickup'), T.Literal('front')]),
    mode: T.Union([T.Literal('idle'), T.Literal('complete')]),
    allowContinue: T.Boolean(),
    events: T.Array(T.String({ enum: defaultDevicePolicy('front').policy.events }), {
      uniqueItems: true,
      maxItems: 7,
    }),
  },
  strict,
)
export const IdentitySchema = T.Union([
  T.Object(
    {
      ...header,
      action: T.Union([
        T.Literal('status'),
        T.Literal('logout'),
        T.Literal('logoutAll'),
        T.Literal('touch'),
      ]),
    },
    strict,
  ),
  T.Object({ ...header, action: T.Literal('setup'), name, ...newPin }, strict),
  T.Object(
    {
      ...header,
      action: T.Literal('recover'),
      code: T.String({ minLength: 16, maxLength: 128 }),
      ...newPin,
    },
    strict,
  ),
  T.Object({ ...header, action: T.Literal('login'), pin }, strict),
  T.Object({ ...header, action: T.Literal('changePin'), pin, ...newPin }, strict),
  T.Object({ ...admin, action: T.Literal('create'), name, role, ...setPin }, strict),
  T.Object({ ...admin, action: T.Literal('create'), name, ...kitchen, ...setPin }, strict),
  T.Object({ ...admin, action: T.Literal('update'), employeeId: id, name, role }, strict),
  T.Object({ ...admin, action: T.Literal('update'), employeeId: id, name, ...kitchen }, strict),
  T.Object({ ...admin, action: T.Literal('reset'), employeeId: id, ...setPin }, strict),
  T.Object(
    { ...admin, action: T.Union([T.Literal('disable'), T.Literal('forceLogout')]), employeeId: id },
    strict,
  ),
  T.Object(
    { ...admin, action: T.Literal('resize'), length: T.Union([T.Literal(4), T.Literal(6)]), ...newPin },
    strict,
  ),
  T.Object({ ...admin, action: T.Literal('unblock'), deviceId: id }, strict),
  T.Object(
    {
      ...admin,
      action: T.Literal('setIdle'),
      deviceId: id,
      seconds,
    },
    strict,
  ),
  T.Object({ ...header, action: T.Literal('issuePair'), name }, strict),
  T.Object({ ...header, action: T.Literal('cancelPair') }, strict),
  T.Object({ ...admin, action: T.Literal('setDevice'), deviceId: id, name, seconds, policy }, strict),
  T.Object({ ...admin, action: T.Literal('revokeDevice'), deviceId: id }, strict),
  T.Object({ ...header, action: T.Literal('pair'), code: T.String({ pattern: '^[0-9]{6}$' }) }, strict),
])
export type IdentityInput = Static<typeof IdentitySchema>
export type IdentityError =
  | 'INVALID'
  | 'UNAVAILABLE'
  | 'UNPAIRED'
  | 'UNAUTHENTICATED'
  | 'FORBIDDEN'
  | 'CONFLICT'
  | 'PIN_UNAVAILABLE'
  | 'PIN_INVALID'
  | 'BLOCKED'
  | 'DAY_ACTIVE'
  | 'UPGRADE_REQUIRED'
export type EmployeeView = {
  id: string
  name: string
  role: EmployeeRole
  stations?: string[]
  active: boolean
  temporary: boolean
  deviceId?: string
}
export type TemporaryPin = Pick<EmployeeView, 'id' | 'name' | 'role'> & { pin: string }
export type IdentityResult =
  | { ok: false; error: IdentityError; retryAfterMs?: number }
  | {
      ok: true
      initialized: boolean
      paired: boolean
      length: PinLength
      session?: SessionView
      temporary?: boolean
      securityAlert?: boolean
      token?: string
      recoveryCode?: string
      pairCode?: string
      pendingPair?: boolean
      temporaryPins?: TemporaryPin[]
      employees?: EmployeeView[]
      devices?: {
        id: string
        name: string
        blockedUntil: number
        idleSeconds: number
        policy: DevicePolicy
        station: 'main' | 'secondary'
        status: 'paired' | 'revoked' | 'expired'
        pairingExpiresAt: number
        lastActive: number | null
        lastSeen: number
      }[]
      audit?: {
        at: number
        action: string
        device: string
        actor: string
        target: string
        detail: string
        success: boolean
      }[]
    }
