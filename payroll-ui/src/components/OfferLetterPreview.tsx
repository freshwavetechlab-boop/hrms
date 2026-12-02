import { useEffect, useRef, useState } from 'react'
import { Alert, Button, Drawer, Space, Spin } from 'antd'
import { DownloadOutlined, ExportOutlined, FilePdfOutlined } from '@ant-design/icons'
import { apiRequest, apiUrl } from '../services/apiClient'
import { readHttpErrorText } from '../utils/httpErrorMessage'
import PdfCanvasPreview from './PdfCanvasPreview'
import { toast } from './ToastProvider'

type Props = {
  publicId?: string
  documentUrl?: string
  rosterPreviewPath?: `/api/recruitment/document-roster/rows/${number}/${'preview-pdf' | 'released-pdf' | 'draft' | 'current-pdf'}?${string}`
  title?: string
  label?: string
  disabled?: boolean
  inline?: boolean
  directDownload?: boolean
  downloadLabel?: string
  downloadFileName?: string
  onReady?: (publicId: string, ready: boolean) => void
}

type PdfSource = Pick<Props, 'publicId' | 'documentUrl' | 'rosterPreviewPath'>

async function readOfferPdf({ publicId, documentUrl, rosterPreviewPath }: PdfSource, signal: AbortSignal, timeoutMs: number) {
  let response: Response
  if (publicId) {
    response = await apiRequest(`/api/attachments/${encodeURIComponent(publicId)}/content?download=false`, { signal, loader: false, toast: false })
  } else if (rosterPreviewPath) {
    const method = /\/(?:draft|current-pdf)\?/.test(rosterPreviewPath) ? 'POST' : 'GET'
    response = await apiRequest(rosterPreviewPath, { method, signal, timeoutMs, loader: false, toast: false })
    if (!response.ok) throw new Error(readHttpErrorText(await response.text(), response.status, false, 'Unable to open the current offer letter.'))
  } else if (documentUrl) {
    // The candidate already holds a narrowly scoped, expiring access ticket.
    response = await fetch(apiUrl(documentUrl), { signal, credentials: 'omit', referrerPolicy: 'no-referrer' })
  } else throw new Error('No offer letter is linked.')
  if (!response.ok) throw new Error('The offer letter is unavailable or access has expired. Refresh the page or contact HR.')
  const blob = await response.blob()
  if (await blob.slice(0, 5).text() !== '%PDF-') throw new Error('This attachment is not a PDF. Ask HR to generate or upload a PDF offer letter.')
  return blob.type === 'application/pdf' ? blob : new Blob([blob], { type: 'application/pdf' })
}

function saveOfferPdf(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = `${name.replace(/[<>:"/\\|?*]/g, '-').replace(/\.pdf$/i, '')}.pdf`
  link.click()
  window.setTimeout(() => URL.revokeObjectURL(url), 60000)
}

// Both the admin portal and candidate action link use the existing secured
// attachment reads. No public asset URL, new permission, or stored copy.
export default function OfferLetterPreview({ publicId, documentUrl, rosterPreviewPath, title = 'Offer letter', label = 'View offer', disabled = false, inline = false, directDownload = false, downloadLabel = 'Download offer', downloadFileName = title, onReady }: Props) {
  const [open, setOpen] = useState(false)
  const [loadedPreview, setPreview] = useState<{ url: string; blob: Blob; source: string } | null>(null)
  const [error, setError] = useState('')
  const [attempt, setAttempt] = useState(0)
  const [downloading, setDownloading] = useState(false)
  const downloadRequest = useRef<AbortController | null>(null)
  const readyCallback = useRef(onReady); readyCallback.current = onReady
  const source = publicId || rosterPreviewPath || documentUrl || ''
  const preview = loadedPreview?.source === source ? loadedPreview : null
  const timeoutMs = rosterPreviewPath?.includes('/current-pdf?') ? 120000 : 30000

  useEffect(() => () => downloadRequest.current?.abort(), [source])

  useEffect(() => {
    setPreview(null)
    setError('')
    readyCallback.current?.(publicId || '', false)
    if (!open && !inline) return
    let active = true
    let objectUrl: string | undefined
    const controller = new AbortController()
    const timeout = window.setTimeout(() => controller.abort(), timeoutMs)
    void (async () => {
      try {
        const pdf = await readOfferPdf({ publicId, rosterPreviewPath, documentUrl }, controller.signal, timeoutMs)
        if (!active) return
        objectUrl = URL.createObjectURL(pdf)
        setPreview({ url: objectUrl, blob: pdf, source })
        if (rosterPreviewPath?.includes('/current-pdf?')) window.dispatchEvent(new Event('recruitment:roster-changed'))
        if (!inline && !directDownload) readyCallback.current?.(publicId || '', true)
      } catch (reason) {
        if (active) setError(controller.signal.aborted ? 'Opening the PDF timed out. Please try again.' : reason instanceof Error ? reason.message : 'Unable to open the offer letter.')
      } finally { window.clearTimeout(timeout) }
    })()
    return () => {
      active = false
      controller.abort()
      window.clearTimeout(timeout)
      if (objectUrl) URL.revokeObjectURL(objectUrl)
    }
  }, [open, inline, directDownload, publicId, documentUrl, rosterPreviewPath, source, timeoutMs, attempt])

  const downloadPdf = async () => {
    if (downloadRequest.current) return
    const controller = new AbortController()
    downloadRequest.current = controller
    setDownloading(true)
    const timeout = window.setTimeout(() => controller.abort('timeout'), timeoutMs)
    try {
      const pdf = await readOfferPdf({ publicId, rosterPreviewPath, documentUrl }, controller.signal, timeoutMs)
      if (!controller.signal.aborted) {
        saveOfferPdf(pdf, downloadFileName)
        if (rosterPreviewPath?.includes('/current-pdf?')) window.dispatchEvent(new Event('recruitment:roster-changed'))
      }
    } catch (reason) {
      if (controller.signal.reason === 'timeout') toast.error('Downloading the offer timed out. Please try again.')
      else if (!controller.signal.aborted) toast.error(reason instanceof Error ? reason.message : 'Unable to download the offer letter.')
    } finally {
      window.clearTimeout(timeout)
      downloadRequest.current = null
      setDownloading(false)
    }
  }

  const exportPdf = () => {
    if (!preview) return
    // A separate URL lets the normal browser PDF tab finish loading even if
    // the user immediately closes the portal drawer.
    const url = URL.createObjectURL(preview.blob)
    const tab = window.open(url, '_blank')
    if (tab) tab.opener = null
    else { URL.revokeObjectURL(url); setError('Allow pop-ups for this portal, then select Export PDF again.'); return }
    window.setTimeout(() => URL.revokeObjectURL(url), 60000)
  }

  const content = <>
    {error && <Alert type="error" showIcon message={error} action={<Button size="small" onClick={() => setAttempt(value => value + 1)}>Retry</Button>} />}
    {!preview && !error && <Space role="status" style={{ justifyContent: 'center', minHeight: 180 }}><Spin />Opening secured offer letter…</Space>}
    {preview && (inline || directDownload ? <PdfCanvasPreview blob={preview.blob} title="Offer letter PDF preview" onReady={ready => readyCallback.current?.(publicId || '', ready)} /> : <iframe title="Offer letter PDF preview" src={preview.url} style={{ width: '100%', flex: 1, minHeight: '70vh', border: 0 }} />)}
  </>
  if (inline) return <section className="agentic-pdf-preview" aria-label={title}><div><strong>{title}</strong><Button size="small" aria-label="Download PDF" disabled={!preview} icon={<ExportOutlined />} onClick={() => {
    if (!preview) return
    const link = document.createElement('a'); link.href = preview.url; link.download = `${title.replace(/[<>:"/\\|?*]/g, '-')}.pdf`; link.click()
  }}>Download PDF</Button></div>{content}</section>
  return <>
    <Button size="small" icon={<FilePdfOutlined />} disabled={disabled} onClick={() => setOpen(true)}>{label}</Button>
    {directDownload && <Button size="small" icon={<DownloadOutlined />} disabled={disabled} loading={downloading} onClick={() => void downloadPdf()}>{downloadLabel}</Button>}
    <Drawer title={title} open={open} width="min(1050px, 98vw)" onClose={() => setOpen(false)}
      bodyStyle={{ padding: 12, display: 'flex', flexDirection: 'column', gap: 12 }}
      extra={directDownload
        ? <Button type="primary" icon={<DownloadOutlined />} disabled={!preview} onClick={() => { if (preview) saveOfferPdf(preview.blob, downloadFileName) }}>Download PDF</Button>
        : <Button type="primary" icon={<ExportOutlined />} disabled={!preview} onClick={exportPdf}>Export PDF</Button>}>
      {content}
    </Drawer>
  </>
}
