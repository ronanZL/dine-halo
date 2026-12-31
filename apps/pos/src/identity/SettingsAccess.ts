import { createContext, type ReactNode } from 'react'
export type StaffTab = 'team' | 'devices' | 'audit' | 'kitchen' | 'jobs'
export const SettingsAccess = createContext<{
  pane: number | null
  select: (pane: number | null) => void
  pending: boolean
  render: (tab: StaffTab) => ReactNode
} | null>(null)
