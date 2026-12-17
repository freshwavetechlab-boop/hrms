import { useLayoutEffect, useState } from 'react'

// Give each portal an owned node so remounts and slot changes can remove its
// complete DOM subtree without clearing other controls in the shared slot.
export function useOwnedPortalTarget(target: HTMLElement | null) {
  const [container, setContainer] = useState<HTMLElement | null>(null)
  useLayoutEffect(() => {
    if (!target) { setContainer(null); return }
    const host = document.createElement('span')
    host.style.display = 'contents'
    target.append(host)
    setContainer(host)
    return () => host.remove()
  }, [target])
  return target && container?.parentElement === target ? container : null
}
