/**
 * 补签档案办理 —— 从原档续办补签证明
 *
 * 合同档案（归档管理记录）是补签的入口：档案员从原档开出补签事项，
 * 核对原签署与补签各自获准出具的事实（来源签署登记已核准才具有证明资格），
 * 预审中确认证明将覆盖的日期，再出具收件人可在交付件查验页核验的证明。
 * 见证人姓名和经办附注只供内部查看，不随任一实际文件交出。
 */

import { listRows } from '@/data/local-store'
import type { EntryRow } from '@/data/types'
import {
  archiveCopy,
  createRevisedPacket,
  issue,
  packetKey,
  recordReceipt,
  register,
  saveReturnedEdit,
  verifyReceipt,
  verifyReturnedEdit,
} from './material-circulation'
import type {
  Copy,
  Delivery,
  Docket,
  Receipt,
  ResignCase,
  ResignFact,
  ReturnedEdit,
  Scope,
  Section,
} from './material-circulation'

export const FIRST_SIGN_FACT = 'first-sign-date'
export const RESIGN_DEADLINE_FACT = 'resign-deadline'

export type CertificatePreview = {
  packetSections: Section[]
  deliverable: { factId: string; label: string; date: string }[]
  coveredDates: string[]
  excluded: { factId: string; label: string; reason: string }[]
}

function required(value: unknown, label: string, maximum: number): string {
  if (typeof value !== 'string' || !value.trim() || value.length > maximum) {
    throw new Error(`${label}需要填写，且最多 ${maximum} 个字符`)
  }
  return value.trim()
}

function factDate(value: unknown, label: string): string {
  const date = required(value, label, 10)
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(new Date(`${date}T00:00:00Z`).valueOf())) {
    throw new Error(`${label}需要使用 YYYY-MM-DD 格式的有效日期`)
  }
  return date
}

function approved(row: EntryRow): boolean {
  return row.status === '已核准'
}

/** 同一合同的签署登记按签署日期、登记编号排序，较早一笔为原签署（首签），其余为补签。 */
export function contractSignings(documentId: string): EntryRow[] {
  return listRows('signing')
    .filter(row => String(row['文档编号'] ?? '') === documentId)
    .sort(
      (a, b) =>
        String(a['签署日期'] ?? '').localeCompare(String(b['签署日期'] ?? '')) ||
        Number(a.id) - Number(b.id),
    )
}

function buildFacts(documentId: string): ResignFact[] {
  return contractSignings(documentId).map((row, index): ResignFact => {
    const first = index === 0
    return {
      id: first ? FIRST_SIGN_FACT : index === 1 ? RESIGN_DEADLINE_FACT : `${RESIGN_DEADLINE_FACT}-${Number(row.id)}`,
      label: first ? '首签日期' : '补签期限',
      source: first ? '原签署' : '补签',
      sourceId: Number(row.id),
      date: String(row['签署日期'] ?? ''),
      correction: null,
      qualified: approved(row),
      // 首签日期的对外交阅范围收窄，仅供经办；补签事实默认对方可阅。
      scope: first ? '仅供经办' : '对方可阅',
    }
  })
}

function contractWitnesses(documentId: string): string[] {
  const names = listRows('witness')
    .filter(row => String(row['文档代号'] ?? '') === documentId)
    .map(row => String(row['见证人'] ?? '').trim())
    .filter(Boolean)
  return [...new Set(names)]
}

export function findResignCase(docket: Docket, caseId: string): ResignCase {
  const found = docket.resigns.find(item => item.id === caseId)
  if (!found) throw new Error('请先选中要办理的补签事项')
  return found
}

function findFact(item: ResignCase, factId: string): ResignFact {
  const fact = item.facts.find(candidate => candidate.id === factId)
  if (!fact) throw new Error('补签事项里没有这笔事实')
  return fact
}

/**
 * 从原档续办补签：同一原档再次进入时打开原补签事项，继续同一次补签。
 */
export function openResignCase(
  docket: Docket,
  archiveRow: EntryRow,
  counterparty: string,
  date: string,
): { item: ResignCase; created: boolean } {
  const archiveId = Number(archiveRow.id)
  if (!Number.isFinite(archiveId)) throw new Error('原档记录无效')
  const id = `resign-${archiveId}`
  const existing = docket.resigns.find(item => item.id === id)
  if (existing) return { item: existing, created: false }
  const documentId = required(archiveRow['文档代号'], '原档文档代号', 48)
  const facts = buildFacts(documentId)
  if (!facts.length) throw new Error(`合同 ${documentId} 没有签署登记，无法办理补签`)
  const note = String(archiveRow['备注'] ?? '').trim()
  const item: ResignCase = {
    id,
    documentId,
    archiveId,
    archiveCode: String(archiveRow['归档编号'] ?? ''),
    counterparty: required(counterparty, '收件人', 120),
    facts,
    witnesses: contractWitnesses(documentId),
    notes: note ? [note] : [],
    certificates: [],
    followupReference: null,
    createdAt: date,
  }
  docket.resigns.push(item)
  return { item, created: true }
}

/** 重新核对：证明资格以当前签署登记为准，见证人姓名同步自见证记录。 */
export function syncResignCase(docket: Docket, caseId: string): ResignCase {
  const item = findResignCase(docket, caseId)
  const signings = contractSignings(item.documentId)
  for (const fact of item.facts) {
    const source = signings.find(row => Number(row.id) === fact.sourceId)
    if (!source) {
      fact.qualified = false
      continue
    }
    fact.qualified = approved(source)
    fact.date = String(source['签署日期'] ?? fact.date)
  }
  item.witnesses = contractWitnesses(item.documentId)
  return item
}

/** 登记更正：更正后的日期须值班审核人核准后才能对外出具。 */
export function registerCorrection(docket: Docket, caseId: string, factId: string, date: string) {
  const fact = findFact(findResignCase(docket, caseId), factId)
  fact.correction = { date: factDate(date, '更正日期'), approved: false }
}

/** 值班审核人核准更正后的日期。 */
export function approveCorrection(docket: Docket, caseId: string, factId: string) {
  const fact = findFact(findResignCase(docket, caseId), factId)
  if (!fact.correction) throw new Error('这笔事实没有待核准的更正')
  fact.correction.approved = true
}

/** 范围复核：调整事实的对外交阅范围。 */
export function reviewFactScope(docket: Docket, caseId: string, factId: string, scope: Scope) {
  const fact = findFact(findResignCase(docket, caseId), factId)
  fact.scope = scope
}

export function addCaseNote(docket: Docket, caseId: string, note: string) {
  findResignCase(docket, caseId).notes.push(required(note, '经办附注', 1000))
}

/** 实际出具的日期：更正经核准后以新日期为准。 */
export function effectiveDate(fact: ResignFact): string {
  return fact.correction?.approved ? fact.correction.date : fact.date
}

function internalSections(item: ResignCase): Section[] {
  return [
    ...item.witnesses.map((name, index): Section => ({
      id: `witness-${index + 1}`,
      text: `见证人：${name}`,
      format: '正文',
      scope: '仅供经办',
    })),
    ...item.notes.map((note, index): Section => ({
      id: `note-${index + 1}`,
      text: `经办附注：${note}`,
      format: '正文',
      scope: '仅供经办',
    })),
  ]
}

/**
 * 预审：列出实际具有证明资格的事实、证明将覆盖的日期，
 * 以及不予出具的事实和原因。见证人姓名与经办附注只进经办原件，不进交付预览。
 */
export function previewCertificate(docket: Docket, caseId: string): CertificatePreview {
  const item = findResignCase(docket, caseId)
  const qualified = item.facts.filter(fact => fact.qualified)
  const factSections: Section[] = qualified.map(fact => ({
    id: fact.id,
    text: `${fact.label}：${effectiveDate(fact)}`,
    format: '正文',
    scope: fact.scope,
  }))
  const deliverable = qualified
    .filter(fact => fact.scope === '对方可阅')
    .map(fact => ({ factId: fact.id, label: fact.label, date: effectiveDate(fact) }))
  const excluded = item.facts
    .filter(fact => !fact.qualified || fact.scope !== '对方可阅')
    .map(fact => ({
      factId: fact.id,
      label: fact.label,
      reason: !fact.qualified ? '来源签署未核准，不具有证明资格' : '对外交阅范围收窄，仅供经办',
    }))
  return {
    packetSections: [...factSections, ...internalSections(item)],
    deliverable,
    coveredDates: deliverable.map(entry => entry.date),
    excluded,
  }
}

function nextRevision(docket: Docket, documentId: string): string {
  let serial = docket.resigns
    .filter(item => item.documentId === documentId)
    .reduce((sum, item) => sum + item.certificates.length, 0)
  let revision = `BQ${serial + 1}`
  while (docket.reviews.some(review => packetKey(review.packet) === `${documentId}/${revision}`)) {
    serial += 1
    revision = `BQ${serial + 1}`
  }
  return revision
}

/** 出具证明：交付件只保留对方可阅的事实段落，内部事项留在经办原件。 */
export function issueCertificate(docket: Docket, caseId: string, date: string): string {
  const item = syncResignCase(docket, caseId)
  const preview = previewCertificate(docket, caseId)
  if (!preview.deliverable.length) throw new Error('没有获准对外出具的事实，无法出具证明')
  const packet = {
    documentId: item.documentId,
    revision: nextRevision(docket, item.documentId),
    counterparty: item.counterparty,
    sections: preview.packetSections,
  }
  register(docket, packet)
  const reference = packetKey(packet)
  issue(docket, reference, date)
  item.certificates.push(reference)
  return reference
}

export function currentCertificate(docket: Docket, caseId: string): Delivery | null {
  const item = findResignCase(docket, caseId)
  const reference = item.certificates[item.certificates.length - 1]
  if (!reference) return null
  return docket.deliveries.find(delivery => delivery.copy.reference === reference) ?? null
}

function certificateCopy(docket: Docket, caseId: string): Copy {
  const delivery = currentCertificate(docket, caseId)
  if (!delivery) throw new Error('该补签事项尚未出具证明')
  return delivery.copy
}

/** 核对收件回执文件：同编号不同正文的文件无法替代真实回执。 */
export function verifyCaseReceipt(docket: Docket, caseId: string, input: string): Promise<Receipt> {
  return verifyReceipt(input, certificateCopy(docket, caseId))
}

/** 从原归档入口导入真实回执，登记在同一补签事项的证明上，继续同一次补签。 */
export function applyCaseReceipt(docket: Docket, caseId: string, receipt: Receipt) {
  const delivery = currentCertificate(docket, caseId)
  if (!delivery) throw new Error('该补签事项尚未出具证明')
  recordReceipt(docket, receipt)
}

export function archiveCertificate(docket: Docket, caseId: string, date: string) {
  const delivery = currentCertificate(docket, caseId)
  if (!delivery) throw new Error('该补签事项尚未出具证明')
  archiveCopy(docket, delivery.copy.reference, date)
}

/** 核对收件人从查验页回传的修订。 */
export function verifyCaseReturnedEdit(docket: Docket, caseId: string, input: string): Promise<ReturnedEdit> {
  return verifyReturnedEdit(input, certificateCopy(docket, caseId))
}

export function saveCaseReturnedEdit(docket: Docket, caseId: string, edit: ReturnedEdit) {
  certificateCopy(docket, caseId)
  saveReturnedEdit(docket, edit)
}

/** 经办从回传生成后续审阅，并挂回原补签事项。 */
export function createFollowup(docket: Docket, caseId: string, edit: ReturnedEdit, version: string): string {
  const item = findResignCase(docket, caseId)
  const reference = createRevisedPacket(docket, edit, version)
  item.followupReference = reference
  return reference
}
