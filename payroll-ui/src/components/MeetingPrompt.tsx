import { useEffect, useRef } from 'react'
import { WorkspaceIcon } from '../theme/WorkspaceTheme'

export default function MeetingPrompt({ title, close, busy, children, icon = 'handset', className = '' }: {
  className?: string
  title: string; close: () => void; busy?: boolean; children: React.ReactNode; icon?: 'handset' | 'shield' | 'Sent' | 'history' | 'pilot'
}) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const dialog = ref.current!
    dialog.showModal()
    return () => dialog.close()
  }, [])
  return <dialog ref={ref} aria-label={title} className={'fm-prompt ' + className} onCancel={e => { e.preventDefault(); if (!busy) close() }}>
    <h2><WorkspaceIcon icon={icon}/> {title}</h2>
    {children}
  </dialog>
}
