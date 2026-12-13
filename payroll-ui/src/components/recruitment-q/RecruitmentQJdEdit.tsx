import { CheckCircleOutlined, CheckOutlined, SlidersOutlined, StarOutlined } from '@ant-design/icons'
import { Alert, Button, Form, Input, Select, Slider, Tag } from 'antd'
import { useState } from 'react'
import type { RecruitmentJobDescriptionVersion } from '../../types/recruitmentOrchestration'
import { jdTextLength, type JdTextField } from '../../utils/jdFieldLength'
import RecruitmentExperienceInput from '../RecruitmentExperienceInput'
import RecruitmentQFilterLabel from './RecruitmentQFilterLabel'

type Props = {
  pane: 'role' | 'screening'
  draft: RecruitmentJobDescriptionVersion
  disabled: boolean
  revised: boolean
  issue?: string
  thresholds?: [number, number]
  onThresholdsChange?: (values: [number, number]) => void
  onPatch: (value: Partial<RecruitmentJobDescriptionVersion>) => void
  onSkillNamesChange: (names: string[], required: boolean) => void
  onSkillWeightChange: (index: number, weight: number) => void
  onApprove?: () => void
}

const levels = ['Beginner', 'Intermediate', 'Advanced', 'Expert'].map(value => ({ value, label: value }))
const thresholdHandleLabels = { ariaLabelForHandle: ['Suggest rejection at or below', 'Suggest shortlist at or above'] }

export default function RecruitmentQJdEdit({ pane, draft, disabled, revised, issue, thresholds, onThresholdsChange, onPatch, onSkillNamesChange, onSkillWeightChange, onApprove }: Props) {
  const [adjust, setAdjust] = useState(false)
  const [moreRoleDetails, setMoreRoleDetails] = useState(false)
  const weights = draft.skills.reduce((total, skill) => total + Number(skill.weightPercent || 0), 0)
  const feedback = (field: JdTextField, value: string) => {
    const error = jdTextLength(field, value).error
    return error ? { validateStatus: 'error' as const, help: error } : {}
  }

  function editResponsibilities(value: string) {
    onPatch({ responsibilities: value.split(/\r?\n/).map((line, index) => ({
      id: draft.responsibilities[index]?.id ?? -(index + 1),
      jobDescriptionVersionId: draft.responsibilities[index]?.jobDescriptionVersionId ?? 0,
      displayOrder: index + 1, responsibilityText: line,
    })) })
  }

  return <div className="recruitment-q-jd-edit">
    <div className="recruitment-q-editor-meta">
      <Tag color={draft.status === 'Approved' ? 'green' : 'purple'}>{draft.id ? draft.status : revised ? 'Draft changes' : 'Draft'}</Tag>
      {onApprove && <Button icon={<CheckOutlined />} onClick={onApprove}>Review for approval</Button>}
      {draft.status === 'Pending Approval' && <span>Awaiting the assigned approver.</span>}
    </div>
    {issue && <Alert showIcon type="warning" message={issue} />}
    {revised && <small className="recruitment-q-jd-note">Save changes from Hiring Needs, then review the updated JD for approval.</small>}
    {pane === 'role' ? <Form className="recruitment-q-jd-form" layout="vertical" disabled={disabled}>
      <Form.Item label="Public role title" required {...feedback('title', draft.title)}>
        <Input aria-label="Public role title" value={draft.title} onChange={event => onPatch({ title: event.target.value })} />
      </Form.Item>
      <Form.Item label="About the job" required {...feedback('summary', draft.summary)}>
        <Input.TextArea aria-label="About the job" autoSize={{ minRows: 5, maxRows: 12 }} value={draft.summary} onChange={event => onPatch({ summary: event.target.value })} />
      </Form.Item>
      <Form.Item label="Responsibilities" required extra="Enter one responsibility per line."
        {...feedback('responsibilityText', draft.responsibilities.find(row => jdTextLength('responsibilityText', row.responsibilityText).error)?.responsibilityText || '')}>
        <Input.TextArea aria-label="Responsibilities" autoSize={{ minRows: 3, maxRows: 9 }} value={draft.responsibilities.map(row => row.responsibilityText).join('\n')}
          onChange={event => editResponsibilities(event.target.value)} />
      </Form.Item>
      <details className="recruitment-q-hiring-optional" open={moreRoleDetails} onToggle={event => setMoreRoleDetails(event.currentTarget.open)}>
        <summary>Role purpose</summary>
        <Form.Item {...feedback('rolePurpose', draft.rolePurpose)}><Input.TextArea aria-label="Role purpose" rows={4} value={draft.rolePurpose} onChange={event => onPatch({ rolePurpose: event.target.value })} /></Form.Item>
      </details>
    </Form> : <Form className="recruitment-q-jd-form" layout="vertical" disabled={disabled}>
      <Form.Item label={<RecruitmentQFilterLabel kind="steps" icon={<CheckCircleOutlined />}>Must-have skills</RecruitmentQFilterLabel>}
        required {...feedback('skillName', draft.skills.find(row => row.isRequired && jdTextLength('skillName', row.skillName).error)?.skillName || '')}>
        <Select aria-label="Must-have skills" mode="tags" open={false} tokenSeparators={[',']} value={draft.skills.filter(row => row.isRequired).map(row => row.skillName)}
          placeholder="Type a skill and press Enter" onChange={names => onSkillNamesChange(names, true)} />
      </Form.Item>
      <Form.Item label={<RecruitmentQFilterLabel kind="steps" icon={<StarOutlined />}>Preferred skills</RecruitmentQFilterLabel>}
        {...feedback('skillName', draft.skills.find(row => !row.isRequired && jdTextLength('skillName', row.skillName).error)?.skillName || '')}>
        <Select aria-label="Preferred skills" mode="tags" open={false} tokenSeparators={[',']} value={draft.skills.filter(row => !row.isRequired).map(row => row.skillName)}
          placeholder="Type a skill and press Enter" onChange={names => onSkillNamesChange(names, false)} />
      </Form.Item>
      <div className="recruitment-q-hiring-work-order">
        <strong>Skill weights {weights > 0 ? Math.round(weights) + '%' : '· equal'}</strong>
        {thresholds && <span>Suggest reject ≤ {thresholds[0]}% · shortlist ≥ {thresholds[1]}% · recruiter decides</span>}
        {(draft.skills.length > 0 || thresholds) && <Button disabled={false} icon={<SlidersOutlined />} aria-expanded={adjust} onClick={() => setAdjust(value => !value)}>{adjust ? 'Hide score settings' : 'Adjust scoring'}</Button>}
      </div>
      {adjust && <div className="recruitment-q-jd-scoring">
        {thresholds && <Form.Item label="ATS suggestion thresholds" extra="Recruiters decide whether to advance or reject.">
          <Slider {...thresholdHandleLabels} range min={0} max={100} value={thresholds} disabled={disabled}
            onChange={values => values.length === 2 && onThresholdsChange?.([values[0], values[1]])} />
        </Form.Item>}
        {draft.skills.map((skill, index) => <div className="recruitment-q-jd-skill" key={skill.skillName + ':' + skill.isRequired}>
          <strong>{skill.skillName || 'Unnamed skill'}</strong>
          <Form.Item label="Experience (years)">
            <RecruitmentExperienceInput unit="years" aria-label={'Experience for ' + skill.skillName} disabled={disabled} min={0} max={80} step={0.5} value={skill.minimumYears}
              onChange={value => onPatch({ skills: draft.skills.map((row, i) => i === index ? { ...row, minimumYears: Number(value || 0) } : row) })} />
          </Form.Item>
          <Form.Item label={<RecruitmentQFilterLabel kind="order" icon={<SlidersOutlined />}>Reviewer level</RecruitmentQFilterLabel>}>
            <Select aria-label={'Reviewer level for ' + skill.skillName} value={skill.minimumProficiency || 'Intermediate'} options={levels}
              onChange={value => onPatch({ skills: draft.skills.map((row, i) => i === index ? { ...row, minimumProficiency: value } : row) })} />
          </Form.Item>
          <Form.Item className="recruitment-q-editor-wide" label={'Weight · ' + Number(skill.weightPercent || 0).toFixed(2) + '%'}>
            <Slider {...{ ariaLabelForHandle: 'Weight for ' + skill.skillName }} min={0} max={100} step={0.01} value={skill.weightPercent}
              disabled={disabled} onChange={value => onSkillWeightChange(index, value)} />
          </Form.Item>
        </div>)}
      </div>}
    </Form>}
  </div>
}
