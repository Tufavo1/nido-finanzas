// Copyright (c) 2026 Dinovance
import { toAppError, type AppErrorKind } from './appError'
import type { ExpenseDraft } from './candidates'
import { isAlreadySaved, newId, type WriteResult } from './idempotency'

export type QueuePayload = ExpenseDraft & { id?: string }
export type QueueReason = 'category' | 'validation' | 'permission' | 'conflict' | 'connection' | 'session'
export type DeliveryState = 'unsent' | 'rejected' | 'uncertain'
export interface QueueOrigin { uncertain?: boolean; captureId?: string }
export interface QueueView { items: readonly QueueItem[]; sendingId: string | null; unreadable: boolean; loaded: boolean }
export type QueueChange = 'changed' | 'missing' | 'sending' | 'uncertain'

export interface QueueItem {
  /** Identificador idempotente (newId), el mismo en cada reintento */
  id: string
  payload: ExpenseDraft
  createdAt: number
  attempts: number
  /** 'review': no se reintenta (error de validación o demasiados intentos) */
  status: 'pending' | 'review'
  reason?: QueueReason
  delivery?: DeliveryState
  captureId?: string
}

/** Persistencia inyectable (en la app: almacén cifrado). */
export interface QueueStore {
  load(): Promise<QueueItem[]>
  save(items: QueueItem[]): Promise<void>
}

export class QueueStorageError extends Error {
  readonly phase: 'read' | 'write'

  constructor(phase: 'read' | 'write', cause: unknown) {
    super(phase === 'read' ? 'No se pudo leer la cola de gastos' : 'No se pudo escribir la cola de gastos', { cause })
    this.phase = phase
  }
}

export interface OfflineQueueOptions {
  store: QueueStore
  /** Envía un gasto con su id; devuelve el resultado de la base (error.code 23505 = ya existía) */
  send: (item: { id: string; payload: ExpenseDraft }) => Promise<WriteResult>
  isActive?: () => boolean
  removeCapture?: (id: string) => Promise<unknown>
  maxItems?: number
  maxAttempts?: number
}

export type EnqueueResult = { ok: true; id: string } | { ok: false; reason: 'full' | 'invalid-id' | 'different-payload' | 'retired' }
export interface FlushResult { sent: string[]; review: string[]; remaining: number; needsLogin?: boolean }

export interface OfflineQueue {
  enqueue(payload: QueuePayload, now: number, origin?: QueueOrigin): Promise<EnqueueResult>
  pending(): Promise<QueueItem[]>
  flush(): Promise<FlushResult>
  isActive(): boolean
  isRetired(id: string): boolean
  getView(): QueueView
  subscribe(listener: () => void): () => void
  hold(id: string): Promise<QueueChange>
  release(id: string): Promise<void>
  correct(id: string, payload: ExpenseDraft): Promise<QueueChange>
  retry(id: string): Promise<QueueChange>
  discard(id: string): Promise<QueueChange>
}

export const EXPENSE_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

export const DEFAULT_MAX_ITEMS = 500
export const DEFAULT_MAX_ATTEMPTS = 5

type Outcome = 'sent' | 'review' | 'retry' | 'needs-login'

/** El reintento no arregla estos errores: la persona debe revisarlos. */
const REVIEW_KINDS: ReadonlySet<AppErrorKind> = new Set(['VALIDATION', 'FORBIDDEN', 'NOT_FOUND', 'CONFLICT'])
const LOGIN_KINDS: ReadonlySet<AppErrorKind> = new Set(['UNAUTHORIZED', 'SESSION_EXPIRED'])

function outcomeOf(result: WriteResult): Outcome {
  if (!result.error || isAlreadySaved(result)) return 'sent'
  const kind = toAppError({ status: result.status, error: result.error }).kind
  if (LOGIN_KINDS.has(kind)) return 'needs-login'
  return REVIEW_KINDS.has(kind) ? 'review' : 'retry'
}

function reasonOf(result: WriteResult, outcome: Outcome): QueueReason {
  if (result.error?.code === '23502') return 'category'
  if (outcome === 'needs-login') return 'session'
  const kind = toAppError(result).kind
  if (kind === 'VALIDATION') return 'validation'
  if (kind === 'FORBIDDEN' || kind === 'NOT_FOUND') return 'permission'
  return kind === 'CONFLICT' ? 'conflict' : 'connection'
}

export const mayHaveArrived = (item: QueueItem): boolean => item.delivery === undefined || item.delivery === 'uncertain'

export function sameExpenseDraft(a: ExpenseDraft, b: ExpenseDraft): boolean {
  return a.amount === b.amount && a.note === b.note && a.spent_on === b.spent_on &&
    a.shared === b.shared && a.paid_by === b.paid_by && a.category_id === b.category_id &&
    (a.paymentMethod ?? 'debito') === (b.paymentMethod ?? 'debito') &&
    (a.cardDebtId ?? null) === (b.cardDebtId ?? null)
}

export function createOfflineQueue(o: OfflineQueueOptions): OfflineQueue {
  const maxItems = o.maxItems ?? DEFAULT_MAX_ITEMS
  const maxAttempts = o.maxAttempts ?? DEFAULT_MAX_ATTEMPTS
  const isActive = o.isActive ?? (() => true)
  let items: QueueItem[] | null = null
  let operations = Promise.resolve()
  let flushing: Promise<FlushResult> | null = null
  let view: QueueView = { items: [], sendingId: null, unreadable: false, loaded: false }
  let priorityId: string | null = null
  const listeners = new Set<() => void>()
  const retired = new Set<string>()
  const held = new Set<string>()

  function publish(update: Partial<QueueView>) {
    if (!isActive()) return
    view = { ...view, ...update }
    for (const listener of listeners) listener()
  }

  function assertActive() {
    if (!isActive()) throw new Error('La cola de gastos ya no está activa')
  }

  function serial<T>(operation: (list: QueueItem[]) => T | Promise<T>): Promise<T> {
    const run = operations.then(async () => {
      assertActive()
      if (items === null) {
        try {
          items = await o.store.load()
          publish({ items, unreadable: false, loaded: true })
        } catch (error) {
          publish({ unreadable: true })
          throw new QueueStorageError('read', error)
        }
      }
      assertActive()
      return operation(items)
    })
    operations = run.then(() => undefined, () => undefined)
    return run
  }

  async function persist(next: QueueItem[]) {
    assertActive()
    try {
      await o.store.save(next)
    } catch (error) {
      throw new QueueStorageError('write', error)
    }
    assertActive()
    items = next
    publish({ items: next })
  }

  function enqueue({ id: givenId, ...payload }: QueuePayload, now: number, origin?: QueueOrigin): Promise<EnqueueResult> {
    return serial(async (list) => {
      if (givenId !== undefined && !EXPENSE_UUID.test(givenId)) return { ok: false, reason: 'invalid-id' }
      const id = givenId?.toLowerCase() ?? newId()
      if (retired.has(id)) return { ok: false, reason: 'retired' }
      const existing = list.find((item) => item.id === id)
      if (existing) return sameExpenseDraft(existing.payload, payload)
        ? { ok: true, id }
        : { ok: false, reason: 'different-payload' }
      if (list.length >= maxItems) return { ok: false, reason: 'full' }
      await persist([...list, {
        id, payload, createdAt: now, attempts: 0, status: 'pending',
        delivery: origin?.uncertain ? 'uncertain' : 'unsent', captureId: origin?.captureId,
      }])
      return { ok: true, id }
    })
  }

  function change(id: string, kind: 'correct' | 'retry' | 'discard', payload?: ExpenseDraft): Promise<QueueChange> {
    return serial(async (list) => {
      const item = list.find((entry) => entry.id === id)
      if (!item) return 'missing'
      if (view.sendingId === id) return 'sending'
      const changedPayload = payload !== undefined && !sameExpenseDraft(item.payload, payload)
      if (changedPayload && mayHaveArrived(item)) return 'uncertain'
      if ((kind === 'discard' || changedPayload) && o.removeCapture) {
        await o.removeCapture(item.captureId ?? item.id)
      }
      if (kind === 'discard') {
        await persist(list.filter((entry) => entry.id !== id))
        retired.add(id)
      } else {
        const next: QueueItem = changedPayload
          ? { ...item, id: newId(), payload: payload!, delivery: 'unsent', status: 'pending', reason: undefined, attempts: 0 }
          : { ...item, status: 'pending', reason: undefined, attempts: 0 }
        await persist(list.map((entry) => entry.id === id ? next : entry))
        if (changedPayload) retired.add(id)
        priorityId = next.id
      }
      held.delete(id)
      return 'changed'
    })
  }

  function nextToSend() {
    return serial(async (list) => {
      const pending = list.filter((entry) => entry.status === 'pending' && !held.has(entry.id))
      const item = pending.find((entry) => entry.id === priorityId) ?? pending.sort((a, b) => a.createdAt - b.createdAt)[0]
      if (!item) return null
      priorityId = null
      // Si el proceso muere durante HTTP, el próximo arranque conserva la incertidumbre.
      if (!mayHaveArrived(item)) {
        await persist(list.map((entry) => entry.id === item.id ? { ...entry, delivery: 'uncertain' } : entry))
      }
      publish({ sendingId: item.id })
      return item
    })
  }

  function settle(item: QueueItem, response: WriteResult, result: FlushResult): Promise<boolean> {
    return serial(async (list) => {
      const outcome = outcomeOf(response)
      const id = item.id
      if (outcome === 'sent') {
        await persist(list.filter((entry) => entry.id !== id))
        result.sent.push(id)
      } else {
        const reason = reasonOf(response, outcome)
        const attempts = item.attempts + (outcome === 'needs-login' ? 0 : 1)
        const status = outcome === 'review' || attempts >= maxAttempts ? 'review' : 'pending'
        const code = response.error?.code ?? ''
        const rejected = outcome === 'needs-login' || outcome === 'review' && /^(22|23|42501$)/.test(code)
        const delivery = rejected && !mayHaveArrived(item) ? 'rejected' : 'uncertain'
        await persist(list.map((entry) => entry.id === id ? { ...entry, attempts, status, reason, delivery } : entry))
        if (status === 'review') result.review.push(id)
        if (outcome === 'needs-login') result.needsLogin = true
      }
      return outcome === 'retry' || outcome === 'needs-login'
    })
  }

  async function run(): Promise<FlushResult> {
    const result: FlushResult = { sent: [], review: [], remaining: 0 }
    for (;;) {
      const item = await nextToSend()
      if (!item) break
      try {
        assertActive()
        const response = await o.send({ id: item.id, payload: item.payload }).catch(() => ({ status: 0, error: { message: 'Envío sin confirmar' } }))
        if (await settle(item, response, result)) break
      } finally {
        publish({ sendingId: null })
      }
    }
    result.remaining = await serial((list) => list.filter((item) => item.status === 'pending' && !held.has(item.id)).length)
    return result
  }

  return {
    enqueue,
    isRetired: (id) => retired.has(id.toLowerCase()),
    getView: () => view,
    subscribe(listener) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    hold: (id) => serial((list) => {
      if (!list.some((entry) => entry.id === id)) return 'missing'
      if (view.sendingId === id || held.has(id)) return 'sending'
      held.add(id)
      return 'changed'
    }),
    release: (id) => serial(() => { held.delete(id) }),
    correct: (id, payload) => change(id, 'correct', payload),
    retry: (id) => change(id, 'retry'),
    discard: (id) => change(id, 'discard'),
    pending: () => serial((list) => structuredClone(list)),
    flush: () => (flushing ??= run().finally(() => (flushing = null))),
    isActive,
  }
}

/** Espera antes del intento número `attempts` (1 = primero): se duplica y nunca pasa del tope. */
export function retryDelayMs(attempts: number, baseMs = 2_000, capMs = 300_000): number {
  return Math.min(capMs, baseMs * 2 ** Math.max(0, attempts - 1))
}

export interface DrainOptions {
  isActive?: () => boolean
  /** Rondas máximas antes de rendirse hasta el próximo arranque o regreso de la red */
  maxRounds?: number
  sleep?: (ms: number) => Promise<void>
  baseMs?: number
  capMs?: number
}

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

/** Vacía la cola reintentando con retroceso exponencial y tope mientras queden pendientes que avancen. */
export async function drainWithBackoff(queue: OfflineQueue, o: DrainOptions = {}): Promise<FlushResult> {
  const sleep = o.sleep ?? defaultSleep
  const maxRounds = o.maxRounds ?? DEFAULT_MAX_ATTEMPTS
  let last = await queue.flush()
  for (let round = 1; round < maxRounds && last.remaining > 0 && !last.needsLogin && (o.isActive?.() ?? true); round++) {
    await sleep(retryDelayMs(round, o.baseMs, o.capMs))
    if (o.isActive && !o.isActive()) break
    const next = await queue.flush()
    last = { sent: [...last.sent, ...next.sent], review: [...last.review, ...next.review], remaining: next.remaining, ...(next.needsLogin ? { needsLogin: true } : {}) }
  }
  return last
}
