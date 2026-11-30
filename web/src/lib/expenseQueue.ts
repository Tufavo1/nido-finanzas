// Copyright (c) 2026 Dinovance
import { createOfflineQueue } from './offlineQueue'
import type { OfflineQueue, QueueItem, QueueStore } from './offlineQueue'
import { ContigoNative, isNativeApp } from './nativeBridge'
import { expenseRow } from './inbox'
import { parseQueue } from './queueStore'
import { enqueueNative } from './nativeSerial'
import { writeExpenseOnce } from './saveExpense'

/** En la app la cola vive en el almacén cifrado del teléfono; en la web solo en memoria (no se guarda nada en el navegador). */
function createStore(householdId: string, isActive: () => boolean): QueueStore {
  if (!isNativeApp()) {
    let items: QueueItem[] = []
    return { load: async () => items, save: async (next) => void (items = next) }
  }
  const key = `queue-${householdId}`
  function whileActive<T>(operation: () => Promise<T>): Promise<T> {
    return enqueueNative(async () => {
      if (!isActive()) throw new Error('La cola de gastos ya no está activa')
      return operation()
    })
  }
  return {
    load: () => whileActive(async () => parseQueue((await ContigoNative.secureGet({ key })).value)),
    save: (items) => whileActive(() => ContigoNative.secureSet({ key, value: JSON.stringify(items) })),
  }
}

/** Cola de gastos sin enviar: cada uno lleva su id idempotente, así reenviar nunca lo duplica. */
export function createExpenseQueue(householdId: string, meId: string, isActive: () => boolean): OfflineQueue {
  return createOfflineQueue({
    store: createStore(householdId, isActive),
    isActive,
    ...(isNativeApp() ? {
      removeCapture: (id: string) => enqueueNative(async () => {
        if (!isActive()) throw new Error('La cola de gastos ya no está activa')
        await ContigoNative.removeDraft({ id })
      }),
    } : {}),
    send: async ({ id, payload }) => {
      if (!Number.isInteger(payload.amount) || payload.amount < 1 || payload.amount >= 10_000_000_000) {
        return { error: { message: 'Monto fuera de rango', code: '23514' } }
      }
      if (!payload.category_id) return { error: { message: 'Falta la categoría', code: '23502' } }
      return writeExpenseOnce(expenseRow(householdId, id, payload, meId), { meId, isActive })
    },
  })
}
