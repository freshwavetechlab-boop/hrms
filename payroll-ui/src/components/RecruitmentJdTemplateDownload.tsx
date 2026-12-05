import { DownloadOutlined } from '@ant-design/icons'
import { Button } from 'antd'

export default function RecruitmentJdTemplateDownload() {
  return <Button icon={<DownloadOutlined />} href={`${import.meta.env.BASE_URL}assets/jd-template.docx`} download="JD Template.docx">
    Download JD template
  </Button>
}
