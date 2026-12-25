import { useEffect, useMemo, useState } from 'react'
import type { LoadState, Payslip, PayslipDocument, User } from '../types'
import { essApi } from '../services/essApi'
import { downloadHtmlPdf } from '../utils/htmlPdf'
import { AppstoreOutlined, DownloadOutlined, EyeOutlined, TableOutlined } from '@ant-design/icons'
import { ClassicPageActions } from '../components/ClassicPageActions'
import { usePeopleHub } from '../peoplehub/PeopleHubLanguage'

const money = (value: number) => `Rs ${Number(value || 0).toLocaleString('en-IN')}`

const dateText = (value?: string) => {
  if (!value) return '-'
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? '-' : date.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' })
}

const periodText = (period: string) => {
  const date = new Date(`${period}-01T00:00:00`)
  return Number.isNaN(date.getTime()) ? period : date.toLocaleDateString('en-IN', { month: 'short', year: 'numeric' })
}

export function PayPage({ user }: { user: User }) {
  const { enabled: peopleHub } = usePeopleHub()
  const preferenceKey = `ess.payslips.view:${user.id}:${user.clientId ?? 'none'}`
  const [rows, setRows] = useState<Payslip[]>([])
  const [document, setDocument] = useState<PayslipDocument | null>(null)
  const [documentPdf, setDocumentPdf] = useState<Blob | null>(null)
  const [previewUrl, setPreviewUrl] = useState('')
  const [documentError, setDocumentError] = useState('')
  const [state, setState] = useState<LoadState>('loading')
  const [busy, setBusy] = useState<string | null>(null)
  const [selectedPeriod, setSelectedPeriod] = useState('')
  const [layout, setLayout] = useState<'card' | 'table'>(() => {
    try { return sessionStorage.getItem(preferenceKey) === 'card' ? 'card' : 'table' } catch { return 'table' }
  })
  const setListLayout = (value: typeof layout) => {
    setLayout(value)
    try { sessionStorage.setItem(preferenceKey, value) } catch { /* The current layout still works in private mode. */ }
  }

  useEffect(() => {
    setState('loading')
    void essApi.payslips()
      .then(items => { setRows(items); setState('ready') })
      .catch(() => setState('error'))
  }, [user.email])
  useEffect(() => {
    window.dispatchEvent(new CustomEvent('ess:page-title', { detail: { section: 'Pay & tax', title: 'Payslips' } }))
  }, [])
  useEffect(() => {
    if (!documentPdf) { setPreviewUrl(''); return }
    const url = URL.createObjectURL(documentPdf)
    setPreviewUrl(url)
    return () => URL.revokeObjectURL(url)
  }, [documentPdf])
  const closeDocument = () => { setDocument(null); setDocumentPdf(null); setDocumentError('') }
  const periods = useMemo(() => Array.from(new Set(rows.map(row => row.payPeriod))).sort((a, b) => b.localeCompare(a)), [rows])
  const visibleRows = useMemo(() => selectedPeriod ? rows.filter(row => row.payPeriod === selectedPeriod) : rows, [rows, selectedPeriod])

  const fetchDocument = async (row: Payslip) => {
    setBusy(`view-${row.payRunId}`)
    setDocumentError('')
    try {
      const next = await essApi.payslipDocument(row.payRunId)
      setDocumentPdf(next.pdfPreferred ? await essApi.payslipPdf(next.payRunId) : null)
      setDocument(next)
    } catch (error) {
      setDocumentError(error instanceof Error ? error.message : 'Could not open the payslip.')
    } finally {
      setBusy(null)
    }
  }

  const downloadPayslip = async (value: PayslipDocument, pdf?: Blob | null) => {
    const name = value.fileName || `payslip-${value.payPeriod}`
    if (!value.pdfPreferred) return downloadHtmlPdf(value.html, name)
    const url = URL.createObjectURL(pdf ?? await essApi.payslipPdf(value.payRunId))
    const link = window.document.createElement('a')
    link.href = url
    link.download = name.replace(/\.(html|pdf)$/i, '') + '.pdf'
    link.click()
    window.setTimeout(() => URL.revokeObjectURL(url), 1000)
  }

  const downloadDocument = async (row: Payslip) => {
    setBusy(`download-${row.payRunId}`)
    setDocumentError('')
    try {
      const next = await essApi.payslipDocument(row.payRunId)
      await downloadPayslip(next)
    } catch (error) {
      setDocumentError(error instanceof Error ? error.message : 'Could not download the payslip.')
    } finally {
      setBusy(null)
    }
  }

  const downloadOpenDocument = async () => {
    if (!document) return
    setBusy(`modal-${document.payRunId}`)
    setDocumentError('')
    try {
      await downloadPayslip(document, documentPdf)
    } catch (error) {
      setDocumentError(error instanceof Error ? error.message : 'Could not download the payslip.')
    } finally {
      setBusy(null)
    }
  }
  const rowActions = (item: Payslip) => <div className="pay-actions">
    <button type="button" onClick={() => void fetchDocument(item)} disabled={busy !== null}>
      {!peopleHub && <EyeOutlined aria-hidden="true" />}{busy === `view-${item.payRunId}` ? 'Opening...' : 'View'}
    </button>
    <button type="button" className="secondary" onClick={() => void downloadDocument(item)} disabled={busy !== null}>
      {!peopleHub && <DownloadOutlined aria-hidden="true" />}{busy === `download-${item.payRunId}` ? 'Preparing...' : 'Download'}
    </button>
  </div>
  const periodFilter = <label className="pay-period-filter">
    <span>Pay month</span>
    <select value={selectedPeriod} onChange={event => setSelectedPeriod(event.target.value)}>
      <option value="">All available months</option>
      {periods.map(period => <option value={period} key={period}>{periodText(period)}</option>)}
    </select>
  </label>

  return (
    <section className="pay-workspace">
      {documentError && !document && <p role="alert">{documentError}</p>}
      {state === 'loading' && <div className="empty-work"><span>Loading payslips...</span></div>}
      {state === 'error' && <div className="empty-work"><b>Pay information is unavailable.</b><span>Contact payroll if you expect a payslip for a completed pay run.</span></div>}

      {state === 'ready' && (
        <>
          {peopleHub ? <div className="pay-filter-bar">{periodFilter}<small>{visibleRows.length} payslip{visibleRows.length === 1 ? '' : 's'} shown</small></div>
            : <ClassicPageActions>
              {periodFilter}
              <div className="pay-layout-switch" role="group" aria-label="Payslip layout">
                <button type="button" aria-pressed={layout === 'table'} onClick={() => setListLayout('table')}><TableOutlined aria-hidden="true" />Table</button>
                <button type="button" aria-pressed={layout === 'card'} onClick={() => setListLayout('card')}><AppstoreOutlined aria-hidden="true" />Cards</button>
              </div>
            </ClassicPageActions>}
          <div className="pay-table-card">
          {!peopleHub && visibleRows.length > 0 && <div className="pay-list-count" aria-live="polite">{visibleRows.length} payslip{visibleRows.length === 1 ? '' : 's'}</div>}
          {visibleRows.length ? (!peopleHub && layout === 'card' ? (
            <div className="pay-card-scroll" tabIndex={0} role="region" aria-label="Payslip cards">
              {visibleRows.map(item => <article className="pay-record-card" key={item.payRunId}>
                <header><div><h3>{periodText(item.payPeriod)}</h3><span>Pay date {dateText(item.payDate)}</span></div><span className="pay-status-pill">{item.paymentStatus || 'Pending'}</span></header>
                <dl>
                  <div><dt>Gross pay</dt><dd>{money(item.grossPay)}</dd></div>
                  <div><dt>Deductions</dt><dd>{money(item.statutoryDeductions + item.oneTimeDeductions)}</dd></div>
                  <div><dt>Net pay</dt><dd>{money(item.netPay)}</dd></div>
                </dl>
                <footer><span>{item.runStatus}</span>{rowActions(item)}</footer>
              </article>)}
            </div>
          ) : (
            <div className="pay-table-scroll" tabIndex={0} role="region" aria-label="Payslip table">
              <table className={`pay-table${peopleHub ? ' mobile-card-table' : ''}`}>
                <thead>
                  <tr>
                    <th>Pay period</th>
                    <th>Pay date</th>
                    <th>Gross pay</th>
                    <th>Deductions</th>
                    <th>Net pay</th>
                    <th>Payment</th>
                    <th>Run status</th>
                    <th>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {visibleRows.map(item => {
                    const deductions = item.statutoryDeductions + item.oneTimeDeductions
                    return (
                      <tr key={item.payRunId}>
                        <td data-label="Pay period"><div><b>{periodText(item.payPeriod)}</b><span>{item.payPeriod}</span></div></td>
                        <td data-label="Pay date">{dateText(item.payDate)}</td>
                        <td data-label="Gross pay">{money(item.grossPay)}</td>
                        <td data-label="Deductions">{money(deductions)}</td>
                        <td data-label="Net pay"><b>{money(item.netPay)}</b></td>
                        <td data-label="Payment"><span className="pay-status-pill">{item.paymentStatus || 'Pending'}</span></td>
                        <td data-label="Run status">{item.runStatus}</td>
                        <td data-label="Actions">
                          {rowActions(item)}
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          )) : (
            <div className="empty-work"><b>No payslips are available yet.</b><span>Your payslips appear here after payroll approves your pay run.</span></div>
          )}
          </div>
        </>
      )}

      {document && (
        <div className="ess-modal-backdrop" onClick={closeDocument}>
          <section className="ess-payslip-modal" role="dialog" aria-modal="true" aria-label={`Payslip ${periodText(document.payPeriod)}`} onClick={event => event.stopPropagation()}>
            <header>
              <div>
                <span className="eyebrow">Payslip</span>
                <h3>{periodText(document.payPeriod)}</h3>
                <p>{document.employeeCode}</p>
              </div>
              <button type="button" aria-label="Close payslip" onClick={closeDocument}>×</button>
            </header>
            {document.pdfPreferred
              ? previewUrl && <iframe title={`Payslip ${document.payPeriod}`} src={previewUrl} />
              : <iframe title={`Payslip ${document.payPeriod}`} srcDoc={document.html} />}
            {documentError && <p role="alert">{documentError}</p>}
            <button type="button" className="download-payslip" disabled={busy !== null} onClick={() => void downloadOpenDocument()}>
              {busy === `modal-${document.payRunId}` ? 'Preparing PDF...' : 'Download PDF'}
            </button>
          </section>
        </div>
      )}
    </section>
  )
}
