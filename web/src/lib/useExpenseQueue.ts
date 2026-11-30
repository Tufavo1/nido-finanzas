// Copyright (c) 2026 Dinovance
import { useEffect, useLayoutEffect, useMemo, useRef, useSyncExternalStore } from 'react'
import { createExpenseQueue } from './expenseQueue'
import { drainWithBackoff, type DrainOptions, type OfflineQueue } from './offlineQueue'
import { currentGeneration } from './nativeSerial'
import { useAppResume } from './useAppResume'
import type { Notify } from '../components/Toast'
import { logError } from './safeLog'

export interface ExpenseQueue extends OfflineQueue {
  requestSync(immediate?: boolean): void
}

export function createExpenseQueueScope(
  createQueue: (isActive: () => boolean) => OfflineQueue,
  isOwnerCurrent: () => boolean,
  callbacks: () => { afterSent: () => Promise<void>; notify: Notify },
  online: () => boolean,
  drainOptions?: DrainOptions,
) {
  let activation: object | null = null
  let draining: object | null = null
  let requested = false
  let wake: (() => void) | null = null
  const changing = new Set<string>()
  const isActive = () => activation !== null && isOwnerCurrent()
  const queue = createQueue(isActive)

  function sleep(ms: number): Promise<void> {
    return new Promise((resolve) => {
      const timer = setTimeout(done, ms)
      function done() {
        clearTimeout(timer)
        if (wake === done) wake = null
        resolve()
      }
      wake = done
    })
  }

  async function changeAndSend(id: string, operation: () => ReturnType<OfflineQueue['retry']>) {
    if (changing.has(id)) return 'sending' as const
    changing.add(id)
    try {
      const result = await operation()
      if (result === 'changed') requestSync(true)
      return result
    } finally {
      changing.delete(id)
    }
  }

  function requestSync(immediate = false) {
    const cycle = activation
    if (!cycle || !isActive()) return
    requested = true
    if (draining === cycle) {
      if (immediate) wake?.()
      return
    }
    draining = cycle
    const activeCycle = () => activation === cycle && isActive()
    void (async () => {
      while (requested && activeCycle()) {
        requested = false
        const r = await drainWithBackoff(queue, { sleep, ...drainOptions, isActive: activeCycle })
        if (!activeCycle()) return
        if (r.sent.length > 0) {
          await callbacks().afterSent()
          if (!activeCycle()) return
          const detail = r.sent.length === 1 ? 'Se envió un gasto pendiente.' : `Se enviaron ${r.sent.length} gastos pendientes.`
          callbacks().notify(`Gastos enviados\n${detail}`, 'success')
        }
        if (r.review.length > 0) callbacks().notify('Un gasto necesita revisión\nAbre Pendientes para ver el motivo y decidir qué hacer.', 'warn')
      }
    })().catch((e: unknown) => {
      if (activeCycle()) logError(e, 'useExpenseQueue')
    }).finally(() => {
      if (draining === cycle) {
        draining = null
        if (requested && activeCycle()) requestSync()
      }
    })
  }

  const exposed: ExpenseQueue = {
    ...queue,
    async enqueue(payload, now, origin) {
      const result = await queue.enqueue(payload, now, origin)
      if (result.ok && online()) requestSync()
      return result
    },
    async release(id) {
      await queue.release(id)
      if (online()) requestSync()
    },
    retry: (id) => changeAndSend(id, () => queue.retry(id)),
    correct: (id, payload) => changeAndSend(id, () => queue.correct(id, payload)),
    requestSync,
  }
  return {
    queue: exposed,
    activate() { activation = {} },
    deactivate() { activation = null; requested = false; wake?.() },
  }
}

/** Una cola por dueño y un solo ciclo para el envío manual, la red y el primer plano. */
export function useExpenseQueue(householdId: string, meId: string, afterSent: () => Promise<void>, notify: Notify): ExpenseQueue {
  const callbacks = useRef({ afterSent, notify })
  useLayoutEffect(() => {
    callbacks.current = { afterSent, notify }
  }, [afterSent, notify])

  const generation = currentGeneration()
  const scope = useMemo(() => createExpenseQueueScope(
    (isActive) => createExpenseQueue(householdId, meId, isActive),
    () => currentGeneration() === generation,
    () => callbacks.current,
    () => navigator.onLine,
  ), [householdId, meId, generation])

  useLayoutEffect(() => {
    scope.activate()
    return scope.deactivate
  }, [scope])
  useEffect(() => {
    const run = () => scope.queue.requestSync()
    run()
    window.addEventListener('online', run)
    return () => window.removeEventListener('online', run)
  }, [scope])
  useAppResume(() => scope.queue.requestSync())
  return scope.queue
}


export function useExpenseQueueView(queue: ExpenseQueue) {
  return useSyncExternalStore(queue.subscribe, queue.getView, queue.getView)
}
