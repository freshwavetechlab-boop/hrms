import { AppstoreFilled, BankOutlined, CheckCircleFilled, SearchOutlined } from '@ant-design/icons'
import { Input, Modal } from 'antd'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import TapIcon from '../TapIcon'
import { WorkspaceIcon } from '../../theme/WorkspaceTheme'
import './WorkspaceControls.css'

// Each page owns its options, permissions, and change handler. The shell only provides the target.
export function TopbarClientScope({ workspace, external, children }: {
  workspace?: string; external: boolean; children?: ReactNode
}) {
  return <div className="hrms-client-scope" role="group" aria-label="Client">
    <span className="hrms-client-label"><WorkspaceIcon icon="building"><BankOutlined aria-hidden /></WorkspaceIcon> Client</span>
    <div className="hrms-client-field">
      {external ? children : <span id={`${workspace || 'workspace'}-client-controls`} key={workspace} />}
    </div>
  </div>
}

export type ModulePicker = 'drawer' | 'grid'

export function ModuleLauncherButton({ mode, onOpen }: { mode: ModulePicker | null; onOpen: (mode: ModulePicker) => void }) {
  const listButton = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (mode !== 'drawer') return
    const trigger = listButton.current
    document.querySelector<HTMLButtonElement>('#hrms-module-drawer header button')?.focus()
    return () => trigger?.focus({ preventScroll: true })
  }, [mode])
  return <div className="hrms-module-launcher" role="group" aria-label="Modules">
    <button type="button" className="hrms-module-grid" aria-label="View module cards" title="Choose a module in Windows mode"
      aria-haspopup="dialog" aria-expanded={mode === 'grid'} onClick={() => onOpen('grid')}>
      <AppstoreFilled aria-hidden />
    </button>
    <button ref={listButton} type="button" className="hrms-module-list" aria-controls="hrms-module-drawer" title="Choose a module in standard mode"
      aria-expanded={mode === 'drawer'} onClick={() => onOpen('drawer')}>
      Select module <span className="hrms-module-hand" aria-hidden><TapIcon /></span>
    </button>
  </div>
}

export function ModuleCardContent({ active, icon, label }: { active: boolean; icon: ReactNode; label: string }) {
  return <>
    {active && <CheckCircleFilled className="module-card-current" aria-hidden />}
    <span className="module-card-hand" aria-hidden><TapIcon /></span>
    <span className="module-card-icon" aria-hidden>{icon}</span>
    <strong>{label}</strong>
  </>
}

type RenderChoices = (query: string) => ReactNode[]

function ModuleSearch({ renderChoices }: { renderChoices: RenderChoices }) {
  const [query, setQuery] = useState('')
  const choices = renderChoices(query.trim().toLowerCase())
  return <>
    <Input className="hrms-module-search" aria-label="Search modules" placeholder="Search modules"
      prefix={<SearchOutlined />} allowClear value={query} onChange={event => setQuery(event.target.value)} />
    <nav className="hrms-module-cards" aria-label="Available modules">
      {choices.length ? choices : <p role="status">No matching modules</p>}
    </nav>
  </>
}

export function ModuleGridDialog({ open, onClose, renderChoices }: { open: boolean; onClose: () => void; renderChoices: RenderChoices }) {
  return <Modal open={open} centered destroyOnClose footer={null} onCancel={onClose}
    transitionName="hrms-module-sheet" maskTransitionName="hrms-module-shade"
    rootClassName="hrms-module-overlay" className="hrms-module-dialog" width="min(1240px, 94vw)"
    title={<span className="module-dialog-title"><AppstoreFilled aria-hidden /> Select module</span>}>
    <ModuleSearch renderChoices={renderChoices} />
  </Modal>
}
