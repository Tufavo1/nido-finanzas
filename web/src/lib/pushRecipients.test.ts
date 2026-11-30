// Copyright (c) 2026 Dinovance
import { describe, expect, it } from 'vitest'
// Logica pura de la funcion `notify` (Deno no esta instalado aqui: se prueba el modulo puro desde vitest).
import { BIG_SPEND_TITLE, NOTICE_BIG_SPEND, NOTICE_CONTRIBUTION, NOTICE_EXPENSE, shouldNotifyExpense, splitRecipients } from '../../../supabase/functions/notify/recipients'

const pref = (user_id: string, enabled: boolean, threshold_clp: number | string = 50_000) => ({ user_id, enabled, threshold_clp })

describe('splitRecipients (aviso de gasto mayor)', () => {
  it('sin preferencia o apagada: aviso normal (apagado por defecto)', () => {
    expect(splitRecipients(['a', 'b'], [pref('b', false)], 900_000)).toEqual({ major: [], normal: ['a', 'b'] })
  })
  it('activada y gasto >= umbral (inclusivo): gasto mayor; menor: normal', () => {
    expect(splitRecipients(['a'], [pref('a', true, 50_000)], 50_000).major).toEqual(['a'])
    expect(splitRecipients(['a'], [pref('a', true, 50_000)], 49_999)).toEqual({ major: [], normal: ['a'] })
  })
  it('cada destinatario usa SU umbral', () => {
    const r = splitRecipients(['a', 'b'], [pref('a', true, 20_000), pref('b', true, 100_000)], 60_000)
    expect(r).toEqual({ major: ['a'], normal: ['b'] })
  })
  it('el umbral que llega como texto (bigint) funciona y uno invalido no activa nada', () => {
    expect(splitRecipients(['a'], [pref('a', true, '30000')], 30_000).major).toEqual(['a'])
    expect(splitRecipients(['a'], [pref('a', true, 'x')], 1e9).major).toEqual([])
    expect(splitRecipients(['a'], [pref('a', true, 0)], 5).major).toEqual([])
    expect(splitRecipients(['a'], [pref('a', true)], Number.NaN).major).toEqual([])
  })
  it('sin destinatarios o repetidos: cada uno una sola vez; preferencias de quien no es destinatario se ignoran', () => {
    expect(splitRecipients([], [pref('a', true)], 1e6)).toEqual({ major: [], normal: [] })
    expect(splitRecipients(['a', 'a'], [pref('a', true), pref('z', true)], 1e6)).toEqual({ major: ['a'], normal: [] })
  })
  it('el titulo de gasto mayor es generico', () => {
    expect(BIG_SPEND_TITLE).toBe('Tu pareja hizo un gasto mayor')
  })
})

describe('avisos genericos (privacidad en pantalla bloqueada)', () => {
  const all = [NOTICE_EXPENSE, NOTICE_BIG_SPEND, NOTICE_CONTRIBUTION]
  it('ningun titulo ni cuerpo lleva cifras, signo de pesos, nombres, categorias ni "personal"', () => {
    for (const n of all) {
      const t = `${n.title} ${n.body}`
      expect(t).not.toMatch(/\d|\$/)
      expect(t).not.toMatch(/personal|supermercado|comida|arriendo|deuda|ingreso/i)
      expect(n.title.length).toBeGreaterThan(5)
      expect(n.body.length).toBeGreaterThan(5)
    }
  })
  it('gasto compartido avisa con texto generico; gasto grande, aporte, deuda e ingreso no filtran datos', () => {
    expect(shouldNotifyExpense(true)).toBe(true)
    expect(NOTICE_EXPENSE.title).toBe('Tu pareja anotó un movimiento')
    expect(NOTICE_BIG_SPEND.title).toBe(BIG_SPEND_TITLE)
    expect(NOTICE_CONTRIBUTION.title).toBe('Hay novedades en tus metas')
  })
  it('el gasto personal NO se avisa a la pareja (sin importar la preferencia de compartir)', () => {
    expect(shouldNotifyExpense(false)).toBe(false)
  })
  it('gasto personal de un registro dudoso (null/undefined) tampoco se avisa', () => {
    expect(shouldNotifyExpense(null as unknown as boolean)).toBe(false)
    expect(shouldNotifyExpense(undefined as unknown as boolean)).toBe(false)
  })
})
