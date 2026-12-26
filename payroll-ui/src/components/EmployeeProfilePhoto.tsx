import { useCallback, useEffect, useState, type ReactNode } from 'react'
import { apiRequest, getJson, postForm } from '../services/apiClient'
import { notifyEmployeeMasterSaved } from '../services/employeeMasterChanges'
import { EmployeeProfilePhoto } from '../shared/EmployeeProfilePhoto'
import type { AuthUser } from '../types/payroll'
import { readHttpErrorText } from '../utils/httpErrorMessage'
import { toast } from './ToastProvider'
import { useWindowsMode } from '../theme/workspaceMode'
import ModuleArtwork from './layout/ModuleArtwork'

type Props = {
  personName: string
  hasPhoto?: boolean
  canUpload: boolean
  canReplace?: boolean
  onUploaded?: () => void
  size?: number
  renderAvatar?: (avatar: ReactNode, hasImage: boolean) => ReactNode
}

type PhotoChange = { key: string; file: File }
const photoListeners = new Set<(change: PhotoChange) => void>()
const accountPhotoPath = '/api/auth/profile/photo'

type AccountPhotoProps = Pick<Props, 'size' | 'renderAvatar'> & {
  user: Pick<AuthUser, 'id' | 'employeeId' | 'clientId' | 'displayName' | 'isActive' | 'mustChangePassword'>
}

export function AccountProfilePhoto(props: AccountPhotoProps) {
  const { user } = props
  return <SignedInPhoto key={`${user.id}:${user.employeeId ?? 0}:${user.clientId ?? 0}`} {...props} />
}

function SignedInPhoto({ user, ...props }: AccountPhotoProps) {
  const [hasPhoto, setHasPhoto] = useState<boolean | null>(null)
  useEffect(() => {
    const controller = new AbortController()
    void getJson<{ hasPhoto: boolean } | null>(`${accountPhotoPath}/status`, null, {
      cache: 'no-store', loader: false, signal: controller.signal,
    }).then(status => {
      if (!controller.signal.aborted && typeof status?.hasPhoto === 'boolean') setHasPhoto(current => current ?? status.hasPhoto)
    })
    return () => controller.abort()
  }, [])

  const photoKey = user.employeeId ? `employee:${user.employeeId}` : `account:${user.id}`
  return <ContactPhoto {...props} path={accountPhotoPath} photoKey={photoKey} personName={user.displayName}
    hasPhoto={hasPhoto === true} canUpload={user.isActive && !user.mustChangePassword} canReplace
    replaceOnConflict={hasPhoto === null}
    onUploaded={() => {
      setHasPhoto(true)
      if (hasPhoto !== true && user.clientId) notifyEmployeeMasterSaved(user.clientId)
    }} />
}

export function EmployeeMasterPhoto({ employeeId, ...props }: Props & { employeeId: number }) {
  const path = `/api/employees/${employeeId}/photo`
  return <ContactPhoto key={path} path={path} photoKey={`employee:${employeeId}`} {...props} />
}

export function ReportingManagerPhoto({ employeeId, clientId, managerUserId, managerEmployeeId, ...props }: Props & {
  employeeId: number; clientId: number; managerUserId?: number | null; managerEmployeeId?: number | null
}) {
  const scope = new URLSearchParams({ clientId: String(clientId) })
  if (managerUserId) scope.set('managerUserId', String(managerUserId))
  if (managerEmployeeId) scope.set('managerEmployeeId', String(managerEmployeeId))
  const path = `/api/employees/${employeeId}/reporting-manager/photo?${scope}`
  const photoKey = managerEmployeeId ? `employee:${managerEmployeeId}` : `account:${managerUserId}`
  return <ContactPhoto key={path} path={path} photoKey={photoKey} {...props} />
}

function ContactPhoto({ path, photoKey, personName, hasPhoto, canUpload, canReplace, replaceOnConflict, onUploaded, size, renderAvatar }: Props & {
  path: string; photoKey: string; replaceOnConflict?: boolean
}) {
  const [updatedPhoto, setUpdatedPhoto] = useState<File>()
  const windows = useWindowsMode()
  const windowsAvatar = (avatar: ReactNode, hasImage: boolean) => hasImage ? avatar :
    <span className="employee-windows-avatar" style={{ width: '100%', height: '100%' }}><ModuleArtwork icon="avatar" /></span>
  useEffect(() => {
    const receivePhoto = ({ key, file }: PhotoChange) => { if (key === photoKey) setUpdatedPhoto(file) }
    photoListeners.add(receivePhoto)
    return () => { photoListeners.delete(receivePhoto) }
  }, [photoKey])

  const loadPhoto = useCallback(async (signal: AbortSignal) => {
    const response = await apiRequest(path, { cache: 'no-store', loader: false, signal })
    return response.ok ? response.blob() : null
  }, [path])
  const replacePhoto = async (body: FormData) => {
    const response = await apiRequest(path, { method: 'PUT', body, loader: false })
    if (!response.ok) throw new Error(readHttpErrorText(await response.text(), response.status, false, 'Unable to change the profile photo.'))
  }
  const savePhoto = async (body: FormData) => {
    const result = await postForm(path, body, null, { loader: false, toast: false })
    if (replaceOnConflict && result.status === 409) return replacePhoto(body)
    if (!result.ok) throw new Error(result.error || 'Unable to upload the profile photo.')
  }

  return <EmployeeProfilePhoto personName={personName} hasPhoto={Boolean(hasPhoto)} canUpload={canUpload} size={size}
    renderAvatar={renderAvatar ?? (windows ? windowsAvatar : undefined)}
    loadPhoto={loadPhoto} savePhoto={savePhoto} replacePhoto={canReplace ? replacePhoto : undefined} updatedPhoto={updatedPhoto} onError={toast.error}
    onUploaded={file => {
      photoListeners.forEach(listener => listener({ key: photoKey, file }))
      onUploaded?.()
    }} />
}
