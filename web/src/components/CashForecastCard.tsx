import type { CashForecast } from '../lib/cashForecast'
import { money } from '../lib/format'

export default function CashForecastCard({ forecast }: { forecast: CashForecast }) {
  return (
    <section className="card stack" aria-label="Pronóstico del mes">
      <strong>{forecast.reasons.length ? 'Pronóstico parcial' : 'Pronóstico del mes'} · {money(forecast.endOfMonth)} al cierre</strong>
      {forecast.reasons.map((reason) => <span key={reason} className="muted small-text">{reason}</span>)}
      <details>
        <summary>Ver cómo se calculó</summary>
        <dl>
          <dt>Ingreso del mes</dt><dd>{money(forecast.income)}</dd>
          <dt>Gastos pagados</dt><dd>{money(forecast.paidExpenses)}</dd>
          <dt>Cuotas pagadas</dt><dd>{money(forecast.paidDebt)}</dd>
          <dt>Ahorro apartado</dt><dd>{money(forecast.setAside)}</dd>
          <dt>Caja de hoy según tus registros</dt><dd>{money(forecast.cashToday)}</dd>
          <dt>Fijos pendientes del mes</dt><dd>{money(forecast.pendingFixed)}</dd>
          <dt>Cuotas pendientes del mes</dt><dd>{money(forecast.pendingDebt)}</dd>
          <dt>Disponible después de compromisos</dt><dd>{money(forecast.committedCash)}</dd>
          <dt>Gasto variable en {forecast.daysElapsed} días</dt><dd>{money(forecast.observedVariable)}</dd>
          <dt>Ritmo variable diario</dt><dd>≈ {money(forecast.variableDaily)}</dd>
          <dt>Gasto variable esperado en los {forecast.daysLeft} días restantes</dt><dd>{money(forecast.variableRemaining)}</dd>
          <dt>Gasto evitable diario según categoría</dt><dd>≈ {money(forecast.avoidableDaily)}</dd>
          <dt>Ahorro posible si pausas ese gasto</dt><dd>{money(forecast.possibleSavings)}</dd>
          <dt>Déficit al ritmo actual</dt><dd>{money(forecast.deficit)}</dd>
          <dt>Déficit después de ese ahorro</dt><dd>{money(forecast.remainingGap)}</dd>
        </dl>
        <p className="muted small-text">La caja usa el ingreso mensual registrado menos los gastos pagados, las cuotas pagadas y lo apartado para ahorro. Las compras con tarjeta afectan la deuda. El cierre resta los compromisos pendientes y el gasto variable esperado. El ahorro posible supone pausar el gasto de las categorías Ocio, Gustos, Entretención o Entretenimiento. No equivale al saldo bancario.</p>
      </details>
    </section>
  )
}
