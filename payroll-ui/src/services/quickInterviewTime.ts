import dayjs, { type Dayjs } from 'dayjs'

// Recruitment stores wall-clock timestamps plus the room's IANA zone.
export function interviewNow(zone = 'Asia/Kolkata', instant = new Date()) {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: zone || 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(instant)
  const values = Object.fromEntries(parts.map(part => [part.type, part.value]))
  return dayjs(`${values.year}-${values.month}-${values.day}T${values.hour}:${values.minute}:00`)
}

export function interviewWindow(start: Dayjs, edited = false): [Dayjs, Dayjs] {
  return [start, start.add(edited ? 60 : 30, 'minute')]
}
