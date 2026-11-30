import { describe, expect, it } from 'vitest'
import { parseQueue } from './queueStore'

const item = { id: '2c9ea891-0000-4000-8000-0000000000aa', payload: { amount: 1000, note: 'x', spent_on: '2026-11-21', shared: true, paid_by: 'u1', category_id: 'c1' }, createdAt: 5, attempts: 0, status: 'pending' }

describe('parseQueue', () => {
  it('trata el valor omitido por Android como cola vacía', () => {
    expect(parseQueue(undefined)).toEqual([])
  })

  it('lee una cola válida, incluida una cola vacía', () => {
    expect(parseQueue(JSON.stringify([item]))).toEqual([item])
    expect(parseQueue(null)).toEqual([])
    expect(parseQueue('[]')).toEqual([])
  })

  it.each(['{{', '{"a":1}', JSON.stringify([item, null]), JSON.stringify([item, item])])(
    'rechaza un valor ilegible o inconsistente',
    (raw) => expect(() => parseQueue(raw)).toThrow(),
  )
})
