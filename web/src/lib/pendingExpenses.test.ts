import { describe, expect, it, vi } from 'vitest'
import { createOfflineQueue, type QueueItem } from './offlineQueue'
import { createExpenseQueueScope } from './useExpenseQueue'
import { describeQueuedExpense } from './queuePresentation'
import { parseQueue } from './queueStore'

const original = { id: 'a5ae8c8e-0000-4000-8000-0000000000aa', amount: 100, note: 'Prueba', category_id: 'cat', paid_by: 'yo', shared: false, spent_on: '2026-11-20' }
const valid = { error: null, status: 201 }
const rejected = { error: { code: '23514', message: 'Detalle privado del servidor' }, status: 400 }
const network = { error: { message: 'timeout' }, status: 0 }

function storage() {
  let stored: QueueItem[] = []
  return { load: async () => structuredClone(stored), save: vi.fn(async (items: QueueItem[]) => { stored = structuredClone(items) }) }
}

describe('recuperación de gastos pendientes', () => {
  it('una corrección tras rechazo definitivo recibe UUID nuevo y permanece si el reenvío falla', async () => {
    const store = storage()
    const recorded = new Map<string, number>()
    const send = vi.fn(async ({ id, payload }: { id: string; payload: { amount: number } }) => {
      if (id === original.id) return rejected
      if (send.mock.calls.length === 2) return network
      recorded.set(id, payload.amount)
      return valid
    })
    const queue = createOfflineQueue({ store, send })
    await queue.enqueue(original, 1)
    await queue.flush()
    const [review] = await queue.pending()
    expect(describeQueuedExpense(review!, false)).toEqual({
      status: 'Requiere revisión', reason: 'El servidor rechazó los datos. Revisa el monto, la fecha y la categoría.', uncertain: false,
    })
    expect(await queue.correct(original.id, { ...original, amount: 200 })).toBe('changed')
    const [updated] = await queue.pending()
    expect(updated?.id).not.toBe(original.id)
    const reopened = createOfflineQueue({ store, send })
    await reopened.flush()
    const [stillPending] = await reopened.pending()
    expect(stillPending).toMatchObject({ id: updated?.id, payload: { amount: 200 }, reason: 'connection' })
    await reopened.flush()
    expect(await reopened.pending()).toEqual([])
    expect([...recorded]).toEqual([[updated?.id, 200]])
    expect(send.mock.calls.map(([item]) => item.id)).toEqual([original.id, updated?.id, updated?.id])
  })

  it('mantiene los datos y UUID cuando una respuesta perdida aún puede haber registrado el gasto', async () => {
    const send = vi.fn().mockResolvedValueOnce(network).mockResolvedValueOnce(rejected).mockResolvedValueOnce(valid)
    const queue = createOfflineQueue({ store: storage(), send, maxAttempts: 1 })
    await queue.enqueue(original, 1)
    await queue.flush()
    expect(await queue.correct(original.id, { ...original, amount: 200 })).toBe('uncertain')
    expect(await queue.retry(original.id)).toBe('changed')
    await queue.flush()
    expect(await queue.correct(original.id, { ...original, amount: 300 })).toBe('uncertain')
    expect(await queue.retry(original.id)).toBe('changed')
    await queue.flush()
    expect(send.mock.calls.map(([item]) => [item.id, item.payload.amount])).toEqual(Array.from({ length: 3 }, () => [original.id, 100]))
    expect(await queue.pending()).toEqual([])
  })

  it('conserva el gasto si no se puede retirar el borrador, y bloquea reingresos tras confirmar descarte', async () => {
    const removeCapture = vi.fn<(id: string) => Promise<void>>().mockRejectedValueOnce(new Error('almacén no disponible')).mockResolvedValue(undefined)
    const send = vi.fn(async () => valid)
    const queue = createOfflineQueue({ store: storage(), send, removeCapture })
    await queue.enqueue(original, 1, { captureId: 'captura' })
    await expect(queue.discard(original.id)).rejects.toThrow()
    expect(await queue.pending()).toHaveLength(1)
    expect(await queue.discard(original.id)).toBe('changed')
    expect(await queue.discard(original.id)).toBe('missing')
    expect(await queue.enqueue(original, 2)).toEqual({ ok: false, reason: 'retired' })
    expect(await queue.pending()).toEqual([])
    await queue.flush()
    expect(removeCapture).toHaveBeenLastCalledWith('captura')
    expect(send).not.toHaveBeenCalled()
  })

  it('expone el envío en curso e impide dobles reenvíos o descartar mientras se confirma', async () => {
    let resolve!: () => void
    const response = new Promise<typeof valid>((done) => { resolve = () => done(valid) })
    const send = vi.fn(() => response)
    const store = storage()
    const scope = createExpenseQueueScope((isActive) => createOfflineQueue({ store, send, isActive }),
      () => true, () => ({ afterSent: async () => {}, notify: () => {} }), () => false)
    scope.activate()
    const { queue } = scope
    await queue.enqueue(original, 1)
    const first = queue.retry(original.id)
    await expect(queue.retry(original.id)).resolves.toBe('sending')
    await expect(first).resolves.toBe('changed')
    await vi.waitFor(() => expect(queue.getView().sendingId).toBe(original.id))
    expect((await store.load())[0]?.delivery).toBe('uncertain')
    expect(await queue.discard(original.id)).toBe('sending')
    resolve()
    await vi.waitFor(() => expect(queue.getView().items).toEqual([]))
    expect(send).toHaveBeenCalledTimes(1)
    scope.deactivate()
  })

  it('lee las entradas anteriores con incertidumbre y sin exponer información técnica', () => {
    const { id, ...payload } = original
    const entries = parseQueue(JSON.stringify([{ id, payload, createdAt: 1, status: 'review', attempts: 1 }]))
    expect(describeQueuedExpense(entries[0]!, false)).toMatchObject({
      status: 'Requiere revisión', uncertain: true, reason: 'Este gasto quedó detenido en un envío anterior.',
    })
  })
})

it('pausa los envíos automáticos mientras está abierto el editor o la confirmación de descarte', async () => {
  const send = vi.fn(async () => valid)
  const queue = createOfflineQueue({ store: storage(), send })
  await queue.enqueue(original, 1)
  expect(await queue.hold(original.id)).toBe('changed')
  const background = await queue.flush()
  expect(background.sent).toEqual([])
  expect(send).not.toHaveBeenCalled()
  expect(await queue.pending()).toHaveLength(1)
  await queue.release(original.id)
  expect((await queue.flush()).sent).toEqual([original.id])
  expect(send).toHaveBeenCalledTimes(1)
})

it('Reenviar interrumpe la espera automática y conserva el UUID en el siguiente envío', async () => {
  const send = vi.fn().mockResolvedValueOnce(network).mockResolvedValueOnce(valid)
  const store = storage()
  const scope = createExpenseQueueScope((isActive) => createOfflineQueue({ store, send, isActive }),
    () => true, () => ({ afterSent: async () => {}, notify: () => {} }), () => false, { baseMs: 60_000 })
  scope.activate()
  try {
    const { queue } = scope
    await queue.enqueue(original, 1)
    queue.requestSync()
    await vi.waitFor(() => expect(queue.getView().items[0]?.reason).toBe('connection'))
    expect(await queue.retry(original.id)).toBe('changed')
    await vi.waitFor(() => expect(queue.getView().items).toEqual([]))
    expect(send.mock.calls.map(([item]) => item.id)).toEqual([original.id, original.id])
  } finally {
    scope.deactivate()
  }
})

it('un ciclo invalidado durante el retroceso no reenvía ni publica avisos', async () => {
  let awaken!: () => void
  const delay = new Promise<void>((resolve) => { awaken = resolve })
  const sleep = vi.fn(() => delay)
  const send = vi.fn(async () => network)
  const notify = vi.fn()
  const scope = createExpenseQueueScope((isActive) => createOfflineQueue({ store: storage(), send, isActive }),
    () => true, () => ({ afterSent: async () => {}, notify }), () => false, { sleep })
  scope.activate()
  await scope.queue.enqueue(original, 1)
  scope.queue.requestSync()
  await vi.waitFor(() => expect(sleep).toHaveBeenCalledOnce())
  scope.deactivate()
  awaken()
  await delay
  await Promise.resolve()
  expect(send).toHaveBeenCalledOnce()
  expect(notify).not.toHaveBeenCalled()
})
