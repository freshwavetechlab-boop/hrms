import { useEffect, useState } from 'react'
import { Alert, Button, Card, Checkbox, Col, Form, InputNumber, Row, Select, Space, Spin } from 'antd'
import { getStatutoryPolicies, saveStatutoryPolicy, type StatutoryPolicies, type StatutoryPolicySection } from '../services/settingsService'
import type { Component } from '../types/payroll'

const sectionNames = { esic: 'ESIC', gratuity: 'Gratuity', lwf: 'Labour Welfare Fund', bonus: 'Statutory Bonus' }
const emptyLwfRule = { state: '', deductionMonths: [], wageCeiling: null, employeeAmount: 0, employerAmount: 0 }
const months = Array.from({ length: 12 }, (_, index) => ({ value: index + 1, label: new Intl.DateTimeFormat('en-IN', { month: 'long', timeZone: 'UTC' }).format(new Date(Date.UTC(2026, index, 1))) }))

export default function StatutoryPolicyEditor({ section, components, states }: {
  section: StatutoryPolicySection; components: Component[]; states: string[]
}) {
  const [form] = Form.useForm<StatutoryPolicies>()
  const [loading, setLoading] = useState(true)
  const [loaded, setLoaded] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [saved, setSaved] = useState(false)
  useEffect(() => {
    let active = true
    void getStatutoryPolicies().then(result => {
      if (!active) return
      if (!result.ok) setError(result.error || 'Could not load statutory policies.')
      else {
        form.setFieldsValue({
          esic: result.data.esic ?? { enabled: true, wageCeiling: 21000, employeeRate: 0.75, employerRate: 3.25, wageComponentCodes: [] },
          gratuity: result.data.gratuity,
          lwf: result.data.lwf ?? [],
          bonusComponentId: result.data.bonusComponentId ?? undefined,
          bonus: result.data.bonus,
        })
        setLoaded(true)
      }
      setLoading(false)
    })
    return () => { active = false }
  }, [form])

  const save = async (values: StatutoryPolicies) => {
    setSaving(true)
    setError('')
    setSaved(false)
    const result = await saveStatutoryPolicy(section, values)
    if (result.ok) {
      setSaved(true)
      window.dispatchEvent(new Event('statutory-policies-updated'))
    } else setError(result.error || 'Unable to save this policy.')
    setSaving(false)
  }
  const earnings = components.filter(component => component.active && component.category === 'Earning')
  const options = earnings.map(component => ({ value: component.code, label: `${component.name} (${component.code})` }))
  const bonusOptions = earnings.filter(component => /bonus/i.test(`${component.code} ${component.name} ${component.componentType}`))
    .map(component => ({ value: component.id, label: `${component.name} (${component.code})` }))
  const selectedBonusId = Form.useWatch('bonusComponentId', form)
  const bonusWageOptions = earnings.filter(component => component.id !== selectedBonusId)
    .map(component => ({ value: component.code, label: `${component.name} (${component.code})` }))

  return <Card title={`${sectionNames[section]} policy`} className="settings-compact-panel">
    {loading ? <Spin /> : <Form form={form} component={false} layout="vertical" disabled={saving} onValuesChange={() => setSaved(false)} onFinish={values => void save(values)}>
      <Space direction="vertical" size="middle" style={{ width: '100%' }}>
        {error && <Alert type="error" showIcon message={error} />}
        {saved && <Alert type="success" showIcon message={`${sectionNames[section]} policy saved.`} />}
        {section === 'esic' && <>
          <Form.Item name={['esic', 'enabled']} valuePropName="checked"><Checkbox>Enable ESIC policy</Checkbox></Form.Item>
          <Row gutter={16}>
            <Col xs={24} md={8}><Form.Item name={['esic', 'wageCeiling']} label="Monthly coverage ceiling (₹)" rules={[{ required: true }]}><InputNumber min={1} /></Form.Item></Col>
            <Col xs={24} md={8}><Form.Item name={['esic', 'employeeRate']} label="Employee rate (%)" rules={[{ required: true }]}><InputNumber min={0} max={100} /></Form.Item></Col>
            <Col xs={24} md={8}><Form.Item name={['esic', 'employerRate']} label="Employer rate (%)" rules={[{ required: true }]}><InputNumber min={0} max={100} /></Form.Item></Col>
          </Row>
          <Form.Item name={['esic', 'wageComponentCodes']} label="ESIC wage components" rules={[{ required: true }]}>
            <Select mode="multiple" options={options} optionFilterProp="label" />
          </Form.Item>
        </>}
        {section === 'gratuity' && <Row gutter={16}>
          <Col xs={24} md={6}><Form.Item name={['gratuity', 'minimumServiceYears']} label="Minimum service (years)" rules={[{ required: true }]}><InputNumber min={0} /></Form.Item></Col>
          <Col xs={24} md={6}><Form.Item name={['gratuity', 'daysPerYear']} label="Wage days per year" rules={[{ required: true }]}><InputNumber min={1} /></Form.Item></Col>
          <Col xs={24} md={6}><Form.Item name={['gratuity', 'wageDivisor']} label="Monthly wage divisor" rules={[{ required: true }]}><InputNumber min={1} precision={0} /></Form.Item></Col>
          <Col xs={24} md={6}><Form.Item name={['gratuity', 'maximumPayout']} label="Maximum payout (₹)" rules={[{ required: true }]}><InputNumber min={1} /></Form.Item></Col>
        </Row>}
        {section === 'lwf' && <Form.List name="lwf">{(fields, { add, remove }) => <>
          {fields.map(({ key, name }) => <Row key={key} gutter={12} align="bottom">
            <Col xs={12} xl={5}><Form.Item name={[name, 'state']} label="State" rules={[{ required: true }]}><Select showSearch options={states.map(state => ({ value: state, label: state }))} /></Form.Item></Col>
            <Col xs={12} xl={6}><Form.Item name={[name, 'deductionMonths']} label="Deduction months" rules={[{ required: true }]}><Select mode="multiple" options={months} /></Form.Item></Col>
            <Col xs={12} xl={4}><Form.Item name={[name, 'wageCeiling']} label="Wage ceiling (₹)"><InputNumber min={1} /></Form.Item></Col>
            <Col xs={12} xl={3}><Form.Item name={[name, 'employeeAmount']} label="Employee (₹)" rules={[{ required: true }]}><InputNumber min={0} /></Form.Item></Col>
            <Col xs={12} xl={3}><Form.Item name={[name, 'employerAmount']} label="Employer (₹)" rules={[{ required: true }]}><InputNumber min={0} /></Form.Item></Col>
            <Col xs={12} xl={3}><Form.Item><Button danger onClick={() => remove(name)}>Remove</Button></Form.Item></Col>
          </Row>)}
          <Button onClick={() => add(emptyLwfRule)}>Add state rule</Button>
        </>}</Form.List>}
        {section === 'bonus' && <>
          <Form.Item name="bonusComponentId" label="Bonus earning" extra="Regular Run uses this policy when Apply Statutory Bonus is selected.">
            <Select allowClear showSearch options={bonusOptions} optionFilterProp="label" placeholder="Select the statutory bonus component" />
          </Form.Item>
          {selectedBonusId && <Row gutter={16}>
            <Col xs={24} md={8}><Form.Item name={['bonus', 'wageComponentCode']} label="Bonus wage component" rules={[{ required: true }]}>
              <Select showSearch options={bonusWageOptions} optionFilterProp="label" />
            </Form.Item></Col>
            <Col xs={24} md={4}><Form.Item name={['bonus', 'rate']} label="Rate (%)" rules={[{ required: true }]}><InputNumber min={0.0001} max={100} /></Form.Item></Col>
            <Col xs={24} md={6}><Form.Item name={['bonus', 'eligibilityCeiling']} label="Monthly eligibility ceiling (₹)"><InputNumber min={1} /></Form.Item></Col>
            <Col xs={24} md={6}><Form.Item name={['bonus', 'calculationCeiling']} label="Monthly calculation ceiling (₹)"><InputNumber min={1} /></Form.Item></Col>
          </Row>}
        </>}
        <Button type="primary" disabled={!loaded} loading={saving} onClick={() => form.submit()}>Save policy</Button>
      </Space>
    </Form>}
  </Card>
}
