// Copyright (c) 2026 Dinovance
import { EXPENSE_UUID, type QueueItem } from './offlineQueue'

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

function isItem(v: unknown): v is QueueItem {
  if (!isRecord(v) || !isRecord(v['payload'])) return false
  const p = v['payload']
  return (
    typeof v['id'] === 'string' && EXPENSE_UUID.test(v['id']) && typeof v['createdAt'] === 'number' && Number.isFinite(v['createdAt']) && Math.abs(v['createdAt']) <= 8_640_000_000_000_000 && Number.isSafeInteger(v['attempts']) && (v['status'] === 'pending' || v['status'] === 'review') &&
    (v['delivery'] === undefined || ['unsent', 'rejected', 'uncertain'].some((value) => value === v['delivery'])) &&
    (v['reason'] === undefined || ['category', 'validation', 'permission', 'conflict', 'connection', 'session'].some((value) => value === v['reason'])) &&
    (v['captureId'] === undefined || typeof v['captureId'] === 'string') &&
    Number.isFinite(p['amount']) && typeof p['note'] === 'string' && typeof p['spent_on'] === 'string' && typeof p['shared'] === 'boolean' && typeof p['paid_by'] === 'string' &&
    (p['category_id'] === null || typeof p['category_id'] === 'string') &&
    (p['paymentMethod'] === undefined || p['paymentMethod'] === 'debito' || p['paymentMethod'] === 'tarjeta') &&
    (p['cardDebtId'] == null || typeof p['cardDebtId'] === 'string')
  )
}

/** Un valor ilegible se conserva para que una escritura posterior no lo sustituya. */
export function parseQueue(raw: string | null | undefined): QueueItem[] {
  // Algunas versiones del puente Android omiten el campo si todavía no existe la cola.
  if (raw == null) return []
  const value: unknown = JSON.parse(raw)
  if (!Array.isArray(value) || !value.every(isItem) || new Set(value.map((item) => item.id.toLowerCase())).size !== value.length) {
    throw new Error('No se pudo leer la cola de gastos')
  }
  return value.map((item) => ({ ...item, id: item.id.toLowerCase() }))
}
