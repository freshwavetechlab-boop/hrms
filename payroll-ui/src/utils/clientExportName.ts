import type { Client } from '../types/payroll'

export function clientExportLabel(client?: Partial<Pick<Client, 'code' | 'name'>> | null): string {
  for (const value of [client?.code, client?.name]) {
    const label = value?.replace(/[^\p{L}\p{M}\p{N}_-]+/gu, '-').slice(0, 80).replace(/^-+|-+$/g, '')
    if (label) return label
  }
  return 'Client'
}
