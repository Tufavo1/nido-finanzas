import { signOutClean } from '../lib/signOut'
import { userMessage } from '../lib/appError'
import { useEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { confirmPassword } from '../lib/reauth'
import { createThrottle } from '../lib/security'
import Logo from './Logo'
import Spin from './Spin'
import { useAccount } from '../lib/account'

// Guardado en el dispositivo: recargar la página no reinicia los intentos
const throttle = createThrottle(5, 30000, 'contigo-lock-throttle')

/** Pantalla que tapa la app mientras está bloqueada. Para entrar hay que escribir la contraseña de la cuenta. */
export default function LockScreen({ onUnlock, onSignOut }: { onUnlock: () => void; onSignOut?: (signOut: () => Promise<void>) => void }) {
  const [pw, setPw] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const input = useRef<HTMLInputElement>(null)
  const account = useAccount()

  useEffect(() => input.current?.focus(), [])

  async function submit(e: FormEvent) {
    e.preventDefault()
    const wait = throttle.remaining()
    if (wait > 0) {
      setError(`Demasiados intentos. Espera ${wait} s.`)
      return
    }
    setBusy(true)
    setError(null)
    try {
      await confirmPassword(pw)
      throttle.reset()
      setPw('')
      onUnlock()
    } catch (err) {
      throttle.fail()
      setError(userMessage(err))
    }
    setBusy(false)
  }

  return (
    <div className="lock-screen" role="dialog" aria-modal="true" aria-labelledby="lock-title">
      <form className="lock-card" onSubmit={(e) => void submit(e)}>
        <Logo size={48} />
        <h1 id="lock-title" className="title">Contigo está bloqueada</h1>
        <p className="muted">Por tu seguridad, la app se bloqueó tras un rato sin usarla. Escribe tu contraseña para seguir.</p>
        {!account.hasPassword && <p className="muted">Tu cuenta entra con Google y no tiene contraseña. Cierra sesión y vuelve a entrar con Google.</p>}
        {account.hasPassword && (
        <div className="field">
          <label htmlFor="lock-pw">Contraseña de tu cuenta</label>
          <input
            id="lock-pw"
            ref={input}
            className="input"
            type="password"
            autoComplete="current-password"
            value={pw}
            onChange={(e) => setPw(e.target.value)}
          />
        </div>
        )}
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        {account.hasPassword && (
          <button className="btn" type="submit" disabled={busy || !pw}>
            {busy ? <Spin label="Verificando…" /> : 'Desbloquear'}
          </button>
        )}
        <button type="button" className="link-btn" onClick={() => { if (onSignOut) onSignOut(signOutClean); else void signOutClean() }}>
          Cerrar sesión
        </button>
      </form>
    </div>
  )
}
