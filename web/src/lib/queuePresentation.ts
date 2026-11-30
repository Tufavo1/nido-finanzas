import { mayHaveArrived, type QueueItem, type QueueReason } from './offlineQueue'

export const WEB_QUEUE_NOTICE = 'Los gastos pendientes se mantienen mientras esta pestaña siga abierta. Si la recargas o la cierras, se perderá lo que aún no se haya enviado.'

const reasons: Record<QueueReason, string> = {
  category: 'Falta una categoría válida. Elige una para este gasto.',
  validation: 'El servidor rechazó los datos. Revisa el monto, la fecha y la categoría.',
  permission: 'El destino ya no está disponible o tu cuenta no puede guardar allí.',
  conflict: 'Hay un gasto con ese identificador y otros datos. Revisa tus gastos antes de volver a registrarlo.',
  connection: 'No pudimos confirmar el envío. Reintenta cuando vuelva la conexión.',
  session: 'Necesitas una sesión activa para enviar este gasto.',
}

export function describeQueuedExpense(item: QueueItem, sending: boolean) {
  return {
    status: sending ? 'Enviando' : item.status === 'review' ? 'Requiere revisión' : 'Pendiente de envío',
    reason: sending ? 'Estamos esperando la confirmación del servidor.' : item.reason ? reasons[item.reason]
      : item.status === 'review' ? 'Este gasto quedó detenido en un envío anterior.' : 'Se enviará cuando haya conexión.',
    uncertain: mayHaveArrived(item),
  }
}
