import { FileTextOutlined, LoadingOutlined } from '@ant-design/icons'
import { Alert, Button, Input } from 'antd'
import { useId } from 'react'
import type { useOfferDocumentFields } from '../../hooks/useOfferDocumentFields'
import { WorkspaceIcon } from '../../theme/WorkspaceTheme'
import './OfferDocumentInputs.css'

type Props = { documentFields: ReturnType<typeof useOfferDocumentFields>; onChange: () => void }

export default function OfferDocumentInputs({ documentFields, onChange }: Props) {
  const id = useId()
  const { loading, error, retry, templateName, inputs, update, invalid } = documentFields
  if (loading) return <p className="recruitment-q-editor-meta" role="status"><LoadingOutlined /> Loading offer details…</p>
  if (error) return <Alert type="error" message={error} showIcon action={<Button size="small" onClick={retry}>Retry</Button>} />
  if (!inputs.length) return null
  const required = inputs.filter(({ field }) => field.required)
  const completed = required.filter(input => !input.error).length
  const first = inputs.findIndex(input => invalid ? input.error && !input.missing : input.missing)

  return <section className="recruitment-q-editor-section q-offer-document" aria-labelledby={id}>
    <header>
      <h3 id={id}><WorkspaceIcon icon="Drafts"><FileTextOutlined /></WorkspaceIcon> Letter details</h3>
      <p className="recruitment-q-editor-meta">{templateName}</p>
    </header>
    {required.length > 0 && <div className="q-offer-document-progress">
      <progress aria-label="Required letter details" max={required.length} value={completed} />
      <strong>{completed} / {required.length} required</strong>
    </div>}
    {first >= 0 && <div className="q-offer-document-hint">
      <span>{invalid ? 'Correct invalid values before saving.' : 'You can save a draft now. Complete the required fields before preview or review.'}</span>
      <Button size="small" onClick={() => document.getElementById(`${id}-${first}`)?.focus()}>
        {invalid ? 'Fix value' : 'Go to missing field'}
      </Button>
    </div>}
    <div className="recruitment-q-editor-grid">
      {inputs.map(({ field, value, error, missing }, index) => {
        const inputId = `${id}-${index}`
        const label = field.label || field.key
        const hint = error || (field.type === 'percent' ? 'Enter 30% or 0.30 for thirty percent.' : '')
        const isDate = field.type === 'date' && (!value || /^\d{4}-\d{2}-\d{2}$/.test(value) && !error)
        return <div key={field.key} className="q-offer-document-field">
          <label htmlFor={inputId}>{label}{field.required && <span aria-hidden="true"> *</span>}</label>
          <Input id={inputId} aria-label={label} aria-invalid={Boolean(error && !missing)}
            aria-describedby={hint ? `${inputId}-hint` : undefined} maxLength={4000} value={value}
            type={isDate ? 'date' : 'text'} inputMode={['money', 'number', 'percent'].includes(field.type) ? 'decimal' : undefined}
            status={missing ? 'warning' : error ? 'error' : undefined}
            onChange={event => { update(field.key, event.target.value); onChange() }} />
          {hint && <small id={`${inputId}-hint`} className={missing ? 'is-missing' : error ? 'is-invalid' : ''}>{hint}</small>}
        </div>
      })}
    </div>
  </section>
}
