/**
 * Provenance served by the server: OGC API - Processes - Part 5: Provenance (draft OGC 26-038).
 * Pure helpers, no Nuxt imports, so that they can be unit tested.
 *
 * - `GET /jobs/{jobId}/prov` returns the main W3C PROV document of a successful job, PROV-JSON by
 *   default, five other serialisations by content negotiation (404 for other jobs);
 * - ZOO-Project-DRU also serves at `GET /jobs/{jobId}/prov/{provDocument}` the documents that the
 *   main one references through `prov:has_provenance`, one per sub-workflow run. The references
 *   are IRIs of the research object: the name to ask for is in `provDocumentNames`.
 *
 * The documents are the CWLProv graph written by the workflow engine (cwltool, run by
 * Calrissian), completed by the server with the job, the process and its own agents (see the OGC
 * Open Science Persistent Demonstrator 2026 report, Annex E.2.3). Merged, they give for each level
 * of the workflow the same view as the files of the job (provenance.ts): inputs, steps, results
 * and the links between them, here observed (what each step used and generated).
 *
 * Part 5 only requires the job with its inputs and outputs. A document without a workflow is shown
 * as one step, and when a server records nothing for the steps (Weaver, Annex E.6.3), their links
 * come from the application package or from their times, like for the files of a job.
 *
 * The engine records the inputs of the job with their value, secrets included (the credentials of
 * the stage-out step): their value is dropped here and masked in the exported documents.
 */
import {
  basename,
  cwlWiring,
  inputKey,
  isPlatformStep,
  processAuthors,
  resultFiles,
  stepKey,
  temporalPredecessors,
  type JobProvenance,
  type ProvAgent,
  type ProvEdge,
  type ProvInput,
  type ProvResult,
  type ProvStep
} from './provenance'

/** Attributes of a PROV node: every value of each attribute, as text. */
export type ProvAttributes = Record<string, string[]>

export interface ProvStore {
  entities: Map<string, ProvAttributes>
  activities: Map<string, ProvAttributes>
  agents: Map<string, ProvAttributes>
  used: Array<{ activity: string; entity: string; role?: string; time?: string }>
  generated: Array<{ activity: string; entity: string; role?: string; time?: string }>
  started: Array<{ activity: string; starter?: string; time?: string }>
  ended: Array<{ activity: string; ender?: string; time?: string }>
  associated: Array<{ activity: string; agent?: string; plan?: string }>
  informed: Array<{ informed: string; informant: string }>
  delegations: Array<{ delegate: string; responsible: string; activity?: string }>
  /** Members of each collection (arrays, directories) */
  members: Map<string, string[]>
  /** Content (`data:<sha1>`) of each file */
  content: Map<string, string>
  /** Keys of the relations already added (the same relation is repeated across documents) */
  seen: Set<string>
}

/**
 * Serialisations of Part 5, chosen by content negotiation. `accept` lists the media types to ask
 * for, one per request: the next one is for a server that answers 406 to the previous one.
 */
export const PROV_FORMATS = [
  { id: 'json', label: 'PROV-JSON', accept: ['application/json', 'application/provenance+json'], extension: 'prov.json', type: 'application/json' },
  { id: 'jsonld', label: 'PROV-JSONLD', accept: ['application/ld+json'], extension: 'prov.jsonld', type: 'application/ld+json' },
  {
    id: 'xml',
    label: 'PROV-XML',
    // The last one is the spelling of the draft (Annex E.6.3 of the OSPD 2026 report).
    accept: ['application/provenance+xml', 'application/xml', 'application/provenace+xml'],
    extension: 'prov.xml',
    type: 'application/xml'
  },
  { id: 'provn', label: 'PROV-N', accept: ['text/provenance-notation'], extension: 'provn', type: 'text/plain' },
  { id: 'ttl', label: 'Turtle', accept: ['text/turtle'], extension: 'ttl', type: 'text/turtle' },
  { id: 'nt', label: 'N-Triples', accept: ['application/n-triples'], extension: 'nt', type: 'application/n-triples' }
]

export type ProvFormat = (typeof PROV_FORMATS)[number]

/** Conformance class of Part 5 (the draft and the server spell it with http or https). */
export function declaresProvenance(conformsTo: unknown): boolean {
  return Array.isArray(conformsTo) && conformsTo.some((uri) => /\/spec\/ogcapi-processes-5\/[^/]+\/conf\//i.test(String(uri)))
}

const isObject = (value: unknown): value is Record<string, any> => !!value && typeof value === 'object' && !Array.isArray(value)

/** Values of a PROV-JSON attribute: a string, a typed value `{ $, type }`, or a list of them. */
const valuesOf = (value: unknown): string[] => {
  if (value === null || value === undefined) return []
  if (Array.isArray(value)) return value.flatMap(valuesOf)
  if (isObject(value)) {
    const inner = value.$ ?? value['@value'] ?? value['@id']
    return inner === undefined ? [] : valuesOf(inner)
  }
  return [String(value)]
}
const first = (value: unknown): string | undefined => valuesOf(value)[0]
/** A PROV-JSON record, or the list of records the same identifier has. */
const records = (value: unknown): Record<string, any>[] =>
  Array.isArray(value) ? value.filter(isObject) : isObject(value) ? [value] : []

/** True for a document that looks like PROV-JSON. */
export function isProvJson(doc: unknown): boolean {
  return isObject(doc) && (isObject(doc.activity) || isObject(doc.entity) || isObject(doc.agent))
}

export function emptyProvStore(): ProvStore {
  return {
    entities: new Map(),
    activities: new Map(),
    agents: new Map(),
    used: [],
    generated: [],
    started: [],
    ended: [],
    associated: [],
    informed: [],
    delegations: [],
    members: new Map(),
    content: new Map(),
    seen: new Set()
  }
}

/** Add a PROV-JSON document (and its bundles) to the store. */
export function addProvDocument(store: ProvStore, doc: unknown): ProvStore {
  if (!isObject(doc)) return store
  const mergeNodes = (target: Map<string, ProvAttributes>, section: unknown) => {
    if (!isObject(section)) return
    for (const [id, value] of Object.entries(section)) {
      const node = target.get(id) ?? {}
      for (const record of records(value)) {
        for (const [attribute, raw] of Object.entries(record)) {
          const list = node[attribute] ?? (node[attribute] = [])
          for (const item of valuesOf(raw)) if (!list.includes(item)) list.push(item)
        }
      }
      target.set(id, node)
    }
  }
  mergeNodes(store.entities, doc.entity)
  mergeNodes(store.activities, doc.activity)
  mergeNodes(store.agents, doc.agent)

  const each = (kind: string, add: (record: Record<string, any>) => void) => {
    if (!isObject(doc[kind])) return
    for (const value of Object.values(doc[kind])) records(value).forEach(add)
  }
  const once = (kind: string, values: Array<string | undefined>) => {
    const key = `${kind}|${values.join('|')}`
    if (store.seen.has(key)) return false
    store.seen.add(key)
    return true
  }
  each('used', (r) => {
    const activity = first(r['prov:activity'])
    const entity = first(r['prov:entity'])
    const role = first(r['prov:role'])
    if (activity && entity && once('used', [activity, entity, role])) store.used.push({ activity, entity, role, time: first(r['prov:time']) })
  })
  each('wasGeneratedBy', (r) => {
    const activity = first(r['prov:activity'])
    const entity = first(r['prov:entity'])
    const role = first(r['prov:role'])
    if (activity && entity && once('gen', [activity, entity, role])) store.generated.push({ activity, entity, role, time: first(r['prov:time']) })
  })
  each('wasStartedBy', (r) => {
    const activity = first(r['prov:activity'])
    const starter = first(r['prov:starter'])
    const time = first(r['prov:time'])
    if (activity && once('start', [activity, starter, time])) store.started.push({ activity, starter, time })
  })
  each('wasEndedBy', (r) => {
    const activity = first(r['prov:activity'])
    const ender = first(r['prov:ender'])
    const time = first(r['prov:time'])
    if (activity && once('end', [activity, ender, time])) store.ended.push({ activity, ender, time })
  })
  each('wasAssociatedWith', (r) => {
    const activity = first(r['prov:activity'])
    const agent = first(r['prov:agent'])
    const plan = first(r['prov:plan'])
    if (activity && once('assoc', [activity, agent, plan])) store.associated.push({ activity, agent, plan })
  })
  each('wasInformedBy', (r) => {
    const informed = first(r['prov:informed'])
    const informant = first(r['prov:informant'])
    if (informed && informant && once('informed', [informed, informant])) store.informed.push({ informed, informant })
  })
  each('actedOnBehalfOf', (r) => {
    const delegate = first(r['prov:delegate'])
    const responsible = first(r['prov:responsible'])
    if (delegate && responsible && once('delegation', [delegate, responsible])) {
      store.delegations.push({ delegate, responsible, activity: first(r['prov:activity']) })
    }
  })
  each('hadMember', (r) => {
    const collection = first(r['prov:collection'])
    const entity = first(r['prov:entity'])
    if (!collection || !entity) return
    const list = store.members.get(collection) ?? []
    if (!list.includes(entity)) list.push(entity)
    store.members.set(collection, list)
  })
  each('specializationOf', (r) => {
    const specific = first(r['prov:specificEntity'])
    const general = first(r['prov:generalEntity'])
    if (specific && general?.startsWith('data:')) store.content.set(specific, general)
  })
  if (isObject(doc.bundle)) for (const bundle of Object.values(doc.bundle)) addProvDocument(store, bundle)
  return store
}

/** Store of several PROV-JSON documents: the main one first. */
export function provStore(docs: unknown[]): ProvStore {
  const store = emptyProvStore()
  for (const doc of docs) addProvDocument(store, doc)
  return store
}

const decode = (value: string) => {
  try {
    return decodeURIComponent(value)
  } catch {
    return value
  }
}
/** Last segment of a CWL identifier (`wf:main/node_crop/band` gives `band`). */
const lastSegment = (value?: string): string => {
  if (!value) return ''
  const path = value.includes('#') ? value.slice(value.lastIndexOf('#') + 1) : value
  const segment = path.split('/').pop() || ''
  return decode(segment.includes(':') && !path.includes('/') ? segment.slice(segment.indexOf(':') + 1) : segment)
}

const NAIVE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/
/**
 * Times of the engine carry no offset (cwltool runs with `timestamps=False`), those of the server
 * have one. `offset` is the one of the clock of the engine (see `engineOffset`), in milliseconds.
 */
export function provTime(value?: string, offset = 0): string | undefined {
  const raw = value?.trim()
  if (!raw || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(raw)) return undefined
  if (!NAIVE_TIME.test(raw)) return raw
  return offset ? new Date(Date.parse(`${raw}Z`) - offset).toISOString() : `${raw}Z`
}
const ms = (iso?: string) => (iso ? Date.parse(iso) : NaN)

const types = (node?: ProvAttributes) => node?.['prov:type'] ?? []
const attribute = (node: ProvAttributes | undefined, name: string) => node?.[name]?.[0]

/** Name of the step an activity runs: the last segment of its longest plan, or of its label. */
export function activityName(store: ProvStore, id: string): string {
  const plans = store.associated.filter((item) => item.activity === id && item.plan).map((item) => item.plan as string)
  const plan = plans.sort((a, b) => b.split('/').length - a.split('/').length)[0]
  const label = attribute(store.activities.get(id), 'prov:label')
  return lastSegment(plan) || lastSegment(label?.replace(/^Run of /, '')) || id
}

/**
 * The run at the top of the main document: the workflow started by an agent, not by a run. Without
 * any workflow, the activity that used the inputs and generated the outputs.
 */
export function rootRun(store: ProvStore): string | undefined {
  const startedByRun = new Set(store.started.filter((item) => item.starter && store.activities.has(item.starter)).map((item) => item.activity))
  const runs = [...store.activities.keys()].filter((id) => types(store.activities.get(id)).includes('wfprov:WorkflowRun'))
  if (runs.length) return runs.find((id) => !startedByRun.has(id)) ?? runs[0]
  const busy = new Set([...store.generated, ...store.used].map((item) => item.activity))
  return [...store.activities.keys()].find((id) => busy.has(id) && !startedByRun.has(id))
}

/** The activity of the job that the server adds (its identifier is the job identifier). */
export function jobActivity(store: ProvStore, jobId: string): string | undefined {
  if (!jobId) return undefined
  return [...store.activities.keys()].find(
    (id) =>
      id === `id:${jobId}` ||
      id.endsWith(`:${jobId}`) ||
      (store.activities.get(id)?.['prov:location'] ?? []).some((location) => location.replace(/\/+$/, '').endsWith(`/jobs/${jobId}`))
  )
}

const MINUTE = 60_000
/**
 * Offset of the clock of the engine, in milliseconds. ZOO-Project-DRU runs it in UTC, other servers
 * in their local time (UTC-04:00 for the Weaver document of the OSPD 2026 report). The workflow
 * runs within the job, whose times are known: when it does not once read as UTC, the offset is the
 * one that makes it start the soonest after the job, in whole hours if possible.
 */
export function engineOffset(store: ProvStore, job: any): number {
  const root = rootRun(store)
  if (!root) return 0
  const startTimes = [attribute(store.activities.get(root), 'prov:startTime'), ...store.started.filter((item) => item.activity === root).map((item) => item.time)]
  const start = startTimes.find((value) => value && NAIVE_TIME.test(value.trim()))
  if (!start) return 0
  const jobRun = store.activities.get(jobActivity(store, String(job?.jobID ?? job?.id ?? '')) ?? '')
  const jobTime = (name: string, fallback: unknown) => {
    const value = attribute(jobRun, name)
    return ms(value && !NAIVE_TIME.test(value.trim()) ? value : provTime(fallback ? String(fallback) : undefined))
  }
  const jobStart = jobTime('prov:startTime', job?.started ?? job?.created)
  if (!Number.isFinite(jobStart)) return 0
  const jobEnd = jobTime('prov:endTime', job?.finished)
  const tolerance = 2 * MINUTE
  const within = (offset: number) => {
    const time = ms(provTime(start)) - offset
    return time >= jobStart - tolerance && !(time > jobEnd + tolerance)
  }
  if (within(0)) return 0
  for (const unit of [60 * MINUTE, 15 * MINUTE]) {
    const offset = Math.floor((ms(provTime(start)) - jobStart + tolerance) / unit) * unit
    if (Math.abs(offset) <= 14 * 60 * MINUTE && within(offset)) return offset
  }
  return 0
}

/** Runs started by a run: the steps of a workflow. */
export function childRuns(store: ProvStore, parent: string): string[] {
  const ids: string[] = []
  for (const item of store.started) {
    if (item.starter === parent && item.activity !== parent && store.activities.has(item.activity) && !ids.includes(item.activity)) ids.push(item.activity)
  }
  return ids
}

/** Names of the documents an activity references (`prov:has_provenance`), without serialisation. */
export function nestedDocuments(store: ProvStore, activity?: string): Array<{ name: string; href?: string }> {
  const values = activity
    ? store.activities.get(activity)?.['prov:has_provenance'] ?? []
    : [...store.activities.values()].flatMap((node) => node['prov:has_provenance'] ?? [])
  const found = new Map<string, { name: string; href?: string }>()
  const serialisation = /\.(json|jsonld|ttl|provn|xml|nt|rdf)$/i
  for (const value of values) {
    const raw = value.split(/[?#]/)[0]
    const local = /^https?:\/\//i.test(raw)
      ? basename(raw)
      : raw.includes('/metadata/provenance/')
        ? raw.slice(raw.lastIndexOf('/metadata/provenance/') + '/metadata/provenance/'.length)
        : raw.slice(raw.lastIndexOf(':') + 1)
    const name = local.replace(serialisation, '')
    if (!name) continue
    const entry = found.get(name) ?? { name }
    // A link the server can serve directly: the PROV-JSON one, or one without serialisation.
    if (/^https?:\/\//i.test(raw) && (!entry.href || /\.json$/i.test(raw) || !serialisation.test(raw))) entry.href = raw
    found.set(name, entry)
  }
  return [...found.values()]
}

/**
 * The names a nested document can have in `/jobs/{jobId}/prov/{provDocument}`, the most likely
 * first. ZOO-Project-DRU takes the "document basename without the .cwlprov format suffix" (its
 * OpenAPI document); the others are for servers that keep the name of the file.
 */
export function provDocumentNames(name: string): string[] {
  return [...new Set([name.replace(/\.cwlprov$/i, ''), name, `${name}.json`])]
}

/** True when a link found in a document goes to the same server as the API. */
export function sameOrigin(href: string, apiRoot: string): boolean {
  try {
    return new URL(href).origin === new URL(apiRoot).origin
  } catch {
    return false
  }
}

const SECRET_NAME = /(secret|passw(or)?d|pwd|token|credential|private[_-]?key|access[_-]?key|api[_-]?key|session[_-]?key)/i
/** Inputs whose value must not be shown: keys, passwords, tokens. */
export function isSecretName(name: string): boolean {
  return SECRET_NAME.test(name)
}
/** Parameters the platform adds for its stage-in and stage-out steps. */
export function isPlatformParameter(name: string): boolean {
  return /^stage_?(in|out)_/i.test(name)
}

const EMPTY_SHA1 = 'data:da39a3ee5e6b4b0d3255bfef95601890afd80709'

/**
 * What an entity is made of: itself and the members of a collection, recursively. Literal values
 * are named after their content, so the same value is the same entity in every document. With
 * `content`, also the content of the files (not the empty one: two empty files are not the same
 * data), which matches a file with its copies.
 */
function atomsOf(store: ProvStore, ids: string[], content = false): Set<string> {
  const atoms = new Set<string>()
  const stack = [...ids]
  while (stack.length) {
    const id = stack.pop() as string
    if (atoms.has(id)) continue
    atoms.add(id)
    const data = content ? store.content.get(id) : undefined
    if (data && data !== EMPTY_SHA1) atoms.add(data)
    stack.push(...(store.members.get(id) ?? []))
  }
  return atoms
}
const intersects = (a: Set<string>, b: Set<string>) => {
  for (const item of a) if (b.has(item)) return true
  return false
}

/** Value of a data entity as text: a literal, or the name of a file or a folder. */
const entityText = (store: ProvStore, id: string): string | undefined => {
  const node = store.entities.get(id)
  return attribute(node, 'prov:value') ?? attribute(node, 'cwlprov:basename') ?? attribute(node, 'prov:label')
}
const isFile = (store: ProvStore, id: string) => types(store.entities.get(id)).includes('wf4ever:File')
const isUrl = (value: string) => /^[a-z][a-z0-9+.-]*:\/\//i.test(value)
const sha1Of = (store: ProvStore, id: string) => {
  const content = id.startsWith('data:') ? id : store.content.get(id)
  return content ? content.slice(5) : undefined
}

/** Literal values of the secret inputs, to mask them in the documents a user downloads. */
export function secretValues(store: ProvStore): string[] {
  const values = new Set<string>()
  const add = (id: string) => {
    for (const atom of atomsOf(store, [id])) {
      const value = attribute(store.entities.get(atom), 'prov:value')
      if (value && value.length >= 4) values.add(value)
    }
  }
  for (const relation of [...store.used, ...store.generated]) {
    if (isSecretName(lastSegment(relation.role))) add(relation.entity)
  }
  return [...values].sort((a, b) => b.length - a.length)
}

/** Replace the secret values in a document, as they appear in JSON, XML or plain text. */
export function maskSecrets(text: string, secrets: string[], mask = '[redacted]'): string {
  let result = text
  for (const secret of secrets) {
    const variants = new Set([
      secret,
      JSON.stringify(secret).slice(1, -1),
      secret.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
    ])
    for (const variant of variants) if (variant) result = result.split(variant).join(mask)
  }
  return result
}

export interface Part5Context {
  job: any
  process?: any
  /** Results document of the job: its files are shown with the outputs of the top level */
  results?: any
  /** Steps of report.json, when the run folder of the job has one: CPU, memory, exit code */
  usage?: ProvStep[]
  /** Logs of the steps (the "Tool log" links of the job) */
  logs?: Array<{ step: string; href: string }>
  /** Application package, for the links between the steps when the server records none */
  cwl?: unknown
}

/** Agents of the job: the user, the process and its authors, the server and the workflow engine. */
export function part5Agents(store: ProvStore, context: Part5Context): ProvAgent[] {
  const agents: ProvAgent[] = []
  const persons = [...store.agents.entries()].filter(([, node]) => types(node).some((type) => /(^|:)Person$/.test(type)))
  for (const [id, node] of store.agents) {
    if (!types(node).includes('foaf:OnlineAccount')) continue
    const account = attribute(node, 'foaf:accountName') ?? attribute(node, 'prov:label') ?? id
    const person = persons.find(([, other]) => (other['foaf:account'] ?? []).includes(id))
    const name = person ? attribute(person[1], 'prov:label') ?? attribute(person[1], 'foaf:name') : undefined
    agents.push(name && name !== account ? { kind: 'user', name, detail: account } : { kind: 'user', name: account })
  }
  const processId = String(context.job?.processID ?? context.process?.id ?? '')
  if (processId) agents.push({ kind: 'process', name: processId, detail: context.process?.version ? String(context.process.version) : undefined })
  agents.push(...processAuthors(context.process))
  const software = [...store.agents.values()].filter((node) => types(node).includes('prov:SoftwareAgent') && !node['cwlprov:image'])
  for (const node of software) {
    if (types(node).includes('wfprov:WorkflowEngine')) continue
    const label = attribute(node, 'prov:label')
    if (label) agents.push({ kind: 'platform', name: label })
  }
  for (const node of software) {
    const label = attribute(node, 'prov:label')
    if (label && types(node).includes('wfprov:WorkflowEngine')) agents.push({ kind: 'engine', name: label })
  }
  return agents
}

/** The steps of a level of the workflow, with their scattered copies grouped (`node_crop_2`...). */
function levelSteps(store: ProvStore, run: string): Map<string, string[]> {
  const children = childRuns(store, run)
  const names = new Map(children.map((id) => [id, activityName(store, id)]))
  const known = new Set(names.values())
  const groups = new Map<string, string[]>()
  for (const id of children) {
    const name = names.get(id) as string
    const copy = /^(.*)_\d+$/.exec(name)
    const group = copy && known.has(copy[1]) ? copy[1] : name
    groups.set(group, [...(groups.get(group) ?? []), id])
  }
  return groups
}

/** True when the document tells what at least one step of a run used or generated. */
export function recordsSteps(store: ProvStore, run: string): boolean {
  const children = new Set(childRuns(store, run))
  return !children.size || [...store.used, ...store.generated].some((item) => children.has(item.activity))
}

/**
 * One level of the workflow (the run of the main workflow, or of a sub-workflow) as a
 * provenance graph: the inputs it used, its steps, what it generated.
 */
export function part5Level(store: ProvStore, run: string, context: Part5Context, options: { root?: boolean } = {}): JobProvenance {
  const job = context.job
  const processId = String(job?.processID ?? context.process?.id ?? '')
  const offset = engineOffset(store, job)
  const groups = levelSteps(store, run)
  // Not a workflow: the process is the only step.
  if (!groups.size && [...store.used, ...store.generated].some((item) => item.activity === run)) {
    groups.set((options.root && processId) || activityName(store, run), [run])
  }
  const usage = new Map((context.usage ?? []).map((step) => [step.id, step]))
  const logs = new Map((context.logs ?? []).map((log) => [log.step, log.href]))

  // Steps.
  const steps: ProvStep[] = []
  const usedAtoms = new Map<string, Set<string>>()
  const usedContent = new Map<string, Set<string>>()
  const generatedAtoms = new Map<string, Set<string>>()
  const generatedContent = new Map<string, Set<string>>()
  const usedBy = new Map<string, Array<{ entity: string; role?: string }>>()
  for (const [name, ids] of groups) {
    const starts: number[] = []
    const ends: number[] = []
    let runs = 0
    const images = new Set<string>()
    for (const id of ids) {
      const node = store.activities.get(id)
      const startTimes = [attribute(node, 'prov:startTime'), ...store.started.filter((item) => item.activity === id).map((item) => item.time)]
      const endTimes = [attribute(node, 'prov:endTime'), ...store.ended.filter((item) => item.activity === id).map((item) => item.time)]
      starts.push(...startTimes.map((value) => ms(provTime(value, offset))).filter(Number.isFinite))
      ends.push(...endTimes.map((value) => ms(provTime(value, offset))).filter(Number.isFinite))
      const iterations = new Set(store.started.filter((item) => item.activity === id && item.starter && store.activities.has(item.starter)).map((item) => item.time))
      runs += Math.max(1, iterations.size)
      for (const association of store.associated) {
        if (association.activity !== id || !association.agent) continue
        const image = attribute(store.agents.get(association.agent), 'cwlprov:image')
        if (image) images.add(image)
      }
    }
    // Opens when its own document was read.
    const nested = ids.find((id) => id !== run && childRuns(store, id).length)
    const step: ProvStep = {
      id: name,
      start: starts.length ? new Date(Math.min(...starts)).toISOString() : undefined,
      finish: ends.length ? new Date(Math.max(...ends)).toISOString() : undefined,
      status: ends.length ? 'succeeded' : 'unknown',
      platform: isPlatformStep(name),
      image: images.size ? [...images].join(', ') : undefined,
      ...(runs > 1 ? { runs } : {}),
      ...(nested ? { subworkflow: nested } : {})
    }
    // The usage report and the logs of the platform, when the job has them, by step name.
    const runNames = ids.map((id) => activityName(store, id))
    const reported = runNames.map((runName) => usage.get(runName)).filter((item): item is ProvStep => !!item)
    if (reported.length) {
      const failed = reported.find((item) => item.status === 'failed')
      step.exitCode = (failed ?? reported[0]).exitCode
      if (failed) step.status = 'failed'
      const cpus = reported.map((item) => item.cpus).filter((value): value is number => value !== undefined)
      const ram = reported.map((item) => item.ramMegabytes).filter((value): value is number => value !== undefined)
      if (cpus.length) step.cpus = Math.max(...cpus)
      if (ram.length) step.ramMegabytes = Math.max(...ram)
    }
    step.logHref = runNames.map((runName) => logs.get(runName)).find(Boolean)
    steps.push(step)
    const used = store.used.filter((item) => ids.includes(item.activity))
    const generated = store.generated.filter((item) => ids.includes(item.activity)).map((item) => item.entity)
    usedBy.set(name, used)
    usedAtoms.set(name, atomsOf(store, used.map((item) => item.entity)))
    usedContent.set(name, atomsOf(store, used.map((item) => item.entity), true))
    generatedAtoms.set(name, atomsOf(store, generated))
    generatedContent.set(name, atomsOf(store, generated, true))
  }
  const time = (iso?: string) => (Number.isFinite(ms(iso)) ? ms(iso) : Number.MAX_SAFE_INTEGER)
  steps.sort((a, b) => time(a.start) - time(b.start) || a.id.localeCompare(b.id))

  // Inputs: what the run of the level used, by input name.
  const inputEntities = new Map<string, string[]>()
  for (const item of store.used) {
    if (item.activity !== run) continue
    const name = lastSegment(item.role) || item.entity
    const list = inputEntities.get(name) ?? []
    if (!list.includes(item.entity)) list.push(item.entity)
    inputEntities.set(name, list)
  }
  const inputs: ProvInput[] = []
  const inputAtoms = new Map<string, Set<string>>()
  // The value of an input; an array (a collection) gives the values of its members. The same
  // input can be several entities (one per iteration of a scattered sub-workflow).
  const isArray = (entity: string) => !!store.members.get(entity)?.length && !attribute(store.entities.get(entity), 'cwlprov:basename')
  const describe = (input: ProvInput, entities: string[]) => {
    if (input.secret) return input
    const texts = [
      ...new Set(
        entities.flatMap((entity) =>
          isArray(entity) ? (store.members.get(entity) as string[]).map((member) => entityText(store, member) ?? member) : [entityText(store, entity) ?? entity]
        )
      )
    ]
    if (texts.length === 1 && !entities.some(isArray)) input.value = texts[0]
    else input.values = texts
    return input
  }
  for (const [name, entities] of inputEntities) {
    inputs.push(describe({ id: name, secret: isSecretName(name), platform: isPlatformParameter(name) }, entities))
    inputAtoms.set(name, atomsOf(store, entities, true))
  }

  // What the steps used that no input of the run and no step gave them: the engine does not
  // record the input of each iteration of a scattered sub-workflow (`item`), only what its steps
  // used. Shown as inputs deduced from the steps.
  const known = new Set<string>()
  inputAtoms.forEach((atoms) => atoms.forEach((atom) => known.add(atom)))
  generatedContent.forEach((atoms) => atoms.forEach((atom) => known.add(atom)))
  const deduced = new Map<string, string[]>()
  for (const used of usedBy.values()) {
    for (const item of used) {
      if (intersects(atomsOf(store, [item.entity], true), known)) continue
      const name = lastSegment(item.role) || item.entity
      if (inputEntities.has(name)) continue
      const list = deduced.get(name) ?? []
      if (!list.includes(item.entity)) list.push(item.entity)
      deduced.set(name, list)
    }
  }
  for (const [name, entities] of deduced) {
    inputs.push(describe({ id: name, secret: isSecretName(name), platform: isPlatformParameter(name), inferred: true }, entities))
    inputAtoms.set(name, atomsOf(store, entities, true))
  }

  // Outputs: what the run of the level generated (once per iteration of a scattered
  // sub-workflow), and the files of the folders among them.
  const results: ProvResult[] = []
  const resultAtoms = new Map<string, Set<string>>()
  const resultContent = new Map<string, Set<string>>()
  const outputEntities = new Map<string, string[]>()
  for (const item of store.generated) {
    if (item.activity !== run) continue
    const name = lastSegment(item.role) || item.entity
    const list = outputEntities.get(name) ?? []
    if (!list.includes(item.entity)) list.push(item.entity)
    outputEntities.set(name, list)
  }
  for (const [name, entities] of outputEntities) {
    const entity = entities[0]
    const text = entityText(store, entity)
    const literal = attribute(store.entities.get(entity), 'prov:value')
    const key = `result:output:${name}`
    const label = literal ? (isUrl(literal) ? basename(literal) || literal : literal) : text || name
    results.push({
      key,
      kind: 'output',
      outputId: name,
      label: entities.length > 1 ? `${label} ×${entities.length}` : label,
      ...(literal && isUrl(literal) ? { href: literal } : literal ? { value: literal } : {}),
      ...(!literal && entities.length === 1 && sha1Of(store, entity) ? { sha1: sha1Of(store, entity) } : {})
    })
    resultAtoms.set(key, atomsOf(store, entities))
    resultContent.set(key, atomsOf(store, entities, true))
    for (const member of entities.flatMap((item) => store.members.get(item) ?? [])) {
      if (!isFile(store, member)) continue
      const fileKey = `result:file:${member}`
      if (resultAtoms.has(fileKey)) continue
      results.push({ key: fileKey, kind: 'file', label: entityText(store, member) || member, outputId: name, sha1: sha1Of(store, member) })
      resultAtoms.set(fileKey, atomsOf(store, [member]))
      resultContent.set(fileKey, atomsOf(store, [member], true))
    }
  }

  // Links: a step used what an input is, or what another step generated; it generated an
  // output. Between steps, only the same entities count (a copy of a file is not its source).
  const edges: ProvEdge[] = []
  const seen = new Set<string>()
  const link = (from: string, to: string) => {
    const key = `${from}>${to}`
    if (from === to || seen.has(key)) return
    seen.add(key)
    edges.push({ from, to })
  }
  for (const input of inputs) {
    const atoms = inputAtoms.get(input.id) as Set<string>
    for (const step of steps) if (intersects(atoms, usedContent.get(step.id) as Set<string>)) link(inputKey(input.id), stepKey(step.id))
  }
  for (const producer of steps) {
    const generated = generatedAtoms.get(producer.id) as Set<string>
    for (const consumer of steps) {
      if (producer !== consumer && intersects(generated, usedAtoms.get(consumer.id) as Set<string>)) link(stepKey(producer.id), stepKey(consumer.id))
    }
  }
  const producers = new Map<string, string[]>()
  for (const result of results) {
    const atoms = resultAtoms.get(result.key) as Set<string>
    const content = resultContent.get(result.key) as Set<string>
    let found = steps.filter((step) => intersects(generatedAtoms.get(step.id) as Set<string>, atoms)).map((step) => step.id)
    if (!found.length) found = steps.filter((step) => intersects(generatedContent.get(step.id) as Set<string>, content)).map((step) => step.id)
    producers.set(result.key, found)
    found.forEach((id) => link(stepKey(id), result.key))
    // An output passed on from an input, without any step.
    if (!found.length) for (const input of inputs) if (intersects(inputAtoms.get(input.id) as Set<string>, content)) link(inputKey(input.id), result.key)
  }

  // A server can record the data of the whole run only: the links between the steps are then those
  // of the package, or else the order in which the steps ran.
  let wiring: JobProvenance['wiring'] = 'observed'
  if (!recordsSteps(store, run)) {
    const declared = context.cwl ? cwlWiring(context.cwl, processId) : null
    const nodes = new Set([...inputs.map((input) => inputKey(input.id)), ...steps.map((step) => stepKey(step.id))])
    const usable = declared?.steps.some((step) => nodes.has(stepKey(step.id))) ? declared : null
    wiring = usable ? 'package' : 'times'
    if (usable) {
      for (const step of usable.steps) {
        if (nodes.has(stepKey(step.id))) step.sources.filter((source) => nodes.has(source)).forEach((source) => link(source, stepKey(step.id)))
      }
    } else {
      const before = temporalPredecessors(steps)
      steps.forEach((step, index) => {
        const previous = before.get(step.id)?.length ? (before.get(step.id) as string[]) : index && !step.finish ? [steps[index - 1].id] : []
        if (previous.length) previous.forEach((id) => link(stepKey(id), stepKey(step.id)))
        else inputs.forEach((input) => link(inputKey(input.id), stepKey(step.id)))
      })
    }
    const feeding = new Set(edges.map((edge) => edge.from))
    const last = steps.map((step) => step.id).filter((id) => !feeding.has(stepKey(id)))
    for (const result of results) {
      const named = usable?.outputs.find((output) => output.id === result.outputId)?.steps.filter((id) => nodes.has(stepKey(id))) ?? []
      const found = named.length ? named : last
      producers.set(result.key, found)
      found.forEach((id) => link(stepKey(id), result.key))
    }
  }

  // Top level: the files of the results document, produced by the steps of the outputs.
  if (options.root) {
    const known = new Set(results.map((result) => result.href).filter(Boolean))
    const outputProducers = [...new Set(results.flatMap((result) => producers.get(result.key) ?? []))]
    resultFiles(context.results).forEach((file, index) => {
      if (known.has(file.href)) return
      const key = `result:file:${index}`
      results.push({ key, kind: 'file', label: basename(file.href) || file.title, href: file.href, mediaType: file.mediaType, itemId: file.itemId })
      outputProducers.forEach((id) => link(stepKey(id), key))
    })
  }

  // Parameters only the platform steps use are platform parameters too.
  for (const input of inputs) {
    const consumers = edges.filter((edge) => edge.from === inputKey(input.id) && edge.to.startsWith('step:'))
    if (consumers.length && consumers.every((edge) => isPlatformStep(edge.to.slice(5)))) input.platform = true
  }

  const jobId = String(job?.jobID ?? job?.id ?? '')
  const jobRun = jobActivity(store, jobId)
  const jobNode = jobRun ? store.activities.get(jobRun) : undefined
  return {
    jobId,
    processId,
    processVersion: context.process?.version ? String(context.process.version) : undefined,
    status: job?.status ? String(job.status) : undefined,
    created: job?.created,
    started: provTime(attribute(jobNode, 'prov:startTime'), offset) ?? job?.started,
    finished: provTime(attribute(jobNode, 'prov:endTime'), offset) ?? job?.finished,
    namespace: attribute(jobNode, 'zoo:namespace'),
    source: 'part5',
    agents: part5Agents(store, context),
    inputs,
    steps,
    results,
    edges,
    totals: {},
    wiring
  }
}

/** Path from the top level to a run: the runs that started each other. */
export function runTrail(store: ProvStore, root: string, run: string): string[] {
  const trail = [run]
  let current = run
  for (let depth = 0; current !== root && depth < 20; depth++) {
    const parent = store.started.find((item) => item.activity === current && item.starter && item.starter !== current && store.activities.has(item.starter))?.starter
    if (!parent) break
    trail.unshift(parent)
    current = parent
  }
  return trail[0] === root ? trail : [root, run]
}
