import { describe, expect, it } from 'vitest'
import { autoCaptureStatus, captureReviewBlocker, describeCapture } from './capturePresentation'
import { parseNativeDraft } from './nativeBridge'

const raw = { id: 'purchase', status: 'PENDING', amountClp: 45_000, merchant: 'Tienda Demo', kind: 'EXPENSE',
  confidence: 'HIGH', fingerprint: 'purchase', postedAtMillis: 1_795_273_230_000, createdAtMillis: 1_795_273_231_000 }
const draft = (patch: Record<string, unknown> = {}) => parseNativeDraft({ ...raw, ...patch })!

describe('bandeja de captura', () => {
  it('distingue los cinco estados', () => {
    expect(describeCapture(draft()).status).toBe('Detectado')
    expect(describeCapture(draft({ ambiguousAmount: true })).status).toBe('Por confirmar')
    expect(describeCapture(draft({ status: 'CONFIRMED' })).status).toBe('Por enviar')
    expect(autoCaptureStatus({ status: 'synced', synced: true })).toBe('Guardado')
    expect(describeCapture(draft({ syncRejected: true })).status).toBe('Necesita revisión')
  })

  it('explica el monto ambiguo, la tarjeta faltante y los destinos sensibles', () => {
    const installment = describeCapture(draft({ installmentRole: 'PURCHASE', installmentCount: 3, ambiguousAmount: true }))
    expect(installment.reasons.join(' ')).toMatch(/monto.*tarjeta/)
    for (const kind of ['DEBT_PAYMENT', 'TRANSFER_OUT']) {
      expect(describeCapture(draft({ kind, status: 'CONFIRMED' }))).toMatchObject({
        status: 'Por confirmar', reasons: ['Confirma cómo registrar este movimiento.'],
      })
    }
  })

  it('requiere confirmación del monto, tarjeta y decisión de alcance por separado', () => {
    const input = { ambiguousAmount: true, confirmedAmount: false, requiresCard: true, hasCard: false, scope: '' }
    expect(captureReviewBlocker(input)).toMatch(/monto/)
    expect(captureReviewBlocker({ ...input, confirmedAmount: true })).toMatch(/tarjeta/)
    expect(captureReviewBlocker({ ...input, confirmedAmount: true, hasCard: true })).toMatch(/alcance/)
    for (const scope of ['personal', 'shared']) {
      expect(captureReviewBlocker({ ...input, confirmedAmount: true, hasCard: true, scope })).toBeNull()
    }
  })
})
