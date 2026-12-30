import { demoStaff, type State } from '@dinehalo/contracts'
import { t } from '../translate.ts'
export function staffLabel(state: State | undefined, id: string | null | undefined) {
  if (!id) return t('未指定')
  const people = state?.serviceStaff
  const employee = people?.find((p) => p.id === id)
  if (!people || !employee) return id
  const same = people.filter((p) => p.name === employee.name)
  if (same.length === 1) return employee.name
  const short = id.slice(0, 6)
  return employee.name + ' · ' + (same.some((p) => p.id !== id && p.id.startsWith(short)) ? id : short)
}
export function candidatesForService(state: State) {
  return state.serviceStaff?.filter((p) => p.active).map((p) => p.id) ?? demoStaff
}
