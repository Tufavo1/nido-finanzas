import { expect, it } from 'vitest'
import { installBeforeUnload } from './browserLeave'
import { isDirty, markDirty } from './dirtyForms'

it('advierte solo mientras hay cola activa o cambios y elimina el aviso al limpiar la sesión', () => {
  const target = new EventTarget()
  let waiting = false
  let active = true
  const remove = installBeforeUnload(target as Window, () => active && (waiting || isDirty()))
  const warned = () => !target.dispatchEvent(new Event('beforeunload', { cancelable: true }))
  expect(warned()).toBe(false)
  waiting = true
  expect(warned()).toBe(true)
  waiting = false
  const clean = markDirty('gasto-sintetico')
  expect(warned()).toBe(true)
  active = false
  expect(warned()).toBe(false)
  clean()
  remove()
  active = true
  waiting = true
  expect(warned()).toBe(false)
})
