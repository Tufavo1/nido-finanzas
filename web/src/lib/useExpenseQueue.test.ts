import { describe, expect, it, vi } from 'vitest'
import { createOfflineQueue, type QueueItem } from './offlineQueue'
import type { WriteResult } from './idempotency'
import { createExpenseQueueScope } from './useExpenseQueue'

const draft = { id: '3f2b8c1e-0000-4000-8000-0000000000aa', amount: 100, note: 'Demo', spent_on: '2026-11-21', shared: true, paid_by: 'u1', category_id: 'c1' }

function setup() {
  let owner = true
  let saved: QueueItem[] = []
  let respond!: (value: WriteResult) => void
  let started!: () => void
  const sending = new Promise<void>((resolve) => { started = resolve })
  const response = new Promise<WriteResult>((resolve) => { respond = resolve })
  const send = vi.fn(() => { started(); return response })
  const store = {
    load: async () => structuredClone(saved),
    save: vi.fn(async (items: QueueItem[]) => { saved = structuredClone(items) }),
  }
  const callbacks = { afterSent: vi.fn(async () => {}), notify: vi.fn() }
  const scope = createExpenseQueueScope(
    (isActive) => createOfflineQueue({ store, send, isActive }),
    () => owner,
    () => callbacks,
    () => false,
  )
  scope.activate()
  return { ...scope, store, callbacks, send, sending, respond, switchOwner: () => { owner = false; saved = [] } }
}

describe('ciclo de envío', () => {
  it('comparte un solo envío y aviso al coincidir los tres disparadores', async () => {
    const { queue, sending, respond, send, callbacks } = setup()
    await queue.enqueue(draft, 1)
    queue.requestSync()
    await sending
    queue.requestSync()
    queue.requestSync()
    respond({ error: null })
    await vi.waitFor(() => expect(callbacks.notify).toHaveBeenCalledTimes(1))
    expect(send).toHaveBeenCalledTimes(1)
    expect(await queue.pending()).toEqual([])
  })

  it.each(['cambio de dueño', 'desmontaje'])('no escribe ni avisa tras %s durante HTTP', async (reason) => {
    const { queue, store, sending, respond, send, callbacks, switchOwner, deactivate } = setup()
    await queue.enqueue(draft, 1)
    queue.requestSync()
    await sending
    const activeFlush = queue.flush()
    const writesBeforeInvalidation = store.save.mock.calls.length
    if (reason === 'cambio de dueño') switchOwner()
    else deactivate()
    queue.requestSync()
    respond({ error: null })
    await expect(activeFlush).rejects.toThrow('ya no está activa')
    expect(send).toHaveBeenCalledTimes(1)
    expect(store.save).toHaveBeenCalledTimes(writesBeforeInvalidation)
    expect(callbacks.afterSent).not.toHaveBeenCalled()
    expect(callbacks.notify).not.toHaveBeenCalled()
  })
})
