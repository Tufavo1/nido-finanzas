// Copyright (c) 2026 Dinovance
// Logica PURA del selector de destinatarios del aviso de gasto (sin Deno ni red): se prueba con vitest
// (web/src/lib/pushRecipients.test.ts).

export const BIG_SPEND_TITLE = 'Tu pareja hizo un gasto mayor'
export const DEFAULT_BIG_SPEND_THRESHOLD = 50_000

export interface BigSpendPref {
  user_id: string
  enabled: boolean
  threshold_clp: number | string
}

/**
 * Quien recibe el titulo de «gasto mayor»: solo quien lo activo y el gasto llega a su umbral (inclusivo).
 * Quien no tiene preferencia (o la tiene apagada, o con un umbral invalido) recibe el aviso normal de siempre.
 * Cada destinatario aparece una sola vez, en uno de los dos grupos.
 */
export function splitRecipients(recipients: readonly string[], prefs: readonly BigSpendPref[], amount: number): { major: string[]; normal: string[] } {
  const byUser = new Map(prefs.map((p) => [p.user_id, p]))
  const major: string[] = []
  const normal: string[] = []
  for (const id of new Set(recipients)) {
    const p = byUser.get(id)
    const threshold = p ? Number(p.threshold_clp) : DEFAULT_BIG_SPEND_THRESHOLD
    const isMajor = !!p && p.enabled === true && Number.isFinite(threshold) && threshold >= 1 && Number.isFinite(amount) && amount >= threshold
    ;(isMajor ? major : normal).push(id)
  }
  return { major, normal }
}

/**
 * Textos de los avisos: SIEMPRE genericos (sin nombre, monto, categoria ni meta). Se ven en la pantalla bloqueada
 * y en los endpoints de push; el detalle se mira dentro de la app.
 */
export const NOTICE_EXPENSE = { title: 'Tu pareja anotó un movimiento', body: 'Míralo dentro de Contigo.' }
export const NOTICE_BIG_SPEND = { title: BIG_SPEND_TITLE, body: 'Revisa el detalle dentro de Contigo.' }
export const NOTICE_CONTRIBUTION = { title: 'Hay novedades en tus metas', body: 'Míralo dentro de Contigo.' }

/** Un gasto personal nunca se avisa a la pareja (el detalle de lo personal no sale del dispositivo de su dueno). */
export function shouldNotifyExpense(shared: boolean): boolean {
  return shared === true
}
