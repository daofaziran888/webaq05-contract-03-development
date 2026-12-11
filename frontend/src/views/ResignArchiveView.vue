<template>
  <section class="page resign">
    <div class="page-head"><h2>补签档案办理</h2></div>
    <section class="desk-panel" aria-labelledby="archive-title">
      <h3 id="archive-title">选择原档</h3>
      <label v-if="archives.length" class="desk-field">归档记录
        <select v-model="archiveId">
          <option value="">请选择原档</option>
          <option v-for="row in archives" :key="row.id" :value="String(row.id)">
            {{ row['归档编号'] }} · {{ row['文档代号'] }} · {{ row.status }}
          </option>
        </select>
      </label>
      <p v-else>还没有归档记录，请先在归档管理登记。</p>
      <label class="desk-field">收件人（交付对象）
        <input v-model="counterparty" maxlength="120" placeholder="证明交付对象" />
      </label>
      <button class="btn primary" type="button" :disabled="!archiveId" @click="openCase">从原档续办补签</button>
    </section>

    <p v-if="message" class="desk-feedback" role="status">{{ message }}</p>

    <template v-if="activeCase">
      <section class="desk-panel" aria-labelledby="case-title">
        <h3 id="case-title">补签事项 {{ activeCase.id }}</h3>
        <p>合同编号 {{ activeCase.documentId }} · 原档 {{ activeCase.archiveCode }} · 收件人 {{ activeCase.counterparty }}</p>
        <div class="desk-actions">
          <button class="btn" type="button" @click="resync">重新核对证明资格</button>
        </div>
        <table class="fact-table">
          <thead>
            <tr>
              <th>来源</th><th>事实</th><th>获准日期</th><th>更正</th><th>证明资格</th><th>对外交阅范围</th><th>办理</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="fact in activeCase.facts" :key="fact.id">
              <td>{{ fact.source }}</td>
              <td>{{ fact.label }}</td>
              <td>{{ effectiveDate(fact) }}<small v-if="fact.correction?.approved">（更正经核准）</small></td>
              <td>
                <template v-if="fact.correction">
                  {{ fact.correction.date }} · {{ fact.correction.approved ? '已核准' : '待核准' }}
                </template>
                <template v-else>—</template>
              </td>
              <td>{{ fact.qualified ? '已核准，具有证明资格' : '未核准' }}</td>
              <td>{{ fact.scope }}</td>
              <td class="fact-actions">
                <form class="inline-form" @submit.prevent="correct(fact.id, $event)">
                  <input name="date" type="date" required aria-label="更正日期" />
                  <button class="btn" type="submit">登记更正</button>
                </form>
                <button
                  class="btn"
                  type="button"
                  :disabled="!fact.correction || fact.correction.approved"
                  @click="approve(fact.id)"
                >核准更正</button>
                <button class="btn" type="button" @click="toggleScope(fact.id, fact.scope)">
                  {{ fact.scope === '对方可阅' ? '收窄为仅供经办' : '范围复核为对方可阅' }}
                </button>
              </td>
            </tr>
          </tbody>
        </table>

        <section class="internal-box" aria-label="内部事项">
          <h4>内部事项（仅供经办，不随证明交出）</h4>
          <p>见证人姓名：{{ activeCase.witnesses.length ? activeCase.witnesses.join('、') : '无' }}</p>
          <ul v-if="activeCase.notes.length" class="reply-list">
            <li v-for="(note, index) in activeCase.notes" :key="index">经办附注：{{ note }}</li>
          </ul>
          <form class="inline-form" @submit.prevent="addNote">
            <input v-model="note" maxlength="1000" placeholder="追加经办附注" aria-label="经办附注" />
            <button class="btn" type="submit">记下附注</button>
          </form>
        </section>
      </section>

      <section v-if="preview" class="desk-panel" aria-labelledby="preview-title">
        <h3 id="preview-title">预审</h3>
        <div class="desk-columns">
          <section aria-label="证明将覆盖的日期">
            <h4>证明将覆盖的日期</h4>
            <ul v-if="preview.deliverable.length" class="reply-list">
              <li v-for="entry in preview.deliverable" :key="entry.factId">{{ entry.label }}：{{ entry.date }}</li>
            </ul>
            <p v-else>当前没有获准对外出具的事实。</p>
          </section>
          <section aria-label="不予出具的事实">
            <h4>不予出具</h4>
            <ul v-if="preview.excluded.length" class="reply-list">
              <li v-for="entry in preview.excluded" :key="entry.factId">{{ entry.label }} · {{ entry.reason }}</li>
            </ul>
            <p v-else>没有需要排除的事实。</p>
            <p>见证人姓名与经办附注仅供经办，不进入交付预览。</p>
          </section>
        </div>
        <div class="desk-columns">
          <section aria-label="经办原件">
            <h4>经办原件</h4>
            <ContractSections :sections="preview.packetSections" show-scope />
          </section>
          <section aria-label="交付预览">
            <h4>交付预览</h4>
            <ContractSections v-if="deliverableSections.length" :sections="deliverableSections" />
            <p v-else>没有可交付正文。</p>
          </section>
        </div>
        <button class="btn primary" type="button" :disabled="!preview.deliverable.length" @click="issueNow">
          出具补签证明
        </button>
      </section>

      <section v-if="certificate" class="desk-panel" aria-labelledby="certificate-title">
        <h3 id="certificate-title">证明办理</h3>
        <p>
          当前证明 {{ certificate.copy.reference }} · {{ certificate.copy.counterparty }}
          <span v-if="certificate.acknowledgedAt"> · 已登记收件回执</span>
          <span v-if="certificate.archivedAt"> · 已归档</span>
        </p>
        <ContractSections :sections="certificate.copy.sections" />
        <div class="desk-actions">
          <button class="btn" type="button" @click="downloadCertificate">下载证明</button>
          <RouterLink class="btn" to="/delivery-reader">打开交付件查验页</RouterLink>
          <label>核对收件回执文件
            <input type="file" accept="application/json,.json" :disabled="!!certificate.archivedAt" @change="checkReceipt" />
          </label>
          <button
            class="btn"
            type="button"
            :disabled="!certificate.acknowledgedAt || !!certificate.archivedAt"
            @click="archiveNow"
          >归档证明</button>
        </div>
        <h4>办理修订回传</h4>
        <label>选择修订回传文件 <input type="file" accept="application/json,.json" @change="readReply" /></label>
        <p v-if="!caseReplies.length">该证明没有登记回传。</p>
        <ul v-else class="reply-list">
          <li v-for="reply in caseReplies" :key="JSON.stringify(reply.edit)">
            <p>{{ reply.edit.sectionId }} · {{ reply.edit.replacement }}</p>
            <template v-if="reply.nextReference">后续审阅 {{ reply.nextReference }}</template>
            <form v-else class="inline-form" @submit.prevent="followup(reply.edit, $event)">
              <input name="version" required maxlength="48" placeholder="后续版本" aria-label="后续版本" />
              <button class="btn" type="submit">生成后续审阅</button>
            </form>
          </li>
        </ul>
        <p v-if="activeCase.followupReference">
          后续审阅 {{ activeCase.followupReference }} · 对应证明 {{ certificate.copy.reference }} · 关联原补签事项 {{ activeCase.id }}
        </p>
      </section>
    </template>
  </section>
</template>

<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { useRoute } from 'vue-router'
import { listRows } from '@/data/local-store'
import ContractSections from '@/components/ContractSections.vue'
import { downloadCopy, loadDocket, updateDocket } from '@/domain/material-circulation'
import type { Docket, ReturnedEdit, Scope } from '@/domain/material-circulation'
import {
  addCaseNote,
  applyCaseReceipt,
  approveCorrection,
  archiveCertificate,
  createFollowup,
  currentCertificate,
  effectiveDate,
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

const docket = ref<Docket>({ reviews: [], deliveries: [], replies: [], dispatches: [], resigns: [] })
const route = useRoute()
const archives = computed(() => listRows('archive'))
const archiveId = ref('')
const counterparty = ref('')
const caseId = ref('')
const note = ref('')
const message = ref('')

const activeCase = computed(() => docket.value.resigns.find(item => item.id === caseId.value) ?? null)
const preview = computed(() => (activeCase.value ? previewCertificate(docket.value, caseId.value) : null))
const deliverableSections = computed(
  () => preview.value?.packetSections.filter(section => section.scope === '对方可阅') ?? [],
)
const certificate = computed(() => (activeCase.value ? currentCertificate(docket.value, caseId.value) : null))
const caseReplies = computed(() =>
  certificate.value
    ? docket.value.replies.filter(item => item.edit.reference === certificate.value?.copy.reference)
    : [],
)

function refresh() {
  try {
    docket.value = loadDocket(localStorage)
  } catch {
    message.value = '本地材料记录无法读取，请保留原记录以备核查。'
  }
}

onMounted(() => {
  refresh()
  const archive = route.query.archive
  if (typeof archive === 'string' && archive) archiveId.value = archive
  window.addEventListener('storage', refresh)
})
onUnmounted(() => window.removeEventListener('storage', refresh))

function change(action: (current: Docket) => void, feedback: string): boolean {
  try {
    docket.value = updateDocket(localStorage, action)
    message.value = feedback
    return true
  } catch (error) {
    message.value = error instanceof Error ? error.message : '补签事项无法办理'
    return false
  }
}

function openCase() {
  const row = archives.value.find(item => String(item.id) === archiveId.value)
  if (!row) {
    message.value = '请先选择原档。'
    return
  }
  let opened = ''
  let created = false
  if (
    change(
      data => {
        const result = openResignCase(data, row, counterparty.value, new Date().toISOString())
        opened = result.item.id
        created = result.created
      },
      '',
    )
  ) {
    caseId.value = opened
    message.value = created ? '补签事项已开立。' : '已打开原补签事项，继续同一次补签。'
  }
}

function resync() {
  change(data => { syncResignCase(data, caseId.value) }, '已按签署登记重新核对证明资格。')
}

function correct(factId: string, event: Event) {
  const form = event.target as HTMLFormElement
  const date = String(new FormData(form).get('date') ?? '')
  if (change(data => registerCorrection(data, caseId.value, factId, date), '更正已登记，待值班审核人核准。')) {
    form.reset()
  }
}

function approve(factId: string) {
  change(data => approveCorrection(data, caseId.value, factId), '更正后的日期已核准。')
}

function toggleScope(factId: string, scope: Scope) {
  const next: Scope = scope === '对方可阅' ? '仅供经办' : '对方可阅'
  change(
    data => reviewFactScope(data, caseId.value, factId, next),
    next === '对方可阅' ? '范围复核完成，该事实可对外出具。' : '该事实已收窄为仅供经办。',
  )
}

function addNote() {
  if (change(data => addCaseNote(data, caseId.value, note.value), '经办附注已记下，仅供经办。')) note.value = ''
}

function issueNow() {
  let reference = ''
  if (change(data => { reference = issueCertificate(data, caseId.value, new Date().toISOString()) }, '')) {
    message.value = `补签证明 ${reference} 已出具，可下载交收件人核验。`
  }
}

function downloadCertificate() {
  const copy = certificate.value?.copy
  if (copy) downloadCopy(copy)
}

async function checkReceipt(event: Event) {
  const target = event.target as HTMLInputElement
  const file = target.files?.[0]
  if (!file) return
  try {
    if (file.size > 8192) throw new Error('收件回执文件超过 8 KiB')
    const receipt = await verifyCaseReceipt(docket.value, caseId.value, await file.text())
    change(data => applyCaseReceipt(data, caseId.value, receipt), '收件回执文件已核对，继续同一次补签。')
  } catch (error) {
    message.value = error instanceof Error ? error.message : '收件回执无法核对'
  } finally {
    target.value = ''
  }
}

function archiveNow() {
  change(data => archiveCertificate(data, caseId.value, new Date().toISOString()), '证明已归档。')
}

async function readReply(event: Event) {
  const target = event.target as HTMLInputElement
  const file = target.files?.[0]
  if (!file) return
  try {
    if (file.size > 16 * 1024) throw new Error('修订回传文件超过 16 KiB')
    const edit = await verifyCaseReturnedEdit(docket.value, caseId.value, await file.text())
    change(data => saveCaseReturnedEdit(data, caseId.value, edit), '修订回传已登记。')
  } catch (error) {
    message.value = error instanceof Error ? error.message : '修订回传无法办理'
  } finally {
    target.value = ''
  }
}

function followup(edit: ReturnedEdit, event: Event) {
  const form = event.target as HTMLFormElement
  const version = String(new FormData(form).get('version') ?? '')
  let reference = ''
  if (change(data => { reference = createFollowup(data, caseId.value, edit, version) }, '')) {
    message.value = `后续审阅 ${reference} 已登记，等待审阅。`
  }
}
</script>

<style scoped>
.resign { max-width: 72rem; }
.desk-panel { margin-block: 1rem; padding: 1rem; border: 1px solid #d7dee8; border-radius: .5rem; background: white; }
.desk-panel h3 { margin: 0 0 .8rem; }
.desk-actions { display: flex; align-items: center; flex-wrap: wrap; gap: .6rem; }
.desk-field { display: grid; gap: .35rem; margin-block: .75rem; max-width: 44rem; }
.desk-field input, .desk-field select { font: inherit; padding: .5rem; border: 1px solid #aab5c3; border-radius: .3rem; width: 100%; }
.desk-columns { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 16rem), 1fr)); gap: 1rem; margin-block: .75rem; }
.desk-columns section { padding: .7rem; background: #f6f8fa; border-radius: .3rem; }
.desk-columns h4 { margin: 0; }
.desk-feedback { padding: .7rem; background: #eef4fc; }
.reply-list { padding-inline-start: 1.5rem; }
.fact-table { width: 100%; border-collapse: collapse; margin-block: .75rem; }
.fact-table th, .fact-table td { border: 1px solid #d7dee8; padding: .45rem .6rem; text-align: left; vertical-align: top; }
.fact-table small { display: block; color: #4b5563; }
.fact-actions { display: grid; gap: .4rem; }
.inline-form { display: flex; gap: .4rem; align-items: center; flex-wrap: wrap; }
.inline-form input { font: inherit; padding: .35rem; border: 1px solid #aab5c3; border-radius: .3rem; }
.internal-box { margin-block: .75rem; padding: .7rem; background: #fdf6ec; border: 1px dashed #d9b26a; border-radius: .3rem; }
.internal-box h4 { margin: 0 0 .5rem; }
</style>
