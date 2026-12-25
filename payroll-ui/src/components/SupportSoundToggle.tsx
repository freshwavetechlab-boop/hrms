import { useEffect, useState } from 'react'
import { Button } from 'antd'
import { SoundFilled, StopOutlined } from '@ant-design/icons'
import { useAuthSession } from './AuthGate'

import { setSupportMuted, soundPreferenceChanged, supportMuted } from '../services/supportSound'

export default function SupportSoundToggle() {
  const user = useAuthSession()?.user.id ?? 0
  const [muted, setMuted] = useState(() => supportMuted(user))
  useEffect(() => {
    const refresh = () => setMuted(supportMuted(user))
    window.addEventListener(soundPreferenceChanged, refresh)
    window.addEventListener('storage', refresh)
    return () => {
      window.removeEventListener(soundPreferenceChanged, refresh)
      window.removeEventListener('storage', refresh)
    }
  }, [user])
  return <Button type="text" size="small" aria-pressed={muted} title={muted ? 'Unmute ticket alerts' : 'Mute ticket alerts'}
    icon={muted ? <StopOutlined aria-hidden /> : <SoundFilled aria-hidden />} onClick={() => setSupportMuted(user, !muted)}>
    {muted ? 'Unmute alerts' : 'Mute alerts'}
  </Button>
}
