import { useRef, useState } from 'react'
import type { AriaAttributes, CSSProperties, KeyboardEvent, MouseEvent } from 'react'
import { usePeopleHub } from './PeopleHubLanguage'
import './PeopleHubTimeInput.css'

type Punch = 'checkInTime' | 'checkOutTime'
export type PeopleHubPunchTimes = Partial<Record<Punch, string>>

const dialPositions = Array.from({ length: 12 }, (_, index) => index)
const twoDigits = (number: number) => String(number).padStart(2, '0')

type TimeInputProps = AriaAttributes & {
  id?: string
  value?: PeopleHubPunchTimes
  onChange?: (value: PeopleHubPunchTimes) => void
}

export function PeopleHubTimeInput({ value, onChange, id, ...aria }: TimeInputProps) {
  const { t } = usePeopleHub()
  const [punch, setPunch] = useState<Punch>('checkInTime')
  const [editing, setEditing] = useState<'hour' | 'minute'>('hour')
  const [preferredPeriod, setPreferredPeriod] = useState({ checkInTime: false, checkOutTime: true })
  const dialRef = useRef<HTMLDivElement>(null)
  const currentTime = value?.[punch]
  const [hour, minute] = currentTime ? currentTime.split(':').map(Number) : [0, 0]
  const afternoon = currentTime ? hour >= 12 : preferredPeriod[punch]
  const hourPosition = hour % 12
  const editingHour = editing === 'hour'
  const angle = editingHour ? hourPosition * 30 : minute * 6
  const checkIn = t('Check-in', 'चेक-इन')
  const checkOut = t('Check-out', 'चेक-आउट')
  const chooseHour = t('Choose an hour', 'घंटा चुनें')
  const chooseMinute = t('Choose a minute', 'मिनट चुनें')
  const writeTime = (nextHour: number, nextMinute: number) => {
    onChange?.({ ...value, [punch]: `${twoDigits(nextHour)}:${twoDigits(nextMinute)}` })
  }
  const selectPeriod = (nextAfternoon: boolean) => {
    setPreferredPeriod(previous => ({ ...previous, [punch]: nextAfternoon }))
    if (currentTime) writeTime(hourPosition + (nextAfternoon ? 12 : 0), minute)
  }
  const setMinute = (nextMinute: number) => writeTime(currentTime ? hour : afternoon ? 12 : 0, (nextMinute + 60) % 60)
  const selectNumber = (position: number) => {
    if (editingHour) {
      writeTime(position + (afternoon ? 12 : 0), minute)
      setEditing('minute')
      dialRef.current?.focus({ preventScroll: true })
    } else {
      setMinute(position)
    }
  }
  const selectDialPoint = (event: MouseEvent<HTMLDivElement>) => {
    if (event.target !== event.currentTarget) return
    const rect = event.currentTarget.getBoundingClientRect()
    const x = event.clientX - rect.left - rect.width / 2
    const y = event.clientY - rect.top - rect.height / 2
    if (Math.hypot(x, y) < rect.width * .24) return
    const positions = editingHour ? 12 : 60
    const turn = Math.atan2(x, -y) / (2 * Math.PI)
    selectNumber((Math.round(turn * positions) + positions) % positions)
  }
  const moveHand = (event: KeyboardEvent<HTMLDivElement>) => {
    const direction = { ArrowUp: 1, ArrowRight: 1, ArrowDown: -1, ArrowLeft: -1 }[event.key]
    if (!direction) return
    event.preventDefault()
    if (editingHour) writeTime((hourPosition + direction + 12) % 12 + (afternoon ? 12 : 0), minute)
    else setMinute(minute + direction * (event.shiftKey ? 5 : 1))
  }

  return <div className="peoplehub-time-input" id={id} role="group" aria-label={t('Punch correction clock', 'पंच सुधार की घड़ी')} {...aria}>
    <div className="peoplehub-punch-parts" role="group" aria-label={t('Punch to correct', 'सुधार के लिए पंच')}>
      {(['checkInTime', 'checkOutTime'] as const).map((item, index) => <button key={item} type="button"
        aria-pressed={punch === item} onClick={() => { setPunch(item); setEditing('hour') }}>
        <span className="peoplehub-punch-part-icon" aria-hidden="true">{index === 0 ? '↘' : '↗'}</span>
        <span>
          <strong>{index === 0 ? checkIn : checkOut}</strong>
          <output>{value?.[item] ?? t('Set time', 'समय चुनें')}</output>
        </span>
      </button>)}
    </div>
    <div className="peoplehub-time-picker-tabs">
      <div role="group" aria-label={t('Time unit', 'समय की इकाई')}>
        <button type="button" aria-pressed={editingHour} onClick={() => setEditing('hour')}>{t('Hour', 'घंटा')}</button>
        <button type="button" aria-pressed={!editingHour} onClick={() => setEditing('minute')}>{t('Minute', 'मिनट')}</button>
      </div>
      <div role="group" aria-label={t('Time of day', 'दिन का समय')}>
        <button type="button" aria-pressed={!afternoon} onClick={() => selectPeriod(false)}>AM</button>
        <button type="button" aria-pressed={afternoon} onClick={() => selectPeriod(true)}>PM</button>
      </div>
    </div>
    <div className="peoplehub-time-dial" data-unit={editing} role="group" aria-label={editingHour ? chooseHour : chooseMinute}
      tabIndex={0} ref={dialRef} onClick={selectDialPoint} onKeyDown={moveHand}>
      <span className="peoplehub-time-ticks" aria-hidden="true" />
      <span className="peoplehub-time-hand" style={{ '--ph-clock-angle': `${angle}deg` } as CSSProperties} aria-hidden="true" />
      {dialPositions.map(index => {
        const selected = editingHour ? hourPosition === index : minute === index * 5
        const radians = index * Math.PI / 6
        return <button key={index} type="button" aria-pressed={Boolean(currentTime && selected)}
          style={{ left: `${50 + 35 * Math.sin(radians)}%`, top: `${50 - 35 * Math.cos(radians)}%` }}
          onClick={() => selectNumber(editingHour ? index : index * 5)}>
          {editingHour ? index || 12 : twoDigits(index * 5)}
        </button>
      })}
    </div>
    <div className="peoplehub-time-feedback">
      {!editingHour && <button type="button" className="peoplehub-time-step" aria-label={t('Subtract one minute', 'एक मिनट घटाएँ')} onClick={() => setMinute(minute - 1)}>−</button>}
      <p className="peoplehub-clock-instruction" aria-live="polite">{editingHour
        ? t(`Pick an hour for ${punch === 'checkInTime' ? checkIn : checkOut}`, `${punch === 'checkInTime' ? checkIn : checkOut} का घंटा चुनें`)
        : t(`${twoDigits(minute)} minutes`, `${twoDigits(minute)} मिनट`)}</p>
      {!editingHour && <button type="button" className="peoplehub-time-step" aria-label={t('Add one minute', 'एक मिनट जोड़ें')} onClick={() => setMinute(minute + 1)}>+</button>}
    </div>
  </div>
}
