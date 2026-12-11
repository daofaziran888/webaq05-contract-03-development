<template>
  <section class="page" :data-module="meta.key">
    <header class="page-head">
      <div>
        <h2>{{ meta.name }}</h2>
        <p class="page-desc">{{ meta.desc }}</p>
      </div>
      <div class="page-actions">
        <button class="btn primary" data-testid="open-create" type="button" @click="openCreate">
          登记{{ meta.entity }}
        </button>
        <button class="btn" data-testid="export" type="button" @click="exportRows">
          导出{{ meta.name }}清单
        </button>
        <button class="btn" data-testid="cross-module-toggle" type="button" @click="toggleCrossModule">
          {{ showCrossModule ? '收起' : '展开' }}跨模块数据流
        </button>
      </div>
    </header>

    <div class="stat-row">
      <article v-for="item in stats" :key="item.label" class="stat-card">
        <span class="stat-label">{{ item.label }}</span>
        <strong class="stat-value">{{ item.value }}</strong>
      </article>
    </div>

    <p class="status-legend">
      <span v-for="item in statusSummary" :key="item.status" class="legend-item">
        {{ item.status }}：{{ item.count }}
      </span>
    </p>

    <!-- 跨模块数据流交互面板 -->
    <section v-if="showCrossModule" class="cross-module-panel" data-testid="cross-module-panel">
      <h3 class="panel-title">跨模块数据流</h3>
      <div class="cm-tabs">
        <button
          v-for="tab in cmTabs"
          :key="tab.id"
          class="btn"
          :class="{ primary: cmActiveTab === tab.id }"
          type="button"
          :data-testid="`cm-tab-${tab.id}`"
          @click="cmActiveTab = tab.id"
        >
          {{ tab.label }}
        </button>
      </div>

      <!-- 数据流 -->
      <div v-if="cmActiveTab === 'flows'" class="cm-section">
        <div class="cm-toolbar">
          <label class="filter-item">
            <span>文档编号</span>
            <input v-model="cmDocId" data-testid="cm-doc-id" placeholder="输入文档编号检索数据流" />
          </label>
          <button class="btn" data-testid="cm-doc-query" type="button" @click="refreshCrossModule">查询数据流</button>
        </div>
        <div v-if="cmSnapshot" class="cm-flows-list">
          <div v-for="flow in cmSnapshot.flows" :key="flow.id" class="cm-flow-item" :class="{ inactive: flow.status === 'inactive' }">
            <span class="cm-flow-from">{{ flow.from_name }}</span>
            <span class="cm-flow-arrow">→</span>
            <span class="cm-flow-to">{{ flow.to_name }}</span>
            <span class="cm-flow-desc">{{ flow.description }}</span>
            <span class="cm-flow-status" :class="flow.status">{{ flow.status === 'active' ? '活动' : '待激活' }}</span>
            <button
              v-if="flow.from === 'risk' && flow.to === 'revision'"
              class="btn small"
              data-testid="cm-trigger-risk-revision"
              type="button"
              @click="triggerRiskRevision"
            >
              触发
            </button>
            <button
              v-if="flow.from === 'signing' && flow.to === 'archive'"
              class="btn small"
              data-testid="cm-trigger-sign-archive"
              type="button"
              @click="triggerSigningArchive"
            >
              触发
            </button>
            <button
              v-if="flow.from === 'expiry' && flow.to === 'dispute'"
              class="btn small"
              data-testid="cm-trigger-expiry-dispute"
              type="button"
              @click="triggerExpiryDispute"
            >
              触发
            </button>
            <button
              v-if="flow.from === 'compliance' && flow.to === 'risk'"
              class="btn small"
              data-testid="cm-trigger-compliance-risk"
              type="button"
              @click="triggerComplianceRisk"
            >
              检查
            </button>
          </div>
        </div>
        <p v-else class="empty-state">输入文档编号后查询跨模块数据流</p>
      </div>

      <!-- 安全审查 -->
      <div v-if="cmActiveTab === 'security'" class="cm-section">
        <div v-if="cmSnapshot" class="cm-security">
          <!-- 审核链 -->
          <div class="cm-security-item" data-testid="cm-security-audit">
            <h4>审核链完整性校验</h4>
            <div class="cm-audit-chain">
              <div
                v-for="node in cmSnapshot.security.audit_chain.missing_roles.length ? ['clause','risk','revision','approval','compliance'] : []"
                :key="node"
                class="cm-audit-node"
                :class="{ approved: !cmSnapshot.security.audit_chain.missing_roles.includes(getRoleName(node)) }"
              >
                {{ getRoleName(node) }}
              </div>
            </div>
            <p class="cm-result" :class="{ pass: cmSnapshot.security.audit_chain.valid, fail: !cmSnapshot.security.audit_chain.valid }">
              {{ cmSnapshot.security.audit_chain.message }}
            </p>
            <p v-if="cmSnapshot.security.audit_chain.gaps.length" class="cm-detail">
              间隙：{{ cmSnapshot.security.audit_chain.gaps.join('；') }}
            </p>
          </div>

          <!-- 版本差异 -->
          <div class="cm-security-item" data-testid="cm-security-diff">
            <h4>版本差异校验</h4>
            <p class="cm-result" :class="{ pass: cmSnapshot.security.version_diff.valid, fail: !cmSnapshot.security.version_diff.valid }">
              {{ cmSnapshot.security.version_diff.message }}
            </p>
            <p v-if="cmSnapshot.security.version_diff.changed_fields.length" class="cm-detail">
              变更：{{ cmSnapshot.security.version_diff.changed_fields.join('、') }}
            </p>
          </div>

          <!-- 合规规则 -->
          <div class="cm-security-item" data-testid="cm-security-compliance">
            <h4>合规规则过滤</h4>
            <div class="cm-compliance-rules">
              <div v-for="rule in cmSnapshot.security.compliance.rules_checked" :key="rule" class="cm-rule pass">
                {{ rule }}
              </div>
              <div v-for="rule in cmSnapshot.security.compliance.rules_failed" :key="rule" class="cm-rule fail">
                {{ rule }}
              </div>
            </div>
            <p class="cm-result" :class="{ pass: cmSnapshot.security.compliance.passed, fail: !cmSnapshot.security.compliance.passed }">
              {{ cmSnapshot.security.compliance.message }}
            </p>
            <p v-if="cmSnapshot.security.compliance.blocked_modules.length" class="cm-detail">
              受阻模块：{{ cmSnapshot.security.compliance.blocked_modules.join('、') }}
            </p>
          </div>
        </div>
        <p v-else class="empty-state">先查询数据流再查看安全审查</p>
      </div>

      <!-- 操作日志 -->
      <div v-if="cmActiveTab === 'log'" class="cm-section">
        <div v-if="cmLog.length" class="cm-log-list">
          <div v-for="event in cmLog" :key="event.event_id" class="cm-log-item" :class="{ fail: !event.success }">
            <span class="cm-log-ts">{{ formatLogTime(event.timestamp) }}</span>
            <span class="cm-log-flow">{{ event.source_module }}→{{ event.target_module }}</span>
            <span class="cm-log-desc">{{ event.description }}</span>
            <span v-if="event.error" class="cm-log-error">{{ event.error }}</span>
          </div>
        </div>
        <div class="cm-log-actions">
          <button class="btn" data-testid="cm-clear-log" type="button" @click="clearCrossModuleLog">清除日志</button>
        </div>
      </div>

      <div v-if="cmMessage" class="cm-message" :class="{ error: cmMessageType === 'error', success: cmMessageType === 'success' }" data-testid="cm-message">
        {{ cmMessage }}
      </div>
    </section>

    <form class="filter-bar" @submit.prevent="reload">
      <label v-for="field in filterFields" :key="field" class="filter-item">
        <span>{{ field }}</span>
        <input v-model="filters[field]" :data-testid="`filter-${field}`" :placeholder="`按${field}检索`" />
      </label>
      <button class="btn" data-testid="query" type="submit">查询</button>
      <button class="btn ghost" data-testid="reset" type="button" @click="resetFilters">重置条件</button>
    </form>

    <div class="table-scroll"><table class="data-table">
      <thead>
        <tr>
          <th v-for="column in meta.fields" :key="column">{{ column }}</th>
          <th>当前状态</th>
          <th>可执行动作</th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="row in rows" :key="String(row.id)" :data-testid="`row-${row.id}`" :data-status="String(row.status)">
          <td v-for="column in meta.fields" :key="column">{{ row[column] ?? '—' }}</td>
          <td>{{ row.status }}</td>
          <td class="row-actions">
            <button
              v-for="action in meta.actions"
              :key="action"
              class="link"
              type="button"
              :data-testid="`action-${row.id}-${action}`"
              @click="runAction(action, row)"
            >
              {{ action }}
            </button>
            <RouterLink
              v-if="meta.key === 'clause' && row.status === '已核准' && row['文档编号']"
              class="link"
              :to="{ name: 'circulation', query: { contract: String(row['文档编号']) } }"
            >整理为送审材料</RouterLink>
            <RouterLink
              v-if="meta.key === 'archive' && row['文档代号']"
              class="link"
              :to="{ name: 'resign-archive', query: { archive: String(row.id) } }"
            >续办补签</RouterLink>
          </td>
        </tr>
        <tr v-if="!rows.length">
          <td :colspan="meta.fields.length + 2" class="empty-state">
            暂无{{ meta.name }}数据，可先登记{{ meta.entity }}
          </td>
        </tr>
      </tbody>
    </table></div>

    <div v-if="showCreate" class="modal-backdrop" data-testid="create-modal">
      <form class="modal" @submit.prevent="submitCreate">
        <h3>登记{{ meta.entity }}</h3>
        <label v-for="field in meta.fields" :key="field" class="create-field">
          <span>{{ field }}</span>
          <input v-model="createValues[field]" :data-testid="`create-${field}`" :required="meta.fields.slice(0, 3).includes(field)" />
        </label>
        <div class="page-actions">
          <button class="btn" type="button" @click="showCreate = false">取消</button>
          <button class="btn primary" data-testid="submit-create" type="submit" :disabled="creating">
            {{ creating ? '提交中…' : '确认登记' }}
          </button>
        </div>
      </form>
    </div>

    <footer class="page-foot">
      <span>共 {{ total }} 条{{ meta.name }}记录</span>
      <span v-if="errorMessage" class="error-text">{{ errorMessage }}</span>
    </footer>
  </section>
</template>

<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'

import {
  createEntry,
  downloadEntries,
  listEntries,
  moduleMeta,
  runAction as applyAction,
} from '@/api/local-service'
import { listRows } from '@/data/local-store'
import type { EntryRow } from '@/data/types'

import {
  buildCrossModuleSnapshot,
  complianceBlocksPublish,
  expiryTriggersDispute,
  getCrossModuleLog,
  clearCrossModuleLog,
  logCrossModuleEvent,
  riskTriggersRevision,
  createRevisionFromRisk,
  signingCompletesArchive,
  type CrossModuleSnapshot,
  type CrossModuleEvent,
} from '@/domain/cross-module'

const props = defineProps<{ moduleKey: string }>()
const meta = moduleMeta(props.moduleKey)
const rows = ref<EntryRow[]>([])
const total = ref(0)
const errorMessage = ref('')
const filters = ref<Record<string, string>>({})
const filterFields = meta.fields.slice(0, 3)
const showCreate = ref(false)
const creating = ref(false)
const createValues = ref<Record<string, string>>({})

// 跨模块面板
const showCrossModule = ref(false)
const cmActiveTab = ref<'flows' | 'security' | 'log'>('flows')
const cmDocId = ref('')
const cmSnapshot = ref<CrossModuleSnapshot | null>(null)
const cmLog = ref<CrossModuleEvent[]>([])
const cmMessage = ref('')
const cmMessageType = ref<'success' | 'error'>('success')

const cmTabs = [
  { id: 'flows' as const, label: '数据流' },
  { id: 'security' as const, label: '安全审查' },
  { id: 'log' as const, label: '操作日志' },
]

const stats = computed(() => [
  { label: meta.metrics[0], value: total.value },
  { label: meta.metrics[1], value: rows.value.filter((row) => row.status === meta.statuses[1]).length },
  {
    label: meta.metrics[2],
    value: rows.value.filter((row) => row.status === (meta.statuses.includes('已确认') ? '已确认' : meta.statuses[meta.statuses.length - 1])).length,
  },
])
const statusSummary = computed(() =>
  meta.statuses.map((status) => ({
    status,
    count: rows.value.filter((row) => String(row.status) === status).length,
  })),
)

const ROLE_NAMES: Record<string, string> = {
  clause: '编辑律师', risk: '风险标注律师', revision: '修改建议律师',
  approval: '审批人', compliance: '合规官',
}

function getRoleName(key: string): string {
  return ROLE_NAMES[key] ?? key
}

function toggleCrossModule() {
  showCrossModule.value = !showCrossModule.value
  if (showCrossModule.value) {
    cmLog.value = getCrossModuleLog()
  }
}

function refreshCrossModule() {
  if (!cmDocId.value.trim()) {
    cmMessage.value = '请输入文档编号'
    cmMessageType.value = 'error'
    return
  }
  try {
    cmSnapshot.value = buildCrossModuleSnapshot(cmDocId.value.trim())
    cmMessage.value = ''
  } catch (e) {
    cmMessage.value = e instanceof Error ? e.message : '数据流查询失败'
    cmMessageType.value = 'error'
  }
}

function formatLogTime(ts: string): string {
  try {
    return new Date(ts).toLocaleTimeString('zh-CN')
  } catch {
    return ts
  }
}

// 跨模块触发操作
function triggerRiskRevision() {
  if (!cmDocId.value.trim()) {
    cmMessage.value = '请输入文档编号'
    cmMessageType.value = 'error'
    return
  }
  const riskRows = listRows('risk').filter(
    (r) => String(r['文档编号'] ?? '') === cmDocId.value.trim() && r.status === '已核准'
  )
  if (riskRows.length === 0) {
    cmMessage.value = '没有已核准的风险标注可触发'
    cmMessageType.value = 'error'
    return
  }
  let createdCount = 0
  for (const risk of riskRows) {
    const result = createRevisionFromRisk(risk)
    if (result.created) createdCount++
  }
  logCrossModuleEvent({
    source_module: 'risk',
    target_module: 'revision',
    flow_type: 'trigger',
    description: `风险标注触发修改建议，创建了 ${createdCount} 条`,
    payload: { docId: cmDocId.value.trim() },
    success: true,
  })
  cmMessage.value = `已从 ${riskRows.length} 条风险标注生成 ${createdCount} 条修改建议`
  cmMessageType.value = 'success'
  refreshCrossModule()
  cmLog.value = getCrossModuleLog()
}

function triggerSigningArchive() {
  if (!cmDocId.value.trim()) {
    cmMessage.value = '请输入文档编号'
    cmMessageType.value = 'error'
    return
  }
  const signingRows = listRows('signing').filter(
    (s) => String(s['文档编号'] ?? '') === cmDocId.value.trim()
  )
  if (signingRows.length === 0) {
    cmMessage.value = '没有签署记录'
    cmMessageType.value = 'error'
    return
  }
  const approved = signingRows.find((s) => s.status === '已核准')
  if (!approved) {
    cmMessage.value = '没有已核准的签署记录'
    cmMessageType.value = 'error'
    return
  }
  const result = signingCompletesArchive(Number(approved.id))
  logCrossModuleEvent({
    source_module: 'signing',
    target_module: 'archive',
    flow_type: 'trigger',
    description: `签署完成触发归档, result=${result.created}`,
    payload: { signingId: approved.id, archiveId: result.archiveId },
    success: result.created,
  })
  cmMessage.value = result.message
  cmMessageType.value = result.created ? 'success' : 'error'
  refreshCrossModule()
  cmLog.value = getCrossModuleLog()
}

function triggerExpiryDispute() {
  if (!cmDocId.value.trim()) {
    cmMessage.value = '请输入文档编号'
    cmMessageType.value = 'error'
    return
  }
  const expiryRows = listRows('expiry').filter(
    (e) => String(e['文档编号'] ?? '') === cmDocId.value.trim()
  )
  if (expiryRows.length === 0) {
    cmMessage.value = '没有到期提醒记录'
    cmMessageType.value = 'error'
    return
  }
  const approved = expiryRows.find((e) => e.status === '已核准')
  if (!approved) {
    cmMessage.value = '没有已核准的到期提醒'
    cmMessageType.value = 'error'
    return
  }
  const result = expiryTriggersDispute(Number(approved.id))
  logCrossModuleEvent({
    source_module: 'expiry',
    target_module: 'dispute',
    flow_type: 'trigger',
    description: `到期提醒触发争议, triggered=${result.triggered}`,
    payload: { expiryId: approved.id, intent: result.renewal_intent },
    success: result.triggered,
  })
  cmMessage.value = result.message
  cmMessageType.value = result.triggered ? 'success' : 'error'
  refreshCrossModule()
  cmLog.value = getCrossModuleLog()
}

function triggerComplianceRisk() {
  if (!cmDocId.value.trim()) {
    cmMessage.value = '请输入文档编号'
    cmMessageType.value = 'error'
    return
  }
  const result = complianceBlocksPublish(cmDocId.value.trim())
  logCrossModuleEvent({
    source_module: 'compliance',
    target_module: 'risk',
    flow_type: 'blocker',
    description: `合规审查检查, blocked=${result.blocked}`,
    payload: { docId: cmDocId.value.trim(), autoRisks: result.auto_risks_created },
    success: true,
  })
  cmMessage.value = result.message
  cmMessageType.value = result.blocked ? 'error' : 'success'
  refreshCrossModule()
  cmLog.value = getCrossModuleLog()
}

function resetFilters() {
  filters.value = {}
  void reload()
}

async function exportRows() {
  errorMessage.value = ''
  try {
    await downloadEntries(meta.key, filters.value)
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : '导出失败'
  }
}

function openCreate() {
  createValues.value = Object.fromEntries(meta.fields.map((field) => [field, '']))
  errorMessage.value = ''
  showCreate.value = true
}

async function submitCreate() {
  creating.value = true
  errorMessage.value = ''
  try {
    const result = await createEntry(meta.key, createValues.value)
    if (!result.ok) throw new Error(result.message)
    showCreate.value = false
    await reload()
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : '登记失败'
  } finally {
    creating.value = false
  }
}

async function runAction(action: string, row: EntryRow) {
  errorMessage.value = ''
  try {
    const result = await applyAction(meta.key, Number(row.id), action)
    if (!result.ok) throw new Error(result.message)
    await reload()
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : '操作失败'
  }
}

let requestNumber = 0
async function reload() {
  const current = ++requestNumber
  errorMessage.value = ''
  try {
    const payload = await listEntries(meta.key, filters.value)
    if (current !== requestNumber) return
    rows.value = payload.items
    total.value = payload.total
  } catch (error) {
    if (current === requestNumber) errorMessage.value = error instanceof Error ? error.message : '业务列表读取失败'
  }
}

onMounted(reload)
</script>

<style scoped>
/* 跨模块面板 */
.cross-module-panel {
  background: #fff;
  border: 1px solid var(--border);
  border-radius: 10px;
  padding: 16px;
  margin-bottom: 16px;
}
.panel-title {
  font-size: 15px;
  margin: 0 0 12px;
  border-bottom: 1px solid var(--border);
  padding-bottom: 8px;
}
.cm-tabs {
  display: flex;
  gap: 6px;
  margin-bottom: 14px;
}
.cm-section { min-height: 120px; }
.cm-toolbar {
  display: flex;
  gap: 10px;
  align-items: flex-end;
  margin-bottom: 12px;
}
.cm-flows-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.cm-flow-item {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 10px;
  background: #f6f8fa;
  border-radius: 6px;
  font-size: 13px;
  flex-wrap: wrap;
}
.cm-flow-item.inactive { opacity: 0.45; }
.cm-flow-from, .cm-flow-to {
  font-weight: 600;
  color: #1f6feb;
}
.cm-flow-arrow { color: var(--muted); }
.cm-flow-desc { color: var(--muted); font-size: 12px; }
.cm-flow-status {
  font-size: 11px;
  padding: 2px 8px;
  border-radius: 999px;
  background: #e8f5e9;
  color: #2e7d32;
}
.cm-flow-status.inactive {
  background: #fff3e0;
  color: #e65100;
}
.btn.small { font-size: 11px; padding: 2px 8px; min-height: unset; }

.cm-security { display: flex; flex-direction: column; gap: 14px; }
.cm-security-item { padding: 10px; background: #f6f8fa; border-radius: 6px; }
.cm-security-item h4 { margin: 0 0 6px; font-size: 13px; }
.cm-audit-chain { display: flex; gap: 8px; flex-wrap: wrap; margin-bottom: 6px; }
.cm-audit-node {
  padding: 4px 10px;
  background: #fff3e0;
  border-radius: 999px;
  font-size: 12px;
  color: #e65100;
}
.cm-audit-node.approved {
  background: #e8f5e9;
  color: #2e7d32;
}
.cm-compliance-rules { display: flex; flex-wrap: wrap; gap: 6px; margin-bottom: 6px; }
.cm-rule {
  font-size: 11px;
  padding: 2px 8px;
  border-radius: 999px;
}
.cm-rule.pass { background: #e8f5e9; color: #2e7d32; }
.cm-rule.fail { background: #fce4ec; color: #c62828; }
.cm-result { font-size: 12px; margin: 4px 0; }
.cm-result.pass { color: #2e7d32; }
.cm-result.fail { color: #c62828; }
.cm-detail { font-size: 11px; color: var(--muted); margin: 4px 0; }

.cm-log-list { max-height: 300px; overflow-y: auto; margin-bottom: 10px; }
.cm-log-item {
  display: flex;
  gap: 8px;
  padding: 4px 8px;
  border-bottom: 1px solid #f0f2f5;
  font-size: 12px;
  flex-wrap: wrap;
}
.cm-log-item.fail { background: #fff5f5; }
.cm-log-ts { color: var(--muted); white-space: nowrap; }
.cm-log-flow { font-weight: 600; color: #1f6feb; }
.cm-log-desc { color: #1f2937; }
.cm-log-error { color: #c62828; font-size: 11px; }

.cm-message { margin-top: 10px; padding: 8px 12px; border-radius: 6px; font-size: 13px; }
.cm-message.error { background: #fce4ec; color: #c62828; }
.cm-message.success { background: #e8f5e9; color: #2e7d32; }

.filter-item span { display: block; font-size: 12px; color: var(--muted); }
.filter-item input { padding: 6px 10px; border: 1px solid var(--border); border-radius: 6px; }
</style>