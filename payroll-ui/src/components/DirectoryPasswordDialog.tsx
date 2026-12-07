import { useState } from 'react'
import { Alert, Form, Input, Modal } from 'antd'
import { postJson } from '../services/apiClient'
import { toast } from './ToastProvider'

type Props = {
  kind: 'employee' | 'reporting-manager'
  clientId: number
  targetId: number
  displayName: string
  onClose: () => void
}

type Reset = { newPassword: string }

export default function DirectoryPasswordDialog({ kind, clientId, targetId, displayName, onClose }: Props) {
  const [form] = Form.useForm<Reset>()
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')

  const save = async (values: Reset) => {
    if (saving) return
    setSaving(true)
    setError('')
    const directory = kind === 'employee' ? 'employees' : 'workflows/reporting-managers'
    const result = await postJson<Reset, { updated: boolean } | null>(
      `/api/${directory}/${targetId}/reset-password?clientId=${clientId}`, values, null, { loader: false, toast: false })
    setSaving(false)
    if (result.ok && result.data?.updated) {
      form.resetFields()
      toast.success(`Password changed for ${displayName}.`)
      onClose()
    } else {
      setError(result.error || 'Could not confirm the password change.')
    }
  }

  return <Modal open title={`Change password for ${displayName}`} onCancel={onClose}
    closable={!saving} keyboard={!saving} maskClosable={!saving} cancelButtonProps={{ disabled: saving }}
    okText="Change password" confirmLoading={saving} onOk={() => form.submit()}>
    {error && <Alert type="error" showIcon message={error} />}
    <Form form={form} layout="vertical" disabled={saving} onFinish={save}>
      <Form.Item name="newPassword" label="New password"
        rules={[{ required: true, message: 'Enter a new password.' },
          { min: 8, max: 256, message: 'Use 8 to 256 characters.' },
          { pattern: /^\S(?:[\s\S]*\S)?$/, message: 'Remove spaces at the beginning or end.' }]}>
        <Input type="text" autoFocus autoComplete="off" autoCapitalize="none" autoCorrect="off" spellCheck={false} />
      </Form.Item>
    </Form>
  </Modal>
}
