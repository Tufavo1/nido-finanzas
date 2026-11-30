import { expect, it } from 'vitest'
import { captureLearningKey, readCaptureLearning, rememberCaptureCategory } from './captureLearning'
import { suggestCategory } from './categorize'
import { buildAutoCategories } from './nativeBridge'

it('recuerda el comercio completo por persona y hogar con prioridad también en Android', () => {
  const entries = new Map<string, string>()
  const storage = { getItem: (key: string) => entries.get(key) ?? null, setItem: (key: string, value: string) => entries.set(key, value) }
  const owner = captureLearningKey('ana', 'hogar')
  rememberCaptureCategory(storage, owner, 'Café Demo', 'otros')
  rememberCaptureCategory(storage, owner, 'CAFÉ-DEMO', 'super')
  const categories = [{ id: 'super', name: 'Supermercado' }, { id: 'ocio', name: 'Ocio' }]
  const history = [...readCaptureLearning(storage, owner), { note: 'cafe demo', category_id: 'ocio' }]
  expect(suggestCategory('Café Demo', categories, history)).toBe('super')
  expect(suggestCategory('Café Otra Tienda', categories, history)).toBe('ocio')
  expect(buildAutoCategories(history, new Set(['super', 'ocio']))).toEqual([{ key: 'cafe demo', categoryId: 'super' }])
  expect(readCaptureLearning(storage, captureLearningKey('beto', 'hogar'))).toEqual([])
  expect(readCaptureLearning(storage, captureLearningKey('ana', 'otro hogar'))).toEqual([])
  entries.delete(owner)
  expect(readCaptureLearning(storage, owner)).toEqual([])
})
