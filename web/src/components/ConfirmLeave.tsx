// Copyright (c) 2026 Dinovance
import Modal from './Modal'

/** «¿Salir sin guardar?»: aparece con el botón atrás de Android cuando hay cambios sin guardar (RF-11). */
export default function ConfirmLeave({ onStay, onLeave, message, leavesSession = false }: { onStay: () => void; onLeave: () => void; message?: string; leavesSession?: boolean }) {
  return (
    <Modal onClose={onStay} label={message ? "Confirmar salida" : "Salir sin guardar"}>
      <div className="stack picker">
        <h2 className="perm-title">{leavesSession ? '¿Cerrar sesión?' : message ? '¿Quieres salir de esta vista?' : '¿Salir sin guardar?'}</h2>
        <p className="muted">{message ?? 'Lo que escribiste se va a perder.'}</p>
        <button type="button" className="btn" onClick={onStay}>
          Seguir aquí
        </button>
        <button type="button" className="btn danger" onClick={onLeave}>
          {leavesSession ? 'Cerrar sesión' : message ? 'Continuar' : 'Salir sin guardar'}
        </button>
      </div>
    </Modal>
  )
}
