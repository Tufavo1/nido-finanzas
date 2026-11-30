import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { QueueItem } from './offlineQueue'
import { createOfflineQueue } from './offlineQueue'
import { saveOrQueueExpense } from './queueNotice'

const { insert, select } = vi.hoisted(() => ({ insert: vi.fn(), select: vi.fn() }))
vi.mock('./supabase', () => ({
  supabase: {
    auth: { getSession: async () => ({ data: { session: { user: { id: 'u1' }, access_token: 'sesion-sintetica' } } }) },
    from: () => ({ insert, select }),
  },
}))
vi.mock('./nativeBridge', () => ({ isNativeApp: () => false }))

const form = { id: '3f2b8c1e-0000-4000-8000-0000000000aa', amount: 100, note: 'Demo', spent_on: '2026-11-21', shared: false, paid_by: 'u1', category_id: 'c1' }
const offline = { status: 0, error: { message: 'Sin acceso al servidor' } }
const duplicate = { status: 409, error: { code: '23505', message: 'duplicate key value violates unique constraint "expenses_pkey"' } }

function setup(save = vi.fn(async (_items: QueueItem[]) => {}), maxItems = 500) {
  const queue = {
    ...createOfflineQueue({ store: { load: async () => [], save }, send: async () => ({ error: null }), maxItems }),
    requestSync: vi.fn(),
  }
  const notify = vi.fn()
  return { queue, notify, save }
}

describe('confirmación de guardado', () => {
  beforeEach(() => vi.resetAllMocks())

  it('solo confirma el pendiente luego de persistir y permite reusar el mismo UUID tras fallar', async () => {
    insert.mockImplementation(() => Object.assign(Promise.resolve(offline), { setHeader: vi.fn() }))
    const save = vi.fn(async (_items: QueueItem[]) => {}).mockRejectedValueOnce(new Error('disco lleno'))
    const { queue, notify } = setup(save)

    expect(await saveOrQueueExpense(queue, 'h1', 'u1', form, notify)).toBe('retry')
    expect(await queue.pending()).toEqual([])
    expect(notify.mock.calls.map(([message]) => message)).not.toEqual(expect.arrayContaining([expect.stringContaining('Pendiente de envío')]))

    expect(await saveOrQueueExpense(queue, 'h1', 'u1', form, notify)).toBe('queued')
    expect(save).toHaveBeenCalledTimes(2)
    expect((await queue.pending())[0]?.id).toBe(form.id)
    expect(notify).toHaveBeenLastCalledWith(expect.stringContaining('Pendiente de envío'), 'warn', expect.anything())
  })

  it('preserva el formulario cuando el servidor rechaza el gasto o se llena la cola', async () => {
    const { queue, notify, save } = setup(undefined, 0)
    insert.mockReturnValueOnce(Object.assign(Promise.resolve({ status: 400, error: { code: '23514', message: 'monto inválido' } }), { setHeader: vi.fn() }))
    expect(await saveOrQueueExpense(queue, 'h1', 'u1', form, notify)).toBe('rejected')
    expect(notify).not.toHaveBeenCalled()
    insert.mockReturnValueOnce(Object.assign(Promise.resolve(offline), { setHeader: vi.fn() }))
    expect(await saveOrQueueExpense(queue, 'h1', 'u1', form, notify)).toBe('retry')
    expect(save).not.toHaveBeenCalled()
    expect(notify).toHaveBeenCalledWith(expect.stringContaining('demasiados gastos'), 'error')
  })

  it('confirma el UUID previo solo cuando coinciden el movimiento y su autor', async () => {
    const { queue, notify } = setup()
    const setHeader = vi.fn()
    insert.mockImplementation(() => Object.assign(Promise.resolve(duplicate), { setHeader }))
    const saved = { ...form, created_by: 'u1', household_id: 'h1', payment_method: 'debito', card_debt_id: null }
    select.mockImplementation(() => ({
      eq: () => ({ maybeSingle: () => Object.assign(Promise.resolve({ status: 200, data: saved, error: null }), { setHeader }) }),
    }))

    expect(await saveOrQueueExpense(queue, 'h1', 'u1', form, notify)).toBe('saved')
    expect(await saveOrQueueExpense(queue, 'h1', 'u1', { ...form, amount: 200 }, notify)).toBe('conflict')
    expect(setHeader).toHaveBeenCalledWith('Authorization', 'Bearer sesion-sintetica')
    expect(await queue.pending()).toEqual([])
  })

  it('no deja que un borrador editado sustituya la versión original ya encolada', async () => {
    const { queue, notify } = setup()
    await queue.enqueue(form, 1)
    expect(await saveOrQueueExpense(queue, 'h1', 'u1', { ...form, amount: 200 }, notify, true)).toBe('conflict')
    expect(insert).not.toHaveBeenCalled()
    expect((await queue.pending())[0]?.payload.amount).toBe(100)
  })
})
