import { BankOutlined, EnvironmentOutlined, FileTextOutlined, FlagOutlined, SortAscendingOutlined, TeamOutlined, ThunderboltOutlined, UserOutlined } from '@ant-design/icons'
import type { ReactNode } from 'react'
import type { RecruitmentQSection } from '../../utils/recruitmentQMode'

type MenuIcon = RecruitmentQSection | 'tasks'
const menuIconPositions: Record<MenuIcon, string> = {
  home: '0% 0%', pipeline: '33.3333% 0%', needs: '66.6667% 0%', jobs: '100% 0%',
  candidates: '0% 100%', interviews: '33.3333% 100%', offers: '66.6667% 100%', tasks: '100% 100%',
}

export function RecruitmentQMenuIcon({ name }: { name: MenuIcon }) {
  return <span className="recruitment-q-menu-art" aria-hidden="true" style={{ backgroundPosition: menuIconPositions[name] }} />
}

const filterIcons = {
  job: <RecruitmentQMenuIcon name="jobs" />,
  status: <FlagOutlined />,
  steps: <RecruitmentQMenuIcon name="pipeline" />,
  order: <SortAscendingOutlined />,
  candidate: <RecruitmentQMenuIcon name="candidates" />,
  client: <BankOutlined />,
  location: <EnvironmentOutlined />,
  department: <TeamOutlined />,
  priority: <ThunderboltOutlined />,
  manager: <UserOutlined />,
  workOrder: <FileTextOutlined />,
  document: <FileTextOutlined />,
}

export default function RecruitmentQFilterLabel({ kind, icon, children }: { kind: keyof typeof filterIcons; icon?: ReactNode; children: ReactNode }) {
  return <span className="recruitment-q-filter-label">
    <span className="recruitment-q-filter-icon" aria-hidden="true">{icon ?? filterIcons[kind]}</span>
    {children}
  </span>
}

export function recruitmentQFilterOptions<T extends { value: string | number; label: string }>(kind: keyof typeof filterIcons, options: readonly T[]) {
  return options.map(({ label, ...option }) => ({
    ...option, title: label, 'aria-label': label, label: <RecruitmentQFilterLabel kind={kind}>{label}</RecruitmentQFilterLabel>,
  }))
}
