import MyProfilePage from '../../pages/MyProfilePage'
import type { AuthUser } from '../../types/payroll'

export default function RecruitmentQAccount({ user }: { user: AuthUser }) {
  return <div className="recruitment-q-view recruitment-q-rise recruitment-q-account">
    <header className="recruitment-q-view-header"><h1>My profile</h1></header>
    <MyProfilePage user={user} />
  </div>
}
