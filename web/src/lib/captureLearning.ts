import { merchantKey } from './categorize'

export const captureLearningKey = (meId: string, householdId: string) => `contigo-capture-learning:${meId}:${householdId}`

export function readCaptureLearning(storage: Pick<Storage, 'getItem'>, key: string) {
  try {
    const value: unknown = JSON.parse(storage.getItem(key) ?? '[]')
    if (!Array.isArray(value)) return []
    return value.flatMap((entry: unknown) => {
      if (!Array.isArray(entry)) return []
      const [note, category_id] = entry as unknown[]
      return typeof note === 'string' && typeof category_id === 'string' && note === merchantKey(note) && note.length > 0 && note.length <= 70
        ? [{ note, category_id, remembered: true as const }] : []
    })
  } catch {
    return []
  }
}

export function rememberCaptureCategory(storage: Pick<Storage, 'getItem' | 'setItem'>, key: string, merchant: string, categoryId: string) {
  const note = merchantKey(merchant)
  if (!note || note.length > 70) return
  const rules = readCaptureLearning(storage, key).filter((rule) => rule.note !== note)
  storage.setItem(key, JSON.stringify([[note, categoryId], ...rules.slice(0, 999).map((rule) => [rule.note, rule.category_id])]))
}
