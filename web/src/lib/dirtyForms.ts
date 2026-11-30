// Copyright (c) 2026 Dinovance
// Formularios con cambios sin guardar: el botón atrás de Android pide confirmar antes de perderlos (RF-11).

const dirty = new Set<symbol>()
const listeners = new Set<() => void>()

function notify() {
  for (const listener of listeners) listener()
}

export function subscribeDirty(listener: () => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

/** Marca un formulario como «con cambios»; devuelve la función que lo marca como limpio. */
export function markDirty(name: string): () => void {
  const token = Symbol(name)
  dirty.add(token)
  notify()
  return () => { if (dirty.delete(token)) notify() }
}

export const isDirty = (): boolean => dirty.size > 0
