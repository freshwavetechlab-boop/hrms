import { Modal } from 'antd'
import type { ReactNode } from 'react'
import { usePeopleHub } from './PeopleHubLanguage'
import './PeopleHubBubble.css'

export function PeopleHubBubble({ open, onClose, title, subtitle, icon, children, footer, className }: {
  open: boolean
  onClose: () => void
  title: ReactNode
  subtitle?: ReactNode
  icon: ReactNode
  children: ReactNode
  footer?: ReactNode
  className?: string
}) {
  const { language, t } = usePeopleHub()
  return <Modal
    open={open}
    onCancel={onClose}
    centered
    width={740}
    maskClosable={false}
    rootClassName="peoplehub-motion-overlay ph-bubble-overlay"
    className={className}
    closable={false}
    title={<div className="ph-bubble-title" lang={language}>
      <span className="ph-bubble-title-icon" aria-hidden="true">{icon}</span>
      <div><h2>{title}</h2>{subtitle && <div className="ph-bubble-subtitle">{subtitle}</div>}</div>
    </div>}
    footer={footer ? <div className="ph-bubble-actions" lang={language}>{footer}</div> : null}
  >
    <button type="button" className="ph-bubble-close" lang={language} aria-label={t('Close', 'बंद करें')} onClick={onClose}>×</button>
    <div className="ph-bubble-interior" lang={language}>{children}</div>
  </Modal>
}
