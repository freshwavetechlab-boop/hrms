import { MailOutlined } from '@ant-design/icons'
import { interviewEmailLabel } from '../../services/interviewDelivery'
import './InterviewCandidateEmail.css'

export default function InterviewCandidateEmail({ row }: { row: Parameters<typeof interviewEmailLabel>[0] }) {
  const email = interviewEmailLabel(row)
  return <span className="recruitment-q-interview-email" title={email}>
    <MailOutlined aria-hidden="true" /><bdi>{email}</bdi>
  </span>
}
