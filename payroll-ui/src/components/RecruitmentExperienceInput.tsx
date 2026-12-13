import { InputNumber, type InputNumberProps } from 'antd'
import type { Ref } from 'react'
import { formatExperienceEquivalent, type ExperienceUnit } from '../utils/recruitmentExperience'

type Props = InputNumberProps<number> & { unit: ExperienceUnit; ref?: Ref<HTMLInputElement> }

export default function RecruitmentExperienceInput({ unit, value, style, ...props }: Props) {
  const equivalent = formatExperienceEquivalent(value, unit)
  return <InputNumber<number> {...props} value={value} style={{ width: '100%', ...style }}
    addonAfter={<span aria-live="polite">{unit === 'years' ? 'Years' : 'Months'}{equivalent && ` · ${equivalent}`}</span>} />
}
