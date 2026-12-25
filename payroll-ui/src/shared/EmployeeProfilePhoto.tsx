// Generated from shared/EmployeeProfilePhoto.tsx; run node shared/sync-employee-profile-photo.mjs to update.
import { EditFilled, EditOutlined } from '@ant-design/icons'
import { Avatar, Button } from 'antd'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import defaultProfilePhoto from './default-profile-photo.png'

export { defaultProfilePhoto }

export function DefaultProfileAvatar({ size = 28, className }: { size?: number; className?: string }) {
  return <Avatar size={size} className={className} src={defaultProfilePhoto} aria-hidden="true" />
}

const maxPhotoBytes = 2 * 1024 * 1024
const photoTypes = ['image/jpeg', 'image/png']

type Props = {
  personName: string
  hasPhoto: boolean
  canUpload: boolean
  loadPhoto: (signal: AbortSignal) => Promise<Blob | null>
  savePhoto: (body: FormData) => Promise<void>
  replacePhoto?: (body: FormData) => Promise<void>
  updatedPhoto?: File
  onError: (message: string) => void
  onUploaded?: (file: File) => void
  size?: number
  renderAvatar?: (avatar: ReactNode, hasImage: boolean) => ReactNode
}

export function EmployeeProfilePhoto({ personName, hasPhoto, canUpload, loadPhoto, savePhoto, replacePhoto, updatedPhoto, onError, onUploaded, size = 28, renderAvatar }: Props) {
  const anchor = useRef<HTMLSpanElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const uploadInProgress = useRef(false)
  const [visible, setVisible] = useState(() => typeof IntersectionObserver === 'undefined')
  const [uploadedPhoto, setUploadedPhoto] = useState<File | null>(null)
  const [imageUrl, setImageUrl] = useState('')
  const [uploading, setUploading] = useState(false)
  const latestPhoto = updatedPhoto ?? uploadedPhoto
  const photoExists = hasPhoto || Boolean(latestPhoto)
  const writePhoto = canUpload ? (photoExists ? replacePhoto : savePhoto) : undefined

  useEffect(() => {
    if (!anchor.current || !hasPhoto || visible) return
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) setVisible(true)
    })
    observer.observe(anchor.current)
    return () => observer.disconnect()
  }, [hasPhoto, visible])

  useEffect(() => {
    if (!latestPhoto && (!hasPhoto || !visible)) return
    const controller = new AbortController()
    let objectUrl: string | undefined
    const showPhoto = async () => {
      const blob = await (latestPhoto ?? loadPhoto(controller.signal))
      if (!blob || controller.signal.aborted) return
      objectUrl = URL.createObjectURL(blob)
      setImageUrl(objectUrl)
    }
    void showPhoto().catch(() => {})
    return () => {
      controller.abort()
      if (objectUrl) URL.revokeObjectURL(objectUrl)
    }
  }, [hasPhoto, loadPhoto, latestPhoto, visible])

  const upload = async (file: File) => {
    if (!writePhoto || uploadInProgress.current) return
    if (!photoTypes.includes(file.type) || !file.size || file.size > maxPhotoBytes) {
      onError('Choose a JPG or PNG photo up to 2 MB.')
      return
    }

    uploadInProgress.current = true
    setUploading(true)
    try {
      const body = new FormData()
      body.append('file', file)
      await writePhoto(body)
      setUploadedPhoto(file)
      onUploaded?.(file)
    } catch (error) {
      onError(error instanceof Error ? error.message : 'Unable to upload the profile photo.')
    } finally {
      uploadInProgress.current = false
      setUploading(false)
    }
  }

  const uploadLabel = `${photoExists ? 'Change' : 'Upload'} profile photo for ${personName}`
  const avatar = <Avatar size={size} src={imageUrl || defaultProfilePhoto} aria-hidden="true" />
  const compact = size < 48
  const editSize = compact ? 22 : 28
  return <span ref={anchor} style={{ display: 'inline-flex', position: 'relative', width: size, height: size, flexShrink: 0 }}>
    {renderAvatar ? renderAvatar(avatar, Boolean(imageUrl)) : avatar}
    {writePhoto && <>
      <Button type="default" shape="circle" size="small" htmlType="button" aria-label={uploadLabel}
        title={`${uploadLabel} (JPG or PNG, up to 2 MB)`}
        icon={compact ? <EditFilled style={{ fontSize: 14 }} /> : <EditOutlined style={{ fontSize: 14 }} />}
        loading={uploading}
        style={{
          position: 'absolute', insetInlineEnd: -3, bottom: -3,
          width: editSize, minWidth: editSize, height: editSize, zIndex: 1,
          ...(compact ? { background: 'transparent', border: 0, boxShadow: 'none' } : {}),
        }}
        onClick={event => { event.stopPropagation(); input.current?.click() }} />
      <input ref={input} type="file" hidden accept={photoTypes.join(',')} onClick={event => event.stopPropagation()} onChange={event => {
        const file = event.currentTarget.files?.[0]
        event.currentTarget.value = ''
        if (file) void upload(file)
      }} />
    </>}
  </span>
}
