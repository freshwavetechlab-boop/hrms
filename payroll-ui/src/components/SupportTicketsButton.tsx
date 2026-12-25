import { useEffect, useState } from 'react'
import { Badge, Modal } from 'antd'
import { watchSupportAlerts } from '../services/frevoOneSupportService'
import ticketSound from '../assets/support-ticket.wav'
import { useClientMetadata } from '../hooks/useClientMetadata'
import FrevoOneSupportInbox from './FrevoOneSupportInbox'
import { CustomerServiceOutlined } from '@ant-design/icons'
import { WorkspaceIcon } from '../theme/WorkspaceTheme'
import { supportMuted } from '../services/supportSound'

export default function SupportTicketsButton({ userId }: { userId: number }) {
  const [open, setOpen] = useState(false)
  const [count, setCount] = useState(0)
  const [jump, setJump] = useState(false)
  const directory = useClientMetadata()
  useEffect(() => {
    const audio = new Audio(ticketSound)
    audio.volume = 0.75
    const soundKey = `hrms:support-chime:${userId}`
    const stop = watchSupportAlerts(setCount, id => {
      if (!window.matchMedia('(prefers-reduced-motion: reduce)').matches) setJump(true)
      if (supportMuted(userId)) return
      // Other tabs update their badges too, but only one should play this alert.
      try {
        if (Number(localStorage.getItem(soundKey)) >= id) return
        localStorage.setItem(soundKey, String(id))
      } catch { /* Storage may be disabled. The in-tab message check still works. */ }
      audio.currentTime = 0
      void audio.play().catch(() => {
        // Browsers may require interaction before permitting playback.
        try {
          if (localStorage.getItem(soundKey) === String(id)) localStorage.removeItem(soundKey)
        } catch { /* The badge and animation remain available. */ }
      })
    })
    return () => { stop(); audio.pause() }
  }, [userId])
  const label = count ? `FrevDesk Support · ${count} awaiting reply` : 'FrevDesk Support'
  return <>
    <span className={`hrms-support-alert${jump ? ' is-arriving' : ''}`} onAnimationEnd={event => {
      if (event.animationName === 'support-ticket-arrival') setJump(false)
    }}>
      <Badge count={count} overflowCount={99} title={label}>
        <button type="button" className="hrms-tasks-link hrms-support-link" title={label} aria-label="FrevDesk Support"
          aria-description={count ? `${count} awaiting reply` : undefined} aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(true)}>
          <WorkspaceIcon icon="support"><CustomerServiceOutlined aria-hidden /></WorkspaceIcon>
          <span className="hrms-support-name">FrevDesk Support</span>
        </button>
      </Badge>
    </span>
    <Modal className="hrms-support-dialog" title="FrevDesk Support" width={1080} centered open={open}
      footer={null} onCancel={() => setOpen(false)}>
      <FrevoOneSupportInbox active={open} onMinimize={() => setOpen(false)} clients={Array.from(directory.values(), client => ({
        id: client.id, name: client.name || `Client #${client.id}`,
      }))} />
    </Modal>
  </>
}
