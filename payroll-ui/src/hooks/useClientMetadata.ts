import { createContext, useContext } from 'react'

export type ClientMetadata = { id: number; name?: string; logoDataUrl?: string; activeEmployeeCount?: number }
export type ClientMetadataMap = ReadonlyMap<number, ClientMetadata>
export const emptyClientMetadata: ClientMetadataMap = new Map()
export const ClientMetadataContext = createContext<ClientMetadataMap>(emptyClientMetadata)
export const useClientMetadata = () => useContext(ClientMetadataContext)

export function findClientMetadata(directory: ClientMetadataMap, name: string, clientId?: number | string | null) {
  const reference = String(clientId ?? '').trim()
  if (reference && reference !== '0') {
    // Some masters store a single client as "id:name".
    const id = /^[1-9]\d*(?::[^;,|]*)?$/.test(reference) ? Number(reference.split(':')[0]) : 0
    return Number.isSafeInteger(id) && id > 0 ? directory.get(id) : undefined
  }
  const normalize = (value: string | undefined) => value?.trim().replace(/\s+/g, ' ').toLowerCase()
  const target = normalize(name)
  if (!target) return undefined
  let match: ClientMetadata | undefined
  for (const client of directory.values()) {
    if (normalize(client.name) !== target) continue
    if (match) return undefined
    match = client
  }
  return match
}

/** Presentation only: module flags and explicit local values keep precedence. */
export function enrichClientChoice<T extends { value: string | number; kind?: string; clientId?: number; count?: number; logoDataUrl?: string }>(choice: T, directory: ClientMetadataMap): T {
  if (choice.kind !== 'client' && !choice.clientId) return choice
  const id = choice.clientId ?? Number(choice.value), metadata = directory.get(id)
  if (!metadata) return choice
  return { ...choice, ...(choice.count == null && metadata.activeEmployeeCount != null ? { count: metadata.activeEmployeeCount } : {}), ...(choice.logoDataUrl == null && metadata.logoDataUrl != null ? { logoDataUrl: metadata.logoDataUrl } : {}) }
}
