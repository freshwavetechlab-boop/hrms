import { useState, type ReactNode } from 'react'
import { Button, Dropdown } from 'antd'
import { DownOutlined, FileExcelOutlined, FileOutlined, FilePdfOutlined, FileTextOutlined, FileWordOutlined } from '@ant-design/icons'

export const tableExportFormats = ['excel', 'csv', 'txt', 'pdf', 'word'] as const
export type ExportFormat = typeof tableExportFormats[number]
const formatsInfo = {
  excel: { name: 'Excel', extension: 'xlsx', icon: <FileExcelOutlined style={{ color: '#15803d' }} /> },
  csv: { name: 'CSV', extension: 'csv', icon: <FileTextOutlined style={{ color: '#c2410c' }} /> },
  txt: { name: 'TXT', extension: 'txt', icon: <FileOutlined style={{ color: '#0284c7' }} /> },
  pdf: { name: 'PDF', extension: 'pdf', icon: <FilePdfOutlined style={{ color: '#dc2626' }} /> },
  word: { name: 'Word', extension: 'doc', icon: <FileWordOutlined style={{ color: '#2563eb' }} /> },
}

export default function ExportFormatButton<T extends ExportFormat>({ formats, disabled, wordExtension, excelToolbar, onExport }: {
  formats: readonly T[]; disabled?: boolean; wordExtension?: 'doc' | 'docx'; excelToolbar?: ReactNode; onExport: (format: T) => void
}) {
  const [selection, setSelection] = useState<T | undefined>()
  const format = selection && formats.includes(selection) ? selection : formats[0]
  if (!format) return null
  const { name, icon } = formatsInfo[format]
  return <>{format === 'excel' && excelToolbar}
    {formats.length === 1
      ? <Button className={`export-split-btn export-${format}`} icon={icon} disabled={disabled} onClick={() => onExport(format)}>Export {name}</Button>
      : <Dropdown.Button className={`export-split-btn export-${format}`} icon={<DownOutlined />} disabled={disabled}
        menu={{ selectedKeys: [format], items: formats.map(key => ({
          key, icon: formatsInfo[key].icon,
          label: `${key === 'txt' ? 'Text' : formatsInfo[key].name} (.${key === 'word' && wordExtension ? wordExtension : formatsInfo[key].extension})`,
        })), onClick: ({ key }) => {
          const next = formats.find(value => value === key)
          if (next) { setSelection(next); onExport(next) }
        } }} onClick={() => onExport(format)}>
        <span className="export-button-label">{icon} Export {name}</span>
      </Dropdown.Button>}
  </>
}
