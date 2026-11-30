// Copyright (c) 2026 Dinovance
import { restoreExpenseRow } from './backup'
import type { Expense } from './data'
import { draftExpenseId } from './draftExpenseId'
import { newId } from './idempotency'
import { insertExpenseRow } from './saveExpense'
import { supabase } from './supabase'
import type { Json } from './database.types'

export type DebtDest = ({ debtId: string } | { name: string; balance: number }) & { sharePayment?: boolean }

async function sessionToken(meId: string): Promise<string> {
  const { data, error } = await supabase.auth.getSession()
  if (error || data.session?.user.id !== meId) throw new Error('La sesión cambió')
  return data.session.access_token
}

function conversionRequest(key: string): string {
  try {
    const previous = localStorage.getItem(key)
    if (previous && draftExpenseId(previous) === previous) return previous
    const created = newId()
    localStorage.setItem(key, created)
    return created
  } catch {
    return draftExpenseId(key)
  }
}

function stateOf(data: Json): string | undefined {
  return data && typeof data === 'object' && !Array.isArray(data) && typeof data.state === 'string' ? data.state : undefined
}

/** La base lee el monto y realiza toda la conversión en una sola transacción. */
export async function convertExpenseInDb({ meId, expense, dest }: { meId: string; expense: Expense; dest: DebtDest }) {
  const input = {
    p_expense_id: expense.id,
    p_share_payment: dest.sharePayment === true,
    ...('debtId' in dest ? { p_debt_id: dest.debtId } : { p_new_name: dest.name.trim(), p_new_balance: dest.balance }),
  }
  const key = `contigo-conversion:${meId}:${draftExpenseId(JSON.stringify(input))}`
  const requestUuid = conversionRequest(key)
  const token = await sessionToken(meId)
  const result = await supabase.rpc('convert_expense_to_debt', { ...input, p_request_uuid: requestUuid })
    .setHeader('Authorization', `Bearer ${token}`)
  if (result.error) throw result.error
  await sessionToken(meId)
  if (stateOf(result.data) !== 'committed') throw new Error('La conversión no está vigente')
  return { requestUuid, key }
}

export async function undoExpenseInDb(meId: string, operation: { requestUuid: string; key: string }): Promise<void> {
  const token = await sessionToken(meId)
  const result = await supabase.rpc('undo_expense_to_debt', {
    p_request_uuid: operation.requestUuid,
    p_undo_request_uuid: draftExpenseId(`deshacer:${operation.requestUuid}`),
  }).setHeader('Authorization', `Bearer ${token}`)
  if (result.error) throw result.error
  await sessionToken(meId)
  if (stateOf(result.data) !== 'undone') throw new Error('El pago ya no se puede deshacer')
  try { localStorage.removeItem(operation.key) } catch { /* La reversión ya quedó en el servidor. */ }
}

/** Deshacer: devuelve el gasto tal cual era (mismo id, medio de pago y tarjeta; si se pasan las deudas y la tarjeta ya no está, sin tarjeta) */
export async function reinsertExpense(e: Expense, debts?: { id: string }[]): Promise<boolean> {
  const row = debts ? restoreExpenseRow(e, new Set(debts.map((d) => d.id))) : e
  return (await insertExpenseRow(row as never)).ok
}
