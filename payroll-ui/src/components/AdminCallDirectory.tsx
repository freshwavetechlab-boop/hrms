import { useEffect, useState } from 'react'
import { Alert, Input, List, Modal } from 'antd'
import { getJsonResult } from '../services/apiClient'
import { SupportCallButton } from '../shared/SupportCall'

type AdminContact = { id: number; name: string }

export default function AdminCallDirectory({ onClose }: { onClose: () => void }) {
  const [search, setSearch] = useState('')
  const [people, setPeople] = useState<AdminContact[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  useEffect(() => {
    const controller = new AbortController()
    const timer = window.setTimeout(async () => {
      const result = await getJsonResult<AdminContact[]>('/api/communications/admin-calls/users?q=' + encodeURIComponent(search.trim()),
        [], { signal: controller.signal, loader: false })
      if (controller.signal.aborted) return
      setPeople(result.data)
      setError(result.error)
      setLoading(false)
    }, 220)
    return () => { controller.abort(); window.clearTimeout(timer) }
  }, [search])
  return <Modal open title="Call an admin" footer={null} onCancel={onClose} centered>
    <Input autoFocus allowClear aria-label="Search admin users" placeholder="Search by name or user ID" maxLength={150}
      value={search} onChange={e => { setError(''); setLoading(true); setPeople([]); setSearch(e.target.value) }} />
    {error ? <Alert showIcon type="error" message={error} /> :
      <List style={{ maxHeight: '55dvh', overflow: 'auto' }} loading={loading} dataSource={people}
        locale={{ emptyText: 'No matching admins' }} rowKey="id" renderItem={user => <List.Item>
          <span style={{ overflowWrap: 'anywhere' }}>{user.name} <small>#{user.id}</small></span>
          <SupportCallButton adminId={user.id} employee={user.name} onMinimize={onClose} />
        </List.Item>} />}
    {people.length === 50 && <small>Showing 50 users. Refine your search to find others.</small>}
  </Modal>
}
