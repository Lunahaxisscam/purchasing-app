const storageKey = accountId => `purchasing.boq.documents.v1:${accountId}`

export const offerStatusLabels = {
  DRAFT: 'Belum dikirim',
  TERKIRIM: 'Terkirim',
  DISETUJUI: 'Disetujui',
  DITOLAK: 'Ditolak'
}

export function isSentBoq(payload) {
  const status = payload.offerStatus?.status
  return status === 'TERKIRIM' || status === 'DISETUJUI' || status === 'DITOLAK'
}

export function readBoqDocuments(storage, accountId) {
  const raw = storage.getItem(storageKey(accountId))
  if (raw === null) return []
  const documents = JSON.parse(raw)
  if (!Array.isArray(documents) || !documents.every(doc =>
    typeof doc?.id === 'string' && typeof doc.savedAt === 'string' && Number.isFinite(Date.parse(doc.savedAt)) &&
    doc.payload?.version === 5 && Array.isArray(doc.payload.items)
  )) throw new Error('Invalid local BOQ documents')
  return documents
}

export function saveBoqDocument(storage, accountId, { id, payload }) {
  const documents = readBoqDocuments(storage, accountId)
  const previous = documents.find(doc => doc.id === id)
  if (documents.some(doc => doc.id !== id && doc.payload.boqReff === payload.boqReff)) {
    throw Object.assign(new Error('BOQ reference already exists'), { code: 'DUPLICATE_REFERENCE' })
  }
  const saved = {
    id: previous?.id ?? globalThis.crypto.randomUUID(),
    savedAt: new Date().toISOString(),
    payload
  }
  storage.setItem(storageKey(accountId), JSON.stringify([saved, ...documents.filter(doc => doc.id !== saved.id)]))
  return saved
}

export function nextBoqReference(documents) {
  let max = 0
  for (const { payload } of documents) {
    const match = /^BOQ-(\d+)$/i.exec(payload.boqReff)
    const number = match && Number(match[1])
    if (Number.isSafeInteger(number) && number > max && number < Number.MAX_SAFE_INTEGER) max = number
  }
  return `BOQ-${String(max + 1).padStart(3, '0')}`
}
