import { useMemo, type ReactNode } from 'react'
import { Select, type SelectProps } from 'antd'
import './RecruitmentQJobSelect.css'

export type RecruitmentQJobOption<Value extends string | number = string | number> = {
  value: Value
  title: string
  subtitle?: string
  code?: string | null
  location?: string | null
}

type Option<Value extends string | number> = {
  value: Value
  title: string
  searchText: string
  'aria-label': string
  label: ReactNode
  selectedLabel: ReactNode
}
type Props<Value extends string | number> = Omit<SelectProps<Value, Option<Value>>,
  'options' | 'optionLabelProp' | 'optionFilterProp' | 'filterOption' | 'listItemHeight'> & {
  options: readonly RecruitmentQJobOption<Value>[]
  remoteSearch?: boolean
  selectedIcon?: ReactNode
}

export default function RecruitmentQJobSelect<Value extends string | number>({
  options, className, popupClassName, showSearch = true, remoteSearch = false, selectedIcon, ...props
}: Props<Value>) {
  const rows = useMemo(() => {
    const byValue = new Map<Value, Option<Value>>()
    for (const option of options) {
      if (byValue.has(option.value)) continue
      const description = [option.title, option.subtitle, option.code, option.location].filter(Boolean).join(' · ')
      const text = <>
        <span className="recruitment-q-job-title">{option.title}</span>
        {option.subtitle && <bdi className="recruitment-q-job-subtitle">{option.subtitle}</bdi>}
        {option.code && <span className="recruitment-q-job-code">{option.code}</span>}
        {option.location && <span className="recruitment-q-job-location">{option.location}</span>}
      </>
      byValue.set(option.value, {
        value: option.value, title: description, 'aria-label': description, searchText: description.toLocaleLowerCase(),
        selectedLabel: <span className="recruitment-q-job-selected-label" title={description}>
          {selectedIcon && <span className="recruitment-q-filter-icon" aria-hidden="true">{selectedIcon}</span>}
          <span className="recruitment-q-job-selection">{text}</span>
        </span>,
        label: <span className="recruitment-q-job-option">{text}</span>,
      })
    }
    return [...byValue.values()]
  }, [options, selectedIcon])

  return <Select<Value, Option<Value>> listHeight={288} {...props} className={`recruitment-q-job-select ${className || ''}`}
    popupClassName={`recruitment-q-job-popup ${popupClassName || ''}`} showSearch={showSearch} options={rows} listItemHeight={72}
    optionLabelProp="selectedLabel" optionFilterProp="searchText"
    filterOption={remoteSearch ? false : (search, option) => option?.searchText.includes(search.trim().toLocaleLowerCase()) ?? false}
  />
}
