import './RecruitmentQModeSwitch.css'

export default function RecruitmentQModeSwitch({ active = false, onClick, returnToWindows }: { active?: boolean; onClick: () => void; returnToWindows?: boolean }) {
  const label = active ? returnToWindows ? 'Return to Windows recruitment' : 'Switch to Classic recruitment' : 'Open TalentFlow view'
  return <button type="button" className="recruitment-q-mode-switch" aria-pressed={active} aria-label={label} title="Switch recruitment view" onClick={onClick}>
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
      <path d="M12 2.5v9m5.5-6.3a8.5 8.5 0 1 1-11 0" />
    </svg>
  </button>
}
