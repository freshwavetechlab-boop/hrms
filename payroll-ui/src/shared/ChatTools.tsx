/* Generated from shared/ChatTools.tsx by sync-support-call.mjs */
import { useRef, useState } from 'react'
import { CloseOutlined, DownloadOutlined, PaperClipOutlined, PhoneOutlined } from '@ant-design/icons'
import { message } from 'antd'
import './ChatTools.css'

export type MessageDetails = {
  callState?: string | null
  callSeconds?: number | null
  fileName?: string | null
  fileBytes?: number | null
}

export function chatForm(file: File, body: string, clientMessageId: string) {
  const form = new FormData()
  form.append('file', file)
  form.append('body', body)
  form.append('clientMessageId', clientMessageId)
  return form
}

export function ChatAttachment({ file, disabled, onChange }: {
  file?: File
  disabled: boolean
  onChange: (file?: File) => void
}) {
  const picker = useRef<HTMLInputElement>(null)
  return <div className="frev-chat-picker">
    <input hidden type="file" ref={picker} disabled={disabled} onChange={event => {
      const selected = event.currentTarget.files?.[0]
      event.currentTarget.value = ''
      if (selected) onChange(selected)
    }} />
    <button type="button" disabled={disabled} onClick={() => picker.current?.click()} title={file?.name || 'Attach file'}>
      <PaperClipOutlined /><span>{file?.name || 'Attach file'}</span>
    </button>
    {file && <button type="button" aria-label="Remove attachment" disabled={disabled} onClick={() => onChange()}><CloseOutlined /></button>}
  </div>
}

const callLabels: Record<string, string> = {
  ringing: 'Calling…', connecting: 'Connecting…', connected: 'Call in progress',
  completed: 'Voice call', failed: 'Call did not connect', missed: 'Missed call', declined: 'Call declined',
}

export function ChatContent({ item, download }: {
  item: MessageDetails & { body: string }
  download: () => Promise<Response>
}) {
  const [saving, setSaving] = useState(false)
  if (item.callState) {
    const duration = item.callSeconds ?? 0
    return <div className={'frev-chat-log ' + item.callState}>
      <PhoneOutlined />{callLabels[item.callState] || 'Support call'}
      {item.callState === 'completed' && <span>{Math.floor(duration / 60)} min {duration % 60} sec</span>}
    </div>
  }
  const save = async () => {
    if (saving || !item.fileName) return
    setSaving(true)
    try {
      const response = await download()
      if (!response.ok) throw new Error()
      const link = document.createElement('a')
      link.href = URL.createObjectURL(await response.blob())
      link.download = item.fileName
      link.click()
      window.setTimeout(() => URL.revokeObjectURL(link.href), 30000)
    } catch {
      void message.error('This attachment could not be downloaded.')
    } finally { setSaving(false) }
  }
  return <>
    {(!item.fileName || item.body !== 'Attachment') && <p>{item.body}</p>}
    {item.fileName && <button type="button" className="frev-chat-download" disabled={saving} onClick={() => void save()}>
      <DownloadOutlined /><span>{item.fileName}</span>
      <small>{saving ? 'Downloading…' : Math.ceil((item.fileBytes || 0) / 1024) + ' KB'}</small>
    </button>}
  </>
}
