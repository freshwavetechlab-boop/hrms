import { useEffect, useRef, type ReactNode } from 'react'
import { CheckOutlined, ClockCircleOutlined, DownOutlined, ExclamationOutlined, LoadingOutlined, PauseCircleOutlined, PlayCircleOutlined, SafetyCertificateOutlined, TeamOutlined } from '@ant-design/icons'
import './RegularRunJourney.css'
import { WorkspaceIcon } from '../theme/WorkspaceTheme'

export type JourneyStep = {
  id: string
  title: string
  detail: string
  state: 'done' | 'active' | 'blocked' | 'warning' | 'pending'
  completedWithWarnings?: boolean
  content?: ReactNode
}

type JourneyMetric = {
  label: string
  value: string
  kind?: 'employees' | 'gross' | 'net'
  hint?: string
  unavailable?: boolean
}

type Props = {
  title: string
  subtitle: string
  status: 'loading' | 'ready' | 'running' | 'blocked' | 'review' | 'approval' | 'approved'
  statusLabel?: string
  runPhase?: keyof typeof runPhases
  preparation?: boolean
  steps: JourneyStep[]
  resumeAt?: { runId: number; stepId: string }
  action?: ReactNode
  notice?: ReactNode
  savedActions?: ReactNode
  savedNotice?: ReactNode
  employeeSelection?: ReactNode
  monthlyProgress?: ReactNode
  metrics: JourneyMetric[]
  children?: ReactNode
}

const statusLabels: Record<Props['status'], string> = {
  loading: 'Loading payroll data',
  ready: 'Ready to begin',
  running: 'Payroll in progress',
  blocked: 'Action required',
  review: 'Ready for review',
  approval: 'Awaiting approval',
  approved: 'Payroll approved',
}

const stepLabels: Record<JourneyStep['state'], string> = {
  done: 'Complete', active: 'In progress', blocked: 'Blocked', warning: 'Review', pending: 'Not started',
}

const hasCompletedWarning = (step: JourneyStep) => step.state === 'warning' && step.completedWithWarnings === true
const stepLabel = (step: JourneyStep) => hasCompletedWarning(step) ? 'Complete with warnings' : stepLabels[step.state]

function StepIcon({ state, index }: { state: JourneyStep['state']; index: number }) {
  if (state === 'done') return <CheckOutlined />
  if (state === 'active') return <LoadingOutlined spin />
  if (state === 'blocked' || state === 'warning') return <ExclamationOutlined />
  return <span>{index + 1}</span>
}

const runPhases = { submit: 'Submit request', queue: 'Queue payroll', calculate: 'Calculate pay', review: 'Load review' }

export default function RegularRunJourney({ title, subtitle, status, statusLabel, runPhase, preparation = false, steps, resumeAt, action, notice, savedActions, savedNotice, employeeSelection, monthlyProgress, metrics, children }: Props) {
  const resumeStep = useRef<HTMLDetailsElement>(null)
  const { runId, stepId } = resumeAt ?? {}
  useEffect(() => {
    if (runId && stepId) resumeStep.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [runId, stepId])
  const completed = steps.filter(step => step.state === 'done' || hasCompletedWarning(step)).length
  const percentage = steps.length ? Math.round(completed / steps.length * 100) : 0
  const running = status === 'running'
  const phases = Object.entries(runPhases)
  const phaseIndex = Object.keys(runPhases).indexOf(runPhase ?? 'submit')
  const blockedAt = steps.find(step => step.state === 'blocked')
  const Icon = status === 'loading' ? LoadingOutlined : status === 'running' ? PauseCircleOutlined
    : status === 'approved' ? SafetyCertificateOutlined : status === 'blocked' ? ExclamationOutlined : status === 'approval' ? ClockCircleOutlined : PlayCircleOutlined

  return <section className={`regular-journey regular-journey--${status}`} aria-label="Payroll run workspace">
    <div className="regular-journey-layout">
      <div className="regular-journey-main">
        <section className={`regular-journey-hero${monthlyProgress ? ' has-monthly-progress' : ''}`} aria-label="Current payroll status">
          <div className="regular-journey-hero-main">
            <div className="regular-journey-heading">
              <span className="regular-journey-run-icon" aria-hidden="true"><Icon key={status} spin={status === 'loading'} /></span>
              <div className="regular-journey-heading-copy">
                <span className="regular-journey-status" role="status" aria-live="polite"><span aria-hidden="true" />{statusLabel || statusLabels[status]}</span>
                <h2>{title}</h2>
                <p>{subtitle}</p>
                {savedNotice && <div className="regular-journey-saved-notice">{savedNotice}</div>}
              </div>
            </div>
            {savedActions && <div className="regular-journey-saved-actions" role="group" aria-label="Saved payroll actions">{savedActions}</div>}
            {employeeSelection && <div className="regular-journey-selection">{employeeSelection}</div>}
            {(notice || action) && <div className={`regular-journey-acknowledgment is-${status}`}>
              {notice && <div className="regular-journey-notice">{notice}</div>}
              {action && <div className="regular-journey-next-action">{action}</div>}
            </div>}
          </div>
          {monthlyProgress}
          {(running || (!preparation && steps.length > 0)) && <section className="regular-workflow-strip" aria-label="Payroll workflow">
            <div className="regular-journey-progress-copy" role="status">
              <strong>{running ? statusLabel || statusLabels.running : 'Payroll workflow'}</strong>
              {running ? <span>Step <b>{phaseIndex + 1} of {phases.length}</b> · {phaseIndex} complete</span> : <>
                {blockedAt && <span className="regular-workflow-blocked">Blocked · {blockedAt.title}</span>}
                <span>{completed} of {steps.length} checks complete <b>· {percentage}%</b></span>
              </>}
            </div>
            {running
              ? <ol className="regular-workflow-running" aria-label="Payroll calculation steps">
                  {phases.map(([key, label], index) => <li key={key} className={index < phaseIndex ? 'is-done' : undefined}
                    aria-current={index === phaseIndex ? 'step' : undefined}>
                    <span>{index < phaseIndex ? <CheckOutlined aria-label="Complete" /> : index + 1}</span>{label}
                  </li>)}
                </ol>
              : <div className="regular-journey-progress" role="progressbar" aria-label="Payroll checks"
                aria-valuemin={0} aria-valuemax={steps.length} aria-valuenow={completed} aria-valuetext={`${completed} of ${steps.length} checks complete`}>
                {steps.map(step => <span key={step.id} className={`regular-journey-segment is-${hasCompletedWarning(step) ? 'done' : step.state}`} title={`${step.title}: ${stepLabel(step)}`} />)}
              </div>}
          </section>}
        </section>

        <section className="regular-journey-checklist" aria-label="Payroll checklist">
          <div className="regular-journey-checklist-heading"><h3>{preparation ? 'Before you run' : 'Run checklist'}</h3><span>{preparation ? 'Saved inputs only' : 'Check. Review. Approve.'}</span></div>
          <div className="regular-journey-steps">
            {steps.map((step, index) => <details key={`${step.id}:${step.state}`} ref={step.id === stepId ? resumeStep : undefined} className={`regular-journey-step is-${step.state}`} open={step.state === 'active' || step.state === 'blocked'}>
              <summary>
                <span className="regular-journey-step-icon" aria-hidden="true"><StepIcon state={step.state} index={index} /></span>
                <span className="regular-journey-step-copy"><strong>{step.title}</strong><span>{step.detail}</span></span>
                <span className="regular-journey-step-state">{preparation && step.state === 'done' ? 'Ready' : stepLabel(step)}</span>
                <DownOutlined className="regular-journey-step-chevron" aria-hidden="true" />
              </summary>
              <div className="regular-journey-step-content">{step.content || <p>{step.detail}</p>}</div>
            </details>)}
          </div>
        </section>
      </div>

      <aside className="regular-journey-sidebar" aria-label="Payroll summary and runs">
        {metrics.length > 0 && <section className="regular-journey-metrics" aria-label="Payroll totals">
          <h3>At a glance</h3>
          <dl>{metrics.map(metric => <div key={metric.label} className={`regular-journey-metric${metric.kind ? ` is-${metric.kind}` : ''}${metric.unavailable ? ' is-unavailable' : ''}`}>
            <dt>
              {metric.kind && <span className="regular-journey-metric-icon" aria-hidden="true">
                <WorkspaceIcon icon={metric.kind === 'employees' ? 'employees' : metric.kind === 'gross' ? 'payslip' : 'money'}>
                  {metric.kind === 'employees' ? <TeamOutlined /> : '₹'}
                </WorkspaceIcon>
              </span>}
              {metric.label}
            </dt>
            <dd className="regular-journey-metric-value">{metric.value}</dd>
            {metric.hint && <dd className="regular-journey-metric-hint">{metric.hint}</dd>}
          </div>)}</dl>
        </section>}
        {children && <div className="regular-journey-sidebar-content">{children}</div>}
      </aside>
    </div>
  </section>
}
