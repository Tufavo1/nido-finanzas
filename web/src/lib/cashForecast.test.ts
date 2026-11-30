import { describe, expect, it } from 'vitest'
import { buildCashForecast, forecastGap } from './cashForecast'
import { buildAnalysis, type AnalysisInput } from './analysis'
import type { HouseholdData } from './data'
import type { Household } from '../App'
import { buildPlan } from './advisor'
import { buildAlerts, salaryAnalysisFor } from './engine'
import { buildNumbers } from './numbers'
import { smartAlerts } from './smartAlerts'
import { splitOf } from './split'

const member = { user_id: 'me' }
const hh = { me: member, members: [member] } as Household
const now = new Date(2026, 8, 25)
const split = splitOf(hh.members)
const expense = (day: string, amount: number, category_id: string) => ({
  spent_on: day, amount, category_id, paid_by: 'me', shared: false,
})
const data = {
  ready: true, financeReady: true, financeStale: false,
  salary: { amount: 300_000, pay_day: 20 },
  expenses: [
    expense('2026-09-01', 125_000, 'ocio'),
    expense('2026-09-12', 125_000, 'ocio'),
    expense('2026-09-20', 50_000, 'hogar'),
  ],
  categories: [{ id: 'ocio', name: 'Ocio' }, { id: 'hogar', name: 'Hogar' }],
  recurring: [{ id: 'r', note: 'Fijo', active: true, paid_by: 'me', shared: false, amount: 40_000, starts_on: '2026-08-01', day_of_month: 29 }],
  incomes: [], contributions: [], debts: [], debtPayments: [], cardExpenses: [],
} as unknown as HouseholdData

describe('pronóstico mensual', () => {
  it('reconcilia la caja, compromisos y ritmo sin contar dos veces lo ya reservado', () => {
    expect(buildCashForecast(data, 'me', split, now)).toMatchObject({
      cashToday: 0, pendingFixed: 40_000, pendingDebt: 0, committedCash: -40_000,
      daysElapsed: 25, daysLeft: 5, observedVariable: 300_000, variableDaily: 12_000,
      avoidableDaily: 10_000, variableRemaining: 60_000, endOfMonth: -100_000,
      deficit: 100_000, possibleSavings: 50_000, remainingGap: 50_000, reasons: [],
    })
  })

  it('explica datos insuficientes y sincronización pendiente', () => {
    const partial = buildCashForecast({ ...data, expenses: data.expenses.slice(0, 1) }, 'me', split, now, true)
    expect(partial?.reasons).toHaveLength(2)
    expect(partial?.reasons.join(' ')).toMatch(/pocos días.*sincronizar/)
    expect(buildCashForecast({ ...data, salary: null }, 'me', split, now)).toBeNull()
  })

  it('excluye ingresos de otro mes retenidos durante un fallo de recarga', () => {
    const stale = { ...data, financeStale: true, incomes: [{ amount: 500_000, received_on: '2026-08-31' }] } as HouseholdData
    expect(buildCashForecast(stale, 'me', split, now, false, true)).toMatchObject({
      income: 300_000, endOfMonth: -100_000, reasons: expect.arrayContaining([expect.stringContaining('comprobar')]),
    })
    expect(buildCashForecast({ ...stale, loading: true }, 'me', split, now)).toBeNull()
  })

  it('mantiene los gastos de categorías desconocidas dentro del ritmo sin prometer que se puedan evitar', () => {
    const forecast = buildCashForecast({ ...data, categories: [{ id: 'ocio', name: 'Pañales' }] as HouseholdData['categories'] }, 'me', split, now)
    expect(forecast).toMatchObject({ observedVariable: 300_000, observedAvoidable: 0, possibleSavings: 0, remainingGap: 100_000 })
  })

  it('muestra la misma brecha en el plan y en la alerta de cierre', () => {
    const forecast = buildCashForecast(data, 'me', split, now, true)!
    const debtInsights = { costs: [] } as never
    const plan = buildPlan({ now, forecast, endOfMonth: forecast.endOfMonth, variableDaily: forecast.variableDaily,
      income: forecast.income, debtInsights, cushion: null, debts: [], debtPayments: [], expenses: [], categories: [] })
    expect(plan?.steps[0]).toMatchObject({ amount: 50_000, why: expect.stringContaining('$50.000') })
    const alert = smartAlerts({ hh, data, month: now, now, myCost: 0, forecast }).find((item) => item.id.startsWith('cash-short'))
    expect(alert).toMatchObject({ amount: forecast.deficit, detail: expect.stringContaining('Pronóstico parcial') })
    expect(alert?.detail).toContain('$50.000')
    expect(forecastGap(-50_000, 50_000).remainingGap).toBe(0)
  })

  it('reconcilia un gasto con tarjeta sincronizado en Inicio, Análisis y alertas', () => {
    const card = {
      id: 'cmr', household_id: 'h', name: 'CMR', kind: 'tarjeta', owner_id: 'me',
      original_amount: 0, monthly_payment: 30_000, monthly_rate: 0, due_day: 28,
      archived: false, created_at: '2026-08-01T00:00:00Z',
    } as HouseholdData['debts'][number]
    const pending = { ...data, debts: [card], prevExpenses: [], goals: [] }
    const receipt = {
      ...expense('2026-09-24', 30_000, 'ocio'),
      id: 'compra', payment_method: 'tarjeta', card_debt_id: card.id,
    } as HouseholdData['expenses'][number]
    const synced = { ...pending, expenses: [...pending.expenses, receipt], cardExpenses: [receipt] }
    const before = buildCashForecast(pending, 'me', split, now, true)!
    const forecast = buildCashForecast(synced, 'me', split, now)!
    const home = salaryAnalysisFor(hh, synced, now, now)!
    const input: AnalysisInput = {
      ...synced, meId: 'me', memberCount: split, month: now, now, history: synced.expenses,
    }
    const analysis = buildAnalysis(input)
    const numbers = buildNumbers(input, analysis)
    const alert = buildAlerts(hh, synced, now, now, { forecast }).find(({ id }) => id.startsWith('cash-short:'))

    expect(before).toMatchObject({ pendingDebt: 0, endOfMonth: -100_000, reasons: [expect.stringContaining('sincronizar')] })
    expect(analysis.cost).toBe(330_000)
    expect(numbers.flow).toMatchObject({ free: home.free, realFree: home.realFree, cardSpent: 30_000 })
    expect(forecast).toMatchObject({
      cashToday: 0, committedCash: home.realFree, pendingDebt: 30_000, observedVariable: 300_000,
      endOfMonth: -130_000, reasons: [],
    })
    expect(alert).toMatchObject({ amount: forecast.deficit, detail: expect.stringContaining('$80.000') })
    expect(alert?.detail).not.toContain('Pronóstico parcial')
  })
})
