// @ts-nocheck
/**
 * 补签档案办理 —— 验收场景测试
 *
 * 覆盖：
 *   1. 从原档续办补签，列出原签署与补签各自获准出具的事实
 *   2. 两笔签署都核准时，签署完成触发归档仍只产生较早一笔的档案
 *   3. 预审展示证明将覆盖的日期；范围复核与更正核准决定事实能否对外出具
 *   4. 路径一：只载补签期限的证明（首件没有首签日期段）
 *   5. 路径二：合件在正式核准后可选择新日期
 *   6. 回传生成后续审阅，刷新后核清对应的证明及原补签事项
 *   7. 旧首签档案核验：初次签收仍以旧实件为准
 *   8. 同编号不同正文无法替代补签回执；真实回执从原归档入口导入并继续同一次补签
 *   9. 见证人姓名和经办附注不随任一实际文件交出
 */

import { describe, it, expect, beforeEach } from 'vitest'
import { listRows, saveRows } from '@/data/local-store'
import type { EntryRow } from '@/data/types'
import {
  archiveCopy,
  issue,
  loadDocket,
  makeReceipt,
  makeReturnedEdit,
  readCopy,
  recordReceipt,
  register,
  updateDocket,
  verifyReceipt,
} from '@/domain/material-circulation'
import type { Copy, Packet } from '@/domain/material-circulation'
import {
  FIRST_SIGN_FACT,
  RESIGN_DEADLINE_FACT,
  addCaseNote,
  applyCaseReceipt,
  approveCorrection,
  archiveCertificate,
  createFollowup,
  currentCertificate,
  findResignCase,
  issueCertificate,
  openResignCase,
  previewCertificate,
  registerCorrection,
  reviewFactScope,
  saveCaseReturnedEdit,
  syncResignCase,
  verifyCaseReceipt,
  verifyCaseReturnedEdit,
} from '@/domain/resign-archive'
import { signingCompletesArchive } from '@/domain/cross-module'

const NOW = '2026-12-11T08:00:00.000Z'
const FIRST_ISSUED = '2026-08-21T08:00:00.000Z'
const FIRST_ARCHIVED = '2026-08-22T08:00:00.000Z'
const CERT_ISSUED = '2026-12-01T08:00:00.000Z'
const COUNTERPARTY = '北岭设备合作方'

function row(id: number, fields: Record<string, string>, status = '已核准'): EntryRow {
  return { id, status, pending: status !== '已核准', abnormal: false, ...fields }
}

/** 准备同一合同的首签日期和补签期限（补签期限已独立核准），以及见证记录和原档。 */
function prepareContract() {
  saveRows('signing', [
    row(1, { 文档编号: 'HT-0901', 签署方式: '首签', 签署日期: '2026-08-20', 签署标识: 'SIGN-HT-0901-1', 经手律师: '周律师', 登记日期: '2026-08-20', 备注: '首签登记' }),
    row(2, { 文档编号: 'HT-0901', 签署方式: '补签', 签署日期: '2026-12-31', 签署标识: 'SIGN-HT-0901-2', 经手律师: '周律师', 登记日期: '2026-11-01', 备注: '补签期限独立核准' }),
  ])
  saveRows('witness', [
    row(1, { 见证编号: 'WITN-HT-0901', 见证人: '陈见证', 见证日期: '2026-08-20', 文档代号: 'HT-0901', 经手律师: '周律师', 登记日期: '2026-08-20', 备注: '首签见证' }),
  ])
  saveRows('archive', [
    row(7, { 归档编号: 'ARCH-HT-0901', 保存期限: '10年', 归档位置: '合同档案区-A1', 文档代号: 'HT-0901', 经手律师: '周律师', 登记日期: '2026-08-21', 备注: '首签证明已签收归档' }),
  ])
}

function archiveRow(): EntryRow {
  return listRows('archive').find(item => item['归档编号'] === 'ARCH-HT-0901')!
}

function openCase(): string {
  let id = ''
  updateDocket(localStorage, docket => {
    id = openResignCase(docket, archiveRow(), COUNTERPARTY, NOW).item.id
  })
  return id
}

/** 首签证明已签收归档。 */
async function archiveFirstCertificate(): Promise<{ copy: Copy; receipt: { reference: string; copyDigest: string; acknowledgedAt: string } }> {
  const packet: Packet = {
    documentId: 'HT-0901',
    revision: 'R1',
    counterparty: COUNTERPARTY,
    sections: [
      { id: 'first-sign-date', text: '首签日期：2026-08-20', format: '正文', scope: '对方可阅' },
      { id: 'witness-1', text: '见证人：陈见证', format: '正文', scope: '仅供经办' },
    ],
  }
  updateDocket(localStorage, docket => {
    register(docket, packet)
    issue(docket, 'HT-0901/R1', FIRST_ISSUED)
  })
  const copy = loadDocket(localStorage).deliveries[0].copy
  const receipt = await makeReceipt(copy)
  updateDocket(localStorage, docket => {
    recordReceipt(docket, receipt)
    archiveCopy(docket, 'HT-0901/R1', FIRST_ARCHIVED)
  })
  return { copy, receipt }
}

beforeEach(() => {
  localStorage.clear()
  prepareContract()
})

// ────────────────────────────────────────────────────────
// 1. 从原档续办补签：事实清单与证明资格
// ────────────────────────────────────────────────────────

describe('补签档案办理视图：事实清单', () => {
  it('从原档开立补签事项，列出原签署与补签各自获准出具的事实', () => {
    const caseId = openCase()
    const item = findResignCase(loadDocket(localStorage), caseId)
    expect(item.documentId).toBe('HT-0901')
    expect(item.archiveCode).toBe('ARCH-HT-0901')
    expect(item.counterparty).toBe(COUNTERPARTY)

    const [first, resign] = item.facts
    expect(item.facts.length).toBe(2)
    // 原签署事实：首签日期，对外交阅范围收窄
    expect(first.id).toBe(FIRST_SIGN_FACT)
    expect(first.label).toBe('首签日期')
    expect(first.source).toBe('原签署')
    expect(first.date).toBe('2026-08-20')
    expect(first.qualified).toBe(true)
    expect(first.scope).toBe('仅供经办')
    // 补签事实：补签期限，已独立核准
    expect(resign.id).toBe(RESIGN_DEADLINE_FACT)
    expect(resign.label).toBe('补签期限')
    expect(resign.source).toBe('补签')
    expect(resign.date).toBe('2026-12-31')
    expect(resign.qualified).toBe(true)
    expect(resign.scope).toBe('对方可阅')
    // 内部事项
    expect(item.witnesses).toEqual(['陈见证'])
    expect(item.notes).toEqual(['首签证明已签收归档'])
  })

  it('同一原档再次进入时打开原补签事项，继续同一次补签', () => {
    const caseId = openCase()
    updateDocket(localStorage, docket => reviewFactScope(docket, caseId, FIRST_SIGN_FACT, '对方可阅'))
    let created = true
    let reopened = ''
    updateDocket(localStorage, docket => {
      const result = openResignCase(docket, archiveRow(), COUNTERPARTY, NOW)
      created = result.created
      reopened = result.item.id
    })
    expect(created).toBe(false)
    expect(reopened).toBe(caseId)
    const item = findResignCase(loadDocket(localStorage), caseId)
    expect(item.facts[0].scope).toBe('对方可阅')
    expect(loadDocket(localStorage).resigns.length).toBe(1)
  })

  it('原档缺少文档代号或合同没有签署登记时无法开案', () => {
    saveRows('archive', [
      row(8, { 归档编号: 'ARCH-EMPTY', 保存期限: '10年', 归档位置: '合同档案区-A2', 文档代号: '', 经手律师: '周律师', 登记日期: '2026-08-21', 备注: '' }),
      row(9, { 归档编号: 'ARCH-UNKNOWN', 保存期限: '10年', 归档位置: '合同档案区-A3', 文档代号: 'HT-9999', 经手律师: '周律师', 登记日期: '2026-08-21', 备注: '' }),
    ])
    expect(() =>
      updateDocket(localStorage, docket => openResignCase(docket, listRows('archive')[0], COUNTERPARTY, NOW)),
    ).toThrow('文档代号')
    expect(() =>
      updateDocket(localStorage, docket => openResignCase(docket, listRows('archive')[1], COUNTERPARTY, NOW)),
    ).toThrow('没有签署登记')
  })

  it('核对实际具有证明资格的事实：补签期限独立核准后才具备资格', () => {
    // 补签期限尚未核准
    saveRows('signing', [
      row(1, { 文档编号: 'HT-0901', 签署方式: '首签', 签署日期: '2026-08-20', 签署标识: 'SIGN-HT-0901-1', 经手律师: '周律师', 登记日期: '2026-08-20', 备注: '首签登记' }),
      row(2, { 文档编号: 'HT-0901', 签署方式: '补签', 签署日期: '2026-12-31', 签署标识: 'SIGN-HT-0901-2', 经手律师: '周律师', 登记日期: '2026-11-01', 备注: '补签期限待核准' }, '拟稿'),
    ])
    const caseId = openCase()
    let item = findResignCase(loadDocket(localStorage), caseId)
    expect(item.facts[1].qualified).toBe(false)
    let preview = previewCertificate(loadDocket(localStorage), caseId)
    expect(preview.deliverable.length).toBe(0)
    expect(preview.excluded.some(entry => entry.factId === RESIGN_DEADLINE_FACT && entry.reason.includes('证明资格'))).toBe(true)
    expect(() =>
      updateDocket(localStorage, docket => issueCertificate(docket, caseId, CERT_ISSUED)),
    ).toThrow('没有获准对外出具的事实')

    // 补签期限独立核准后重新核对
    saveRows('signing', [
      row(1, { 文档编号: 'HT-0901', 签署方式: '首签', 签署日期: '2026-08-20', 签署标识: 'SIGN-HT-0901-1', 经手律师: '周律师', 登记日期: '2026-08-20', 备注: '首签登记' }),
      row(2, { 文档编号: 'HT-0901', 签署方式: '补签', 签署日期: '2026-12-31', 签署标识: 'SIGN-HT-0901-2', 经手律师: '周律师', 登记日期: '2026-11-01', 备注: '补签期限独立核准' }),
    ])
    updateDocket(localStorage, docket => { syncResignCase(docket, caseId) })
    item = findResignCase(loadDocket(localStorage), caseId)
    expect(item.facts[1].qualified).toBe(true)
    preview = previewCertificate(loadDocket(localStorage), caseId)
    expect(preview.deliverable.map(entry => entry.label)).toEqual(['补签期限'])
  })
})

// ────────────────────────────────────────────────────────
// 2. 两笔签署都核准时，签署完成触发归档仍只产生较早一笔的档案
// ────────────────────────────────────────────────────────

describe('签署完成触发归档', () => {
  it('两笔签署都核准时仍只产生较早一笔的档案', () => {
    const later = signingCompletesArchive(2)
    expect(later.created).toBe(false)
    expect(later.message).toContain('较早')

    const earlier = signingCompletesArchive(1)
    expect(earlier.created).toBe(true)
    expect(earlier.sign_date).toBe('2026-08-20')

    const again = signingCompletesArchive(1)
    expect(again.created).toBe(false)

    const archives = listRows('archive').filter(item => item['文档代号'] === 'HT-0901' && item['备注'] === '签署登记#1完成后自动触发归档')
    expect(archives.length).toBe(1)
    expect(listRows('archive').some(item => String(item['备注']).includes('签署登记#2'))).toBe(false)
  })
})

// ────────────────────────────────────────────────────────
// 3. 预审：证明将覆盖的日期
// ────────────────────────────────────────────────────────

describe('预审', () => {
  it('展示证明将覆盖的日期，并说明不予出具的事实', () => {
    const caseId = openCase()
    let preview = previewCertificate(loadDocket(localStorage), caseId)
    // 首签日期对外交阅范围收窄，证明只覆盖补签期限
    expect(preview.coveredDates).toEqual(['2026-12-31'])
    expect(preview.deliverable).toEqual([{ factId: RESIGN_DEADLINE_FACT, label: '补签期限', date: '2026-12-31' }])
    expect(preview.excluded).toEqual([
      { factId: FIRST_SIGN_FACT, label: '首签日期', reason: '对外交阅范围收窄，仅供经办' },
    ])

    // 当班完成范围复核后，证明覆盖两笔日期
    updateDocket(localStorage, docket => reviewFactScope(docket, caseId, FIRST_SIGN_FACT, '对方可阅'))
    preview = previewCertificate(loadDocket(localStorage), caseId)
    expect(preview.coveredDates).toEqual(['2026-08-20', '2026-12-31'])
    expect(preview.excluded.length).toBe(0)
  })

  it('更正未经正式核准前，预审仍按原获准日期出具', () => {
    const caseId = openCase()
    updateDocket(localStorage, docket => {
      registerCorrection(docket, caseId, FIRST_SIGN_FACT, '2026-08-25')
      reviewFactScope(docket, caseId, FIRST_SIGN_FACT, '对方可阅')
    })
    const preview = previewCertificate(loadDocket(localStorage), caseId)
    expect(preview.deliverable).toEqual([
      { factId: FIRST_SIGN_FACT, label: '首签日期', date: '2026-08-20' },
      { factId: RESIGN_DEADLINE_FACT, label: '补签期限', date: '2026-12-31' },
    ])
  })
})

// ────────────────────────────────────────────────────────
// 4. 路径一：从原档出实际只载补签期限的证明
// ────────────────────────────────────────────────────────

describe('路径一：只载补签期限的证明', () => {
  it('首件只载补签期限，收件人就期限回传，首签日期无段可选', async () => {
    const caseId = openCase()
    let reference = ''
    updateDocket(localStorage, docket => {
      reference = issueCertificate(docket, caseId, CERT_ISSUED)
    })
    expect(reference).toBe('HT-0901/BQ1')

    const delivery = currentCertificate(loadDocket(localStorage), caseId)!
    expect(delivery.copy.sections).toEqual([
      { id: RESIGN_DEADLINE_FACT, text: '补签期限：2026-12-31', format: '正文', scope: '对方可阅' },
    ])
    // 收件人可在查验页打开同一份证明
    const received = readCopy(JSON.stringify(delivery.copy))
    expect(received).toEqual(delivery.copy)

    // 本班收件人就期限从查验页回传修改意见
    const edit = await makeReturnedEdit(received, RESIGN_DEADLINE_FACT, '补签期限：2027-01-15')
    expect(edit.sectionId).toBe(RESIGN_DEADLINE_FACT)
    // 第一种首件没有首签日期段，无法选择回传
    await expect(makeReturnedEdit(received, FIRST_SIGN_FACT, '首签日期：2026-08-25')).rejects.toThrow('没有这个段落')
  })
})

// ────────────────────────────────────────────────────────
// 5. 路径二：合件在正式核准后可选择新日期
// ────────────────────────────────────────────────────────

describe('路径二：同一对外证明上的新日期及补签期限', () => {
  it('值班审核人核准更正后的首签日期，范围复核后合件交获准的新日期及补签期限', async () => {
    const caseId = openCase()
    updateDocket(localStorage, docket => {
      registerCorrection(docket, caseId, FIRST_SIGN_FACT, '2026-08-25')
      approveCorrection(docket, caseId, FIRST_SIGN_FACT)
      reviewFactScope(docket, caseId, FIRST_SIGN_FACT, '对方可阅')
    })
    const preview = previewCertificate(loadDocket(localStorage), caseId)
    expect(preview.coveredDates).toEqual(['2026-08-25', '2026-12-31'])

    let reference = ''
    updateDocket(localStorage, docket => {
      reference = issueCertificate(docket, caseId, CERT_ISSUED)
    })
    const delivery = currentCertificate(loadDocket(localStorage), caseId)!
    expect(delivery.copy.sections.map(section => section.text)).toEqual([
      '首签日期：2026-08-25',
      '补签期限：2026-12-31',
    ])

    // 合件在正式核准后，收件人可选择新日期回传
    const received = readCopy(JSON.stringify(delivery.copy))
    const edit = await makeReturnedEdit(received, FIRST_SIGN_FACT, '首签日期：2026-08-26')
    expect(edit.sectionId).toBe(FIRST_SIGN_FACT)
    expect(edit.reference).toBe(reference)
  })
})

// ────────────────────────────────────────────────────────
// 6. 回传生成后续审阅，刷新后核清关联
// ────────────────────────────────────────────────────────

describe('后续审阅', () => {
  it('经办从新回传生成后续审阅，刷新后核清它对应的证明及关联的原补签事项', async () => {
    const caseId = openCase()
    updateDocket(localStorage, docket => { issueCertificate(docket, caseId, CERT_ISSUED) })
    const copy = currentCertificate(loadDocket(localStorage), caseId)!.copy

    // 收件人从实际首件提交期限修订
    const editFile = JSON.stringify(await makeReturnedEdit(copy, RESIGN_DEADLINE_FACT, '补签期限：2027-01-15'))
    const edit = await verifyCaseReturnedEdit(loadDocket(localStorage), caseId, editFile)
    updateDocket(localStorage, docket => saveCaseReturnedEdit(docket, caseId, edit))

    // 经办生成后续审阅
    let followup = ''
    updateDocket(localStorage, docket => {
      followup = createFollowup(docket, caseId, edit, 'R2')
    })
    expect(followup).toBe('HT-0901/R2')

    // 刷新后核清关联
    const reloaded = loadDocket(localStorage)
    const item = findResignCase(reloaded, caseId)
    expect(item.followupReference).toBe('HT-0901/R2')
    const review = reloaded.reviews.find(candidate => candidate.packet.revision === 'R2')
    expect(review).toBeDefined()
    expect(review!.state).toBe('待审阅')
    const reply = reloaded.replies.find(candidate => candidate.nextReference === 'HT-0901/R2')
    expect(reply!.edit.reference).toBe('HT-0901/BQ1')
    // 后续审阅正文已采用回传的期限，内部事项仍仅供经办
    const sections = review!.packet.sections
    expect(sections.find(section => section.id === RESIGN_DEADLINE_FACT)!.text).toBe('补签期限：2027-01-15')
    expect(sections.find(section => section.id === 'witness-1')!.scope).toBe('仅供经办')
    expect(sections.find(section => section.id === 'note-1')!.scope).toBe('仅供经办')
  })
})

// ────────────────────────────────────────────────────────
// 7. 旧首签档案核验：初次签收仍以旧实件为准
// ────────────────────────────────────────────────────────

describe('旧首签档案核验', () => {
  it('补签办结后，旧首签证明的初次签收仍以旧实件为准', async () => {
    const { copy: oldCopy, receipt: oldReceipt } = await archiveFirstCertificate()

    // 完成一次补签：出具证明、登记真实回执、归档
    const caseId = openCase()
    updateDocket(localStorage, docket => { issueCertificate(docket, caseId, CERT_ISSUED) })
    const copy = currentCertificate(loadDocket(localStorage), caseId)!.copy
    const receipt = await verifyCaseReceipt(loadDocket(localStorage), caseId, JSON.stringify(await makeReceipt(copy)))
    updateDocket(localStorage, docket => {
      applyCaseReceipt(docket, caseId, receipt)
      archiveCertificate(docket, caseId, NOW)
    })

    const reloaded = loadDocket(localStorage)
    const oldDelivery = reloaded.deliveries.find(delivery => delivery.copy.reference === 'HT-0901/R1')!
    // 初次签收与归档记录不变
    expect(oldDelivery.acknowledgedAt).toBe(oldReceipt.acknowledgedAt)
    expect(oldDelivery.archivedAt).toBe(FIRST_ARCHIVED)
    expect(oldDelivery.receipt).toEqual(oldReceipt)
    // 旧实件仍通过核验
    const checked = await verifyReceipt(JSON.stringify(oldReceipt), oldCopy)
    expect(checked).toEqual(oldReceipt)
    // 已归档的旧件不再登记新回执
    updateDocket(localStorage, docket => {
      expect(() => recordReceipt(docket, { ...oldReceipt })).toThrow('已经归档')
    })
  })
})

// ────────────────────────────────────────────────────────
// 8. 回执替代失败后再导入真实回执，继续同一次补签
// ────────────────────────────────────────────────────────

describe('补签回执核验', () => {
  it('同编号不同正文的文件无法替代补签回执，真实回执从原归档入口导入后继续同一次补签', async () => {
    const caseId = openCase()
    updateDocket(localStorage, docket => { issueCertificate(docket, caseId, CERT_ISSUED) })
    const copy = currentCertificate(loadDocket(localStorage), caseId)!.copy

    // 同编号不同正文的文件：编号照抄，正文摘要对不上
    const lookalike: Copy = {
      ...copy,
      sections: [{ id: RESIGN_DEADLINE_FACT, text: '补签期限：2027-06-30', format: '正文', scope: '对方可阅' }],
    }
    const fake = await makeReceipt(lookalike)
    expect(fake.reference).toBe(copy.reference)
    await expect(verifyCaseReceipt(loadDocket(localStorage), caseId, JSON.stringify(fake))).rejects.toThrow('不匹配')
    // 替代失败不影响补签事项
    let item = findResignCase(loadDocket(localStorage), caseId)
    expect(item.certificates).toEqual(['HT-0901/BQ1'])
    expect(currentCertificate(loadDocket(localStorage), caseId)!.acknowledgedAt).toBeNull()

    // 从原归档入口导入真实回执
    const real = await verifyCaseReceipt(loadDocket(localStorage), caseId, JSON.stringify(await makeReceipt(copy)))
    updateDocket(localStorage, docket => applyCaseReceipt(docket, caseId, real))
    const reloaded = loadDocket(localStorage)
    item = findResignCase(reloaded, caseId)
    // 仍是同一次补签：同一事项、同一份证明
    expect(item.id).toBe(caseId)
    expect(item.certificates).toEqual(['HT-0901/BQ1'])
    const delivery = currentCertificate(reloaded, caseId)!
    expect(delivery.acknowledgedAt).toBe(real.acknowledgedAt)
    expect(delivery.receipt).toEqual(real)
  })
})

// ────────────────────────────────────────────────────────
// 9. 见证人姓名和经办附注不随任一实际文件交出
// ────────────────────────────────────────────────────────

describe('内部事项保密', () => {
  it('见证人姓名和经办附注只留在经办原件，不随任一实际文件交出', async () => {
    const caseId = openCase()
    updateDocket(localStorage, docket => {
      addCaseNote(docket, caseId, '交班前复核范围')
      registerCorrection(docket, caseId, FIRST_SIGN_FACT, '2026-08-25')
      approveCorrection(docket, caseId, FIRST_SIGN_FACT)
      reviewFactScope(docket, caseId, FIRST_SIGN_FACT, '对方可阅')
      issueCertificate(docket, caseId, CERT_ISSUED)
    })
    const reloaded = loadDocket(localStorage)
    const copy = currentCertificate(reloaded, caseId)!.copy

    // 经办原件保留内部事项，且仅供经办
    const review = reloaded.reviews.find(candidate => candidate.packet.revision === 'BQ1')!
    const internal = review.packet.sections.filter(section => section.scope === '仅供经办')
    expect(internal.some(section => section.text.includes('陈见证'))).toBe(true)
    expect(internal.some(section => section.text.includes('交班前复核范围'))).toBe(true)

    const forbidden = ['陈见证', '交班前复核范围', '首签证明已签收归档']
    const artifacts: string[] = []
    // 证明（交付件）
    artifacts.push(JSON.stringify(copy))
    // 收件回执
    artifacts.push(JSON.stringify(await makeReceipt(copy)))
    // 修订回传
    artifacts.push(JSON.stringify(await makeReturnedEdit(copy, RESIGN_DEADLINE_FACT, '补签期限：2027-01-15')))
    // 交接包
    artifacts.push(JSON.stringify({ batch: 'B1', recipient: COUNTERPARTY, copies: [copy] }))
    // 后续审阅出具的新证明
    const edit = await verifyCaseReturnedEdit(reloaded, caseId, artifacts[2])
    updateDocket(localStorage, docket => {
      saveCaseReturnedEdit(docket, caseId, edit)
      createFollowup(docket, caseId, edit, 'R2')
      issue(docket, 'HT-0901/R2', NOW)
    })
    const followupCopy = loadDocket(localStorage).deliveries.find(delivery => delivery.copy.reference === 'HT-0901/R2')!.copy
    artifacts.push(JSON.stringify(followupCopy))

    for (const artifact of artifacts) {
      for (const text of forbidden) {
        expect(artifact.includes(text)).toBe(false)
      }
    }
  })
})
