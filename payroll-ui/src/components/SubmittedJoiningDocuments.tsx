import { Alert, Button, Modal } from 'antd'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { CandidateDocumentRequirement } from '../services/publicCandidateDocumentService'
import { documentSizeLabel, missingDocumentFiles, type CandidateDocumentSelection } from '../utils/candidateDocumentUpload'
import { CandidateDocumentFields, CandidateDocumentTitle } from './CandidateDocumentFields'

type Selection = CandidateDocumentSelection
type SavedFile = NonNullable<CandidateDocumentRequirement['submittedFiles']>[number]

export default function SubmittedJoiningDocuments({ documents, selections, onChange, read, disabled, readOnly, upload, editSavedDates }: {
  documents: CandidateDocumentRequirement[]
  selections: Record<string, Selection>
  onChange: (id: string, patch: Partial<Selection>) => void
  read: (id: string, signal: AbortSignal) => Promise<Blob>
  disabled: boolean
  readOnly: boolean
  upload: (doc: CandidateDocumentRequirement) => ReactNode
  editSavedDates: boolean
}) {
  const [view, setView] = useState<{ url: string; name: string; mime: string }>()
  const [opening, setOpening] = useState('')
  const [error, setError] = useState('')
  const controller = useRef<AbortController | null>(null)
  useEffect(() => () => controller.current?.abort(), [])
  useEffect(() => () => { if (view) URL.revokeObjectURL(view.url) }, [view])
  const preview = async (item: SavedFile) => {
    if (controller.current) return
    const current = new AbortController()
    controller.current = current
    setOpening(item.publicId)
    setError('')
    try {
      const file = await read(item.publicId, AbortSignal.any([current.signal, AbortSignal.timeout(45000)]))
      if (!current.signal.aborted) setView({ url: URL.createObjectURL(file), name: item.fileName, mime: file.type.split(';')[0] })
    } catch {
      if (!current.signal.aborted) setError(item.publicId)
    } finally { controller.current = null; setOpening('') }
  }
  return <>
    <fieldset disabled={disabled} className="candidate-documents-fields">
      {documents.map(doc => (
        <section className="candidate-document-item" key={doc.id} aria-label={doc.label}>
          <CandidateDocumentTitle doc={doc} />
          <ul className="candidate-document-files saved-files">
            {doc.submittedFiles?.map(file => <li key={file.publicId}>
              <span>{file.fileName}<small>{documentSizeLabel(file.size)}</small>
                {error === file.publicId && <Alert type="error" message="Could not open this file. Please try again." />}</span>
              <Button size="small" htmlType="button" disabled={disabled} loading={opening === file.publicId}
                onClick={() => void preview(file)}>View</Button>
            </li>)}
          </ul>
          {!readOnly && missingDocumentFiles(doc) > 0 && upload(doc)}
          <CandidateDocumentFields doc={doc} selection={selections[doc.id]} onChange={onChange} readOnly={readOnly} editSavedDates={editSavedDates} />
        </section>
      ))}
    </fieldset>
    {view && <Modal open title={view.name} footer={null} onCancel={() => setView(undefined)} width={850}>
      {view.mime === 'application/pdf' ? <iframe title={view.name} src={view.url} style={{ width: '100%', height: '65vh', border: 0 }} />
        : /^image\/(jpeg|png|webp|gif)$/.test(view.mime) ? <img src={view.url} alt={view.name} style={{ maxWidth: '100%', maxHeight: '65vh' }} />
          : <p>Preview is unavailable for this file type.</p>}
      <a href={view.url} download={view.name}>Download document</a>
    </Modal>}
  </>
}
