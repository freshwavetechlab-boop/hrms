import { createContext, useContext, useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { essApi } from '../services/essApi'
import { EmployeeProfilePhoto } from '../shared/EmployeeProfilePhoto'
import { showToast } from '../utils/ui'

type AccountPhoto = {
  hasPhoto?: boolean
  updatedPhoto?: File
  savePhoto: (body: FormData, replace: boolean) => Promise<void>
  onUploaded: (file: File) => void
}

const AccountPhotoContext = createContext<AccountPhoto | null>(null)

export function AccountPhotoProvider({ children }: { children: ReactNode }) {
  const [hasPhoto, setHasPhoto] = useState<boolean>()
  const [updatedPhoto, setUpdatedPhoto] = useState<File>()
  const requestScope = useRef<AbortController | null>(null)

  useEffect(() => {
    const controller = new AbortController()
    requestScope.current = controller
    void essApi.profilePhotoStatus(controller.signal).then(result => {
      if (!controller.signal.aborted) setHasPhoto(result.hasPhoto)
    }).catch(() => undefined)
    return () => controller.abort()
  }, [])

  const savePhoto = async (body: FormData, replace: boolean) => {
    const signal = requestScope.current?.signal
    if (!signal || signal.aborted) throw new Error('The profile photo is unavailable. Reload the page and try again.')
    await essApi.uploadProfilePhoto(body, replace ? 'PUT' : 'POST', signal)
  }

  return <AccountPhotoContext.Provider value={{ hasPhoto, updatedPhoto, savePhoto, onUploaded: file => {
    setHasPhoto(true)
    setUpdatedPhoto(file)
    showToast('Profile photo saved.', 'success')
  } }}>{children}</AccountPhotoContext.Provider>
}

export function AccountProfileAvatar({ personName, profileHasPhoto, size, renderAvatar }: {
  personName: string
  profileHasPhoto?: boolean
  size: number
  renderAvatar?: (avatar: ReactNode) => ReactNode
}) {
  const photo = useContext(AccountPhotoContext)
  const hasPhoto = photo?.hasPhoto ?? profileHasPhoto
  const savePhoto = async (body: FormData, replace: boolean) => {
    if (!photo) throw new Error('The profile photo is unavailable. Reload the page and try again.')
    await photo.savePhoto(body, replace)
  }
  return <EmployeeProfilePhoto personName={personName} hasPhoto={hasPhoto === true} size={size} renderAvatar={renderAvatar}
    canUpload={photo !== null && hasPhoto !== undefined} loadPhoto={essApi.profilePhoto} updatedPhoto={photo?.updatedPhoto}
    savePhoto={body => savePhoto(body, false)} replacePhoto={body => savePhoto(body, true)}
    onError={message => showToast(message, 'error')} onUploaded={photo?.onUploaded} />
}
