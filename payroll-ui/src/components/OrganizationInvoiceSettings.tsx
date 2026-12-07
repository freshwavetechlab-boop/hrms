import { useEffect, useId, useState } from 'react'
import { Alert, Button, Card, Col, Form, Input, Row, Space, Spin } from 'antd'
import FileDropZone from './FileDropZone'
import PageFooterPortal from './layout/PageFooterPortal'
import { toast } from './ToastProvider'
import { getBlob, getJsonResult, putJson } from '../services/apiClient'

type Fields = {
  bankName: string; accountNumber: string; ifscCode: string; bankBranchAddress: string
  billingEmail: string; secondaryBillingEmail: string
}
type Saved = Fields & { revision: number; hasSeal: boolean }
const settingsUrl = '/api/organization/invoice-details'

function sealBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result).split(',')[1])
    reader.onerror = () => reject(new Error('Could not read this image. Choose the file again.'))
    reader.readAsDataURL(file)
  })
}

export default function OrganizationInvoiceSettings() {
  const [form] = Form.useForm<Fields>()
  const formId = useId()
  const [saved, setSaved] = useState<Saved>()
  const [reload, setReload] = useState(0)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [file, setFile] = useState<File>()
  const [removeSeal, setRemoveSeal] = useState(false)
  const [preview, setPreview] = useState('')
  useEffect(() => {
    const controller = new AbortController()
    setSaved(undefined); setError(''); setFile(undefined); setRemoveSeal(false)
    void getJsonResult<Saved | null>(settingsUrl, null, { signal: controller.signal, loader: false, toast: false }).then(result => {
      if (controller.signal.aborted) return
      if (result.ok && result.data) {
        setSaved(result.data)
      } else setError(result.error || 'Could not load organization invoice details.')
    })
    return () => controller.abort()
  }, [reload])
  useEffect(() => { if (saved) form.setFieldsValue(saved) }, [form, saved])
  useEffect(() => {
    let active = true
    let url: string | undefined
    setPreview('')
    const show = (blob: Blob) => { if (active) { url = URL.createObjectURL(blob); setPreview(url) } }
    if (file) show(file)
    else if (saved?.hasSeal && !removeSeal) void getBlob(settingsUrl + '/seal').then(result => { if (result.ok && result.data) show(result.data) })
    return () => { active = false; if (url) URL.revokeObjectURL(url) }
  }, [file, saved, removeSeal])
  const pickFile = (next: File) => {
    if (saving) return
    if (next.size > 2 * 1024 * 1024 || !['image/png', 'image/jpeg'].includes(next.type)) {
      setError('Choose a PNG or JPEG up to 2 MB.')
      return
    }
    setFile(next); setRemoveSeal(false); setError('')
  }
  async function save(values: Fields) {
    if (!saved || saving) return
    setSaving(true); setError('')
    try {
      const payload = { ...values, revision: saved.revision, newSeal: file ? await sealBase64(file) : null, removeSeal }
      const response = await putJson<typeof payload, Saved | null>(settingsUrl, payload, null, { toast: false, loader: false })
      if (!response.ok || !response.data) { setError(response.error || 'Could not save invoice details.'); return }
      setSaved(response.data); setFile(undefined); setRemoveSeal(false)
      toast.success('Organization invoice details saved.')
    } catch (failure) { setError(failure instanceof Error ? failure.message : 'Could not save invoice details.') }
    finally { setSaving(false) }
  }
  return <>
    {error && <Alert type="error" showIcon message={error} action={<Button disabled={saving} onClick={() => setReload(value => value + 1)}>Reload settings</Button>} />}
    {!saved ? !error && <Spin aria-label="Loading organization invoice details" /> : <Form key={reload} id={formId}
      form={form} initialValues={saved} layout="vertical" disabled={saving} onFinish={save}>
      <Row gutter={[16, 16]}>
        <Col xs={24} lg={14}><Card size="small" title="Payment instructions">
          <Row gutter={16}>
            <Col xs={24} md={12}><Form.Item name="bankName" label="Bank name"><Input maxLength={200} /></Form.Item></Col>
            <Col xs={24} md={12}><Form.Item name="accountNumber" label="Account number"><Input maxLength={100} /></Form.Item></Col>
            <Col xs={24} md={12}><Form.Item name="ifscCode" label="IFSC" normalize={value => value.toUpperCase()} rules={[{ pattern: /^[A-Z]{4}0[A-Z0-9]{6}$/, message: 'Enter an 11-character IFSC.' }]}><Input maxLength={11} /></Form.Item></Col>
          </Row>
          <Form.Item name="bankBranchAddress" label="Bank branch address"><Input.TextArea rows={3} maxLength={1000} /></Form.Item>
          <Row gutter={16}>{(['billingEmail', 'secondaryBillingEmail'] as const).map((key, index) => <Col xs={24} md={12} key={key}>
            <Form.Item name={key} label={index === 0 ? 'Billing email' : 'Second billing email'} rules={[{ type: 'email', message: 'Enter a valid email address.' }]}>
              <Input maxLength={254} type="email" />
            </Form.Item></Col>)}</Row>
        </Card></Col>
        <Col xs={24} lg={10}><Card size="small" title="Authorized signature and seal">
          <FileDropZone accept="image/png,image/jpeg" onFile={pickFile} title={saved.hasSeal && !removeSeal ? 'Replace signature and seal' : 'Upload signature and seal'}
            fileName={file?.name} hint="One combined PNG or JPEG, up to 2 MB."
            preview={preview ? <img src={preview} alt="Invoice signature and seal" style={{ maxWidth: 132, maxHeight: 80 }} /> : undefined} />
          {(saved.hasSeal || file || removeSeal) && <Space wrap>
            {!removeSeal && <Button type="link" danger onClick={() => { setFile(undefined); setRemoveSeal(saved.hasSeal) }}>Remove image</Button>}
            {(file || removeSeal) && <Button type="link" onClick={() => { setFile(undefined); setRemoveSeal(false) }}>Undo image change</Button>}
            {removeSeal && <small>Image will be removed on save.</small>}
          </Space>}
        </Card></Col>
      </Row>
      <PageFooterPortal><div className="actions"><Button htmlType="submit" form={formId} type="primary" loading={saving}>Save invoice details</Button></div></PageFooterPortal>
    </Form>}
  </>
}
