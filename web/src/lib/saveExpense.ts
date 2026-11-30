// Copyright (c) 2026 Dinovance
import { isAlreadySaved, isTransient, saveOnce } from './idempotency'
import type { WriteResult } from './idempotency'
import type { ExpenseRow } from './inbox'
import { supabase } from './supabase'

export interface InsertOutcome {
  ok: boolean
  /** Falla pasajera (sin red, servidor caído): conviene dejarlo en la cola y reintentar */
  transient: boolean
  conflict?: boolean
}

/** Una caída de red o un rechazo temporal permiten conservar el movimiento para reenviarlo. */
const recoverableExpense = (r: WriteResult): boolean => !!r.error && (
  isTransient(r) || (r.status === 0 && !r.error.code) || r.status === 429 || (r.status ?? 0) >= 500
)

export interface ExpenseSession {
  meId: string
  isActive(): boolean
}

const inactive: WriteResult = { status: 401, error: { message: 'La sesión cambió' } }

/** Un UUID repetido solo confirma el movimiento si coinciden los datos enviados. */
export async function writeExpenseOnce(row: ExpenseRow, owner?: ExpenseSession): Promise<WriteResult> {
  let token: string | undefined
  if (owner) {
    if (!owner.isActive()) return inactive
    const { data, error } = await supabase.auth.getSession()
    if (!owner.isActive()) return inactive
    if (error) return { status: error.status ?? 0, error: { message: error.message } }
    if (data.session?.user.id !== owner.meId) return inactive
    token = data.session.access_token
  }
  const insert = supabase.from('expenses').insert(row)
  if (token) insert.setHeader('Authorization', `Bearer ${token}`)
  const { status, error } = await insert
  if (!isAlreadySaved({ status, error })) return { status, error }
  if (owner && !owner.isActive()) return inactive
  const query = supabase.from('expenses')
    .select('created_by, household_id, category_id, amount, paid_by, shared, note, spent_on, payment_method, card_debt_id')
    .eq('id', row.id).maybeSingle()
  if (token) query.setHeader('Authorization', `Bearer ${token}`)
  const existing = await query
  if (existing.error) return { status: existing.status, error: existing.error }
  const saved = existing.data
  const matches = saved && (!owner || saved.created_by === owner.meId) && saved.household_id === row.household_id && saved.category_id === row.category_id &&
    saved.amount === row.amount && saved.paid_by === row.paid_by && saved.shared === row.shared &&
    (saved.note ?? '') === (row.note ?? '') && saved.spent_on === row.spent_on &&
    saved.payment_method === (row.payment_method ?? 'debito') && saved.card_debt_id === (row.card_debt_id ?? null)
  return matches ? { status: 200, error: null } : { status: 409, error: { message: 'El gasto ya existe con otros datos', code: 'EXPENSE_ID_CONFLICT' } }
}

/** Guarda un gasto con su id (reintenta fallas pasajeras; «ya existía» cuenta como guardado). */
export async function insertExpenseRow(row: ExpenseRow, owner?: ExpenseSession): Promise<InsertOutcome> {
  let last: WriteResult | undefined
  const r = await saveOnce(async () => {
    last = await writeExpenseOnce(row, owner)
    return last
  })
  return {
    ok: r.ok,
    transient: !r.ok && !!last && recoverableExpense(last),
    ...(r.error?.code === 'EXPENSE_ID_CONFLICT' ? { conflict: true } : {}),
  }
}

/** Deshacer: borra el gasto recién guardado. */
export async function deleteExpense(id: string): Promise<void> {
  const { error } = await supabase.from('expenses').delete().eq('id', id)
  if (error) throw error
}

/**
 * Borrado que exige haber borrado de verdad: con RLS, borrar una fila ajena (o ya borrada) NO da error, solo 0 filas.
 * Lo usa «Fue pago de una deuda»: si el gasto no se borro, la conversion debe fallar y retirar el pago (sin doble conteo).
 */
export async function deleteExpenseStrict(id: string): Promise<void> {
  const { data, error } = await supabase.from('expenses').delete().eq('id', id).select('id')
  if (error) throw error
  if (!data || data.length !== 1) throw new Error('El gasto no se borró')
}
