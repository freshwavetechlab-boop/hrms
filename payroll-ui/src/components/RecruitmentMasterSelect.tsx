import { useState } from 'react'
import { Button, Form, Input, Modal, Typography, message } from 'antd'
import SearchSelect, { selectOptions } from './SearchSelect'
import { getDropdownsResult, saveDropdown } from '../services/settingsService'
import type { Drop } from '../types/payroll'
import { useAuthSession } from './AuthGate'

type Props = {
  masterType: string
  clientId: number
  clientName?: string
  value?: string
  values: string[]
  dropdowns: Drop[]
  onChange?: (value: string) => void
  onDropdownsChange: (rows: Drop[]) => void
  emptyLabel?: string
  disabled?: boolean
  allowClear?: boolean
  canAdd?: boolean
  requireConfigured?: boolean
  testId?: string
}

export default function RecruitmentMasterSelect({ masterType, clientId, clientName, value = '', values, dropdowns, onChange = () => undefined, onDropdownsChange, emptyLabel, disabled = false, allowClear = false, canAdd, requireConfigured = false, testId }: Props) {
  const session = useAuthSession()
  const [open, setOpen] = useState(false)
  const [draft, setDraft] = useState('')
  const [saving, setSaving] = useState(false)
  const inputId = `recruitment-master-${masterType.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`
  const addAllowed = canAdd ?? Boolean(session?.user.permissions.includes('settings.manage'))
  const addDisabled = disabled || clientId <= 0
  const selected = String(value ?? '').trim()
  const missingValue = requireConfigured && selected.length > 0 && !values.some(option => option.trim().toLowerCase() === selected.toLowerCase())
  const close = () => { setOpen(false); setDraft('') }
  const startAdd = () => {
    if (addDisabled) return
    setDraft(missingValue ? selected : '')
    setOpen(true)
  }
  const save = async () => {
    const nextValue = draft.trim()
    if (!nextValue) return message.warning(`Enter ${masterType.toLowerCase()}.`)
    const sameType = dropdowns.filter(row => row.type.localeCompare(masterType, undefined, { sensitivity: 'accent' }) === 0)
    const sameValue = (row: Drop) => row.value.trim().localeCompare(nextValue, undefined, { sensitivity: 'accent' }) === 0
    const activeExisting = sameType.find(row => sameValue(row) && row.isActive && (Number(row.clientId || 0) === 0 || Number(row.clientId || 0) === clientId))
    if (activeExisting) {
      onChange(activeExisting.value)
      message.info(`${activeExisting.value} already exists and has been selected.`)
      close()
      return
    }
    const inactiveClientValue = sameType.find(row => sameValue(row) && !row.isActive && Number(row.clientId || 0) === clientId)
    const payload: Drop = inactiveClientValue
      ? { ...inactiveClientValue, value: nextValue, isActive: true }
      : { id: 0, clientId, type: masterType, value: nextValue, configJson: '', isActive: true }
    setSaving(true)
    try {
      const response = await saveDropdown(payload, { toast: false })
      if (!response.ok) return message.error(response.error || `Unable to add ${masterType.toLowerCase()}.`)
      const refreshed = await getDropdownsResult()
      const saved = { ...payload, id: response.data.id }
      onDropdownsChange(refreshed.ok ? refreshed.data : [...dropdowns.filter(row => row.id !== saved.id), saved])
      onChange(nextValue)
      message.success(`${masterType} added for ${clientName || 'the selected client'}.`)
      close()
    } finally {
      setSaving(false)
    }
  }

  return <>
    <SearchSelect
      value={value}
      onChange={onChange}
      options={selectOptions(values, emptyLabel)}
      disabled={disabled}
      allowClear={allowClear}
      testId={testId}
      addAction={addAllowed ? {
        label: `Add ${masterType}`,
        onClick: startAdd,
        disabled: addDisabled,
        disabledReason: clientId <= 0 ? 'Select a client first.' : undefined,
        testId: testId ? `${testId}-add` : undefined,
      } : undefined}
    />
    {missingValue && !disabled && <div style={{ marginTop: 4 }}>
      <Typography.Text type="warning">“{value}” is missing from {masterType}.</Typography.Text>{' '}
      {addAllowed && !addDisabled ? <Button size="small" type="link" onClick={startAdd}>Add this value</Button>
        : <Typography.Text type="secondary">Choose a configured value or clear this field.</Typography.Text>}
    </div>}
    <Modal
      title={`Add ${masterType}`}
      open={open}
      okText="Add value"
      confirmLoading={saving}
      okButtonProps={{ disabled: !draft.trim() }}
      onCancel={close}
      onOk={() => void save()}
      destroyOnClose
    >
      <Typography.Paragraph type="secondary">This value will be available to {clientName || 'the selected client'} wherever {masterType} is used.</Typography.Paragraph>
      <Form layout="vertical">
        <Form.Item label={masterType} htmlFor={inputId} required>
          <Input id={inputId} autoFocus value={draft} onChange={event => setDraft(event.target.value)} onPressEnter={() => draft.trim() && void save()} />
        </Form.Item>
      </Form>
    </Modal>
  </>
}
