import { Drawer, type DrawerProps } from 'antd'
import type { ReactNode } from 'react'
import RecruitmentQProgressWater from './RecruitmentQProgressWater'
import './RecruitmentQEditor.css'

type Props = DrawerProps & { eyebrow?: ReactNode; description?: ReactNode }

export default function RecruitmentQEditorDrawer({ title, eyebrow, description, className, rootClassName, width = 'min(820px, 100vw)', ...props }: Props) {
  return <Drawer {...props} width={width} rootClassName={['recruitment-q-editor-root', rootClassName].filter(Boolean).join(' ')}
    className={['recruitment-q-editor-drawer', className].filter(Boolean).join(' ')}
    title={<div className="recruitment-q-editor-header recruitment-q-water-card">
      <div className="recruitment-q-editor-wave" aria-hidden="true"><RecruitmentQProgressWater direction="vertical" tone="violet" percent={100} /></div>
      {eyebrow && <span>{eyebrow}</span>}
      <strong>{title}</strong>
      {description && <small>{description}</small>}
    </div>} />
}
