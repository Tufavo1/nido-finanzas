import { useEffect, useRef, useState, type FormEvent } from 'react'
import Modal from './Modal'
import { money, todayISO } from '../lib/format'
import { confirmBlocker } from '../lib/confirmForm'
import { resolveSpentOn } from '../lib/register'
import { markDirty } from '../lib/dirtyForms'
import { sameExpenseDraft, type QueueChange, type QueueItem, type QueueView } from '../lib/offlineQueue'
import { describeQueuedExpense, WEB_QUEUE_NOTICE } from '../lib/queuePresentation'
import type { ExpenseQueue } from '../lib/useExpenseQueue'
import type { DebtLite } from '../lib/debtMatch'
import type { ExpenseDraft } from '../lib/candidates'

interface Fields {
  categories: { id: string; name: string }[]
  members: { user_id: string; display_name: string }[]
  cards: DebtLite[]
  meId: string
}

const messages: Record<Exclude<QueueChange, 'changed'>, string> = {
  missing: 'Este gasto ya salió de la cola. Revisa tus gastos.',
  sending: 'Espera a que termine el envío para cambiar este gasto.',
  uncertain: 'Puede que el envío anterior haya llegado. Solo puedes reenviar los mismos datos. Revisa tus gastos antes de anotarlo de nuevo.',
}

function Editor({ item, fields, busy, notice, onClose, onCorrect }: {
  item: QueueItem
  fields: Fields
  busy: boolean
  notice: string
  onClose: () => void
  onCorrect: (form: ExpenseDraft) => Promise<boolean>
}) {
  const [form, setForm] = useState({ ...item.payload })
  const [closing, setClosing] = useState(false)
  const { categories, members, cards, meId } = fields
  const changed = !sameExpenseDraft(form, item.payload)
  useEffect(() => changed ? markDirty('pending-expense') : undefined, [changed])

  const status = describeQueuedExpense(item, false)
  const update = (patch: Partial<ExpenseDraft>) => setForm((previous) => ({ ...previous, ...patch }))
  const invalidCategory = !categories.some((category) => category.id === form.category_id)
  const availableCards = cards.filter((card) => card.owner_id == null || card.owner_id === form.paid_by)
  const invalidCard = form.paymentMethod === 'tarjeta' && !!form.cardDebtId && !availableCards.some((card) => card.id === form.cardDebtId)
  const blocker = (categories.length === 0 ? 'Conéctate para cargar las categorías y corregir el gasto.' : null) ?? confirmBlocker({
    amount: form.amount, note: form.note, categoryId: invalidCategory ? null : form.category_id, paidBy: form.paid_by,
  }, members.map((member) => member.user_id))
    ?? (form.amount >= 10_000_000_000 ? 'El monto es demasiado alto.' : null)
    ?? (!form.spent_on || !resolveSpentOn(form.spent_on, todayISO()) ? 'Indica una fecha válida.' : null)
    ?? (invalidCard ? 'Elige una tarjeta disponible o déjala sin asociar.' : null)

  function close() {
    if (busy) return
    if (closing) setClosing(false)
    else if (changed) setClosing(true)
    else onClose()
  }

  async function submit(event: FormEvent) {
    event.preventDefault()
    if (blocker || busy) return
    if (await onCorrect({ ...form, note: form.note.trim() })) onClose()
  }

  return (
    <Modal label="Corregir gasto pendiente" onClose={close}>
      {closing ? (
        <div className="stack">
          <h2>¿Cerrar sin guardar la corrección?</h2>
          <p>El gasto seguirá pendiente con sus datos anteriores.</p>
          <button type="button" className="btn" onClick={() => setClosing(false)}>Seguir editando</button>
          <button type="button" className="btn ghost" onClick={onClose}>Cerrar sin guardar</button>
        </div>
      ) : (
        <form className="stack" onSubmit={(event) => void submit(event)}>
          <h2>Corregir gasto pendiente</h2>
          <p>{status.reason}</p>
          <fieldset disabled={busy || status.uncertain} className="stack">
            <label className="field">Monto en pesos
              <input className="input" type="number" inputMode="numeric" min="1" step="1" value={form.amount || ''} onChange={(e) => update({ amount: Number(e.target.value) })} />
            </label>
            <label className="field">Comercio o detalle
              <input className="input" maxLength={120} value={form.note} onChange={(e) => update({ note: e.target.value })} />
            </label>
            <label className="field">Fecha del gasto
              <input className="input" type="date" max={todayISO()} value={form.spent_on} onChange={(e) => update({ spent_on: e.target.value })} />
            </label>
            <label className="field">Categoría
              <select className="input" value={invalidCategory ? '' : form.category_id ?? ''} onChange={(e) => update({ category_id: e.target.value || null })}>
                <option value="">{form.category_id ? 'Categoría ya no disponible' : 'Elige una categoría'}</option>
                {categories.map((category) => <option key={category.id} value={category.id}>{category.name}</option>)}
              </select>
            </label>
            <label className="row">
              <input type="checkbox" checked={form.shared} onChange={(e) => update({ shared: e.target.checked, paid_by: e.target.checked ? form.paid_by : meId })} />
              Gasto compartido
            </label>
            {form.shared && (
              <label className="field">Quién pagó
                <select className="input" value={form.paid_by} onChange={(e) => update({ paid_by: e.target.value })}>
                  {!members.some((member) => member.user_id === form.paid_by) && <option value={form.paid_by}>Elige quién pagó</option>}
                  {members.map((member) => <option key={member.user_id} value={member.user_id}>{member.display_name}</option>)}
                </select>
              </label>
            )}
            <label className="field">Medio de pago
              <select className="input" value={form.paymentMethod ?? 'debito'} onChange={(e) => update({
                paymentMethod: e.target.value === 'tarjeta' ? 'tarjeta' : 'debito',
                cardDebtId: null,
              })}>
                <option value="debito">Débito o efectivo</option>
                <option value="tarjeta">Tarjeta de crédito</option>
              </select>
            </label>
            {form.paymentMethod === 'tarjeta' && (
              <label className="field">Tarjeta asociada
                <select className="input" value={form.cardDebtId ?? ''} onChange={(e) => update({ cardDebtId: e.target.value || null })}>
                  <option value="">Sin asociar</option>
                  {invalidCard && <option value={form.cardDebtId ?? ''}>Tarjeta ya no disponible</option>}
                  {availableCards.map((card) => <option key={card.id} value={card.id}>{card.name}</option>)}
                </select>
              </label>
            )}
          </fieldset>
          {(status.uncertain || blocker) && <p className="muted">{status.uncertain ? messages.uncertain : blocker}</p>}
          {notice && <p role="status">{notice}</p>}
          <button type="submit" className="btn" disabled={busy || status.uncertain || blocker !== null}>Guardar y reenviar</button>
          <button type="button" className="btn ghost" disabled={busy} onClick={close}>Cerrar</button>
        </form>
      )}
    </Modal>
  )
}

export default function PendingExpenses({ queue, view, fields, web }: {
  queue: ExpenseQueue
  view: QueueView
  fields: Fields
  web: boolean
}) {
  const [editing, setEditing] = useState<string | null>(null)
  const [discarding, setDiscarding] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('')
  const running = useRef(false)
  const mounted = useRef(false)
  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])
  const editItem = view.items.find((item) => item.id === editing)
  const discardItem = view.items.find((item) => item.id === discarding)
  const heldId = editing ?? discarding
  useEffect(() => {
    if (!heldId) return
    return () => { if (queue.isActive()) void queue.release(heldId).catch(() => {}) }
  }, [heldId, queue])

  async function act(operation: () => Promise<QueueChange>): Promise<boolean> {
    if (running.current || !queue.isActive()) return false
    running.current = true
    setBusy(true)
    setNotice('')
    try {
      const result = await operation()
      if (!queue.isActive()) return false
      if (mounted.current && result !== 'changed') setNotice(messages[result])
      return result === 'changed'
    } catch {
      if (mounted.current && queue.isActive()) setNotice('No pudimos guardar el cambio. Vuelve a intentarlo.')
      return false
    } finally {
      running.current = false
      if (mounted.current && queue.isActive()) setBusy(false)
    }
  }

  async function open(id: string, show: (id: string) => void) {
    if (!await act(() => queue.hold(id))) return
    if (mounted.current && queue.isActive()) show(id)
    else if (queue.isActive()) await queue.release(id).catch(() => {})
  }

  return (
    <section className="card stack" aria-labelledby="pending-title">
      <h2 id="pending-title">Gastos pendientes</h2>
      {web && <p className="muted">{WEB_QUEUE_NOTICE}</p>}
      {view.unreadable && (
        <div className="stack">
          <p role="alert">No pudimos leer tus gastos pendientes.</p>
          <button type="button" className="btn ghost" onClick={() => queue.requestSync(true)}>Volver a intentar</button>
        </div>
      )}
      {!view.unreadable && view.items.length === 0 && <p className="muted">No tienes gastos pendientes.</p>}
      {notice && <p role="status">{notice}</p>}
      <ul className="stack tight">
        {view.items.map((item) => {
          const sending = view.sendingId === item.id
          const info = describeQueuedExpense(item, sending)
          return (
            <li key={item.id} className="card stack tight">
              <div className="row between"><strong>{item.payload.note || 'Gasto sin detalle'}</strong><span className="num">{money(item.payload.amount)}</span></div>
              <strong>{sending ? info.status : item.status === 'review' ? 'Necesita revisión' : 'Por enviar'}</strong>
              <span className="muted small-text">{item.payload.spent_on}{item.payload.paymentMethod === 'tarjeta' && ' · Tarjeta de crédito'}</span>
              <p className="muted small-text">{info.reason}</p>
              <time className="muted small-text" dateTime={new Date(item.createdAt).toISOString()}>
                En cola desde {new Date(item.createdAt).toLocaleString('es-CL')}
              </time>
              <div className="row">
                <button type="button" className="btn ghost small" disabled={busy || sending} onClick={() => void open(item.id, setEditing)}>Corregir</button>
                <button type="button" className="btn ghost small" disabled={busy || sending} onClick={() => void act(() => queue.retry(item.id))}>Reenviar</button>
                <button type="button" className="btn ghost small" disabled={busy || sending} onClick={() => void open(item.id, setDiscarding)}>Descartar</button>
              </div>
            </li>
          )
        })}
      </ul>
      {editItem && <Editor key={editItem.id} item={editItem} fields={fields} busy={busy || view.sendingId === editItem.id}
        notice={notice} onClose={() => setEditing(null)} onCorrect={(form) => act(() => queue.correct(editItem.id, form))} />}
      {discardItem && (
        <Modal label="Descartar gasto pendiente" onClose={() => { if (!busy) setDiscarding(null) }}>
          <div className="stack">
            <h2>¿Descartar este gasto pendiente?</h2>
            <p>Se quitará de la cola y no se volverá a enviar. Si venía de un aviso bancario, se quitará también el borrador asociado.</p>
            {describeQueuedExpense(discardItem, false).uncertain && <p>Si un intento anterior ya llegó al servidor, el gasto seguirá en tus gastos.</p>}
            {!describeQueuedExpense(discardItem, false).uncertain && <p>El gasto no se registrará.</p>}
            {notice && <p role="status">{notice}</p>}
            <button type="button" className="btn" disabled={busy} onClick={() => setDiscarding(null)}>Conservar gasto</button>
            <button type="button" className="btn danger" disabled={busy || view.sendingId === discardItem.id}
              onClick={() => void act(() => queue.discard(discardItem.id)).then((ok) => { if (ok) setDiscarding(null) })}>Confirmar descarte</button>
          </div>
        </Modal>
      )}
    </section>
  )
}
