import { useRef, useState } from 'react'
import { Button } from 'antd'
import { PlusOutlined } from '@ant-design/icons'
import { component0 } from '../data/payrollDefaults'
import { getJsonResult } from '../services/apiClient'
import { saveSalaryComponent } from '../services/settingsService'
import type { Component, Setup } from '../types/payroll'
import { isSelectedClientUser } from '../utils/clientAccess'
import { newSalaryComponentClassification, salaryComponentCategories } from '../utils/salaryComponentConfig'
import { useAuthSession } from './AuthGate'
import SalaryComponentEditor from './SalaryComponentEditor'
import { useToast } from './ToastProvider'

export default function RecruitmentSalaryComponentCreate({ clientId, disabled, onCreated }: {
  clientId: number; disabled?: boolean; onCreated: (component: Component) => void
}) {
  const session = useAuthSession()
  const notify = useToast()
  const [components, setComponents] = useState<Component[]>([])
  const [draft, setDraft] = useState<Component | null>(null)
  const [loading, setLoading] = useState(false)
  const [saving, setSaving] = useState(false)
  const pending = useRef(false)
  const canCreate = session?.user.permissions.includes('settings.manage')
    && !isSelectedClientUser(session.user) && !isSelectedClientUser(session.originalUser)

  const open = async () => {
    if (!canCreate || pending.current) return
    pending.current = true; setLoading(true)
    try {
      const result = await getJsonResult<Setup | null>('/api/setup', null, { loader: false, toast: false })
      if (!result.ok || !result.data) { notify(result.error || 'Unable to load salary components.', 'error'); return }
      setComponents(result.data.salaryComponents)
      setDraft({ ...component0 })
    } finally { pending.current = false; setLoading(false) }
  }

  const save = async () => {
    if (!canCreate || !draft || pending.current) return
    pending.current = true; setSaving(true)
    try {
      const result = await saveSalaryComponent({ ...draft, code: draft.code.trim().toUpperCase() }, undefined, { toast: false })
      if (!result.ok) { notify(result.error || 'Unable to save salary component.', 'error'); return }
      if (result.data.active && result.data.calculationType !== 'Daily Rate') onCreated(result.data)
      notify(!result.data.active ? 'Salary component saved as inactive.'
        : result.data.calculationType === 'Daily Rate' ? 'Daily-rate component saved in the salary master.' : 'Salary component added.')
      setDraft(null)
    } finally { pending.current = false; setSaving(false) }
  }

  if (!canCreate) return null
  return <>
    <Button icon={<PlusOutlined />} disabled={disabled} loading={loading} onClick={() => void open()}>New salary component</Button>
    {draft && <SalaryComponentEditor clientId={clientId} value={draft} components={components} usedBy={[]} saving={saving}
      categoryPicker={{ options: salaryComponentCategories, onChange: category => setDraft({ ...draft, ...newSalaryComponentClassification(category) }) }}
      onChange={setDraft} onSave={save} onClose={() => { if (!pending.current) setDraft(null) }} />}
  </>
}
