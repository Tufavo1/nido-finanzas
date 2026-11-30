import { useEffect, useSyncExternalStore } from 'react'
import { isDirty, subscribeDirty } from './dirtyForms'
import type { ExpenseQueue } from './useExpenseQueue'

export function installBeforeUnload(target: Window, hasChanges: () => boolean): () => void {
  function beforeUnload(event: BeforeUnloadEvent) {
    if (!hasChanges()) return
    event.preventDefault()
    event.returnValue = ''
  }
  target.addEventListener('beforeunload', beforeUnload)
  return () => target.removeEventListener('beforeunload', beforeUnload)
}

export function useBrowserLeaveWarning(web: boolean, waiting: boolean, queue: ExpenseQueue): void {
  const dirty = useSyncExternalStore(subscribeDirty, isDirty, () => false)
  useEffect(() => {
    if (!web || (!waiting && !dirty)) return
    return installBeforeUnload(window, () => {
      if (!queue.isActive()) return false
      const { items, sendingId } = queue.getView()
      return isDirty() || items.length > 0 || sendingId !== null
    })
  }, [web, waiting, dirty, queue])
}
