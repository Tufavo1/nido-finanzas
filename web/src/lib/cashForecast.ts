import type { HouseholdData } from './data'
import { assignedCardExpenses, monthIncome } from './finance'
import { savedInMonth } from './goals'
import { monthKey, myMonthCost, myShare, salaryPicture } from './monthFigures'
import type { Split } from './split'

const discretionaryCategories = /^(ocio|gustos|entretenci[oó]n|entretenimiento)$/iu

export function forecastGap(end: number, avoidable: number) {
  const deficit = Math.max(0, -end)
  const possibleSavings = Math.max(0, Math.round(avoidable))
  return { deficit, possibleSavings, remainingGap: Math.max(0, deficit - possibleSavings) }
}

export function buildCashForecast(data: HouseholdData, meId: string, split: Split, now: Date, syncPending = false, syncUnknown = false) {
  const key = monthKey(now)
  if (!data.financeReady || data.ready === false || data.loading || !data.salary) return null
  const income = monthIncome(data.salary, data.incomes.filter((entry) => entry.received_on.startsWith(key)))
  if (income <= 0) return null

  const expenses = data.expenses.filter((expense) => expense.spent_on.startsWith(key))
  const { sal, flows } = salaryPicture({
    ...data, expenses, meId, split, month: now, now, income, cost: myMonthCost(expenses, meId, split),
    saved: savedInMonth(data.contributions, meId, key),
  })
  const daysElapsed = now.getDate()
  const daysLeft = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate() - daysElapsed
  const assigned = new Set(assignedCardExpenses(expenses, data.debts))
  const variable = expenses.filter((expense) => !expense.recurring_id && !assigned.has(expense))
  const categories = new Map(data.categories.map((category) => [category.id, category.name]))
  let observedVariable = 0
  let observedAvoidable = 0
  const observedDays = new Set<string>()
  for (const expense of variable) {
    const amount = myShare(expense, meId, split)
    if (amount <= 0) continue
    observedDays.add(expense.spent_on)
    observedVariable += amount
    const category = categories.get(expense.category_id)
    if (category && discretionaryCategories.test(category.trim())) observedAvoidable += amount
  }

  const variableDaily = observedVariable / daysElapsed
  const avoidableDaily = observedAvoidable / daysElapsed
  const variableRemaining = Math.round(variableDaily * daysLeft)
  const endOfMonth = sal.realFree - variableRemaining
  const reasons = [
    ...(daysLeft > 0 && (daysElapsed < 5 || observedDays.size < 3) ? ['Hay pocos días con gastos variables registrados para estimar el ritmo.'] : []),
    ...(syncPending ? ['Hay movimientos pendientes de revisar o sincronizar.'] : []),
    ...(syncUnknown ? ['Aún no pudimos comprobar todos los movimientos pendientes.'] : []),
    ...(data.financeStale ? ['Hay datos financieros por actualizar.'] : []),
  ]
  return {
    income, paidExpenses: sal.spent, paidDebt: sal.commitments, setAside: sal.saved, cashToday: sal.free, pendingDebt: flows.pendingDebt, pendingFixed: sal.pendingFixed - flows.pendingDebt,
    committedCash: sal.realFree, daysElapsed, daysLeft, observedVariable, observedAvoidable, variableDaily, avoidableDaily,
    variableRemaining, endOfMonth, reasons,
    ...forecastGap(endOfMonth, avoidableDaily * daysLeft),
  }
}

export type CashForecast = NonNullable<ReturnType<typeof buildCashForecast>>
