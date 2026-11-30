import { installmentCase } from './installments'
import type { AutoSavedItem, NativeDraft } from './nativeBridge'

export function describeCapture(d: NativeDraft, failed = false) {
  const installment = installmentCase(d)
  const routed = d.kind === 'TRANSFER_OUT' || d.kind === 'DEBT_PAYMENT'
  const reasons = [
    d.syncRejected && 'El servidor rechazó el envío. Revisa los datos antes de intentar de nuevo.',
    failed && !d.syncRejected && 'No pudimos confirmar el guardado. Revisa los datos e inténtalo de nuevo.',
    d.ambiguousAmount && 'El aviso trae más de un monto. Confirma el monto correcto.',
    installment === 'NO_TOTAL' && 'Falta el total de la compra.',
    (installment === 'NO_TOTAL' || installment === 'TOTAL') && 'Confirma qué tarjeta usaste para la compra en cuotas.',
    installment === 'PRIOR_CHARGE' && 'Revisa si esta cuota pertenece a una compra ya anotada.',
    !d.merchant && d.kind === 'EXPENSE' && 'Falta el nombre del comercio.',
    d.staleDate && 'El aviso llegó con una fecha anterior. Revisa la fecha detectada.',
    routed && 'Confirma cómo registrar este movimiento.',
  ].filter(Boolean)
  return {
    status: d.syncRejected || failed ? 'Necesita revisión' : d.status === 'CONFIRMED' && reasons.length === 0
      ? 'Por enviar' : reasons.length || d.possibleDuplicate ? 'Por confirmar' : 'Detectado',
    reasons,
  }
}

export const autoCaptureStatus = (item: Pick<AutoSavedItem, 'status' | 'synced'>) =>
  item.status === 'rejected' ? 'Necesita revisión' : item.synced ? 'Guardado' : 'Por enviar'

export function captureReviewBlocker(input: {
  ambiguousAmount: boolean
  confirmedAmount: boolean
  requiresCard: boolean
  hasCard: boolean
  scope: string
}): string | null {
  if (input.ambiguousAmount && !input.confirmedAmount) return 'Confirma el monto correcto del aviso.'
  if (input.requiresCard && !input.hasCard) return 'Elige la tarjeta de esta compra en cuotas.'
  if (input.scope !== 'personal' && input.scope !== 'shared') return 'Elige el alcance del gasto: personal o compartido.'
  return null
}
