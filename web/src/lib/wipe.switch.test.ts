import { beforeEach, describe, expect, it, vi } from 'vitest'

// H-01: al entrar otra persona sin cerrar sesión, lo capturado y la configuración de la anterior se borran,
// pero NO se llama a wipe() porque borraría la sesión nueva.
const { wipe, wipeForAccountSwitch: nativeSwitch, secureRemove } = vi.hoisted(() => ({ wipe: vi.fn(async () => undefined), wipeForAccountSwitch: vi.fn(async () => undefined), secureRemove: vi.fn(async () => undefined) }))
vi.mock('./nativeBridge', () => ({ isNativeApp: () => true, ContigoNative: { wipe, wipeForAccountSwitch: nativeSwitch, secureRemove } }))

import { currentGeneration, enqueueNative } from './nativeSerial'
import { CAPTURE_CONFIG_KEY, wipeForAccountSwitch } from './wipe'

describe('wipeForAccountSwitch', () => {
  beforeEach(() => vi.clearAllMocks())
  it('borra colas y borradores ajenos y la configuración, y no toca la sesión nueva', async () => {
    wipeForAccountSwitch()
    expect(nativeSwitch).toHaveBeenCalledWith({ ownerKey: null })
    await vi.waitFor(() => expect(secureRemove).toHaveBeenCalledWith({ key: CAPTURE_CONFIG_KEY }))
    expect(wipe).not.toHaveBeenCalled()
  })

  it('invalida al dueño de inmediato y espera una escritura nativa ya iniciada', async () => {
    let finish!: () => void
    const inProgress = new Promise<void>((resolve) => { finish = resolve })
    const before = currentGeneration()
    const writing = enqueueNative(() => inProgress)

    wipeForAccountSwitch()
    expect(currentGeneration()).toBe(before + 1)
    expect(nativeSwitch).not.toHaveBeenCalled()

    finish()
    await writing
    await vi.waitFor(() => expect(secureRemove).toHaveBeenCalledWith({ key: CAPTURE_CONFIG_KEY }))
    expect(nativeSwitch).toHaveBeenCalledTimes(1)
  })
})
