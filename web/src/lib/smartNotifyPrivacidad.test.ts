// Copyright (c) 2026 Dinovance
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Alert } from './engine'

// La notificación del sistema se ve en la pantalla bloqueada: no puede llevar montos ni nombres.
const shown: { title: string; body: string | undefined }[] = []
const store = new Map<string, string>()
vi.stubGlobal('localStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) })
vi.stubGlobal('Notification', { permission: 'granted' })
vi.stubGlobal('navigator', { serviceWorker: { ready: Promise.resolve({ showNotification: async (title: string, o: { body?: string }) => void shown.push({ title, body: o.body }) }) } })

import { notifyNewAlerts } from './smartNotify'

const alert = (id: string, level: Alert['level'], title: string, detail: string): Alert => ({ id, level, area: 'deudas', title, detail })

beforeEach(() => {
  shown.length = 0
  store.clear()
})

describe('notificaciones del sistema sin datos personales', () => {
  it('el título y el texto no llevan cifras, «$» ni nombres', async () => {
    const n = await notifyNewAlerts([alert('d1', 'bad', 'Pagar $45.000 a Banco Falabella', 'Luis debe $1.200.000 vence el 28-11')], new Date(2026, 10, 25, 12))
    expect(n).toBe(1)
    expect(shown).toHaveLength(1)
    for (const s of shown) {
      expect(s.title).not.toMatch(/\d|\$/)
      expect(s.body ?? '').not.toMatch(/\d|\$/)
      expect(`${s.title} ${s.body}`).not.toMatch(/Falabella|Luis/)
    }
    expect(shown[0]?.body).toBe('Tienes un aviso en Contigo')
  })
})
