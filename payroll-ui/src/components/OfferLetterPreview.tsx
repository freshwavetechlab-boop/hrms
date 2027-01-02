import { useEffect, useRef, useState } from 'react'
import { Alert, Button, Drawer, Space, Spin } from 'antd'
import { DownloadOutlined, ExportOutlined, FilePdfOutlined } from '@ant-design/icons'
import { apiRequest, apiUrl } from '../services/apiClient'
import type { RecruitmentOffer } from '../types/payroll'
import { rosterCurrentOfferPath, rosterOfferPreviewPath, rosterReleasedOfferPath, type DocumentRosterRow } from '../services/recruitmentDocumentService'
import { readHttpErrorText } from '../utils/httpErrorMessage'
import { issuedOfferPdfPath } from '../utils/recruitmentOfferLists'
import PdfCanvasPreview from './PdfCanvasPreview'

type Props = {
  issuedPath?: ReturnType<typeof issuedOfferPdfPath>
  publicId?: string
  documentUrl?: string
  readPdf?: (signal: AbortSignal, download?: boolean) => Promise<Blob>
  requestHeaders?: HeadersInit
  rosterPreviewPath?: `/api/recruitment/document-roster/rows/${number}/${'preview-pdf' | 'released-pdf' | 'draft' | 'current-pdf'}?${string}`
  templatePreviewPath?: `/api/recruitment/${'quick/offers' | 'document-roster/rows'}/${number}/preview-pdf?clientId=${number}&templateId=${number}`
  title?: string
  label?: string
  disabled?: boolean
  inline?: boolean
  downloadInPreview?: boolean
  directDownload?: boolean
  downloadLabel?: string
  downloadFileName?: string
  onReady?: (publicId: string, ready: boolean) => void
  onCompleteDetails?: () => void
}

type PdfSource = Pick<Props, 'issuedPath' | 'publicId' | 'documentUrl' | 'rosterPreviewPath' | 'templatePreviewPath' | 'requestHeaders' | 'readPdf'>

export function NativeOfferPreview({ row, showSent, savedLabel, inline }: {
  row: RecruitmentOffer; showSent?: boolean; savedLabel?: string; inline?: boolean
}) {
  const title = `${row.candidateName} · ${row.offerNumber}`
  const issuedPath = issuedOfferPdfPath(row)
  const sent = row.lastSentFinalOfferDocumentPublicId || row.lastSentOfferDocumentPublicId
  const saved = (row.finalApprovalStatus === 'Approved' && row.finalOfferLetterAttachmentPublicId)
    || row.previousFinalOfferLetterAttachmentPublicId || row.offerLetterAttachmentPublicId
  const history = sent && <OfferLetterPreview publicId={sent} title={`Sent offer · ${title}`} label="View sent offer" inline={inline} downloadInPreview />
  if (issuedPath) return <>
    <OfferLetterPreview issuedPath={issuedPath} title={title} inline={inline} downloadInPreview />
    {showSent && sent !== saved && history}
  </>
  if (history && (showSent || !saved || row.status === 'Withdrawn')) return history
  if (!saved) return null
  return <OfferLetterPreview publicId={saved} title={title} label={row.status === 'Withdrawn' ? 'View withdrawn offer' : savedLabel} inline={inline} downloadInPreview />
}

export function RosterOfferPreview({ row, canIssue, sentOnly = false, disabled = false, label }: {
  row: DocumentRosterRow; canIssue: boolean; sentOnly?: boolean; disabled?: boolean; label?: string
}) {
  const issuedPath = canIssue && issuedOfferPdfPath(row)
  if (issuedPath) return <>
    <OfferLetterPreview issuedPath={issuedPath} title={`Offer · ${row.candidateName} · ${row.offerNumber}`} disabled={disabled} downloadInPreview />
    {sentOnly && !!row.lastSentOfferReleaseId && <OfferLetterPreview
      rosterPreviewPath={rosterReleasedOfferPath(row.clientId, row.id, row.lastSentOfferReleaseId)}
      title={`Sent offer · ${row.candidateName} · ${row.offerNumber}`} label="View sent offer" disabled={disabled} downloadInPreview />}
  </>
  const canOpenCurrent = canIssue && !!row.workLocationId
  const draft = !canOpenCurrent
  const path = canOpenCurrent ? rosterCurrentOfferPath(row.clientId, row.id) : rosterOfferPreviewPath(row.clientId, row.id, false)
  return <OfferLetterPreview
    rosterPreviewPath={path}
    title={`${draft ? 'Offer draft' : 'Offer'} · ${row.candidateName}`}
    label={label || (draft ? 'View draft' : 'View offer')}
    downloadLabel={draft ? 'Download draft' : 'Download offer'}
    disabled={disabled || !!row.documentIssues.length}
    downloadInPreview
  />
}

async function readOfferPdf({ issuedPath, publicId, documentUrl, rosterPreviewPath, templatePreviewPath, requestHeaders, readPdf }: PdfSource, signal: AbortSignal, timeoutMs: number) {
  if (readPdf) return validateOfferPdf(await readPdf(signal))
  let response: Response
  const previewPath = issuedPath || templatePreviewPath
  if (previewPath) {
    response = await apiRequest(previewPath, { signal, timeoutMs, cache: 'no-store', loader: false, toast: false })
    if (!response.ok) throw new Error(readHttpErrorText(await response.text(), response.status, false,
      issuedPath ? 'Could not open the current offer. Refresh Offers and try again.' : 'Could not preview the selected template. Refresh Offers and try again.'))
  } else if (publicId) {
    response = await apiRequest(`/api/attachments/${encodeURIComponent(publicId)}/content?download=false`, { signal, loader: false, toast: false })
  } else if (rosterPreviewPath) {
    const method = /\/(?:draft|current-pdf)\?/.test(rosterPreviewPath) ? 'POST' : 'GET'
    response = await apiRequest(rosterPreviewPath, { method, signal, timeoutMs, loader: false, toast: false })
    if (!response.ok) throw new Error(readHttpErrorText(await response.text(), response.status, false, 'Unable to open the current offer letter.'))
  } else if (documentUrl) {
    // The candidate already holds a narrowly scoped, expiring access ticket.
    response = await fetch(apiUrl(documentUrl), { signal, headers: requestHeaders, credentials: 'omit', cache: 'no-store', referrerPolicy: 'no-referrer' })
  } else throw new Error('No offer letter is linked.')
  if (!response.ok) throw new Error('The offer letter is unavailable or access has expired. Refresh the page or contact HR.')
  return validateOfferPdf(await response.blob())
}

async function validateOfferPdf(blob: Blob) {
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
export default function OfferLetterPreview({ issuedPath, publicId, documentUrl, readPdf, requestHeaders, rosterPreviewPath, templatePreviewPath, title = 'Offer letter', label = 'View offer', disabled = false, inline = false, downloadInPreview = false, directDownload = false, downloadLabel = 'Download offer', downloadFileName = title, onReady, onCompleteDetails }: Props) {
  const [open, setOpen] = useState(false)
  const source = readPdf || issuedPath || templatePreviewPath || publicId || rosterPreviewPath || documentUrl || ''
  const [loadedPreview, setPreview] = useState<{ url: string; blob: Blob; source: typeof source } | null>(null)
  const [error, setError] = useState('')
  const [downloading, setDownloading] = useState(false)
  const downloadRequest = useRef<AbortController | null>(null)
  useEffect(() => () => downloadRequest.current?.abort(), [source, requestHeaders])
  const [attempt, setAttempt] = useState(0)
  const readyCallback = useRef(onReady)
  useEffect(() => { readyCallback.current = onReady }, [onReady])
  const preview = loadedPreview?.source === source ? loadedPreview : null
  const timeoutMs = rosterPreviewPath?.includes('/current-pdf?') ? 120000 : 30000

  useEffect(() => {
    readyCallback.current?.(publicId || '', false)
    if (!open && !inline) return
    let active = true
    let objectUrl: string | undefined
    const controller = new AbortController()
    const timeout = window.setTimeout(() => controller.abort(), timeoutMs)
    void (async () => {
      try {
        const pdf = await readOfferPdf({ issuedPath, publicId, rosterPreviewPath, templatePreviewPath, documentUrl, requestHeaders, readPdf }, controller.signal, timeoutMs)
        if (!active) return
        objectUrl = URL.createObjectURL(pdf)
        setPreview({ url: objectUrl, blob: pdf, source })
        if (rosterPreviewPath?.includes('/current-pdf?')) window.dispatchEvent(new Event('recruitment:roster-changed'))
        if (!inline && !downloadInPreview) readyCallback.current?.(publicId || '', true)
      } catch (reason) {
        if (active) setError(controller.signal.aborted ? 'Opening the PDF timed out. Please try again.' : reason instanceof Error ? reason.message : 'Unable to open the offer letter.')
      } finally { window.clearTimeout(timeout) }
    })()
    return () => {
      active = false
      controller.abort()
      window.clearTimeout(timeout)
      if (objectUrl) URL.revokeObjectURL(objectUrl)
      setPreview(null)
      setError('')
    }
  }, [open, inline, downloadInPreview, issuedPath, publicId, documentUrl, requestHeaders, readPdf, rosterPreviewPath, templatePreviewPath, source, timeoutMs, attempt])

  const downloadPdf = async () => {
    if (downloadRequest.current || (!preview && !directDownload)) return
    if (preview && !readPdf) { saveOfferPdf(preview.blob, downloadFileName); return }
    const controller = new AbortController()
    downloadRequest.current = controller
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(timeoutMs)])
    setDownloading(true)
    setError('')
    try {
      // Staff downloads get a separate live permission check and audit entry.
      const pdf = readPdf ? await validateOfferPdf(await readPdf(signal, true))
        : await readOfferPdf({ documentUrl, requestHeaders }, signal, timeoutMs)
      if (!signal.aborted) saveOfferPdf(pdf, downloadFileName)
    } catch {
      if (!controller.signal.aborted) setError('Could not download this offer letter. Check your session and try again.')
    } finally {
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
    {error && <Alert type="error" showIcon message={error} action={<Space wrap>
      {onCompleteDetails && /complete the document details/i.test(error) && <Button type="primary" size="small"
        onClick={() => { setOpen(false); onCompleteDetails() }}>Complete details</Button>}
      <Button size="small" onClick={() => setAttempt(value => value + 1)}>Retry</Button>
    </Space>} />}
    {!preview && !error && <Space role="status" style={{ justifyContent: 'center', minHeight: 180 }}><Spin />Opening secured offer letter…</Space>}
    {preview && (inline || downloadInPreview ? <PdfCanvasPreview blob={preview.blob} title="Offer letter PDF preview" onReady={ready => readyCallback.current?.(publicId || '', ready)} /> : <iframe title="Offer letter PDF preview" src={preview.url} style={{ width: '100%', flex: 1, minHeight: '70vh', border: 0 }} />)}
  </>
  if (inline) return <section className="agentic-pdf-preview" aria-label={title}><div><strong>{title}</strong><Button size="small" aria-label="Download PDF" disabled={!preview} icon={<ExportOutlined />} onClick={() => {
    if (!preview) return
    const link = document.createElement('a'); link.href = preview.url; link.download = `${title.replace(/[<>:"/\\|?*]/g, '-')}.pdf`; link.click()
  }}>Download PDF</Button></div>{content}</section>
  const viewButton = <Button size="small" icon={<FilePdfOutlined />} disabled={disabled} onClick={() => { setError(''); setOpen(true) }}>{label}</Button>
  return <>
    {directDownload ? <div className="candidate-documents-offer-actions">
      {viewButton}
      <Button size="small" icon={<DownloadOutlined />} disabled={disabled} loading={downloading} onClick={() => void downloadPdf()}>{downloadLabel}</Button>
      {!open && error && <Alert type="error" showIcon message={error} />}
    </div> : viewButton}
    <Drawer title={title} open={open} width="min(1050px, 98vw)" onClose={() => setOpen(false)}
      bodyStyle={{ padding: 12, display: 'flex', flexDirection: 'column', gap: 12 }}
      extra={downloadInPreview
        ? <Button type="primary" icon={<DownloadOutlined />} disabled={!preview} loading={downloading} onClick={() => void downloadPdf()}>{downloadLabel}</Button>
        : <Button type="primary" icon={<ExportOutlined />} disabled={!preview} onClick={exportPdf}>Export PDF</Button>}>
      {content}
    </Drawer>
  </>
}
