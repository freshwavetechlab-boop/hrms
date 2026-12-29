import { Select } from 'antd'
import { interviewPanelContact } from '../../services/interviewDelivery'
import type { WorkflowApprover } from '../../types/payroll'
import './InterviewPanelSelect.css'

type Props = {
  people: WorkflowApprover[]
  value: number[]
  onChange: (ids: number[]) => void
  disabled?: boolean
}

export function InterviewPanelMember({ name, email }: { name: string; email: string }) {
  return <span className="interview-panel-member">
    <span>{name}</span>
    <small>{email || 'Email unavailable'}</small>
  </span>
}

export default function InterviewPanelSelect({ people, value, onChange, disabled }: Props) {
  return <Select<number[]> aria-label="Interviewers" mode="multiple" showSearch optionFilterProp="searchText"
    className="interview-panel-select" popupClassName="interview-panel-options"
    placeholder="Select interview panel" listItemHeight={54} listHeight={270}
    value={value} disabled={disabled} onChange={onChange}
    options={people.map(person => {
      const contact = interviewPanelContact(person)
      return {
        value: person.id, label: <InterviewPanelMember {...contact} />,
        searchText: contact.searchText, title: contact.searchText, 'aria-label': contact.searchText,
      }
    })} />
}
