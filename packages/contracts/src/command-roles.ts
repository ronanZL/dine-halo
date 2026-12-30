import type { EmployeeRole } from './identity.ts'
import type { Command } from './index.ts'

const rank = { kitchen: -1, expo: -1, server: 0, cashier: 1, manager: 2, owner: 3 } as const
// Initiation only. Object ownership, assistance and approvals remain separate checks.
const minimum = {
  payBills: 'cashier',
  assignPending: 'cashier',
  notePaid: 'cashier',
  addOn: 'server',
  changeLimit: 'manager',
  splitMode: 'manager',
  resetSplit: 'cashier',
  saveSplit: 'cashier',
  mergeTables: 'server',
  unmergeTables: 'server',
  vacateTable: 'server',
  clearVacancy: 'server',
  resolveShared: 'server',
  servicePolicy: 'manager',
  moveTable: 'server',
  handoff: 'server',
  settings: 'manager',
  activate: 'manager',
  saveMenu: 'manager',
  override: 'manager',
  adjust: 'manager',
  discount: 'server',
  endSwap: 'server',
  openDay: 'cashier',
  confirmCash: 'cashier',
  closeDay: 'manager',
  quick: 'cashier',
  pickup: 'cashier',
  changeMode: 'cashier',
  seat: 'server',
  guests: 'server',
  continueDining: 'server',
  clearTables: 'server',
  clearMode: 'manager',
  add: 'server',
  editPortion: 'server',
  cancelPortion: 'server',
  cancelSent: 'server',
  cancelDraft: 'server',
  holdPortion: 'server',
  resumePortion: 'server',
  firePortion: 'server',
  send: 'server',
  cancelEmpty: 'server',
  cash: 'cashier',
} as const satisfies Record<Command['kind'], EmployeeRole>

export function mayInitiateCommand(role: EmployeeRole, kind: Command['kind']) {
  return rank[role] >= rank[minimum[kind]]
}
