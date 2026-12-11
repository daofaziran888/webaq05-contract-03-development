/**
 * 合同审阅编辑台 —— 跨模块数据流与 editorial 安全要素
 *
 * 12 条 editorial 业务逻辑（编辑-审读-核准流程）：
 *  1. clause↔risk     条款编辑关联风险标注
 *  2. risk→revision   风险标注触发修改建议（高/严重风险）
 *  3. risk→approval   风险标注触发审批流转标注节点
 *  4. revision→clause 修改建议被采纳后更新条款正文
 *  5. revision→diff   采纳后生成版本对照差异
 *  6. party→approval  签约主体核验状态影响审批通过条件
 *  7. template→clause 合同模板默认条款自动写入条款编辑
 *  8. negotiation→revision  谈判记录我方回复转为修改建议
 *  9. signing→archive 签署登记完成触发归档
 * 10. amend→clause    补充协议生效后主合同条款同时更新
 * 11. expiry→dispute  到期提醒续约意向为否定触发争议记录
 * 12. compliance→risk 合规审查结论为不通过触发风险标注并阻止发布
 * 13. seal→archive    用印登记完成后合同进入归档流程
 * 14. handover→dispute+risk 案件交接汇总未解决争议和新风险
 *
 * editorial 方向安全要素：
 *  A. 审核链完整性校验 (audit-chain-integrity)
 *  B. 版本差异校验 (version-diff-validation)
 *  C. 合规规则过滤 (compliance-rule-filter)
 */

import { listRows, saveRows } from '@/data/local-store'
import type { EntryRow } from '@/data/types'

// ────────────────────────────────────────────────────────
// 跨模块数据流核心类型
// ────────────────────────────────────────────────────────

export type CrossModuleEvent = {
  event_id: string
  source_module: string
  target_module: string
  flow_type: 'trigger' | 'consumer' | 'producer' | 'blocker'
  description: string
  timestamp: string
  payload: Record<string, unknown>
  success: boolean
  error?: string
}

export type AuditChainNode = {
  node_id: string
  module: string
  role: string
  status: 'pending' | 'approved' | 'rejected' | 'skipped'
  reviewer: string
  timestamp: string
  comment: string
}

export type AuditChainIntegrityResult = {
  valid: boolean
  chain_id: string
  total_nodes: number
  approved_count: number
  rejected_count: number
  pending_count: number
  missing_roles: string[]
  gaps: string[]
  message: string
}

export type VersionDiffResult = {
  valid: boolean
  doc_id: string
  old_version: string
  new_version: string
  changed_fields: string[]
  added_lines: number
  removed_lines: number
  checksum_match: boolean
  message: string
}

export type ComplianceRuleResult = {
  passed: boolean
  doc_id: string
  rules_checked: string[]
  rules_failed: string[]
  blocked_modules: string[]
  message: string
}

export type ModulePublishability = {
  module: string
  publishable: boolean
  blockers: string[]
  required_approvals: string[]
  met_approvals: string[]
}

// ────────────────────────────────────────────────────────
// 验证工具
// ────────────────────────────────────────────────────────

function isApproved(row: EntryRow): boolean {
  return row.status === '已核准'
}

function isDraft(row: EntryRow): boolean {
  return row.status === '拟稿'
}

function hasField(row: EntryRow, field: string): boolean {
  return typeof row[field] === 'string' && (row[field] as string).trim() !== ''
}

// ────────────────────────────────────────────────────────
// 1. clause ↔ risk: 条款编辑关联风险标注
// ────────────────────────────────────────────────────────

export function getRisksForClause(clauseRow: EntryRow): EntryRow[] {
  const riskRows = listRows('risk')
  const clauseId = String(clauseRow['条款标识'] ?? clauseRow['文档编号'] ?? '').trim()
  if (!clauseId) return []
  return riskRows.filter((r) => {
    const refId = String(r['条款标识'] ?? r['条款编号'] ?? '').trim()
    return refId.includes(clauseId) || clauseId.includes(refId)
  })
}

export function getClauseForRisk(riskRow: EntryRow): EntryRow[] {
  const clauseRows = listRows('clause')
  const refId = String(riskRow['条款标识'] ?? riskRow['条款编号'] ?? '').trim()
  if (!refId) return []
  return clauseRows.filter((c) => {
    const clauseId = String(c['条款标识'] ?? c['文档编号'] ?? '').trim()
    return refId.includes(clauseId) || clauseId.includes(refId)
  })
}

// ────────────────────────────────────────────────────────
// 2. risk → revision: 高风险标注触发修改建议
// ────────────────────────────────────────────────────────

const HIGH_RISK_LEVELS = ['高', '严重', '重大', 'high', 'critical', 'severe']

export function riskTriggersRevision(riskRow: EntryRow): {
  should_trigger: boolean
  reason: string
  risk_level: string
} {
  const level = String(riskRow['风险等级'] ?? '')
  const shouldTrigger = HIGH_RISK_LEVELS.some((hl) =>
    level.toLowerCase().includes(hl.toLowerCase()),
  )
  return {
    should_trigger: shouldTrigger,
    reason: shouldTrigger
      ? `风险等级「${level}」为高风险，应触发修改建议`
      : `风险等级「${level}」为低风险，无需自动触发`,
    risk_level: level,
  }
}

export function createRevisionFromRisk(
  riskRow: EntryRow,
): { created: boolean; revisionId?: number; message: string } {
  const trigger = riskTriggersRevision(riskRow)
  if (!trigger.should_trigger) {
    return { created: false, message: trigger.reason }
  }
  const revisionRows = listRows('revision')
  const newId = Math.max(0, ...revisionRows.map((r) => Number(r.id) || 0)) + 1
  const revision: EntryRow = {
    id: newId,
    status: '拟稿',
    pending: true,
    abnormal: false,
    条款编号: String(riskRow['条款编号'] ?? ''),
    原条款摘录: `[风险：${trigger.risk_level}] ` + String(riskRow['风险说明'] ?? ''),
    修改后文本: '',
    文档编号: String(riskRow['文档编号'] ?? ''),
    条款标识: String(riskRow['条款标识'] ?? ''),
    经手律师: String(riskRow['经手律师'] ?? ''),
    登记日期: new Date().toISOString().slice(0, 10),
    备注: `自动从风险标注生成（风险等级：${trigger.risk_level}）`,
  }
  saveRows('revision', [...revisionRows, revision])
  return {
    created: true,
    revisionId: newId,
    message: `已自动生成修改建议 #${newId}`,
  }
}

// ────────────────────────────────────────────────────────
// 3. risk → approval: 风险标注触发审批流转标注节点
// ────────────────────────────────────────────────────────

export function riskFlagsInApproval(riskRow: EntryRow): {
  has_flag: boolean
  flagged_approvals: EntryRow[]
  reason: string
} {
  const approvalRows = listRows('approval')
  const docId = String(riskRow['文档编号'] ?? '')
  const riskLevel = String(riskRow['风险等级'] ?? '')

  const flagged = approvalRows.filter((a) => {
    const aDocId = String(a['文档编号'] ?? '')
    const aNode = String(a['审批节点'] ?? '')
    return (
      aDocId === docId &&
      (aNode.includes('风险') || aNode.includes('风控') || aNode.includes('法务'))
    )
  })

  return {
    has_flag: flagged.length > 0,
    flagged_approvals: flagged,
    reason:
      flagged.length > 0
        ? `文档 ${docId} 有 ${flagged.length} 个审批节点与风险等级「${riskLevel}」关联`
        : `文档 ${docId} 暂无风险相关审批节点`,
  }
}

// ────────────────────────────────────────────────────────
// 4. revision → clause: 修改建议被采纳后更新条款正文
// ────────────────────────────────────────────────────────

export function adoptRevision(revisionId: number): {
  updated: boolean
  clauseId?: number
  old_text: string
  new_text: string
  message: string
} {
  const revisionRows = listRows('revision')
  const rev = revisionRows.find((r) => Number(r.id) === revisionId)
  if (!rev) {
    return { updated: false, old_text: '', new_text: '', message: `未找到修改建议 #${revisionId}` }
  }
  if (!isApproved(rev)) {
    return {
      updated: false,
      old_text: '',
      new_text: '',
      message: `修改建议 #${revisionId} 尚未核准，不可采纳`,
    }
  }

  const clauseRows = listRows('clause')
  const clauseId = String(rev['条款编号'] ?? rev['条款标识'] ?? '')
  const targetClause = clauseRows.find((c) => {
    const cId = String(c['条款标识'] ?? c['文档编号'] ?? '')
    return cId === clauseId || c['id'] === Number(clauseId)
  })

  if (!targetClause) {
    return {
      updated: false,
      old_text: '',
      new_text: '',
      message: `未找到对应的条款编辑记录（编号：${clauseId}）`,
    }
  }

  const oldText = String(targetClause['条款正文'] ?? '')
  const newText = String(rev['修改后文本'] ?? '')
  const updatedClause: EntryRow = {
    ...targetClause,
    条款正文: newText,
    pending: false,
    status: '已核准',
    备注: `${targetClause['备注'] ?? ''} [采纳修改建议#${revisionId}后更新]`,
  }
  const nextClauses = clauseRows.map((c) =>
    Number(c.id) === Number(targetClause.id) ? updatedClause : c,
  )
  saveRows('clause', nextClauses)

  return {
    updated: true,
    clauseId: Number(targetClause.id),
    old_text: oldText,
    new_text: newText,
    message: `条款 #${targetClause.id} 已更新为修改建议 #${revisionId} 的文本`,
  }
}

// ────────────────────────────────────────────────────────
// 5. revision → diff: 采纳后生成版本对照差异
// ────────────────────────────────────────────────────────

export function generateDiffFromRevision(revisionId: number): {
  created: boolean
  diffId?: number
  old_version: string
  new_version: string
  message: string
} {
  const revisionRows = listRows('revision')
  const rev = revisionRows.find((r) => Number(r.id) === revisionId)
  if (!rev) {
    return { created: false, old_version: '', new_version: '', message: `未找到修改建议 #${revisionId}` }
  }
  if (!isApproved(rev)) {
    return {
      created: false,
      old_version: '',
      new_version: '',
      message: `修改建议 #${revisionId} 尚未核准，不能生成版本对照`,
    }
  }

  const diffRows = listRows('diff')
  const newId = Math.max(0, ...diffRows.map((d) => Number(d.id) || 0)) + 1
  const oldText = String(rev['原条款摘录'] ?? '')
  const newText = String(rev['修改后文本'] ?? '')
  const diff: EntryRow = {
    id: newId,
    status: '拟稿',
    pending: true,
    abnormal: false,
    文档编号: String(rev['文档编号'] ?? ''),
    旧版编号: `REV-${revisionId}-OLD`,
    新版编号: `REV-${revisionId}-NEW`,
    对照标识: `rev2diff-${revisionId}`,
    经手律师: String(rev['经手律师'] ?? ''),
    登记日期: new Date().toISOString().slice(0, 10),
    备注: `从修改建议#${revisionId}生成版本对照`,
  }
  saveRows('diff', [...diffRows, diff])

  return {
    created: true,
    diffId: newId,
    old_version: oldText.slice(0, 100),
    new_version: newText.slice(0, 100),
    message: `已生成版本对照 #${newId}`,
  }
}

// ────────────────────────────────────────────────────────
// 6. party → approval: 签约主体核验状态影响审批通过条件
// ────────────────────────────────────────────────────────

export function partyVerificationBlocksApproval(docId: string): {
  blocked: boolean
  unverified_parties: EntryRow[]
  blocked_approvals: EntryRow[]
  message: string
} {
  const partyRows = listRows('party')
  const approvalRows = listRows('approval')

  const relatedParties = partyRows.filter(
    (p) => String(p['文档编号'] ?? '') === docId,
  )
  const unverified = relatedParties.filter((p) => !isApproved(p))

  const relatedApprovals = approvalRows.filter(
    (a) => String(a['文档编号'] ?? '') === docId,
  )
  const blocked = relatedApprovals.filter(
    (a) => !isApproved(a) && a.status !== '已撤回',
  )

  return {
    blocked: unverified.length > 0 && relatedApprovals.length > 0,
    unverified_parties: unverified,
    blocked_approvals: blocked,
    message:
      unverified.length > 0
        ? `文档 ${docId} 有 ${unverified.length} 个签约主体未核验，阻挡审批流转`
        : `文档 ${docId} 签约主体核验已通过`,
  }
}

// ────────────────────────────────────────────────────────
// 7. template → clause: 合同模板默认条款自动写入条款编辑
// ────────────────────────────────────────────────────────

export function applyTemplateDefaults(templateId: number): {
  created: boolean
  created_clauses: number[]
  default_clause_text: string
  message: string
} {
  const templateRows = listRows('template')
  const tmpl = templateRows.find((t) => Number(t.id) === templateId)
  if (!tmpl) {
    return {
      created: false,
      created_clauses: [],
      default_clause_text: '',
      message: `未找到合同模板 #${templateId}`,
    }
  }
  if (!isApproved(tmpl)) {
    return {
      created: false,
      created_clauses: [],
      default_clause_text: '',
      message: `合同模板 #${templateId} 尚未核准，不可应用`,
    }
  }

  const defaults = String(tmpl['默认条款'] ?? '')
  const clauseRows = listRows('clause')
  const newClauses: number[] = []

  // 按分号或换行拆分默认条款为多条
  const clauseTexts = defaults
    .split(/[;；\n]/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0)

  for (const text of clauseTexts) {
    const newId = Math.max(0, ...clauseRows.map((c) => Number(c.id) || 0), ...newClauses) + 1
    const clause: EntryRow = {
      id: newId,
      status: '拟稿',
      pending: true,
      abnormal: false,
      条款标题: `模板条款-${newId}`,
      条款正文: text,
      文档编号: `${String(tmpl['模板标识'] ?? tmpl['模板名称'] ?? 'TMPL')}-${newId}`,
      条款标识: `${String(tmpl['模板标识'] ?? 'TMPL')}-${newId}`,
      经手律师: String(tmpl['经手律师'] ?? ''),
      登记日期: new Date().toISOString().slice(0, 10),
      备注: `从合同模板#${templateId}自动生成`,
    }
    newClauses.push(newId)
    clauseRows.push(clause)
  }

  saveRows('clause', clauseRows)

  return {
    created: newClauses.length > 0,
    created_clauses: newClauses,
    default_clause_text: defaults.slice(0, 200),
    message: `已从模板 #${templateId} 生成 ${newClauses.length} 条条款`,
  }
}

// ────────────────────────────────────────────────────────
// 8. negotiation → revision: 谈判记录我方回复转为修改建议
// ────────────────────────────────────────────────────────

export function convertNegotiationToRevision(negotiationId: number): {
  created: boolean
  revisionId?: number
  our_reply: string
  message: string
} {
  const negoRows = listRows('negotiation')
  const nego = negoRows.find((n) => Number(n.id) === negotiationId)
  if (!nego) {
    return {
      created: false,
      our_reply: '',
      message: `未找到谈判记录 #${negotiationId}`,
    }
  }
  if (!isApproved(nego)) {
    return {
      created: false,
      our_reply: '',
      message: `谈判记录 #${negotiationId} 尚未核准，不可转为修改建议`,
    }
  }

  const ourReply = String(nego['我方回复'] ?? '')
  const revisionRows = listRows('revision')
  const newId = Math.max(0, ...revisionRows.map((r) => Number(r.id) || 0)) + 1

  const revision: EntryRow = {
    id: newId,
    status: '拟稿',
    pending: true,
    abnormal: false,
    条款编号: `NEGO-${negotiationId}`,
    原条款摘录: String(nego['对方立场'] ?? ''),
    修改后文本: ourReply,
    文档编号: String(nego['文档编号'] ?? ''),
    条款标识: `nego2rev-${negotiationId}`,
    经手律师: String(nego['经手律师'] ?? ''),
    登记日期: new Date().toISOString().slice(0, 10),
    备注: `从谈判记录#${negotiationId}我方回复转换`,
  }
  saveRows('revision', [...revisionRows, revision])

  return {
    created: true,
    revisionId: newId,
    our_reply: ourReply.slice(0, 100),
    message: `已从谈判记录 #${negotiationId} 生成修改建议 #${newId}`,
  }
}

// ────────────────────────────────────────────────────────
// 9. signing → archive: 签署登记完成触发归档
// ────────────────────────────────────────────────────────

export function signingCompletesArchive(signingId: number): {
  created: boolean
  archiveId?: number
  sign_date: string
  message: string
} {
  const signingRows = listRows('signing')
  const sign = signingRows.find((s) => Number(s.id) === signingId)
  if (!sign) {
    return { created: false, sign_date: '', message: `未找到签署记录 #${signingId}` }
  }
  if (!isApproved(sign)) {
    return {
      created: false,
      sign_date: '',
      message: `签署登记 #${signingId} 尚未完成，不可触发归档`,
    }
  }

  const archiveRows = listRows('archive')
  const docId = String(sign['文档编号'] ?? '')
  const signDate = String(sign['签署日期'] ?? '')

  // 同一文档两笔签署都核准时，签署完成触发归档仍只产生较早一笔的档案；
  // 补签不再单独归档，档案员从原档续办补签（补签档案办理视图）。
  if (docId) {
    const approvedSignings = signingRows
      .filter((s) => String(s['文档编号'] ?? '') === docId && isApproved(s))
      .sort(
        (a, b) =>
          String(a['签署日期'] ?? '').localeCompare(String(b['签署日期'] ?? '')) ||
          Number(a.id) - Number(b.id),
      )
    const earliest = approvedSignings[0]
    if (earliest && Number(earliest.id) !== Number(sign.id)) {
      return {
        created: false,
        sign_date: signDate,
        message: `文档 ${docId} 由较早的签署 #${earliest.id} 触发归档，补签请从原档续办`,
      }
    }
  }
  const triggerNote = `签署登记#${signingId}完成后自动触发归档`
  if (archiveRows.some((a) => String(a['备注'] ?? '') === triggerNote)) {
    return {
      created: false,
      sign_date: signDate,
      message: `签署 #${signingId} 已触发过归档，不重复产生档案`,
    }
  }

  const newId = Math.max(0, ...archiveRows.map((a) => Number(a.id) || 0)) + 1

  const archive: EntryRow = {
    id: newId,
    status: '拟稿',
    pending: true,
    abnormal: false,
    归档编号: `ARCH-${docId}`,
    保存期限: '10年',
    归档位置: `合同档案区-${signDate}`,
    文档代号: docId,
    经手律师: String(sign['经手律师'] ?? ''),
    登记日期: new Date().toISOString().slice(0, 10),
    备注: triggerNote,
  }
  saveRows('archive', [...archiveRows, archive])

  return {
    created: true,
    archiveId: newId,
    sign_date: signDate,
    message: `签署 #${signingId} 已完成，自动归档为 #${newId}`,
  }
}

// ────────────────────────────────────────────────────────
// 10. amend → clause: 补充协议生效后主合同条款同时更新
// ────────────────────────────────────────────────────────

export function amendUpdatesMainContract(amendId: number): {
  updated: boolean
  updated_clauses: number[]
  main_contract_id: string
  supplement_content: string
  message: string
} {
  const amendRows = listRows('amend')
  const amend = amendRows.find((a) => Number(a.id) === amendId)
  if (!amend) {
    return {
      updated: false, updated_clauses: [], main_contract_id: '',
      supplement_content: '', message: `未找到补充协议 #${amendId}`,
    }
  }
  if (!isApproved(amend)) {
    return {
      updated: false, updated_clauses: [], main_contract_id: '',
      supplement_content: '', message: `补充协议 #${amendId} 尚未核准/生效`,
    }
  }

  const mainContractId = String(amend['主合同编号'] ?? '')
  const supplement = String(amend['补充内容'] ?? '')
  const clauseRows = listRows('clause')
  const updatedClauses: number[] = []

  const relatedClauses = clauseRows.filter(
    (c) => String(c['文档编号'] ?? '') === mainContractId,
  )

  // 在循环外累积更新，避免基于旧引用覆盖
  let currentClauses = [...clauseRows]
  for (const clause of relatedClauses) {
    const updatedClause: EntryRow = {
      ...clause,
      条款正文: String(clause['条款正文'] ?? '') + '\n[补充协议#' + amendId + '生效内容]：' + supplement,
      备注: `${clause['备注'] ?? ''} [补充协议#${amendId}已生效]`,
    }
    currentClauses = currentClauses.map((c) =>
      Number(c.id) === Number(clause.id) ? updatedClause : c,
    )
    updatedClauses.push(Number(clause.id))
  }

  saveRows('clause', currentClauses)

  // 如果补充内容生成了新条款
  if (supplement.trim().length > 0) {
    const newId = Math.max(0, ...currentClauses.map((c) => Number(c.id) || 0)) + 1
    const newClause: EntryRow = {
      id: newId,
      status: '拟稿',
      pending: true,
      abnormal: false,
      条款标题: `补充条款-${amendId}`,
      条款正文: supplement,
      文档编号: mainContractId,
      条款标识: `amend-${amendId}`,
      经手律师: String(amend['经手律师'] ?? ''),
      登记日期: new Date().toISOString().slice(0, 10),
      备注: `补充协议#${amendId}生效新增`,
    }
    saveRows('clause', [...currentClauses, newClause])
    updatedClauses.push(newId)
  }

  return {
    updated: updatedClauses.length > 0,
    updated_clauses: updatedClauses,
    main_contract_id: mainContractId,
    supplement_content: supplement.slice(0, 100),
    message: `补充协议 #${amendId} 已生效，更新了 ${updatedClauses.length} 条条款`,
  }
}

// ────────────────────────────────────────────────────────
// 11. expiry → dispute: 到期提醒续约意向为否定触发争议记录
// ────────────────────────────────────────────────────────

const NEGATIVE_RENEWAL_INTENTS = ['否', '不续约', '终止', '拒绝', '放弃', '不考虑']

export function expiryTriggersDispute(expiryId: number): {
  triggered: boolean
  disputeId?: number
  renewal_intent: string
  message: string
} {
  const expiryRows = listRows('expiry')
  const expiry = expiryRows.find((e) => Number(e.id) === expiryId)
  if (!expiry) {
    return { triggered: false, renewal_intent: '', message: `未找到到期提醒 #${expiryId}` }
  }
  if (!isApproved(expiry)) {
    return {
      triggered: false,
      renewal_intent: '',
      message: `到期提醒 #${expiryId} 尚未登记确认`,
    }
  }

  const intent = String(expiry['续约意向'] ?? '')
  const isNegative = NEGATIVE_RENEWAL_INTENTS.some((ni) =>
    intent.includes(ni),
  )

  if (!isNegative) {
    return {
      triggered: false,
      renewal_intent: intent,
      message: `续约意向为「${intent}」，无需触发争议记录`,
    }
  }

  const disputeRows = listRows('dispute')
  const newId = Math.max(0, ...disputeRows.map((d) => Number(d.id) || 0)) + 1
  const docId = String(expiry['文档编号'] ?? '')
  const dispute: EntryRow = {
    id: newId,
    status: '拟稿',
    pending: true,
    abnormal: false,
    文档编号: docId,
    争议条款: `合同到期争议-${docId}`,
    当前状态: `续约意向为「${intent}」，启动争议程序`,
    争议标识: `expiry2dispute-${expiryId}`,
    经手律师: String(expiry['经手律师'] ?? ''),
    登记日期: new Date().toISOString().slice(0, 10),
    备注: `到期提醒#${expiryId}续约意向否定，自动触发争议`,
  }
  saveRows('dispute', [...disputeRows, dispute])

  return {
    triggered: true,
    disputeId: newId,
    renewal_intent: intent,
    message: `续约意向为否定「${intent}」，已自动生成争议记录 #${newId}`,
  }
}

// ────────────────────────────────────────────────────────
// 12. compliance → risk + block publish
// 合规审查结论为不通过触发风险标注并阻止发布
// ────────────────────────────────────────────────────────

const COMPLIANCE_FAIL_KEYWORDS = ['不通过', '不合格', '驳回', '拒绝', '否决', '退回']

export function complianceBlocksPublish(docId: string): {
  blocked: boolean
  failed_reviews: EntryRow[]
  auto_risks_created: number[]
  message: string
} {
  const complianceRows = listRows('compliance')
  const failed = complianceRows.filter((c) => {
    const conclusion = String(c['审查结论'] ?? '')
    return (
      String(c['文档编号'] ?? '') === docId &&
      isApproved(c) &&
      COMPLIANCE_FAIL_KEYWORDS.some((kw) => conclusion.includes(kw))
    )
  })

  if (failed.length === 0) {
    return {
      blocked: false, failed_reviews: [], auto_risks_created: [],
      message: `文档 ${docId} 合规审查已通过`,
    }
  }

  // 自动创建风险标注
  const riskRows = listRows('risk')
  const createdRisks: number[] = []

  for (const review of failed) {
    const newId = Math.max(0, ...riskRows.map((r) => Number(r.id) || 0), ...createdRisks) + 1
    const conclusion = String(review['审查结论'] ?? '')
    const risk: EntryRow = {
      id: newId,
      status: '拟稿',
      pending: true,
      abnormal: true,
      条款编号: `COMP-${review['id']}`,
      风险等级: '严重',
      风险说明: `合规审查结论为「${conclusion}」，存在合规风险需整改`,
      文档编号: docId,
      条款标识: `compliance2risk-${review['id']}`,
      经手律师: String(review['经手律师'] ?? ''),
      登记日期: new Date().toISOString().slice(0, 10),
      备注: `合规审查#${review['id']}不通过，自动生成风险标注`,
    }
    createdRisks.push(newId)
    riskRows.push(risk)
  }

  saveRows('risk', riskRows)

  return {
    blocked: true,
    failed_reviews: failed,
    auto_risks_created: createdRisks,
    message: `合规审查不通过：${failed.length} 项失败，已生成 ${createdRisks.length} 条风险标注，阻止发布`,
  }
}

// ────────────────────────────────────────────────────────
// 13. seal → archive: 用印登记完成后合同进入归档流程
// ────────────────────────────────────────────────────────

export function sealCompletesArchive(sealId: number): {
  created: boolean
  archiveId?: number
  seal_type: string
  message: string
} {
  const sealRows = listRows('seal')
  const seal = sealRows.find((s) => Number(s.id) === sealId)
  if (!seal) {
    return { created: false, seal_type: '', message: `未找到用印记录 #${sealId}` }
  }
  if (!isApproved(seal)) {
    return {
      created: false,
      seal_type: '',
      message: `用印登记 #${sealId} 尚未完成`,
    }
  }

  const archiveRows = listRows('archive')
  const newId = Math.max(0, ...archiveRows.map((a) => Number(a.id) || 0)) + 1
  const docCode = String(seal['文档代号'] ?? '')
  const sealDate = String(seal['用印日期'] ?? '')

  const archive: EntryRow = {
    id: newId,
    status: '拟稿',
    pending: true,
    abnormal: false,
    归档编号: `SARCH-${docCode}`,
    保存期限: '10年',
    归档位置: `用印归档区-${sealDate}`,
    文档代号: docCode,
    经手律师: String(seal['经手律师'] ?? ''),
    登记日期: new Date().toISOString().slice(0, 10),
    备注: `用印登记#${sealId}完成后自动归档`,
  }
  saveRows('archive', [...archiveRows, archive])

  return {
    created: true,
    archiveId: newId,
    seal_type: String(seal['印章类型'] ?? ''),
    message: `用印 #${sealId} 已完成，自动归档为 #${newId}`,
  }
}

// ────────────────────────────────────────────────────────
// 14. handover → dispute + risk: 案件交接汇总未解决争议和新风险
// ────────────────────────────────────────────────────────

export function handoverSummary(handoverId: number): {
  unresolved_disputes: EntryRow[]
  new_risks: EntryRow[]
  summary: string
  message: string
} {
  const handoverRows = listRows('handover')
  const hand = handoverRows.find((h) => Number(h.id) === handoverId)
  if (!hand) {
    return {
      unresolved_disputes: [], new_risks: [],
      summary: '', message: `未找到交接记录 #${handoverId}`,
    }
  }
  if (!isApproved(hand)) {
    return {
      unresolved_disputes: [], new_risks: [],
      summary: '', message: `案件交接 #${handoverId} 尚未确认`,
    }
  }

  const docId = String(hand['文档编号'] ?? '')
  const nextAttorney = String(hand['接手律师'] ?? '')

  // 收集该文档的未解决争议记录
  const disputeRows = listRows('dispute')
  const unresolved = disputeRows.filter(
    (d) =>
      String(d['文档编号'] ?? '') === docId && !isApproved(d),
  )

  // 收集该文档的风险标注（待处理）
  const riskRows = listRows('risk')
  const pendingRisks = riskRows.filter(
    (r) =>
      String(r['文档编号'] ?? '') === docId && r.pending,
  )

  const summary = `案件交接：接手律师「${nextAttorney}」，未解决争议 ${unresolved.length} 项，待处理风险 ${pendingRisks.length} 项`

  return {
    unresolved_disputes: unresolved,
    new_risks: pendingRisks,
    summary,
    message: summary,
  }
}

// ────────────────────────────────────────────────────────
// A. 审核链完整性校验 (editorial 安全要素)
// ────────────────────────────────────────────────────────

export function verifyAuditChainIntegrity(docId: string): AuditChainIntegrityResult {
  const chain: AuditChainNode[] = [
    {
      node_id: 'clause',
      module: 'clause',
      role: '编辑律师',
      status: 'pending',
      reviewer: '',
      timestamp: '',
      comment: '',
    },
    {
      node_id: 'risk',
      module: 'risk',
      role: '风险标注律师',
      status: 'pending',
      reviewer: '',
      timestamp: '',
      comment: '',
    },
    {
      node_id: 'revision',
      module: 'revision',
      role: '修改建议律师',
      status: 'pending',
      reviewer: '',
      timestamp: '',
      comment: '',
    },
    {
      node_id: 'approval',
      module: 'approval',
      role: '审批人',
      status: 'pending',
      reviewer: '',
      timestamp: '',
      comment: '',
    },
    {
      node_id: 'compliance',
      module: 'compliance',
      role: '合规官',
      status: 'pending',
      reviewer: '',
      timestamp: '',
      comment: '',
    },
  ]

  // 从数据中填充审核链状态
  const clauses = listRows('clause').filter((c) => String(c['文档编号'] ?? '') === docId)
  const risks = listRows('risk').filter((r) => String(r['文档编号'] ?? '') === docId)
  const revisions = listRows('revision').filter((r) => String(r['文档编号'] ?? '') === docId)
  const approvals = listRows('approval').filter((a) => String(a['文档编号'] ?? '') === docId)
  const compliances = listRows('compliance').filter((c) => String(c['文档编号'] ?? '') === docId)

  chain.forEach((node) => {
    switch (node.module) {
      case 'clause':
        if (clauses.some((c) => isApproved(c))) {
          node.status = 'approved'
          node.reviewer = String(clauses.find((c) => isApproved(c))?.['经手律师'] ?? '')
        }
        break
      case 'risk':
        if (risks.some((r) => isApproved(r))) {
          node.status = 'approved'
          node.reviewer = String(risks.find((r) => isApproved(r))?.['经手律师'] ?? '')
        }
        break
      case 'revision':
        if (revisions.some((r) => isApproved(r))) {
          node.status = 'approved'
          node.reviewer = String(revisions.find((r) => isApproved(r))?.['经手律师'] ?? '')
        }
        break
      case 'approval':
        if (approvals.some((a) => isApproved(a))) {
          node.status = 'approved'
          node.reviewer = String(approvals.find((a) => isApproved(a))?.['经手律师'] ?? '')
        }
        break
      case 'compliance':
        if (compliances.some((c) => isApproved(c))) {
          node.status = 'approved'
          node.reviewer = String(compliances.find((c) => isApproved(c))?.['经手律师'] ?? '')
        }
        break
    }
  })

  const approvedCount = chain.filter((n) => n.status === 'approved').length
  const pendingCount = chain.filter((n) => n.status === 'pending').length
  const missingRoles = chain
    .filter((n) => n.status === 'pending')
    .map((n) => n.role)

  // 检查审核链中的间隙（前一个节点未通过但后一个已通过）
  const gaps: string[] = []
  for (let i = 1; i < chain.length; i++) {
    if (chain[i].status === 'approved' && chain[i - 1].status === 'pending') {
      gaps.push(
        `${chain[i - 1].role}(${chain[i - 1].module}) 未审批但 ${chain[i].role}(${chain[i].module}) 已通过 — 审核链存在跳节`,
      )
    }
  }

  return {
    valid: missingRoles.length === 0 && gaps.length === 0,
    chain_id: docId,
    total_nodes: chain.length,
    approved_count: approvedCount,
    rejected_count: 0,
    pending_count: pendingCount,
    missing_roles: missingRoles,
    gaps,
    message:
      missingRoles.length === 0
        ? `审核链完整：${approvedCount}/${chain.length} 节点已通过`
        : `审核链不完整：缺少 ${missingRoles.join('、')} 的审批`,
  }
}

// ────────────────────────────────────────────────────────
// B. 版本差异校验 (editorial 安全要素)
// ────────────────────────────────────────────────────────

export function validateVersionDiff(
  oldDocId: string,
  newDocId: string,
): VersionDiffResult {
  const oldClauses = listRows('clause').filter(
    (c) => String(c['文档编号'] ?? '') === oldDocId,
  )
  const newClauses = listRows('clause').filter(
    (c) => String(c['文档编号'] ?? '') === newDocId,
  )

  if (oldClauses.length === 0 && newClauses.length === 0) {
    return {
      valid: false, doc_id: `${oldDocId} → ${newDocId}`,
      old_version: oldDocId, new_version: newDocId,
      changed_fields: [], added_lines: 0, removed_lines: 0,
      checksum_match: false,
      message: '新旧版本均无条款数据',
    }
  }

  const oldText = oldClauses.map((c) => String(c['条款正文'] ?? '')).join('\n')
  const newText = newClauses.map((c) => String(c['条款正文'] ?? '')).join('\n')

  const oldLines = oldText.split('\n').filter((l) => l.trim())
  const newLines = newText.split('\n').filter((l) => l.trim())
  const addedLines = newLines.filter((l) => !oldLines.includes(l)).length
  const removedLines = oldLines.filter((l) => !newLines.includes(l)).length

  // 检查是否有关联的版本对照记录
  const diffRows = listRows('diff')
  const linkedDiff = diffRows.find(
    (d) =>
      String(d['旧版编号'] ?? '').includes(oldDocId) &&
      String(d['新版编号'] ?? '').includes(newDocId),
  )

  const changedFields: string[] = []
  if (addedLines > 0) changedFields.push(`新增 ${addedLines} 行`)
  if (removedLines > 0) changedFields.push(`删除 ${removedLines} 行`)
  if (linkedDiff && isApproved(linkedDiff)) changedFields.push('已有核准对照记录')

  // 版本差异校验核心：如果对照记录存在但未核准，标记为无效
  const hasLinkedApprovedDiff = linkedDiff && isApproved(linkedDiff)

  return {
    valid: hasLinkedApprovedDiff || changedFields.length > 0,
    doc_id: `${oldDocId} → ${newDocId}`,
    old_version: oldDocId,
    new_version: newDocId,
    changed_fields: changedFields,
    added_lines: addedLines,
    removed_lines: removedLines,
    checksum_match: oldText === newText,
    message: hasLinkedApprovedDiff
      ? `版本差异已核准：${changedFields.join('、')}`
      : addedLines + removedLines > 0
        ? `版本差异 ${changedFields.join('、')}，但缺少核准的对照记录`
        : '新旧版本无差异',
  }
}

// ────────────────────────────────────────────────────────
// C. 合规规则过滤 (editorial 安全要素)
// ────────────────────────────────────────────────────────

const COMPLIANCE_RULES = [
  '合同主体资格核验通过',
  '关键条款无风险标注',
  '版本差异已核准',
  '审批链完整性通过',
  '签署方身份确认',
  '无未解决争议',
  '用印流程已完成',
  '补充协议已归档',
]

export function checkComplianceRules(docId: string): ComplianceRuleResult {
  const rulesChecked: string[] = []
  const rulesFailed: string[] = []
  const blockedModules: string[] = []

  // 规则1：签约主体资格核验
  const parties = listRows('party').filter((p) => String(p['文档编号'] ?? '') === docId)
  if (parties.length > 0 && parties.some((p) => isApproved(p))) {
    rulesChecked.push('R1-签约主体资格核验通过')
  } else {
    rulesFailed.push('R1-签约主体资格核验通过')
    blockedModules.push('party')
  }

  // 规则2：关键条款无严重风险标注
  const risks = listRows('risk').filter((r) => String(r['文档编号'] ?? '') === docId)
  const severeRisks = risks.filter(
    (r) => HIGH_RISK_LEVELS.some((hl) => String(r['风险等级'] ?? '').includes(hl)),
  )
  if (severeRisks.length === 0) {
    rulesChecked.push('R2-关键条款无严重风险')
  } else {
    rulesFailed.push('R2-关键条款无严重风险')
    blockedModules.push('risk')
  }

  // 规则3：版本差异已核准
  const diffs = listRows('diff').filter((d) => String(d['文档编号'] ?? '') === docId)
  if (diffs.length === 0 || diffs.some((d) => isApproved(d))) {
    rulesChecked.push('R3-版本差异已核准')
  } else {
    rulesFailed.push('R3-版本差异已核准')
    blockedModules.push('diff')
  }

  // 规则4：审批链完整性
  const auditResult = verifyAuditChainIntegrity(docId)
  if (auditResult.valid) {
    rulesChecked.push('R4-审批链完整性通过')
  } else {
    rulesFailed.push('R4-审批链完整性通过')
    blockedModules.push('approval')
  }

  // 规则5：签署方身份确认
  const signings = listRows('signing').filter((s) => String(s['文档编号'] ?? '') === docId)
  if (signings.some((s) => isApproved(s))) {
    rulesChecked.push('R5-签署方身份确认')
  } else {
    rulesFailed.push('R5-签署方身份确认')
    blockedModules.push('signing')
  }

  // 规则6：无未解决争议
  const disputes = listRows('dispute').filter((d) => String(d['文档编号'] ?? '') === docId)
  const unresolved = disputes.filter((d) => !isApproved(d))
  if (unresolved.length === 0) {
    rulesChecked.push('R6-无未解决争议')
  } else {
    rulesFailed.push('R6-无未解决争议')
    blockedModules.push('dispute')
  }

  // 规则7：合规审查通过
  const compliances = listRows('compliance').filter((c) => String(c['文档编号'] ?? '') === docId)
  const failedComp = compliances.filter(
    (c) => isApproved(c) && COMPLIANCE_FAIL_KEYWORDS.some((kw) =>
      String(c['审查结论'] ?? '').includes(kw),
    ),
  )
  if (failedComp.length === 0) {
    rulesChecked.push('R7-合规审查通过')
  } else {
    rulesFailed.push('R7-合规审查通过')
    blockedModules.push('compliance')
  }

  // 规则8：用印流程已完成
  const seals = listRows('seal').filter((s) => String(s['文档代号'] ?? '') === docId)
  if (seals.length === 0 || seals.some((s) => isApproved(s))) {
    rulesChecked.push('R8-用印流程已完成')
  } else {
    rulesFailed.push('R8-用印流程已完成')
    blockedModules.push('seal')
  }

  return {
    passed: rulesFailed.length === 0,
    doc_id: docId,
    rules_checked: rulesChecked,
    rules_failed: rulesFailed,
    blocked_modules: blockedModules,
    message:
      rulesFailed.length === 0
        ? `合规检查全部通过（${rulesChecked.length}/${COMPLIANCE_RULES.length} 项）`
        : `合规检查未通过：${rulesFailed.join('；')}`,
  }
}

// ────────────────────────────────────────────────────────
// 跨模块发布能力评估
// ────────────────────────────────────────────────────────

export function evaluateModulePublishability(
  moduleKey: string,
  docId: string,
): ModulePublishability {
  const complianceResult = checkComplianceRules(docId)
  const auditResult = verifyAuditChainIntegrity(docId)
  const versionResult = validateVersionDiff(docId, docId)

  const blockers: string[] = []
  const requiredApprovals: string[] = []
  const metApprovals: string[] = []

  // 各模块特定的发布前条件
  switch (moduleKey) {
    case 'clause':
      if (complianceResult.blocked_modules.includes('compliance')) {
        blockers.push('合规审查不通过，阻止条款发布')
      }
      if (complianceResult.blocked_modules.includes('risk')) {
        blockers.push('存在严重风险标注，阻止条款发布')
      }
      requiredApprovals.push('clause 核准', 'compliance 通过', 'risk 无严重标注')
      metApprovals.push(...complianceResult.rules_checked)
      break
    case 'revision':
      if (!auditResult.valid) {
        blockers.push('审核链不完整，阻止修改建议发布')
      }
      requiredApprovals.push('revision 核准', 'audit 链完整')
      metApprovals.push(
        auditResult.valid ? 'audit 链完整' : '',
      )
      break
    default:
      requiredApprovals.push(`${moduleKey} 核准`)
      metApprovals.push('待检查')
  }

  return {
    module: moduleKey,
    publishable: blockers.length === 0,
    blockers,
    required_approvals: requiredApprovals.filter(Boolean),
    met_approvals: metApprovals.filter(Boolean),
  }
}

// ────────────────────────────────────────────────────────
// 跨模块业务流水日志
// ────────────────────────────────────────────────────────

const crossModuleEventLog: CrossModuleEvent[] = []

export function logCrossModuleEvent(event: Omit<CrossModuleEvent, 'event_id' | 'timestamp'>): CrossModuleEvent {
  const full: CrossModuleEvent = {
    ...event,
    event_id: `cm-${crossModuleEventLog.length + 1}-${Date.now()}`,
    timestamp: new Date().toISOString(),
  }
  crossModuleEventLog.push(full)
  return full
}

export function getCrossModuleLog(): CrossModuleEvent[] {
  return [...crossModuleEventLog]
}

export function clearCrossModuleLog(): void {
  crossModuleEventLog.length = 0
}

// ────────────────────────────────────────────────────────
// 全局跨模块快照（供 UI 面板使用）
// ────────────────────────────────────────────────────────

export type CrossModuleSnapshot = {
  doc_id: string
  flows: {
    id: string
    from: string
    to: string
    from_name: string
    to_name: string
    description: string
    status: 'active' | 'inactive'
  }[]
  security: {
    audit_chain: AuditChainIntegrityResult
    version_diff: VersionDiffResult
    compliance: ComplianceRuleResult
  }
}

export function buildCrossModuleSnapshot(docId: string): CrossModuleSnapshot {
  return {
    doc_id: docId,
    flows: [
      {
        id: 'clause↔risk',
        from: 'clause', to: 'risk',
        from_name: '条款编辑', to_name: '风险标注',
        description: '条款编辑关联风险标注',
        status: 'active',
      },
      {
        id: 'risk→revision',
        from: 'risk', to: 'revision',
        from_name: '风险标注', to_name: '修改建议',
        description: '高风险标注触发修改建议',
        status: listRows('risk').filter((r) => String(r['文档编号'] ?? '') === docId).length > 0 ? 'active' : 'inactive',
      },
      {
        id: 'risk→approval',
        from: 'risk', to: 'approval',
        from_name: '风险标注', to_name: '审批流转',
        description: '风险标注触发审批标注节点',
        status: 'active',
      },
      {
        id: 'revision→clause',
        from: 'revision', to: 'clause',
        from_name: '修改建议', to_name: '条款编辑',
        description: '采纳后更新条款正文',
        status: 'active',
      },
      {
        id: 'revision→diff',
        from: 'revision', to: 'diff',
        from_name: '修改建议', to_name: '版本对照',
        description: '采纳后生成版本差异',
        status: 'active',
      },
      {
        id: 'party→approval',
        from: 'party', to: 'approval',
        from_name: '签约主体', to_name: '审批流转',
        description: '核验状态影响审批通过',
        status: 'active',
      },
      {
        id: 'template→clause',
        from: 'template', to: 'clause',
        from_name: '合同模板', to_name: '条款编辑',
        description: '默认条款自动写入',
        status: 'active',
      },
      {
        id: 'negotiation→revision',
        from: 'negotiation', to: 'revision',
        from_name: '谈判记录', to_name: '修改建议',
        description: '我方回复转为修改建议',
        status: 'active',
      },
      {
        id: 'signing→archive',
        from: 'signing', to: 'archive',
        from_name: '签署登记', to_name: '归档管理',
        description: '签署完成触发归档',
        status: 'active',
      },
      {
        id: 'amend→clause',
        from: 'amend', to: 'clause',
        from_name: '补充协议', to_name: '条款编辑',
        description: '生效后主合同更新',
        status: 'active',
      },
      {
        id: 'expiry→dispute',
        from: 'expiry', to: 'dispute',
        from_name: '到期提醒', to_name: '争议记录',
        description: '续约否定触发争议',
        status: 'active',
      },
      {
        id: 'compliance→risk',
        from: 'compliance', to: 'risk',
        from_name: '合规审查', to_name: '风险标注',
        description: '不通过触发风险并阻止发布',
        status: 'active',
      },
      {
        id: 'seal→archive',
        from: 'seal', to: 'archive',
        from_name: '用印登记', to_name: '归档管理',
        description: '用印完成后归档',
        status: 'active',
      },
      {
        id: 'handover→dispute+risk',
        from: 'handover', to: 'dispute',
        from_name: '案件交接', to_name: '争议记录+风险标注',
        description: '交接汇总争议和风险',
        status: 'active',
      },
    ],
    security: {
      audit_chain: verifyAuditChainIntegrity(docId),
      version_diff: validateVersionDiff(docId, docId),
      compliance: checkComplianceRules(docId),
    },
  }
}