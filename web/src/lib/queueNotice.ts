// Copyright (c) 2026 Dinovance
import { EXPENSE_UUID, QueueStorageError, sameExpenseDraft, type QueueItem, type QueueOrigin, type QueuePayload } from './offlineQueue'
import type { ExpenseQueue } from './useExpenseQueue'
import type { Notify } from '../components/Toast'
import { isNativeApp } from './nativeBridge'
import { expenseRow } from './inbox'
import { insertExpenseRow } from './saveExpense'
import { logError } from './safeLog'
import { WEB_QUEUE_NOTICE } from './queuePresentation'

function showQueueFailure(queue: ExpenseQueue, notify: Notify, error: unknown): void {
  if (!queue.isActive()) return
  logError(error, 'expenseQueue')
  const title = error instanceof QueueStorageError && error.phase === 'read'
    ? 'No pudimos leer tus gastos pendientes'
    : 'No se pudo guardar el gasto en este dispositivo'
  notify(`${title}\nVuelve a intentarlo desde aquí.`, 'error')
}

export async function enqueueWithNotice(queue: ExpenseQueue, form: QueuePayload, notify: Notify, origin?: QueueOrigin): Promise<boolean> {
  try {
    const result = await queue.enqueue(form, Date.now(), origin)
    if (!queue.isActive()) return false
    if (result.ok) {
      const detail = isNativeApp()
        ? 'El gasto quedó en este teléfono y se enviará cuando vuelva internet.'
        : WEB_QUEUE_NOTICE
      notify(`Pendiente de envío\n${detail}`, 'warn', { label: 'Reintentar', onAction: () => queue.requestSync() })
    } else {
      const detail = result.reason === 'full'
        ? 'Hay demasiados gastos pendientes. Conéctate a internet y vuelve a intentarlo.'
        : 'No pudimos confirmar este movimiento con los datos enviados.'
      notify(`No se pudo guardar el gasto\n${detail}`, 'error')
    }
    return result.ok
  } catch (error) {
    showQueueFailure(queue, notify, error)
    return false
  }
}

/** El formulario y el borrador solo se cierran con confirmación del servidor o del almacén. */
export async function saveOrQueueExpense(
  queue: ExpenseQueue, householdId: string, meId: string, form: QueuePayload & { id: string }, notify: Notify,
  mayAlreadyBeQueued = false,
  captureId?: string,
  hadPreviousAttempt = false,
): Promise<'saved' | 'queued' | 'retry' | 'rejected' | 'conflict' | 'inactive'> {
  if (!queue.isActive()) return 'inactive'
  if (!EXPENSE_UUID.test(form.id) || queue.isRetired(form.id)) return 'rejected'
  if (mayAlreadyBeQueued) {
    let existing: QueueItem | undefined
    try {
      existing = (await queue.pending()).find((item) => item.id === form.id.toLowerCase())
    } catch (error) {
      showQueueFailure(queue, notify, error)
      return queue.isActive() ? 'retry' : 'inactive'
    }
    if (!queue.isActive()) return 'inactive'
    if (queue.isRetired(form.id)) return 'rejected'
    if (existing) {
      if (!sameExpenseDraft(existing.payload, form)) return 'conflict'
      return (await enqueueWithNotice(queue, form, notify)) ? 'queued' : 'retry'
    }
  }
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    const queued = await enqueueWithNotice(queue, form, notify, { uncertain: hadPreviousAttempt || !!captureId, captureId })
    return queue.isActive() ? (queued ? 'queued' : 'retry') : 'inactive'
  }
  const result = await insertExpenseRow(expenseRow(householdId, form.id, form, meId), { meId, isActive: queue.isActive })
  if (!queue.isActive()) return 'inactive'
  if (result.ok) return 'saved'
  if (result.conflict) return 'conflict'
  if (!result.transient) return 'rejected'
  const queued = await enqueueWithNotice(queue, form, notify, { uncertain: true, captureId })
  return queue.isActive() ? (queued ? 'queued' : 'retry') : 'inactive'
}
