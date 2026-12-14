<template>
  <q-page class="q-pa-sm">
    <div class="row justify-center">
      <div class="col-12 q-pa-md" style="max-width: 1280px;">
        <div class="row items-center q-mb-sm">
          <div class="text-h4 text-weight-bold">{{ t('Jobs List') }}</div>
          <q-btn flat icon="help_outline" color="primary" :label="t('Help')" class="q-ml-sm" :data-help="t('Open the help of this page: what it shows and how to use it.')" @click="helpVisible = true" />
          <q-space />
          <q-toggle v-model="autoRefresh" :label="t('Auto-refresh')" dense class="q-mr-md" :data-help="t('Reload the list every few seconds while jobs are running.')">
            <q-tooltip>{{ t('Reload the list every few seconds while jobs are running') }}</q-tooltip>
          </q-toggle>
          <q-btn flat dense icon="refresh" :loading="loading" :aria-label="t('Refresh')" :data-help="t('Reload the list of jobs now.')" @click="refresh">
            <q-tooltip>{{ t('Refresh') }}</q-tooltip>
          </q-btn>
        </div>

        <HelpDialog v-model="helpVisible" :title="t('Jobs List Help')">
          <div v-if="helpContent" v-html="helpContent" />
        </HelpDialog>

        <q-banner v-if="!canUseApi" dense rounded class="bg-orange-1 text-orange-10 q-mb-md">
          <template #avatar><q-icon name="lock" color="orange-10" /></template>
          {{ t('Sign in to list the jobs of this server.') }}
        </q-banner>

        <q-banner v-if="loadError" dense rounded class="bg-red-1 text-negative q-mb-md">
          <template #avatar><q-icon name="error" color="negative" /></template>
          {{ loadError }}
        </q-banner>

        <!-- Filters -->
        <q-card flat bordered class="q-pa-sm q-mb-md">
          <div class="row q-col-gutter-sm items-center">
            <div class="col-12 col-md-3">
              <q-select
                v-model="statusFilter"
                :options="statusOptions"
                multiple
                emit-value
                map-options
                dense
                filled
                clearable
                use-chips
                :label="t('Status')"
                :data-help="t('Show only the jobs with these statuses.')"
              >
                <template #option="scope">
                  <q-item v-bind="scope.itemProps">
                    <q-item-section avatar>
                      <q-icon :name="statusIcon(scope.opt.value)" :color="statusColor(scope.opt.value)" />
                    </q-item-section>
                    <q-item-section>{{ scope.opt.label }}</q-item-section>
                  </q-item>
                </template>
              </q-select>
            </div>
            <div class="col-12 col-md-3">
              <q-select
                v-model="processFilter"
                :options="processOptions"
                dense
                filled
                clearable
                use-input
                input-debounce="200"
                :label="t('Process')"
                :data-help="t('Show only the jobs of this process. Type to search in the list.')"
                @filter="filterProcesses"
              />
            </div>
            <div class="col-12 col-md-4">
              <q-input v-model="search" dense filled clearable debounce="300" :label="t('Search jobs (job ID, process, message)')" :data-help="t('Search every job by job ID, process or message. Separate several terms with commas.')">
                <template #prepend><q-icon name="search" /></template>
              </q-input>
            </div>
            <div class="col-12 col-md-2 text-right">
              <q-btn
                v-if="selected.length"
                color="negative"
                outline
                dense
                icon="delete"
                :label="t('Delete selected ({n})', { n: selected.length })"
                :data-help="t('Delete the selected jobs from the server. You are asked to confirm.')"
                @click="confirmDeleteSelected"
              />
            </div>
          </div>
        </q-card>

        <q-table
          v-model:pagination="pagination"
          v-model:selected="selected"
          :rows="rows"
          :columns="columns"
          row-key="jobID"
          :loading="loading"
          selection="multiple"
          flat
          bordered
          binary-state-sort
          :rows-per-page-options="[10, 20, 50, 100]"
          class="jobs-table rounded-borders"
          @request="onRequest"
          @row-click="(_, row) => viewJob(row)"
        >
          <template #body-cell-status="props">
            <q-td :props="props">
              <JobStatusChip :status="props.row.status" />
              <q-linear-progress
                v-if="isActiveStatus(props.row.status) && props.row.progress !== undefined"
                :value="(props.row.progress || 0) / 100"
                color="primary"
                size="4px"
                class="q-mt-xs"
                rounded
              />
            </q-td>
          </template>

          <template #body-cell-jobID="props">
            <q-td :props="props" class="mono">
              <span :title="props.row.jobID">{{ shortId(props.row.jobID) }}</span>
              <CopyButton :text="props.row.jobID" :label="t('Copy job ID')" />
            </q-td>
          </template>

          <template #body-cell-processID="props">
            <q-td :props="props">
              <NuxtLink :to="`/processes/${props.row.processID}`" class="text-primary" :data-help="t('Open the page of this process.')" @click.stop>
                {{ props.row.processID }}
              </NuxtLink>
            </q-td>
          </template>

          <template #body-cell-created="props">
            <q-td :props="props">
              <span :data-help="t('Date and time the job was created. The exact time is in the tooltip.')">{{ formatDateTime(props.row.created, locale) }}</span>
              <q-tooltip>{{ relativeTime(props.row.created, now, locale) }} · {{ props.row.created }}</q-tooltip>
            </q-td>
          </template>

          <template #body-cell-duration="props">
            <q-td :props="props">{{ formatDurationMs(jobDurationMs(props.row, now)) }}</q-td>
          </template>

          <template #body-cell-message="props">
            <q-td :props="props" class="message-cell">
              <span :title="props.row.message">{{ props.row.message }}</span>
            </q-td>
          </template>

          <template #body-cell-actions="props">
            <q-td :props="props" class="text-right" @click.stop>
              <q-btn flat dense round icon="visibility" :aria-label="t('View')" :data-help="t('Open the page of this job: status, results and logs.')" @click="viewJob(props.row)">
                <q-tooltip>{{ t('View') }}</q-tooltip>
              </q-btn>
              <q-btn
                v-if="resultsHref(props.row)"
                flat
                dense
                round
                icon="output"
                :href="resultsHref(props.row)"
                target="_blank"
                rel="noopener"
                :aria-label="t('Open results')"
                :data-help="t('Open the results of this job, as the server returns them, in a new tab.')"
              >
                <q-tooltip>{{ t('Open results') }}</q-tooltip>
              </q-btn>
              <q-btn
                flat
                dense
                round
                :icon="isActiveStatus(props.row.status) ? 'cancel' : 'delete'"
                color="negative"
                :aria-label="isActiveStatus(props.row.status) ? t('Dismiss') : t('Delete')"
                :data-help="isActiveStatus(props.row.status) ? t('Stop this running job. You are asked to confirm.') : t('Delete this job and its results from the server. You are asked to confirm.')"
                @click="confirmDelete(props.row)"
              >
                <q-tooltip>{{ isActiveStatus(props.row.status) ? t('Dismiss') : t('Delete') }}</q-tooltip>
              </q-btn>
            </q-td>
          </template>

          <template #no-data>
            <div class="full-width row flex-center text-grey-7 q-py-lg">
              <q-icon name="inbox" size="md" class="q-mr-sm" />
              {{ t('No jobs match the current filters.') }}
            </div>
          </template>
        </q-table>
      </div>
    </div>
  </q-page>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useI18n } from 'vue-i18n'
import { useQuasar } from 'quasar'
import HelpDialog from '~/components/help/HelpDialog.vue'
import jobListHelp from '~/components/help/jobListHelp.js'
import JobStatusChip from '~/components/jobs/JobStatusChip.vue'
import CopyButton from '~/components/common/CopyButton.vue'
import {
  JOB_STATUSES,
  formatDateTime,
  formatDurationMs,
  isActiveStatus,
  jobDurationMs,
  relativeTime,
  resultsHref,
  statusColor,
  statusIcon
} from '~/composables/utils/jobs'
import { errorSummary } from '~/composables/utils/ogcError'
import { lastPage, schemaEnum, schemaProperties, tablePage, tableSortby, tableSortOf } from '~/composables/utils/catalogTable'

const { t, locale } = useI18n()
const $q = useQuasar()
const route = useRoute()
const router = useRouter()
const { dismissJob } = useJobsApi()
const { apiFetch, waitUntilReady, isReady } = useOgcApiServer()
const catalog = useCatalogApi()

const helpVisible = ref(false)
const helpContent = jobListHelp

const rows = ref<any[]>([])
const loading = ref(false)
const loadError = ref('')
const canUseApi = ref(true)
const selected = ref<any[]>([])
const search = ref(String(route.query.q || ''))
const autoRefresh = ref(true)
const now = ref(Date.now())

const queryStatus = String(route.query.status || '')
const statusFilter = ref<string[]>(queryStatus ? queryStatus.split(',').filter(Boolean) : [])
const processFilter = ref<string | null>((route.query.processID as string) || null)
const allProcessIds = ref<string[]>([])
const processOptions = ref<string[]>([])

// The list is sorted, searched and paged by the UI server (/api/catalog/jobs, see
// docs/catalog-api.md): the newest jobs first unless a column is sorted.
const DEFAULT_SORT = { sortBy: 'created', descending: true }
const initialSort = tableSortOf(String(route.query.sortby || '')) || DEFAULT_SORT
const pagination = ref({
  ...initialSort,
  page: 1,
  rowsPerPage: 20,
  rowsNumber: 0
})

// Columns get a sort arrow when /api/catalog/jobs/sortables lists their property.
const sortables = ref<Set<string>>(new Set(['processID', 'created']))
const queryables = ref<any>(null)

const statusOptions = computed(() =>
  (schemaEnum(queryables.value, 'status') || [...JOB_STATUSES]).map((s) => ({ label: t(`status.${s}`), value: s }))
)

const columns = computed(() => [
  { name: 'status', label: t('Status'), field: 'status', align: 'left', sortable: sortables.value.has('status'), style: 'width: 140px' },
  { name: 'jobID', label: t('Job ID'), field: 'jobID', align: 'left', sortable: sortables.value.has('jobID'), style: 'width: 170px' },
  { name: 'processID', label: t('Process'), field: 'processID', align: 'left', sortable: sortables.value.has('processID') },
  { name: 'created', label: t('Created'), field: 'created', align: 'left', sortable: sortables.value.has('created'), style: 'width: 180px' },
  { name: 'duration', label: t('Duration'), field: 'duration', align: 'left', style: 'width: 110px' },
  { name: 'message', label: t('Message'), field: 'message', align: 'left' },
  { name: 'actions', label: '', field: 'actions', align: 'right', style: 'width: 130px' }
])

const loadSchemas = async () => {
  const [sortableDoc, queryableDoc] = await Promise.all([catalog.schema('jobs', 'sortables'), catalog.schema('jobs', 'queryables')])
  sortables.value = schemaProperties(sortableDoc)
  queryables.value = queryableDoc
}

const shortId = (id: string) => (id && id.length > 13 ? `${id.slice(0, 8)}…${id.slice(-4)}` : id)

const hasActiveJobs = computed(() => rows.value.some((job) => isActiveStatus(job.status)))

const fetchPage = async (page = pagination.value.page, rowsPerPage = pagination.value.rowsPerPage) => {
  loading.value = true
  loadError.value = ''
  try {
    const ready = await waitUntilReady()
    canUseApi.value = ready
    if (!ready) {
      rows.value = []
      return
    }
    const perPage = rowsPerPage || 20
    const params = {
      sortby: tableSortby(pagination.value.sortBy, pagination.value.descending),
      q: search.value,
      status: statusFilter.value,
      processID: processFilter.value,
      ...tablePage(page, perPage)
    }
    let result = await catalog.list('jobs', params)
    // After deletions the page may be past the end: show the last one.
    const last = lastPage(result.numberMatched, perPage)
    if (!result.items.length && page > last) {
      page = last
      result = await catalog.list('jobs', { ...params, ...tablePage(page, perPage) })
    }
    rows.value = result.items
    pagination.value = {
      ...pagination.value,
      page,
      rowsPerPage: perPage,
      rowsNumber: result.numberMatched
    }
    now.value = Date.now()
  } catch (err) {
    loadError.value = errorSummary(err, t('Failed to fetch jobs list'))
  } finally {
    loading.value = false
  }
}

const onRequest = (props: any) => {
  const { page, rowsPerPage, sortBy, descending } = props.pagination
  // Unsorting a column goes back to the default order.
  const sort = sortBy ? { sortBy, descending } : DEFAULT_SORT
  pagination.value = { ...pagination.value, ...sort }
  syncQuery()
  fetchPage(page, rowsPerPage)
}

const refresh = () => fetchPage()

const viewJob = (row: any) => router.push(`/jobs/${row.jobID}`)

const deleteJobs = async (jobs: any[]) => {
  let failures = 0
  for (const job of jobs) {
    try {
      await dismissJob(job.jobID)
    } catch (err) {
      failures += 1
      $q.notify({ type: 'negative', message: errorSummary(err, t('Failed to delete job')) })
    }
  }
  if (failures < jobs.length) {
    $q.notify({ type: 'positive', message: t('Job deleted successfully') })
  }
  selected.value = []
  // The server may still list a job for a moment after its DELETE answered:
  // drop the deleted rows right away and refresh the page a little later.
  const deleted = new Set(jobs.map((job) => job.jobID))
  rows.value = rows.value.filter((row) => !deleted.has(row.jobID))
  pagination.value.rowsNumber = Math.max(0, (pagination.value.rowsNumber || 0) - jobs.length)
  await new Promise((resolve) => setTimeout(resolve, 800))
  await fetchPage()
}

const confirmDelete = (row: any) => {
  const active = isActiveStatus(row.status)
  $q.dialog({
    title: active ? t('Dismiss job') : t('Delete job'),
    message: active
      ? t('The running job will be dismissed and removed. Continue?')
      : t('The job and its results will be removed from the server. Continue?'),
    cancel: true,
    persistent: true,
    ok: { label: active ? t('Dismiss') : t('Delete'), color: 'negative' }
  }).onOk(() => deleteJobs([row]))
}

const confirmDeleteSelected = () => {
  $q.dialog({
    title: t('Delete selected jobs'),
    message: t('{n} job(s) will be removed from the server. Continue?', { n: selected.value.length }),
    cancel: true,
    persistent: true,
    ok: { label: t('Delete'), color: 'negative' }
  }).onOk(() => deleteJobs(selected.value))
}

const loadProcesses = async () => {
  try {
    const result = await apiFetch<any>('/processes', { query: { f: 'json' }, acceptLanguage: locale.value })
    allProcessIds.value = (result?.processes || []).map((p: any) => p.id).sort()
    processOptions.value = allProcessIds.value
  } catch {
    // the filter simply stays free-text
  }
}

const filterProcesses = (val: string, update: (fn: () => void) => void) => {
  update(() => {
    const needle = val.toLowerCase()
    processOptions.value = needle ? allProcessIds.value.filter((id) => id.toLowerCase().includes(needle)) : allProcessIds.value
  })
}

const syncQuery = () => {
  const query: Record<string, string> = {}
  if (statusFilter.value.length) query.status = statusFilter.value.join(',')
  if (processFilter.value) query.processID = processFilter.value
  if ((search.value || '').trim()) query.q = search.value.trim()
  const sortby = tableSortby(pagination.value.sortBy, pagination.value.descending)
  if (sortby && sortby !== tableSortby(DEFAULT_SORT.sortBy, DEFAULT_SORT.descending)) query.sortby = sortby
  router.replace({ query })
}

watch([statusFilter, processFilter, () => (search.value || '').trim()], () => {
  syncQuery()
  fetchPage(1)
})

let timer: ReturnType<typeof setInterval> | null = null
let ticks = 0
const startTimer = () => {
  stopTimer()
  timer = setInterval(() => {
    now.value = Date.now()
    ticks += 1
    if (!autoRefresh.value || loading.value || !isReady()) return
    // every 5 s while jobs are active, every 30 s otherwise
    if (hasActiveJobs.value || ticks % 6 === 0) fetchPage()
  }, 5000)
}
const stopTimer = () => {
  if (timer) clearInterval(timer)
  timer = null
}

onMounted(async () => {
  await Promise.all([fetchPage(), loadProcesses(), loadSchemas()])
  startTimer()
})
onBeforeUnmount(stopTimer)
</script>

<style scoped>
.mono {
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 12.5px;
}
.message-cell {
  max-width: 360px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.jobs-table :deep(tbody tr) {
  cursor: pointer;
}
</style>
