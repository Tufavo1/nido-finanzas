// Copyright (c) 2026 Dinovance
import { useEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import type { DebtLite } from '../lib/debtMatch'
import Spin from './Spin'
import { todayISO, money } from '../lib/format'
import { digitsOnly } from '../lib/ui'
import { captureReviewBlocker } from '../lib/capturePresentation'
import { confirmBlocker } from '../lib/confirmForm'
import { resolveSpentOn } from '../lib/register'
import { haptic } from '../lib/haptics'
import type { ExpenseDraft } from '../lib/candidates'
import type { Tables } from '../lib/database.types'
import { markDirty } from '../lib/dirtyForms'
import { sameExpenseDraft } from '../lib/offlineQueue'
import { logError } from '../lib/safeLog'
import { isLowTotal, purchaseLabel, totalBlocker, totalHint } from '../lib/installments'
import type { InstallmentInfo } from '../lib/installments'

interface Props {
  /** Borrador ya armado por el módulo de candidatos (monto, comercio, categoría sugerida, compartido) */
  draft: ExpenseDraft
  categories: Pick<Tables<'categories'>, 'id' | 'name'>[]
  members: Pick<Tables<'members'>, 'user_id' | 'display_name'>[]
  /** Compra en cuotas detectada (null = gasto normal) */
  installment?: InstallmentInfo | null
  /** Guarda el gasto; si falla, lanza el error y la pantalla lo muestra sin perder lo escrito */
  ambiguousAmount?: boolean
  merchant?: string | null
  cards?: DebtLite[]
  onConfirm: (d: ExpenseDraft, remember: boolean) => Promise<void>
  /** Descarta el borrador (el botón atrás lo conserva en la cola) */
  onDiscard: () => void
}

/** «Confirmar gasto»: todo viene precargado; la persona corrige lo que haga falta y toca Confirmar. */
export default function ConfirmExpense({ draft, categories, members, installment = null, ambiguousAmount, merchant, cards = [], onConfirm, onDiscard }: Props) {
  const [form, setForm] = useState(draft)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [confirmedLow, setConfirmedLow] = useState(false)
  const [confirmedAmount, setConfirmedAmount] = useState(false)
  const [scope, setScope] = useState('')
  const [remember, setRemember] = useState(false)
  const running = useRef(false)
  const paidBy = scope === 'personal' ? draft.paid_by : form.paid_by
  const availableCards = cards.filter((card) => !card.owner_id || card.owner_id === paidBy)
  const dirty = scope !== '' || remember || confirmedAmount || busy || !sameExpenseDraft(form, draft)
  useEffect(() => dirty ? markDirty('confirm-expense') : undefined, [dirty])
  const needsTotal = installment?.kind === 'NO_TOTAL'
  const low = needsTotal && isLowTotal(installment, form.amount)
  // Si solo se conoce la cuota, el total es obligatorio y se revisa antes que lo demás
  const hasCard = availableCards.some((card) => card.id === form.cardDebtId)
  const blocker = (needsTotal ? totalBlocker(installment, form.amount, confirmedLow) : null)
    ?? captureReviewBlocker({ ambiguousAmount: !!ambiguousAmount, confirmedAmount, requiresCard: !!installment, hasCard, scope })
    ?? (!resolveSpentOn(form.spent_on, todayISO()) ? 'Indica una fecha válida.' : null)
    ?? confirmBlocker({ amount: form.amount, note: form.note, categoryId: form.category_id, paidBy: form.paid_by }, members.map((m) => m.user_id))
  const set = <K extends keyof ExpenseDraft>(k: K, v: ExpenseDraft[K]) => setForm((f) => ({ ...f, [k]: v }))

  async function submit(e: FormEvent) {
    e.preventDefault()
    if (blocker || running.current) return
    running.current = true
    setBusy(true)
    setError(null)
    try {
      await onConfirm({ ...form, shared: scope === 'shared', paid_by: paidBy, ...(form.paymentMethod === 'tarjeta' ? { cardDebtId: hasCard ? form.cardDebtId : null } : {}) }, remember)
      haptic('success')
    } catch (err) {
      logError(err, 'ConfirmExpense')
      haptic('error')
      setError('No pudimos guardar el gasto. Revisa tu conexión y vuelve a intentarlo: no perdiste nada de lo que escribiste.')
    } finally {
      running.current = false
      setBusy(false)
    }
  }

  return (
    <main className="screen">
      <h1 className="title">Confirmar gasto</h1>
      <p className="muted">Lo detectamos en un aviso de tu banco. Revisa que esté bien y confirma.</p>
      <form className="card stack" onSubmit={(e) => void submit(e)} aria-describedby={error ? 'confirm-error' : undefined}>
        {installment && (
          <p className="muted" role="note">
            {needsTotal && installment.value ? totalHint(installment.value) : purchaseLabel(installment, form.amount)}
          </p>
        )}
        {!needsTotal && (
          <div className="amount big num" aria-live="polite">
            {money(form.amount)}
          </div>
        )}
        <div className="field">
          <label htmlFor="cf-amount">{needsTotal ? 'Total de la compra, en pesos' : 'Monto en pesos'}</label>
          <input id="cf-amount" className="input" inputMode="numeric" autoComplete="off" value={form.amount || ''} onChange={(e) => {
              set('amount', Number(digitsOnly(e.target.value)))
              setConfirmedLow(false)
              setConfirmedAmount(false)
            }}
          />
        </div>
        {ambiguousAmount && (
          <label className="row"><input type="checkbox" checked={confirmedAmount} onChange={(e) => setConfirmedAmount(e.target.checked)} /> Confirmo que este es el monto correcto</label>
        )}
        {low && (
          <label className="row">
            <input type="checkbox" checked={confirmedLow} onChange={(e) => setConfirmedLow(e.target.checked)} />
            <span>El total es correcto aunque sea menor que las cuotas juntas</span>
          </label>
        )}
        <div className="field">
          <label htmlFor="cf-note">Comercio o detalle</label>
          <input id="cf-note" className="input" autoComplete="off" value={form.note} onChange={(e) => set('note', e.target.value)} />
        </div>
        <div className="field">
          <label htmlFor="cf-cat">Categoría</label>
          <select id="cf-cat" className="input" value={form.category_id ?? ''} onChange={(e) => set('category_id', e.target.value || null)}>
            <option value="">Elige una categoría</option>
            {categories.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        </div>
        <label className="field">Fecha del gasto
          <input type="date" className="input" value={form.spent_on} max={todayISO()} onChange={(e) => set('spent_on', e.target.value)} />
        </label>
        {merchant && form.category_id && (
          <label className="row"><input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} /> Recordar esta categoría para este comercio</label>
        )}
        <label className="field">Alcance del gasto
          <select className="input" value={scope} onChange={(e) => setScope(e.target.value)}>
            <option value="">Elige el alcance</option>
            <option value="personal">Personal</option>
            <option value="shared">Compartido</option>
          </select>
        </label>
        {scope === 'shared' && members.length > 1 && (
          <div className="field">
            <label htmlFor="cf-paid">Quién pagó</label>
            <select id="cf-paid" className="input" value={form.paid_by} onChange={(e) => set('paid_by', e.target.value)}>
              {members.map((m) => (
                <option key={m.user_id} value={m.user_id}>
                  {m.display_name}
                </option>
              ))}
            </select>
          </div>
        )}
        {form.paymentMethod === 'tarjeta' && (
          <label className="field">Tarjeta
            <select className="input" value={availableCards.some((card) => card.id === form.cardDebtId) ? form.cardDebtId ?? '' : ''} onChange={(e) => set('cardDebtId', e.target.value || null)}>
              <option value="">{installment ? 'Elige la tarjeta' : 'Sin asociar'}</option>
              {availableCards.map((card) => <option key={card.id} value={card.id}>{card.name}</option>)}
            </select>
            {installment && availableCards.length === 0 && <span className="muted">Agrega una tarjeta en Deudas y vuelve a este movimiento.</span>}
          </label>
        )}
        {error && (
          <p id="confirm-error" role="alert" className="error">
            {error}
          </p>
        )}
        {blocker && <span className="line-help">{blocker}</span>}
        <button type="submit" className="btn" disabled={blocker !== null || busy}>
          {busy ? <Spin label="Guardando…" /> : 'Confirmar gasto'}
        </button>
        <button type="button" className="btn ghost" disabled={busy} onClick={onDiscard}>
          Ahora no
        </button>
      </form>
    </main>
  )
}
