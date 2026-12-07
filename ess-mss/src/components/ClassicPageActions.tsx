import { useContext } from 'react'
import type { ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { ClassicPageActionsContext } from './ClassicPageActionsContext'

export function ClassicPageActions({ children }: { children: ReactNode }) {
  const host = useContext(ClassicPageActionsContext)
  return host ? createPortal(children, host) : children
}
