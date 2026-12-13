import { CheckOutlined, EditOutlined, ExclamationCircleOutlined } from '@ant-design/icons'
import { useEffect, useId, useRef, useState, type PointerEvent, type ReactNode } from 'react'
import './RecruitmentQEditor.css'

type FieldProps = {
  id?: string
  label: string
  labelContent?: ReactNode
  value?: ReactNode
  children: ReactNode
  disabled?: boolean
  changed?: boolean
  error?: string
  wide?: boolean
  initiallyOpen?: boolean
  open?: boolean
  onOpenChange?: (open: boolean) => void
}

export default function RecruitmentQEditField({ id, label, labelContent, value, children, disabled, changed, error, wide, initiallyOpen = false, open, onOpenChange }: FieldProps) {
  const editorId = useId()
  const editor = useRef<HTMLDivElement>(null)
  const [localOpen, setLocalOpen] = useState(initiallyOpen)
  const expanded = open ?? localOpen
  const previous = useRef(expanded)
  const hoverTimer = useRef<number | undefined>(undefined)
  const openedByHover = useRef(false)

  useEffect(() => {
    const wasOpen = previous.current
    previous.current = expanded
    if (!expanded) { openedByHover.current = false; return }
    if (wasOpen || openedByHover.current) return
    const frame = window.requestAnimationFrame(() => {
      editor.current?.querySelector<HTMLElement>('input:not([type=hidden]):not(:disabled), textarea:not(:disabled), select:not(:disabled), [role=combobox]:not([aria-disabled=true]), button:not(:disabled)')?.focus()
    })
    return () => window.cancelAnimationFrame(frame)
  }, [expanded])

  useEffect(() => () => window.clearTimeout(hoverTimer.current), [disabled, expanded])

  function change(next: boolean) {
    if (disabled) return
    if (open == null) setLocalOpen(next)
    onOpenChange?.(next)
  }

  function startHover(event: PointerEvent<HTMLButtonElement>) {
    if (event.pointerType !== 'mouse' || disabled || expanded) return
    window.clearTimeout(hoverTimer.current)
    hoverTimer.current = window.setTimeout(() => {
      openedByHover.current = true
      change(true)
    }, 160)
  }

  function toggle() {
    window.clearTimeout(hoverTimer.current)
    openedByHover.current = false
    change(!expanded)
  }

  return <div id={id} className={`recruitment-q-edit-field${wide ? ' recruitment-q-editor-wide' : ''}`}
    data-open={expanded || undefined} data-changed={changed || undefined} data-error={Boolean(error) || undefined}>
    <button className="recruitment-q-edit-trigger" type="button" disabled={disabled} onClick={toggle} aria-expanded={expanded}
      onPointerEnter={startHover} onPointerLeave={() => window.clearTimeout(hoverTimer.current)}
      aria-controls={editorId} aria-label={disabled ? undefined : `${expanded ? 'Done editing' : 'Edit'} ${label}`}>
      <span className="recruitment-q-edit-label">{labelContent ?? label}</span>
      <strong className="recruitment-q-edit-value">{value == null || value === '' ? 'Not set' : value}</strong>
      {!disabled && <span className="recruitment-q-edit-icon" aria-hidden="true">{expanded ? <CheckOutlined /> : <EditOutlined />}</span>}
    </button>
    <div id={editorId} ref={editor} className="recruitment-q-edit-input" hidden={!expanded}>{children}</div>
    {error && <span className="recruitment-q-edit-error">{error}</span>}
  </div>
}

export type RecruitmentQEditIssue = { label: string; message: string; fix?: () => void }

export function RecruitmentQEditIssues({ issues }: { issues: RecruitmentQEditIssue[] }) {
  const detailsId = useId()
  const [open, setOpen] = useState(false)
  if (!issues.length) return null
  return <div className="recruitment-q-edit-issues">
    <button type="button" className="recruitment-q-edit-issue-count" aria-expanded={open} aria-controls={detailsId} onClick={() => setOpen(value => !value)}>
      <ExclamationCircleOutlined aria-hidden="true" /> {issues.length} {issues.length === 1 ? 'thing' : 'things'} to fix
    </button>
    {open && <ul id={detailsId}>{issues.map(({ label, message, fix }) => <li key={`${label}:${message}`}>
      {fix ? <button className="recruitment-q-edit-issue-action" type="button" onClick={fix}>{label}</button> : <strong>{label}</strong>}
      <span>{message}</span>
    </li>)}</ul>}
  </div>
}
