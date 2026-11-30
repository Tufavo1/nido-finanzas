import { buildCashForecast } from './lib/cashForecast'
import { detectedLabel } from './lib/plural'
import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { Household } from './App'
import { SkeletonScreen } from './components/Skeleton'
import PullIndicator from './components/PullIndicator'
import ErrorPage from './components/ErrorPage'
import StatePage from './components/StatePage'
import ConfirmExpense from './components/ConfirmExpense'
import ConfirmLeave from './components/ConfirmLeave'
import PendingExpenses from './components/PendingExpenses'
import DetectedInbox from './components/DetectedInbox'
import UnsentBanner from './components/UnsentBanner'
import { candidateToDraft } from './lib/candidates'
import { partnerOnlyCount, payableDebts } from './lib/debtMatch'
import { movementExpenseDraft } from './lib/movements'
import { debtPayImpact, monthFreeNow, monthLeftAfter } from './lib/monthLeft'
import type { MonthEffect } from './lib/monthLeft'
import { splitOf } from './lib/split'
import type { ParsedCandidate } from './lib/candidates'
import { linkToDraft } from './lib/linkGuard'
import { registerOverlay } from './lib/overlays'
import { useCaptureConfig } from './lib/useCaptureConfig'
import { useDeepLink } from './lib/useDeepLink'
import { useAutoSync } from './lib/useAutoSync'
import { useDetected } from './lib/useDetected'
import { installmentInfo } from './lib/installments'
import { useBrowserLeaveWarning } from './lib/browserLeave'
import { isDirty } from './lib/dirtyForms'
import { WEB_QUEUE_NOTICE } from './lib/queuePresentation'
import { useExpenseQueue, useExpenseQueueView } from './lib/useExpenseQueue'
import { errorScreen } from './lib/screenState'
import { bodyGate } from './lib/shellGate'
import { supabase } from './lib/supabase'
import Icon from './components/Icon'
import InstallBanner from './components/InstallBanner'
import { checkUpdates } from './lib/appUpdateStore'
import BankConsentSheet from './components/BankConsentSheet'
import { readConsent, shouldAskConsent } from './lib/bankConsent'
import { isNativeApp } from './lib/nativeBridge'
import { refreshPushToken } from './lib/nativePush'
import { useAppResume } from './lib/useAppResume'
import { logError as logPushError } from './lib/safeLog'
import NativeUpdateSheet from './components/NativeUpdateSheet'
import NativeUpdateBanner from './components/NativeUpdateBanner'
import UpdateBanner from './components/UpdateBanner'
import LockScreen from './components/LockScreen'
import OfflineBar from './components/OfflineBar'
import Toast from './components/Toast'
import { useToasts } from './lib/useToasts'
import { useBackButton } from './lib/useBackButton'
import { usePullToRefresh } from './lib/usePullToRefresh'
import { useData } from './lib/data'
import { ANNOUNCE_NEWS, NEWS_EVENT, TOUR_EVENT, markNewsSeen, markTourSeen, newsSeen, tourSeen } from './lib/tour'
import { focusMain } from './lib/a11y'
import type { AlertTab, MoneySection } from './lib/engine'
import { useAppLock } from './lib/useAppLock'
const Expenses = lazy(() => import('./screens/Expenses'))
const Goals = lazy(() => import('./screens/Goals'))
import Home from './screens/Home'
import { resolveScope } from './lib/scope'
import type { Scope } from './lib/scope'
const Money = lazy(() => import('./screens/Money'))
const Register = lazy(() => import('./screens/Register'))
const Security = lazy(() => import('./screens/Security'))
const NativeSettings = lazy(() => import('./screens/NativeSettings'))
const Help = lazy(() => import('./screens/Help'))
const Profile = lazy(() => import('./screens/Profile'))
const Tour = lazy(() => import('./components/Tour'))

const TABS = [
  { key: 'home', label: 'Inicio', icon: 'home' },
  { key: 'expenses', label: 'Gastos', icon: 'list' },
  { key: 'add', label: 'Registrar', icon: 'plus' },
  { key: 'money', label: 'Finanzas', icon: 'wallet' },
  { key: 'goals', label: 'Metas', icon: 'target' },
] as const

// Ajustes y Ayuda no tienen pestaña propia: se abren con el engranaje de Inicio. Registrar queda en el centro de las 5; Perfil se abre desde Ajustes
type Tab = (typeof TABS)[number]['key'] | 'security' | 'help' | 'profile' | 'inbox'

// Cuando el navegador está libre, deja listas las pantallas pesadas para que abran al instante
function warmScreens() {
  void import('./screens/Expenses')
  void import('./screens/Money')
  void import('./screens/Goals')
  void import('./screens/Register')
}

export default function Shell({ hh, reload }: { hh: Household; reload: () => Promise<void> }) {
  // Los accesos directos de la app instalada abren con ?tab=add, ?tab=expenses, etc.
  // Un enlace con ?tab= que no existe (viejo o mal escrito) muestra «No encontramos esa página»
  const [notFound, setNotFound] = useState(() => {
    const t = new URLSearchParams(location.search).get('tab')
    return t !== null && !TABS.some((x) => x.key === t)
  })
  const [tab, setTab] = useState<Tab>(() => {
    const t = new URLSearchParams(location.search).get('tab')
    return TABS.some((x) => x.key === t) ? (t as Tab) : 'home'
  })
  // De quién se ven los datos (hogar, yo o mi pareja): se mantiene al cambiar de pestaña
  const [scopeRaw, setScope] = useState<Scope>('all')
  // Categoría con la que se abre Gastos al tocarla en Inicio, y sección con la que se abre Mi perfil
  const [expCat, setExpCat] = useState<string | undefined>(undefined)
  const [profileOpen, setProfileOpen] = useState<'fin' | 'account'>('fin')
  const scope = resolveScope(scopeRaw, hh.members)
  const { locked, unlock } = useAppLock()
  // Al cambiar de pestaña: título del documento y foco en la pantalla nueva (no al abrir la app)
  const firstTab = useRef(true)
  useEffect(() => {
    const label = tab === 'security' ? 'Ajustes' : TABS.find((x) => x.key === tab)?.label
    document.title = label ? `${label} · Contigo` : 'Contigo'
    if (firstTab.current) {
      firstTab.current = false
      return
    }
    focusMain()
  }, [tab])
  useEffect(() => {
    const idle = window.requestIdleCallback ?? ((cb: () => void) => window.setTimeout(cb, 2000))
    idle(warmScreens)
  }, [])
  const [ym, setYm] = useState(() => {
    const n = new Date()
    return { y: n.getFullYear(), m: n.getMonth() }
  })
  const { toast, notify: setToast, dismiss: dismissToast, act: actToast } = useToasts()
  const data = useData(hh.household.id, hh.me.user_id, ym.y, ym.m, reload)

  // Captura de gastos: cola sin conexión, bandeja de detectados y enlace nido://gasto (una sola vía)
  const { config: capture, save: saveCapture } = useCaptureConfig()
  const queue = useExpenseQueue(hh.household.id, hh.me.user_id, data.refresh, setToast)
  const queueView = useExpenseQueueView(queue)
  const web = !isNativeApp()
  const hasPending = queueView.items.length > 0 || queueView.sendingId !== null
  useBrowserLeaveWarning(web, hasPending, queue)
  const [leave, setLeave] = useState<{ run: () => void; message?: string; session: boolean } | null>(null)

  const requestLeave = useCallback((run: () => void, session = false, allowPending = false) => {
    const dirty = isDirty()
    const current = queue.getView()
    const waiting = web && !allowPending && (current.items.length > 0 || current.sendingId !== null)
    if (!dirty && !waiting) {
      run()
      return
    }
    const waitingMessage = session
      ? 'Al cerrar sesión se quitarán los gastos que siguen pendientes en esta pestaña.'
      : 'Tus gastos pendientes seguirán en esta pestaña. Puedes volver a Pendientes para revisarlos.'
    const message = waiting ? (dirty ? `Los cambios del formulario se perderán. ${waitingMessage}` : waitingMessage) : undefined
    setLeave({ run, message, session })
  }, [queue, web])

  const navigate = useCallback((next: Tab, prepare?: () => void) => {
    if (tab === next) return
    requestLeave(() => {
      prepare?.()
      setTab(next)
    }, false, next === 'inbox')
  }, [tab, requestLeave])
  const detected = useDetected({ hh, data, config: capture, queue, notify: setToast })
  // App Android: busca versión nueva al abrir y al volver a primer plano (máx. 1 vez cada 6 h; sin molestar durante el arranque)
  useEffect(() => {
    const t = window.setTimeout(() => void checkUpdates(), 4000)
    return () => window.clearTimeout(t)
  }, [])
  useAppResume(() => void checkUpdates())
  // Primera vez en la app Android: una hoja corta para conectar los bancos (sin insistir si dice «Ahora no»)
  const [askBanks, setAskBanks] = useState(false)
  useEffect(() => {
    if (!isNativeApp() || !shouldAskConsent(readConsent())) return
    const t = window.setTimeout(() => setAskBanks(true), 7000)
    return () => window.clearTimeout(t)
  }, [])
  useAutoSync({ userId: hh.me.user_id, householdId: hh.household.id, shared: capture.autoShared, categories: data.categories, history: detected.ctx.history, ready: data.ready })
  const [reviewId, setReviewId] = useState<string | null>(null)
  const [linkCandidate, setLinkCandidate] = useState<ParsedCandidate | null>(null)
  useDeepLink((url) => {
    const r = linkToDraft(url, new Date())
    if (r.ok) setLinkCandidate(r.candidate)
    else setToast(`Enlace no válido\n${r.reason}`, 'warn')
  })
  // Si los avisos ya estaban activados, renueva el token en silencio (pudo rotar); nunca los activa solo
  useEffect(() => {
    if (isNativeApp()) void refreshPushToken().catch((e: unknown) => logPushError(e, 'Shell'))
  }, [hh.me.user_id])
  const draftOpts = useMemo(() => ({ paidBy: hh.me.user_id, shared: capture.shared, categories: data.categories, history: detected.ctx.history }), [hh.me.user_id, capture.shared, data.categories, detected.ctx.history])
  const reviewDraft = detected.drafts?.find((d) => d.kind === 'EXPENSE' && d.installmentRole !== 'PRIOR_CHARGE' && d.id === (reviewId ?? detected.openId))
  const review = useMemo(() => {
    if (!data.ready) return null
    if (reviewDraft) return { key: reviewDraft.id, nativeId: reviewDraft.id, expense: candidateToDraft(reviewDraft, draftOpts), installment: installmentInfo(reviewDraft) }
    if (linkCandidate) return { key: 'link', nativeId: undefined, expense: candidateToDraft(linkCandidate, draftOpts), installment: null }
    return null
  }, [data.ready, reviewDraft, linkCandidate, draftOpts])
  const { clearOpen } = detected
  const closeReview = useCallback(() => {
    setReviewId(null)
    setLinkCandidate(null)
    clearOpen()
  }, [clearOpen])
  // «Atrás» en Confirmar gasto vuelve a la pantalla anterior; el borrador sigue en la bandeja (CA-11-4)
  const reviewing = review !== null
  const askCloseReview = useCallback(() => requestLeave(closeReview, false, true), [requestLeave, closeReview])
  useEffect(() => (reviewing ? registerOverlay(askCloseReview) : undefined), [reviewing, askCloseReview])
  // Guías: la de bienvenida sale sola la primera vez; la de novedades solo si tú la activas en lib/tour.ts. Ambas se abren desde Ajustes.
  const [tour, setTour] = useState<'welcome' | 'news' | null>(() =>
    !tourSeen(hh.me.user_id) ? 'welcome' : ANNOUNCE_NEWS && !newsSeen(hh.me.user_id) ? 'news' : null,
  )
  const closeTour = useCallback(() => {
    // Quien ve la bienvenida ya conoce todo lo nuevo
    markTourSeen(hh.me.user_id)
    markNewsSeen(hh.me.user_id)
    setTour(null)
  }, [hh.me.user_id])
  useEffect(() => {
    const welcome = () => setTour('welcome')
    const news = () => setTour('news')
    window.addEventListener(TOUR_EVENT, welcome)
    window.addEventListener(NEWS_EVENT, news)
    return () => {
      window.removeEventListener(TOUR_EVENT, welcome)
      window.removeEventListener(NEWS_EVENT, news)
    }
  }, [])
  // Si aparece un gasto de alguien que la lista de miembros aún no conoce (p. ej. la pareja entró con la app ya abierta),
  // se recarga el hogar una vez por cada persona desconocida, para que su inicial salga siempre.
  const asked = useRef(new Set<string>())
  useEffect(() => {
    if (!data.ready) return
    const known = new Set(hh.everyone.map((m) => m.user_id))
    const unknown = [...data.expenses, ...data.prevExpenses].map((e) => e.paid_by).filter((id) => !known.has(id) && !asked.current.has(id))
    if (unknown.length === 0) return
    for (const id of unknown) asked.current.add(id)
    void reload()
  }, [data.ready, data.expenses, data.prevExpenses, hh.everyone, reload])
  // Al entrar (o cambiar de pestaña) la pantalla empieza arriba, no donde haya quedado el scroll de antes
  useEffect(() => {
    if (!data.ready) return
    document.querySelector('main.screen')?.scrollTo(0, 0)
    window.scrollTo(0, 0)
  }, [data.ready, tab])

  // Botón atrás de Android: cierra la ventana abierta, vuelve de pestaña o minimiza desde Inicio
  useBackButton(tab, (t) => navigate(t as Tab), (t) => navigate(t as Tab))
  const pull = usePullToRefresh(() => data.refresh(), data.ready && !locked)

  const now = new Date()
  const isCurrent = ym.y === now.getFullYear() && ym.m === now.getMonth()
  const month = new Date(ym.y, ym.m, 1)
  const forecast = isCurrent ? buildCashForecast(data, hh.me.user_id, splitOf(hh.members), now,
    hasPending || detected.unsent.count > 0 || !!detected.drafts?.length,
    !queueView.loaded || queueView.unreadable || (!web && (detected.drafts === null || detected.failed))) : null

  // Finanzas se abre en la pestaña que pide el aviso (la clave reinicia la pantalla)
  const [moneyNav, setMoneyNav] = useState<{ section: MoneySection; n: number }>({ section: 'analysis', n: 0 })
  const goTo = useCallback((t: AlertTab, section?: MoneySection) => {
    const prepare = () => {
      if (t === 'money') setMoneyNav((v) => ({ section: section ?? 'analysis', n: v.n + 1 }))
    }
    if (t === tab) prepare()
    else navigate(t, prepare)
  }, [navigate, tab])

  function shiftMonth(delta: number) {
    if (delta > 0 && isCurrent) return
    setYm(({ y, m }) => {
      const d = new Date(y, m + delta, 1)
      return { y: d.getFullYear(), m: d.getMonth() }
    })
  }

  function backToNow(message?: string) {
    if (message) setToast(message)
    const n = new Date()
    setYm({ y: n.getFullYear(), m: n.getMonth() })
    setTab('home')
  }

  const gate = bodyGate(tab, data.error !== null, data.ready)
  let body
  if (notFound) {
    body = (
      <main className="screen center-y">
        <StatePage
          spec={errorScreen({ kind: 'NOT_FOUND' })}
          onPrimary={() => {
            history.replaceState(null, '', '/')
            setNotFound(false)
          }}
        />
      </main>
    )
  } else if (gate === 'error') {
    body = (
      <main className="screen center-y">
        <ErrorPage
          status={data.errorStatus}
          onRetry={() => void data.refresh()}
          // Solo con 401/403 (sesión ya inválida): el servidor no dejaría borrar el aviso, así que se cierra directo
          onExit={data.errorStatus === 401 || data.errorStatus === 403 ? () => void supabase.auth.signOut() : undefined}
          exitLabel="Cerrar sesión"
        />
      </main>
    )
  } else if (gate === 'loading') {
    body = (
      <SkeletonScreen />
    )
  } else if (review) {
    body = (
      <ConfirmExpense
        key={review.key}
        draft={review.expense}
        installment={review.installment}
        categories={data.categories}
        members={hh.members}
        ambiguousAmount={reviewDraft?.ambiguousAmount}
        merchant={reviewDraft?.merchant}
        cards={payableDebts(data.debts.filter((debt) => debt.kind === 'tarjeta'), hh.me.user_id)}
        onConfirm={async (f, remember) => {
          await detected.save(f, review.nativeId)
          if (!queue.isActive()) return
          if (remember && reviewDraft?.merchant && f.category_id) detected.rememberCategory(reviewDraft.merchant, f.category_id)
          closeReview()
        }}
        onDiscard={askCloseReview}
      />
    )
  } else if (tab === 'inbox') {
    body = (
      <DetectedInbox
        pendingSection={<PendingExpenses key={hh.me.user_id} queue={queue} view={queueView} web={web}
          fields={{ categories: data.categories, members: hh.members, meId: hh.me.user_id,
            cards: payableDebts(data.debts.filter((debt) => debt.kind === 'tarjeta'), hh.me.user_id) }} />}
        drafts={detected.drafts}
        failed={detected.failed}
        needsReview={detected.needsReview}
        categories={data.categories}
        history={detected.ctx.history}
        onReview={(d) => setReviewId(d.id)}
        onSaveWith={(d, categoryId, shared) =>
          detected.save(movementExpenseDraft(d, { ...draftOpts, shared }, categoryId), d.id)
        }
        onIgnore={(d) => void detected.ignore(d)}
        onPriorCharge={(d) => void detected.discardPriorCharge(d)}
        onRetry={() => void detected.reload()}
        onSettings={() => navigate('security')}
        kept={detected.kept}
        appNames={detected.appNames}
        autoSaved={detected.autoSaved}
        savedCaptures={detected.savedCaptures}
        onUndoAuto={(id) => void detected.undoAuto(id)}
        onKeepBoth={detected.keepBoth}
        debts={payableDebts(data.debts, hh.me.user_id)}
        debtsNote={(() => {
          const n = partnerOnlyCount(data.debts, hh.me.user_id)
          if (n === 0) return undefined
          const other = hh.everyone.find((m) => m.user_id !== hh.me.user_id)?.display_name ?? 'tu pareja'
          return `${n === 1 ? 'Una deuda personal de' : `${n} deudas personales de`} ${other} no aparece${n === 1 ? '' : 'n'} aquí: solo ${other} puede anotar pagos en ${n === 1 ? 'ella' : 'ellas'}.`
        })()}
        onSaveIncome={detected.saveIncome}
        onPayDebt={detected.saveDebtPayment}
        onPayNewDebt={detected.saveDebtPaymentNew}
        monthLeft={(d, effect: MonthEffect, debtId?: string) => {
          const split = splitOf(hh.members)
          const free = isCurrent ? monthFreeNow(data, hh.me.user_id, split, now) : null
          const impact = effect === 'debt' && debtId ? debtPayImpact(data.debts, data.debtPayments, debtId, d.amountClp, hh.me.user_id, split, data.cardExpenses, now) : 0
          return monthLeftAfter(free, effect, d.amountClp, impact)
        }}
      />
    )
  } else if (tab === 'home') {
    body = (
      <Home
        hh={hh} data={data} month={month} forecast={forecast} isCurrent={isCurrent} onMonth={shiftMonth} onGo={goTo} onSettings={() => navigate('security')}
        onCategory={(id) => {
          navigate('expenses', () => setExpCat(id))
        }}
        onProfile={() => {
          navigate('profile', () => setProfileOpen('account'))
        }}
        onToast={setToast}
        scope={scope}
        onScope={setScope}
        detected={detected.drafts?.length ?? 0}
        onInbox={() => navigate('inbox')}
      />
    )
  } else if (tab === 'expenses') {
    body = <Expenses hh={hh} data={data} month={month} onToast={setToast} scope={scope} onScope={setScope} onRegister={() => navigate('add')} initialCategory={expCat} />
  } else if (tab === 'add') {
    body = <Register hh={hh} data={data} onSaved={backToNow} onToast={setToast} queue={queue} scope={scope} />
  } else if (tab === 'money') {
    body = <Money key={moneyNav.n} hh={hh} data={data} month={month} forecast={forecast} onToast={setToast} section={moneyNav.section} scope={scope} onScope={setScope} />
  } else if (tab === 'goals') {
    body = <Goals hh={hh} data={data} onToast={setToast} scope={scope} onScope={setScope} />
  } else if (tab === 'profile') {
    body = <Profile hh={hh} data={data} month={month} reload={reload} onToast={setToast} onGoSalary={() => goTo('money', 'salary')} onBack={() => navigate('security')} initialOpen={profileOpen} />
  } else if (tab === 'help') {
    body = <Help onBack={() => navigate('security')} />
  } else if (isNativeApp()) {
    // Ajustes pensados para la APK: 6 grupos. La PWA sigue con Security, igual que siempre
    body = <NativeSettings hh={hh} data={data} month={month} reload={reload} onToast={setToast} onHelp={() => navigate('help')} onGoSalary={() => goTo('money', 'salary')} capture={capture} onCapture={saveCapture} onCleared={() => void detected.reload()} onSendNow={detected.sendNow} />
  } else {
    body = <Security onSignOut={(signOut) => requestLeave(() => void signOut(), true)} hh={hh} reload={reload} onToast={setToast} onHelp={() => navigate('help')} capture={capture} onCapture={saveCapture} onCleared={() => void detected.reload()} onSendNow={detected.sendNow} onProfile={() => {
      navigate('profile', () => setProfileOpen('fin'))
    }} />
  }

  const leaveDialog = leave && (
    <ConfirmLeave
      message={leave.message}
      leavesSession={leave.session}
      onStay={() => setLeave(null)}
      onLeave={() => {
        setLeave(null)
        leave.run()
      }}
    />
  )
  if (locked) return (
    <>
      <LockScreen onUnlock={unlock} onSignOut={(signOut) => requestLeave(() => void signOut(), true)} />
      {leaveDialog}
    </>
  )

  return (
    <div className="app">
      <a
        className="skip"
        href="#contenido"
        onClick={(e) => {
          e.preventDefault()
          focusMain()
        }}
      >
        Saltar al contenido
      </a>
      <OfflineBar />
      <UnsentBanner count={detected.unsent.count} onSend={detected.sendNow} />
      {!locked && tab !== 'inbox' && (hasPending || queueView.unreadable) && (
        <aside className="card stack tight">
          {web && hasPending && <span className="muted small-text">{WEB_QUEUE_NOTICE}</span>}
          <button type="button" className="btn ghost small" onClick={() => navigate('inbox')}>Ver gastos pendientes</button>
        </aside>
      )}
      <Suspense
        fallback={<SkeletonScreen />}
      >
        {body}
      </Suspense>
      <nav className="tabbar" aria-label="Principal">
        {TABS.map((t) => (
          <button
            key={t.key}
            type="button"
            className={t.key === 'add' ? 'tab add' : 'tab'}
            aria-current={tab === t.key ? 'page' : undefined}
            onClick={() => navigate(t.key, () => {
              setExpCat(undefined)
              if (reviewing) closeReview()
            })}
          >
            {t.key === 'add' ? (
              <span className="plus">
                <Icon name={t.icon} />
              </span>
            ) : (
              <Icon name={t.icon} />
            )}
            <span>{t.label}</span>
            {t.key === 'home' && (detected.drafts?.length ?? 0) > 0 && (
              <span className="badge">
                <span aria-hidden="true">{detected.drafts?.length}</span>
                <span className="sr-only">{detectedLabel(detected.drafts?.length ?? 0)}</span>
              </span>
            )}
          </button>
        ))}
      </nav>
      {tour && data.ready && (
        <Suspense fallback={null}>
          <Tour kind={tour} onClose={closeTour} />
        </Suspense>
      )}
      {leaveDialog}
      <InstallBanner onToast={setToast} />
      <UpdateBanner />
      <NativeUpdateSheet />
      {isNativeApp() && <NativeUpdateBanner />}
      {askBanks && <BankConsentSheet config={capture} onConfig={saveCapture} onToast={setToast} onClose={() => setAskBanks(false)} />}
      {toast && <Toast key={`${toast.id}-${toast.expiresAt}`} toast={toast} onDismiss={dismissToast} onAction={actToast} />}
      <PullIndicator view={pull.view} refreshing={pull.refreshing} />
    </div>
  )
}