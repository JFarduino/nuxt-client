<template>
  <q-card
    v-if="state !== 'checking' && state !== 'absent'"
    ref="cardRef"
    flat
    bordered
    class="q-mb-md job-provenance"
    :class="{ 'job-provenance--fullscreen': isFullscreen }"
  >
    <q-card-section class="row items-center q-py-sm job-provenance__header">
      <q-icon name="account_tree" size="sm" class="q-mr-sm text-primary" />
      <div class="col" style="min-width: 220px">
        <div class="text-subtitle1 text-weight-bold">{{ t('Provenance') }}</div>
        <div v-if="mode === 'part5'" class="text-caption text-grey-7">
          {{ t('Served by the server (OGC API - Processes - Part 5). PROV documents: {n}.', { n: documents.read }) }}
          <span v-if="documents.missing" class="text-negative">{{ t('{n} could not be read.', { n: documents.missing }) }}</span>
        </div>
        <div v-else-if="prov?.reportHref" class="text-caption text-grey-7">
          {{ t('Built from the files of the job:') }}
          <a :href="prov.reportHref" target="_blank" rel="noopener" class="text-primary" :data-help="t('Open report.json, the usage report of the workflow engine: the steps, their times and their resources.')">report.json</a>
          ·
          <a :href="prov.outputsHref" target="_blank" rel="noopener" class="text-primary" :data-help="t('Open output.json, the outputs of the workflow.')">output.json</a>
          · {{ t('logs of the steps') }}
        </div>
      </div>
      <div class="row items-center no-wrap q-gutter-x-md text-caption job-provenance__legend" :data-help="t('Colours of the graph: data (inputs and results), steps of the workflow, agents.')">
        <span class="row items-center no-wrap"><i class="job-provenance__swatch job-provenance__swatch--data" />{{ t('Data') }}</span>
        <span class="row items-center no-wrap"><i class="job-provenance__swatch job-provenance__swatch--step" />{{ t('Step') }}</span>
        <span class="row items-center no-wrap"><i class="job-provenance__swatch job-provenance__swatch--agent" />{{ t('Agent') }}</span>
      </div>
      <div class="row items-center no-wrap q-ml-sm">
        <q-btn-dropdown
          v-if="mode === 'part5'"
          outline
          dense
          no-caps
          color="primary"
          icon="download"
          :label="t('Export')"
          class="q-px-sm"
          :loading="exporting"
          :data-help="t('Download the provenance the server serves for this job, in one of the W3C PROV formats. The secrets are masked.')"
        >
          <q-list dense style="min-width: 180px">
            <q-item v-for="format in PROV_FORMATS" :key="format.id" v-close-popup clickable @click="exportDocument(format)">
              <q-item-section>{{ format.label }}</q-item-section>
              <q-item-section side class="mono text-caption">.{{ format.extension }}</q-item-section>
            </q-item>
          </q-list>
        </q-btn-dropdown>
        <q-btn
          v-else
          outline
          dense
          no-caps
          color="primary"
          icon="download"
          label="PROV-JSON"
          class="q-px-sm"
          :disable="!prov"
          :data-help="t('Download this provenance as a W3C PROV-JSON document.')"
          @click="downloadProvJson"
        />
        <q-btn
          flat
          dense
          round
          class="q-ml-xs"
          :icon="isFullscreen ? 'fullscreen_exit' : 'fullscreen'"
          :aria-label="isFullscreen ? t('Exit fullscreen') : t('Fullscreen')"
          :data-help="t('Show the graph in full screen, or leave the full screen.')"
          @click="toggleFullscreen"
        >
          <q-tooltip>{{ isFullscreen ? t('Exit fullscreen') : t('Fullscreen') }}</q-tooltip>
        </q-btn>
      </div>
    </q-card-section>
    <q-separator />

    <q-card-section v-if="state === 'loading'">
      <q-skeleton type="text" width="50%" />
      <q-skeleton type="rect" height="220px" class="q-mt-sm" />
    </q-card-section>

    <q-card-section v-else-if="state === 'error'">
      <q-banner dense rounded class="bg-red-1 text-negative">
        <template #avatar><q-icon name="error" color="negative" /></template>
        {{ error }}
      </q-banner>
    </q-card-section>

    <template v-else-if="prov">
      <div class="row items-center q-gutter-sm q-px-md q-py-sm job-provenance__agents" :data-help="t('Who and what took part in this job: the user who launched it, the process, the authors of its package and the workflow engine.')">
        <span class="job-provenance__eyebrow">{{ t('Agents') }}</span>
        <span v-for="(agent, index) in prov.agents" :key="index" class="job-provenance__agent">
          {{ agentLabel(agent.kind) }} <b>{{ agentName(agent) }}</b>
        </span>
      </div>
      <div class="row items-center q-px-md q-pb-xs text-caption text-grey-7">
        <q-icon :name="prov.wiring === 'times' ? 'info_outline' : 'check_circle_outline'" size="14px" class="q-mr-xs" />
        <span v-if="prov.wiring === 'observed'" class="col">{{ t('The links are observed: each step used what the previous one generated.') }}</span>
        <span v-else-if="prov.wiring === 'package'" class="col">{{ t('The links between the steps come from the application package of the process.') }}</span>
        <span v-else class="col">{{ t('The links between the steps are deduced from their start and finish times: the server does not give the application package of this process.') }}</span>
        <q-toggle
          v-if="platformInputs.length"
          v-model="showPlatform"
          dense
          size="sm"
          class="q-ml-sm"
          :label="t('Platform parameters ({n})', { n: platformInputs.length })"
          :data-help="t('Show or hide the parameters the platform adds for its stage-in and stage-out steps.')"
        />
      </div>

      <div v-if="mode === 'part5' && trail.length" class="row items-center q-px-md q-pb-xs job-provenance__trail" :data-help="t('Levels of the workflow: the job, then the sub-workflows opened from it. Click a level to go back to it.')">
        <template v-for="(run, index) in trail" :key="run">
          <q-icon v-if="index" name="chevron_right" size="16px" class="text-grey-6" />
          <q-btn
            v-if="index < trail.length - 1"
            flat
            dense
            no-caps
            color="primary"
            class="job-provenance__crumb"
            :label="levelLabel(run, index)"
            @click="openLevel(run)"
          />
          <span v-else class="text-weight-bold q-px-xs">{{ levelLabel(run, index) }}</span>
        </template>
      </div>

      <q-banner v-if="!prov.steps.length" dense rounded class="q-mx-md q-mb-sm bg-grey-2 text-grey-9">
        {{ t('No step of the workflow ran.') }}
      </q-banner>

      <div class="job-provenance__canvas">
        <ProvenanceGraph :layout="layout" :labels="labels" :selected="selected" @select="select" @open="openStep" />
      </div>

      <q-separator />
      <q-card-section v-if="detail" class="job-provenance__detail" :data-help="t('Details of the element selected in the graph.')">
        <div class="row items-center q-gutter-sm">
          <span class="job-provenance__kind" :class="`job-provenance__kind--${detail.tone}`">{{ detail.kindLabel }}</span>
          <span class="text-h6 text-weight-bold break-all">{{ detail.title }}</span>
          <span v-if="detail.pod" class="mono text-caption text-grey-7">pod {{ detail.pod }}</span>
          <q-space />
          <q-btn
            v-if="detail.subworkflow"
            unelevated
            dense
            no-caps
            color="primary"
            icon="account_tree"
            class="q-px-sm"
            :label="t('Show its steps')"
            :data-help="t('Open this sub-workflow: the graph shows its own inputs, steps and results.')"
            @click="openLevel(detail.subworkflow)"
          />
          <q-btn
            v-if="detail.logHref"
            flat
            dense
            no-caps
            color="primary"
            icon="description"
            :label="basename(detail.logHref)"
            :href="detail.logHref"
            target="_blank"
            rel="noopener"
            :data-help="t('Open the whole log of this step in a new tab.')"
          />
        </div>
        <div v-if="detail.description" class="text-body2 text-grey-8 q-mt-xs">{{ detail.description }}</div>
        <div v-if="detail.image" class="text-caption q-mt-xs break-all">
          <span class="text-grey-7 q-mr-xs">{{ t('Image') }}</span><span class="mono">{{ detail.image }}</span>
        </div>
        <div v-if="detail.href" class="row items-center no-wrap q-mt-xs">
          <a v-if="/^https?:/i.test(detail.href)" :href="detail.href" target="_blank" rel="noopener" class="text-primary break-all" :data-help="t('Open or download this result in a new tab.')">{{ detail.href }}</a>
          <span v-else class="mono text-caption break-all">{{ detail.href }}</span>
          <CopyButton :text="detail.href" :label="detail.key.startsWith('input:') ? t('Copy value') : t('Copy link')" />
        </div>
        <div v-if="detail.secret" class="row items-center no-wrap q-mt-xs text-caption">
          <q-icon name="lock" size="16px" class="q-mr-xs text-grey-7" />
          <span class="mono q-mr-sm">••••••••</span>
          <span class="text-grey-7">{{ t('A secret: the WebUI does not show its value and masks it in the exported documents.') }}</span>
        </div>
        <q-list v-if="detail.values?.length" dense bordered separator class="rounded-borders q-mt-sm job-provenance__values">
          <q-item v-for="(value, index) in detail.values" :key="index">
            <q-item-section>
              <q-item-label class="break-all">
                <a v-if="/^https?:/i.test(value)" :href="value" target="_blank" rel="noopener" class="text-primary">{{ value }}</a>
                <span v-else class="mono">{{ value }}</span>
              </q-item-label>
            </q-item-section>
          </q-item>
        </q-list>

        <div v-if="detail.facts.length" class="row q-col-gutter-md q-mt-xs">
          <div v-for="fact in detail.facts" :key="fact.label" class="col-6 col-sm-4 col-md-2">
            <div class="text-caption text-grey-7">{{ fact.label }}</div>
            <div class="text-body2" :class="[fact.tone ? `text-${fact.tone}` : '', fact.mono ? 'mono' : '']" :title="fact.tooltip">{{ fact.value }}</div>
          </div>
        </div>

        <div v-for="relation in detail.relations" :key="relation.label" class="row items-center q-mt-sm">
          <span class="text-caption text-grey-7 q-mr-sm" style="min-width: 80px">{{ relation.label }}</span>
          <q-chip
            v-for="key in relation.keys"
            :key="key"
            dense
            clickable
            outline
            color="primary"
            class="mono"
            :data-help="t('Select this element in the graph.')"
            @click="select(graphKey(key))"
          >{{ labelOf(key) }}</q-chip>
        </div>

        <div v-if="detail.note" class="text-caption text-grey-7 q-mt-sm">{{ detail.note }}</div>

        <q-list v-if="detail.files?.length" dense bordered separator class="rounded-borders q-mt-sm">
          <q-item v-for="file in detail.files" :key="file.key">
            <q-item-section>
              <q-item-label>{{ file.label }}<span v-if="file.mediaType" class="text-grey-7"> · {{ shortType(file.mediaType) }}</span></q-item-label>
              <q-item-label caption class="break-all">{{ file.href || (file.sha1 ? `SHA-1 ${file.sha1}` : '') }}</q-item-label>
            </q-item-section>
          </q-item>
        </q-list>

        <template v-if="detail.logHref">
          <div class="text-caption text-grey-7 q-mt-md q-mb-xs">{{ t('Last lines of the log') }}</div>
          <q-skeleton v-if="logs[detail.logHref]?.loading" type="rect" height="60px" />
          <div v-else-if="logs[detail.logHref]?.error" class="text-caption text-negative">{{ logs[detail.logHref]?.error }}</div>
          <pre v-else-if="logs[detail.logHref]?.lines.length" class="job-provenance__log">{{ logs[detail.logHref]?.lines.join('\n') }}</pre>
        </template>
      </q-card-section>
      <q-card-section v-else class="text-grey-7">{{ t('Select an element of the graph to see its details.') }}</q-card-section>
    </template>
  </q-card>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref, shallowRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useQuasar } from 'quasar'
import CopyButton from '~/components/common/CopyButton.vue'
import ProvenanceGraph from '~/components/jobs/ProvenanceGraph.vue'
import { formatDateTime, formatDurationMs, parseMultipartResults, resultsHref } from '~/composables/utils/jobs'
import { errorSummary } from '~/composables/utils/ogcError'
import {
  MORE_RESULTS_KEY,
  basename,
  buildJobProvenance,
  inputKey,
  jobRunFolder,
  layoutProvenance,
  logExcerpt,
  parseUsageReport,
  stepKey,
  toProvJson,
  toolLogs,
  visibleResults,
  type JobProvenance,
  type NodeLabel,
  type ProvAgent,
  type ProvResult,
  type ProvStep
} from '~/composables/utils/provenance'
import {
  PROV_FORMATS,
  activityName,
  addProvDocument,
  declaresProvenance,
  isProvJson,
  maskSecrets,
  nestedDocuments,
  part5Level,
  provDocumentNames,
  provStore,
  recordsSteps,
  rootRun,
  runTrail,
  sameOrigin,
  secretValues,
  type Part5Context,
  type ProvFormat,
  type ProvStore
} from '~/composables/utils/provPart5'

/**
 * Provenance of a job: the inputs, the steps and the results, linked as a graph (W3C PROV), with
 * the agents that took part.
 *
 * - When the server serves it (OGC API - Processes - Part 5, successful jobs), from its PROV
 *   documents: the main one and those of the sub-workflows, which can be opened level by level.
 * - Otherwise, for CWL jobs, from the files the server keeps in the run folder of the job
 *   (report.json, output.json, the logs of the steps), the description of the process and its
 *   application package when the server gives it.
 *
 * Hidden for jobs with neither.
 */
const props = defineProps<{ job: any }>()
const { t, locale } = useI18n()
const $q = useQuasar()
const { getJobResults, fetchLink } = useJobsApi()
const { apiFetch, buildOgcApiUrl } = useOgcApiServer()

const MAX_FILES = 6
/** Most documents read for one job: the main one and those of its sub-workflows. */
const MAX_DOCUMENTS = 40

// Nothing is shown while `checking`: most jobs that are not CWL ones have no provenance.
const state = ref<'checking' | 'loading' | 'ready' | 'error' | 'absent'>('checking')
const error = ref('')
const mode = ref<'files' | 'part5' | null>(null)
const built = shallowRef<JobProvenance | null>(null)
const store = shallowRef<ProvStore | null>(null)
const context = shallowRef<Part5Context | null>(null)
const trail = ref<string[]>([])
const documents = reactive({ read: 0, missing: 0 })
const secrets = shallowRef<string[]>([])
const showPlatform = ref(false)
const exporting = ref(false)
const selected = ref<string | null>(null)
const cardRef = ref<any>(null)
const isFullscreen = ref(false)
const logs = reactive<Record<string, { loading: boolean; lines: string[]; pod?: string; error?: string }>>({})

const folder = computed(() => jobRunFolder(props.job?.links))
const jobId = computed(() => String(props.job?.jobID ?? props.job?.id ?? ''))
const isSuccessful = computed(() => String(props.job?.status ?? '').toLowerCase() === 'successful')

const readJson = async (href: string) => {
  const body = await fetchLink(href, true)
  return typeof body === 'string' ? JSON.parse(body) : body
}
const asJson = (body: unknown) => {
  if (typeof body !== 'string') return body
  try {
    return JSON.parse(body)
  } catch {
    return undefined
  }
}

// Whether the server declares Part 5 (asked once per job page: the panel may reload the job).
let declared: Promise<boolean> | null = null
const serverServesProvenance = () => {
  declared ??= apiFetch<any>('/conformance', { query: { f: 'json' }, acceptLanguage: locale.value })
    .then((data) => declaresProvenance(data?.conformsTo))
    .catch(() => false)
  return declared
}

/** The process description and the results of the job, read with the provenance. */
const readJobContext = async () => {
  const processId = props.job?.processID ? encodeURIComponent(props.job.processID) : ''
  const [process, results] = await Promise.allSettled([
    processId ? apiFetch<any>(`/processes/${processId}`, { acceptLanguage: locale.value }) : Promise.resolve(undefined),
    resultsHref(props.job) ? getJobResults(jobId.value) : Promise.resolve(undefined)
  ])
  const value = (entry: PromiseSettledResult<any>) => (entry.status === 'fulfilled' ? entry.value : undefined)
  const raw = value(results)
  return { process: value(process), results: typeof raw === 'string' ? parseMultipartResults(raw) ?? undefined : raw }
}

// Read once per load, whichever source the provenance comes from.
let jobContextRead: ReturnType<typeof readJobContext> | null = null
let reportRead: Promise<any> | null = null
const jobContext = () => (jobContextRead ??= readJobContext())
const usageReport = (folderUrl: string) => (reportRead ??= readJson(`${folderUrl}/report.json`))

/** The application package of the process, when the server gives it. */
const readPackage = async () => {
  const processId = props.job?.processID ? encodeURIComponent(props.job.processID) : ''
  if (!processId) return undefined
  const cwl = await apiFetch<string>(`/processes/${processId}/package`, { responseType: 'text', accept: 'application/cwl+yaml', acceptLanguage: locale.value }).catch(() => undefined)
  return typeof cwl === 'string' && cwl.trim() ? cwl : undefined
}

/** A provenance document in one serialisation, asking for its media types in turn. */
const readDocument = async (path: string, format: ProvFormat, responseType: 'json' | 'text' = 'json') => {
  let refused: unknown
  for (const accept of format.accept) {
    try {
      return await apiFetch<any>(path, { accept, responseType, acceptLanguage: locale.value })
    } catch (err: any) {
      if (err?.status !== 406) throw err
      refused = err
    }
  }
  throw refused
}
const PROV_JSON = PROV_FORMATS[0]

/**
 * The provenance the server serves: the main document, then the documents of the sub-workflows
 * it references, level by level. False when the server has none for this job.
 */
const loadPart5 = async (current: () => boolean): Promise<boolean> => {
  const base = `/jobs/${encodeURIComponent(jobId.value)}/prov`
  const extras = jobContext()
  const run = folder.value
  const report = run ? usageReport(run.folderUrl).catch(() => undefined) : Promise.resolve(undefined)
  let main: unknown
  try {
    main = asJson(await readDocument(base, PROV_JSON))
  } catch {
    return false
  }
  if (!current() || !isProvJson(main)) return false
  const merged = provStore([main])
  if (!rootRun(merged)) return false
  state.value = 'loading'
  // Which of its possible names the server knows a document by: the first one read tells.
  let naming: number | null = null
  const apiRoot = await buildOgcApiUrl('/', { acceptLanguage: locale.value })
  const readNested = async (entry: { name: string; href?: string }) => {
    // The token of the user goes with the request: only links to the server itself are followed.
    if (entry.href && sameOrigin(entry.href, apiRoot)) {
      const doc = await readDocument(entry.href, PROV_JSON).then(asJson, () => undefined)
      if (isProvJson(doc)) return doc
    }
    const paths = provDocumentNames(entry.name).map((name) => `${base}/${encodeURIComponent(name)}`)
    if (naming !== null) return asJson(await readDocument(paths[naming] ?? paths[0], PROV_JSON))
    let failure: unknown
    for (const [index, path] of paths.entries()) {
      try {
        const doc = asJson(await readDocument(path, PROV_JSON))
        if (!isProvJson(doc)) continue
        naming = index
        return doc
      } catch (err) {
        failure = err
      }
    }
    throw failure
  }
  const fetched = new Set<string>()
  let read = 1
  let missing = 0
  let queue = nestedDocuments(merged)
  while (queue.length && read + missing < MAX_DOCUMENTS) {
    const batch = queue.slice(0, MAX_DOCUMENTS - read - missing)
    batch.forEach((entry) => fetched.add(entry.name))
    // The first document alone, to learn how the server names them.
    const first = naming === null ? [batch.shift() as { name: string; href?: string }] : []
    for (const group of [first, batch]) {
      const docs = await Promise.allSettled(group.map(readNested))
      docs.forEach((entry) => {
        if (entry.status === 'fulfilled' && isProvJson(entry.value)) {
          addProvDocument(merged, entry.value)
          read += 1
        } else missing += 1
      })
    }
    if (!current()) return false
    queue = nestedDocuments(merged).filter((entry) => !fetched.has(entry.name))
  }
  const root = rootRun(merged)
  if (!root) return false
  // The links between the steps come from the package when the server records none.
  const [{ process, results }, reportDoc, cwl] = await Promise.all([extras, report, recordsSteps(merged, root) ? undefined : readPackage()])
  if (!current()) return false
  store.value = merged
  context.value = {
    job: props.job,
    process,
    results,
    usage: parseUsageReport(reportDoc)?.steps,
    logs: toolLogs(props.job?.links),
    cwl
  }
  secrets.value = secretValues(merged)
  documents.read = read
  documents.missing = missing
  trail.value = [root]
  mode.value = 'part5'
  return true
}

/** The provenance built from the files of the run folder of a CWL job. */
const loadFiles = async (current: () => boolean) => {
  const run = folder.value
  if (!run) {
    state.value = 'absent'
    return
  }
  let report: any
  try {
    report = await usageReport(run.folderUrl)
  } catch (err: any) {
    if (!current()) return
    // No usage report (not a CWL job of the DRU, or it failed before the workflow started).
    if (err?.status === 404 || err instanceof SyntaxError) state.value = 'absent'
    else {
      error.value = errorSummary(err, t('The files of the job could not be read.'))
      state.value = 'error'
    }
    return
  }
  if (!current()) return
  state.value = 'loading'
  const [outputs, extras, cwl] = await Promise.all([readJson(`${run.folderUrl}/output.json`).catch(() => undefined), jobContext(), readPackage()])
  if (!current()) return
  const value = buildJobProvenance({
    job: props.job,
    report,
    outputs,
    results: extras.results,
    process: extras.process,
    cwl
  })
  if (!value) {
    state.value = 'absent'
    return
  }
  built.value = value
  mode.value = 'files'
  selected.value = defaultSelection(value)
  state.value = 'ready'
}

let loadToken = 0
const load = async () => {
  const token = ++loadToken
  const current = () => token === loadToken
  state.value = 'checking'
  error.value = ''
  mode.value = null
  built.value = null
  store.value = null
  showPlatform.value = false
  jobContextRead = null
  reportRead = null
  if (isSuccessful.value && jobId.value && (await serverServesProvenance())) {
    if (!current()) return
    if (await loadPart5(current)) {
      if (!current()) return
      selected.value = prov.value ? defaultSelection(prov.value) : null
      state.value = 'ready'
      return
    }
    if (!current()) return
  }
  await loadFiles(current)
}

/** A failed step first, else the first step that ran. */
const defaultSelection = (value: JobProvenance) => {
  const step =
    value.steps.find((item) => item.status === 'failed') ??
    value.steps.find((item) => item.status === 'succeeded' && !item.platform) ??
    value.steps[0]
  return step ? stepKey(step.id) : null
}

/** The level shown: the run of the main workflow, or of a sub-workflow opened from it. */
const level = computed(() => trail.value[trail.value.length - 1])
const prov = computed<JobProvenance | null>(() => {
  if (mode.value === 'files') return built.value
  if (mode.value !== 'part5' || !store.value || !context.value || !level.value) return null
  return part5Level(store.value, level.value, context.value, { root: trail.value.length === 1 })
})
const platformInputs = computed(() => prov.value?.inputs.filter((input) => input.platform) ?? [])
/** What the graph draws: the parameters of the platform only on demand. */
const view = computed<JobProvenance | null>(() => {
  const value = prov.value
  if (!value || showPlatform.value || !platformInputs.value.length) return value
  return { ...value, inputs: value.inputs.filter((input) => !input.platform) }
})

const levelLabel = (run: string, index: number) =>
  index === 0 ? prov.value?.processId || t('Workflow') : store.value ? activityName(store.value, run) : run
const openLevel = (run: string) => {
  if (!store.value || !trail.value.length) return
  trail.value = runTrail(store.value, trail.value[0], run)
  selected.value = prov.value ? defaultSelection(prov.value) : null
}
const openStep = (key: string) => {
  const step = prov.value?.steps.find((item) => stepKey(item.id) === key)
  if (step?.subworkflow) openLevel(step.subworkflow)
}

const layout = computed(() =>
  view.value ? layoutProvenance(view.value, MAX_FILES) : { width: 0, height: 0, nodes: [], edges: [], columns: [] }
)
const visible = computed(() => (prov.value ? visibleResults(prov.value.results, MAX_FILES) : { shown: [], hidden: [] }))

const clock = (iso?: string) => {
  if (!iso) return ''
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ''
  try {
    return new Intl.DateTimeFormat(locale.value, { hour: '2-digit', minute: '2-digit', second: '2-digit' }).format(date)
  } catch {
    return date.toISOString().slice(11, 19)
  }
}
const stepSeconds = (step: ProvStep) => {
  if (step.seconds !== undefined) return step.seconds
  const start = step.start ? new Date(step.start).getTime() : NaN
  const finish = step.finish ? new Date(step.finish).getTime() : NaN
  return Number.isNaN(start) || Number.isNaN(finish) ? undefined : Math.max(0, (finish - start) / 1000)
}
const duration = (step: ProvStep) => {
  const seconds = stepSeconds(step)
  return seconds === undefined ? '' : formatDurationMs(seconds * 1000)
}
const shortType = (type?: string) => {
  if (!type) return ''
  if (/cloud-optimized/i.test(type)) return 'COG'
  if (/geotiff/i.test(type)) return 'GeoTIFF'
  return type.split(';')[0].trim()
}
const isStacCatalog = (label: string) => /(catalog|collection)\.json$/i.test(label)

const exitText = (step: ProvStep) => {
  if (step.status === 'skipped') return t('Did not run')
  if (step.exitCode === null || step.exitCode === undefined) return ''
  return step.status === 'failed' ? t('{code} · failed', { code: step.exitCode }) : t('{code} · succeeded', { code: step.exitCode })
}

const inputCaption = (input: JobProvenance['inputs'][number]) => {
  if (mode.value !== 'part5') return t('Input · value not kept')
  if (input.secret) return t('Secret · masked')
  const value = input.values ? t('{n} values', { n: input.values.length }) : input.value ?? ''
  return input.inferred ? [t('Deduced'), value].filter(Boolean).join(' · ') : value
}
/** The parameters of the platform share a long prefix: the node shows what follows it. */
const inputTitle = (input: JobProvenance['inputs'][number]) => (input.platform ? input.id.replace(/^stage_?(in|out)_/i, '') || input.id : input.id)

const labels = computed<Record<string, NodeLabel>>(() => {
  const value = view.value
  const map: Record<string, NodeLabel> = {}
  if (!value) return map
  for (const input of value.inputs) {
    const tooltip = input.secret ? input.id : input.values ? [input.id, ...input.values].join('\n') : input.value ? `${input.id} = ${input.value}` : input.title || input.description || input.id
    const title = inputTitle(input)
    map[inputKey(input.id)] = { kind: 'input', title, caption: inputCaption(input), tooltip, platform: input.platform, compact: title.length > 16 }
  }
  for (const step of value.steps) {
    const runs = step.runs ? `×${step.runs}` : ''
    const caption =
      step.status === 'skipped'
        ? t('Did not run')
        : step.status === 'failed'
          ? [duration(step), t('failed, code {code}', { code: step.exitCode })].filter(Boolean).join(' · ')
          : step.subworkflow
            ? [runs, t('Sub-workflow'), duration(step)].filter(Boolean).join(' · ')
            : [runs, clock(step.start), duration(step)].filter(Boolean).join(' · ')
    map[stepKey(step.id)] = {
      kind: 'step',
      title: step.id,
      caption,
      status: step.status,
      platform: step.platform,
      nested: !!step.subworkflow,
      tooltip: [step.id, step.image, step.subworkflow ? t('Double-click to show its steps') : ''].filter(Boolean).join(' · ')
    }
  }
  for (const result of visible.value.shown) {
    const caption =
      result.kind === 'output'
        ? [result.outputId, isStacCatalog(result.label) ? 'STAC' : ''].filter(Boolean).join(' · ')
        : [shortType(result.mediaType), result.itemId].filter(Boolean).join(' · ') || (result.sha1 ? `SHA-1 ${result.sha1.slice(0, 7)}` : '')
    map[result.key] = { kind: result.kind, title: result.label, caption, tooltip: result.href || result.value || result.label }
  }
  if (visible.value.hidden.length) {
    map[MORE_RESULTS_KEY] = { kind: 'more', title: t('{n} more files', { n: visible.value.hidden.length }), caption: t('Results') }
  }
  return map
})

const resultOf = (key: string) => prov.value?.results.find((result) => result.key === key)
const labelOf = (key: string) => labels.value[key]?.title || resultOf(key)?.label || key.replace(/^[a-z]+:/, '')
/** The node of the graph that shows an element (files past the limit are grouped). */
const graphKey = (key: string) => (labels.value[key] ? key : resultOf(key) ? MORE_RESULTS_KEY : key)
const sourcesOf = (key: string) => prov.value?.edges.filter((edge) => edge.to === key).map((edge) => edge.from) ?? []
const targetsOf = (key: string) => prov.value?.edges.filter((edge) => edge.from === key).map((edge) => edge.to) ?? []

type Fact = { label: string; value: string; tooltip?: string; tone?: string; mono?: boolean }
type Detail = {
  key: string
  tone: 'data' | 'step' | 'failed'
  kindLabel: string
  title: string
  description?: string
  image?: string
  href?: string
  values?: string[]
  secret?: boolean
  logHref?: string
  pod?: string
  subworkflow?: string
  facts: Fact[]
  relations: Array<{ label: string; keys: string[] }>
  note?: string
  files?: ProvResult[]
}

const relations = (entries: Array<[string, string[]]>) =>
  entries.filter(([, keys]) => keys.length).map(([label, keys]) => ({ label, keys: [...new Set(keys)] }))

const detail = computed<Detail | null>(() => {
  const value = prov.value
  const key = selected.value
  if (!value || !key) return null
  const part5 = mode.value === 'part5'
  if (key.startsWith('step:')) {
    const step = value.steps.find((item) => stepKey(item.id) === key)
    if (!step) return null
    const sources = sourcesOf(key)
    const targets = targetsOf(key)
    const facts: Fact[] = [
      { label: t('Start'), value: clock(step.start) || '—', tooltip: formatDateTime(step.start, locale.value) },
      { label: t('Finish'), value: clock(step.finish) || '—', tooltip: formatDateTime(step.finish, locale.value) },
      { label: t('Duration'), value: duration(step) || '—' }
    ]
    if (step.runs) facts.push({ label: t('Number of runs'), value: String(step.runs), tooltip: t('Times the step ran: once per value of a scattered input.') })
    // The usage report gives the resources and the exit code; Part 5 does not.
    if (!part5 || step.cpus !== undefined) facts.push({ label: 'CPU', value: step.cpus !== undefined ? String(step.cpus) : '—' })
    if (!part5 || step.ramMegabytes !== undefined) {
      facts.push({ label: t('Memory'), value: step.ramMegabytes !== undefined ? t('{n} MB', { n: Math.round(step.ramMegabytes) }) : '—' })
    }
    if (!part5 || (step.exitCode !== undefined && step.exitCode !== null)) {
      facts.push({
        label: t('Exit code'),
        value: exitText(step) || '—',
        tone: step.status === 'failed' ? 'negative' : step.status === 'succeeded' ? 'positive' : undefined
      })
    }
    return {
      key,
      tone: step.status === 'failed' ? 'failed' : 'step',
      kindLabel: step.platform ? t('Platform step') : step.subworkflow ? t('Sub-workflow') : t('CWL step'),
      title: step.id,
      image: step.image,
      logHref: step.logHref,
      pod: step.logHref ? logs[step.logHref]?.pod : undefined,
      subworkflow: step.subworkflow,
      facts,
      relations: relations([
        [t('Uses'), sources.filter((item) => item.startsWith('input:'))],
        [t('After'), sources.filter((item) => item.startsWith('step:'))],
        [t('Before'), targets.filter((item) => item.startsWith('step:'))],
        [t('Produces'), targets.filter((item) => item.startsWith('result:'))]
      ])
    }
  }
  if (key.startsWith('input:')) {
    const input = value.inputs.find((item) => inputKey(item.id) === key)
    if (!input) return null
    const note = !part5
      ? t('The server does not keep the value of the inputs of a job.')
      : input.inferred
        ? t('Not recorded as an input of this run: deduced from what its steps used.')
        : input.platform
          ? t('Parameter added by the platform for its stage-in or stage-out step.')
          : undefined
    return {
      key,
      tone: 'data',
      kindLabel: input.platform ? t('Platform parameter') : t('Input'),
      title: input.id,
      description: [input.title, input.description].filter(Boolean).join(' · ') || undefined,
      href: input.value,
      values: input.values,
      secret: input.secret,
      facts: input.type ? [{ label: t('Type'), value: input.type }] : [],
      relations: relations([[t('Used by'), targetsOf(key)]]),
      note
    }
  }
  if (key === MORE_RESULTS_KEY) {
    const hidden = visible.value.hidden
    return {
      key,
      tone: 'data',
      kindLabel: t('Files'),
      title: t('{n} more files', { n: hidden.length }),
      facts: [],
      relations: relations([[t('Produced by'), hidden.flatMap((result) => sourcesOf(result.key))]]),
      files: hidden
    }
  }
  const result = resultOf(key)
  if (!result) return null
  const facts: Fact[] = []
  if (result.outputId) facts.push({ label: t('Output'), value: result.outputId })
  if (result.mediaType) facts.push({ label: t('Media type'), value: shortType(result.mediaType), tooltip: result.mediaType })
  if (result.itemId) facts.push({ label: t('STAC item'), value: result.itemId })
  if (result.sha1) facts.push({ label: 'SHA-1', value: result.sha1.slice(0, 12), tooltip: result.sha1, mono: true })
  return {
    key,
    tone: 'data',
    kindLabel: result.kind === 'output' ? t('Workflow output') : t('File'),
    title: result.label,
    href: result.href ?? result.value,
    facts,
    relations: relations([[t('Produced by'), sourcesOf(key)]])
  }
})

const select = (key: string) => {
  // A parameter of the platform chosen from a step: show the parameters to show it.
  if (key.startsWith('input:') && !labels.value[key] && prov.value?.inputs.some((input) => inputKey(input.id) === key && input.platform)) {
    showPlatform.value = true
  }
  selected.value = key
}

// Last lines of the log of the selected step, read once.
watch(
  () => detail.value?.logHref,
  async (href) => {
    if (!href || logs[href]) return
    logs[href] = { loading: true, lines: [] }
    try {
      const body = await fetchLink(href, true)
      const excerpt = logExcerpt(typeof body === 'string' ? body : JSON.stringify(body, null, 2))
      logs[href] = { loading: false, lines: excerpt.lines, pod: excerpt.pod }
    } catch (err) {
      logs[href] = { loading: false, lines: [], error: errorSummary(err, t('The log could not be read.')) }
    }
  },
  { immediate: true }
)

const agentLabel = (kind: ProvAgent['kind']) =>
  kind === 'user'
    ? t('Launched by')
    : kind === 'process'
      ? t('Process')
      : kind === 'author'
        ? t('Package author')
        : kind === 'platform'
          ? t('Platform')
          : t('Run by')
const agentName = (agent: ProvAgent) =>
  agent.kind === 'process'
    ? [agent.name, agent.detail].filter(Boolean).join(' ')
    : agent.detail
      ? `${agent.name} (${agent.detail})`
      : agent.name

const saveFile = (content: string, name: string, type: string) => {
  const blob = new Blob([content], { type })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = name
  document.body.appendChild(link)
  link.click()
  link.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

const downloadProvJson = async () => {
  if (!prov.value) return
  let apiRoot: string | undefined
  try {
    apiRoot = await buildOgcApiUrl('')
  } catch {
    apiRoot = undefined
  }
  const doc = toProvJson(prov.value, apiRoot)
  saveFile(JSON.stringify(doc, null, 2), `${prov.value.jobId || 'job'}.prov.json`, 'application/json')
}

/** The main document the server serves, in one of its formats, with the secrets masked. */
const exportDocument = async (format: ProvFormat) => {
  exporting.value = true
  try {
    const body = await readDocument(`/jobs/${encodeURIComponent(jobId.value)}/prov`, format, 'text')
    const text = typeof body === 'string' ? body : JSON.stringify(body, null, 2)
    saveFile(maskSecrets(text, secrets.value), `${jobId.value || 'job'}.${format.extension}`, format.type)
  } catch (err) {
    $q.notify({ type: 'negative', message: errorSummary(err, t('The server could not give the provenance in this format.')) })
  } finally {
    exporting.value = false
  }
}

const cardEl = () => (cardRef.value?.$el ?? cardRef.value) as HTMLElement | null
const toggleFullscreen = () => {
  const el = cardEl()
  if (!el) return
  if (document.fullscreenElement) document.exitFullscreen?.()
  else el.requestFullscreen?.()
}
const onFullscreenChange = () => {
  isFullscreen.value = !!document.fullscreenElement && document.fullscreenElement === cardEl()
}

watch(
  () => `${jobId.value}|${props.job?.status ?? ''}|${folder.value?.folderUrl ?? ''}`,
  (key, previous) => {
    if (key !== previous) load()
  }
)
onMounted(() => {
  document.addEventListener('fullscreenchange', onFullscreenChange)
  load()
})
onBeforeUnmount(() => {
  loadToken++
  document.removeEventListener('fullscreenchange', onFullscreenChange)
})
</script>

<style scoped>
.job-provenance__legend {
  color: var(--prov-muted);
}
.job-provenance__swatch {
  display: inline-block;
  width: 14px;
  height: 10px;
  margin-right: 6px;
  border-radius: 2px;
  border: 1px solid;
}
.job-provenance__swatch--data {
  border-radius: 6px;
  background: var(--prov-data-bg);
  border-color: var(--prov-data-border);
}
.job-provenance__swatch--step {
  background: var(--prov-step-bg);
  border-color: var(--prov-step-border);
}
.job-provenance__swatch--agent {
  background: var(--prov-agent-bg);
  border-color: var(--prov-agent-border);
}
.job-provenance__eyebrow {
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: var(--prov-muted);
}
.job-provenance__agent {
  padding: 2px 12px;
  border-radius: 16px;
  font-size: 13px;
  background: var(--prov-agent-bg);
  border: 1px solid var(--prov-agent-border);
  color: var(--prov-text);
}
.job-provenance__trail {
  min-height: 32px;
  font-size: 14px;
}
.job-provenance__crumb {
  font-size: 14px;
  padding: 0 6px;
}
.job-provenance__canvas {
  overflow-x: auto;
  padding: 0 12px 8px;
}
.job-provenance__kind {
  padding: 1px 8px;
  border-radius: 4px;
  font-size: 12px;
  font-weight: 500;
  border: 1px solid;
  color: var(--prov-text);
}
.job-provenance__kind--step {
  background: var(--prov-step-bg);
  border-color: var(--prov-step-border);
}
.job-provenance__kind--data {
  background: var(--prov-data-bg);
  border-color: var(--prov-data-border);
}
.job-provenance__kind--failed {
  background: var(--prov-failed-bg);
  border-color: var(--prov-failed);
}
.job-provenance__values {
  max-height: 200px;
  overflow: auto;
}
.job-provenance__log {
  margin: 0;
  padding: 10px 12px;
  max-height: 220px;
  overflow: auto;
  border-radius: 6px;
  background: var(--surface-code, #f4f4f4);
  font-size: 12px;
  line-height: 18px;
  white-space: pre-wrap;
  word-break: break-word;
}
.job-provenance--fullscreen {
  height: 100vh;
  overflow: auto;
  border-radius: 0;
}
.mono {
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
}
.break-all {
  word-break: break-all;
}
</style>
