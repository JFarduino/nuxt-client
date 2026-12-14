/**
 * Sorting, text search, filtering and paging of the ZOO-Project jobs and processes
 * lists, done by the UI server while the kernel cannot do it
 * (ZOO-Project/ZOO-Project#177). See docs/catalog-api.md.
 *
 * Standards followed:
 * - OGC API - Records - Part 1: Core 1.0 (20-004r1): `sortby` (Requirements Class
 *   "Sorting", §7.6), `q` ("Record Core Query Parameters", §7.4), `defaultSortOrder`,
 *   applied to `/processes` and `/jobs` as local resources catalogs (§8.4).
 * - OGC API - Common - Part 3: Schemas 1.0 (23-058r2): the `/sortables` and
 *   `/queryables` documents, and queryables used as query parameters.
 *
 * Pure functions, with no dependency on Node or Nuxt: the routes under
 * server/api/catalog/ use them (with server/utils/catalogUpstream.ts), and the
 * browser uses the same ones when the UI server cannot reach the kernel
 * (composables/useCatalogApi.ts).
 */

export type CatalogName = 'jobs' | 'processes'
export type CatalogSchemaKind = 'sortables' | 'queryables'
export type SortDirection = 'asc' | 'desc'

export interface CatalogProperty {
  name: string
  title: string
  type: 'string' | 'integer' | 'boolean' | 'array'
  format?: 'date-time'
  /** Allowed values. For a string property, also its sort order. */
  enum?: string[]
  /** `x-ogc-role` of the property: `id` for the identifier of the items. */
  role?: 'id'
  sortable: boolean
  queryable: boolean
}

export interface CatalogSortKey {
  field: string
  direction: SortDirection
}

export interface CatalogDefinition {
  name: CatalogName
  title: string
  /** Member of the list document that holds the items. */
  itemsKey: CatalogName
  /** Property that identifies an item: tie-breaker of every sort. */
  idProperty: string
  properties: CatalogProperty[]
  /** Text properties searched by `q`. */
  searchFields: string[]
  defaultSortOrder: CatalogSortKey[]
  /**
   * `limit` used to read the list from the kernel page by page, or null to read it
   * in one request (the kernel applies `limit` inconsistently on /processes).
   */
  upstreamPageSize: number | null
}

/** Error with the HTTP status and the OGC exception title to answer with. */
export class CatalogError extends Error {
  status: number
  title: string

  constructor(status: number, title: string, detail: string) {
    super(detail)
    this.status = status
    this.title = title
  }
}

const invalid = (detail: string) => new CatalogError(400, 'InvalidParameterValue', detail)

const dateTimeProperty = (name: string, title: string): CatalogProperty => ({
  name,
  title,
  type: 'string',
  format: 'date-time',
  sortable: true,
  queryable: true
})

/** Job statuses of OGC API - Processes, in the order of a job's life. */
export const CATALOG_JOB_STATUSES = ['accepted', 'running', 'successful', 'failed', 'dismissed']

export const CATALOGS: Record<CatalogName, CatalogDefinition> = {
  jobs: {
    name: 'jobs',
    title: 'Jobs',
    itemsKey: 'jobs',
    idProperty: 'jobID',
    properties: [
      { name: 'jobID', title: 'Job identifier', type: 'string', role: 'id', sortable: true, queryable: true },
      { name: 'processID', title: 'Process identifier', type: 'string', sortable: true, queryable: true },
      { name: 'type', title: 'Type', type: 'string', sortable: true, queryable: true },
      { name: 'status', title: 'Status', type: 'string', enum: CATALOG_JOB_STATUSES, sortable: true, queryable: true },
      dateTimeProperty('created', 'Created'),
      dateTimeProperty('started', 'Started'),
      dateTimeProperty('finished', 'Finished'),
      dateTimeProperty('updated', 'Updated'),
      { name: 'progress', title: 'Progress', type: 'integer', sortable: true, queryable: false },
      { name: 'message', title: 'Message', type: 'string', sortable: false, queryable: true }
    ],
    searchFields: ['jobID', 'processID', 'message'],
    defaultSortOrder: [{ field: 'created', direction: 'desc' }],
    upstreamPageSize: 1000
  },
  processes: {
    name: 'processes',
    title: 'Processes',
    itemsKey: 'processes',
    idProperty: 'id',
    properties: [
      { name: 'id', title: 'Process identifier', type: 'string', role: 'id', sortable: true, queryable: true },
      { name: 'title', title: 'Title', type: 'string', sortable: true, queryable: false },
      { name: 'version', title: 'Version', type: 'string', sortable: true, queryable: true },
      { name: 'mutable', title: 'Mutable (deployed)', type: 'boolean', sortable: true, queryable: true },
      { name: 'keywords', title: 'Keywords', type: 'array', sortable: false, queryable: true },
      {
        name: 'jobControlOptions',
        title: 'Execution modes',
        type: 'array',
        enum: ['sync-execute', 'async-execute', 'dismiss'],
        sortable: false,
        queryable: true
      }
    ],
    searchFields: ['id', 'title', 'description', 'keywords'],
    defaultSortOrder: [{ field: 'id', direction: 'asc' }],
    upstreamPageSize: null
  }
}

export function catalogByName(name: unknown): CatalogDefinition {
  if (name === 'jobs' || name === 'processes') return CATALOGS[name]
  throw new CatalogError(404, 'NotFound', `Unknown catalog "${String(name)}": use jobs or processes`)
}

const catalogProperty = (catalog: CatalogDefinition, name: string) =>
  catalog.properties.find((property) => property.name === name)

/**
 * JSON Schema of the sortables or queryables (OGC API - Common - Part 3). `id` is
 * the URI of the document without query parameters.
 */
export function catalogSchema(catalog: CatalogDefinition, kind: CatalogSchemaKind, id: string) {
  const properties: Record<string, any> = {}
  for (const property of catalog.properties) {
    if (kind === 'sortables' ? !property.sortable : !property.queryable) continue
    const schema: Record<string, any> = { title: property.title, type: property.type }
    if (property.format) schema.format = property.format
    if (property.type === 'array') {
      schema.items = property.enum ? { type: 'string', enum: [...property.enum] } : { type: 'string' }
    } else if (property.enum) {
      schema.enum = [...property.enum]
    }
    if (property.role) schema['x-ogc-role'] = property.role
    properties[property.name] = schema
  }
  return {
    $schema: 'https://json-schema.org/draft/2020-12/schema',
    $id: id,
    type: 'object',
    title: `${catalog.title} (${kind})`,
    properties,
    additionalProperties: false
  }
}

/** Query parameter values as a flat list: repeated parameters and comma-separated lists. */
const parameterValues = (raw: unknown): string[] => {
  const values = Array.isArray(raw) ? raw : raw === undefined || raw === null ? [] : [raw]
  return values.flatMap((value) => String(value).split(','))
}

/**
 * Sort keys of `sortby` (`[+|-]property`, comma-separated, ascending by default).
 * A "+" that was not percent-encoded reaches the server as a space and is ignored
 * like the explicit one. Without `sortby`, the default sort order of the catalog.
 */
export function parseSortby(raw: unknown, catalog: CatalogDefinition): CatalogSortKey[] {
  const keys: CatalogSortKey[] = []
  for (const value of parameterValues(raw)) {
    let field = value.trim()
    if (!field) continue
    let direction: SortDirection = 'asc'
    if (field[0] === '+' || field[0] === '-') {
      direction = field[0] === '-' ? 'desc' : 'asc'
      field = field.slice(1).trim()
    }
    const property = catalogProperty(catalog, field)
    if (!property?.sortable) {
      const sortables = catalog.properties.filter((p) => p.sortable).map((p) => p.name)
      throw invalid(`"${field}" is not a sortable of ${catalog.name}. Sortables: ${sortables.join(', ')}.`)
    }
    if (!keys.some((key) => key.field === field)) keys.push({ field, direction })
  }
  return keys.length ? keys : catalog.defaultSortOrder.map((key) => ({ ...key }))
}

/** `sortby` value of sort keys, e.g. `-created,processID`. */
export function formatSortby(keys: CatalogSortKey[]): string {
  return keys.map((key) => `${key.direction === 'desc' ? '-' : ''}${key.field}`).join(',')
}

/** Lower case, without accents, blanks collapsed to one space. */
export function normalizeSearchText(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim()
}

/**
 * Search terms of `q`: comma-separated terms are alternatives (OR); the words of a
 * term must appear together and in that order. The comparison ignores case (and
 * accents).
 */
export function parseSearchTerms(raw: unknown): string[] {
  const terms = parameterValues(raw).map(normalizeSearchText).filter(Boolean)
  return [...new Set(terms)]
}

const textValues = (value: unknown): string[] => {
  if (value === undefined || value === null) return []
  if (Array.isArray(value)) return value.flatMap(textValues)
  if (typeof value === 'object') return []
  return [String(value)]
}

/** True when one of the searched fields of the item contains one of the terms. */
export function matchesSearch(item: any, terms: string[], catalog: CatalogDefinition): boolean {
  if (!terms.length) return true
  const texts = catalog.searchFields.flatMap((field) => textValues(item?.[field])).map(normalizeSearchText)
  return terms.some((term) => texts.some((text) => text.includes(term)))
}

/** Interval in milliseconds, bounds included; undefined bounds are open. */
interface TimeRange {
  start?: number
  end?: number
}

const DATE = /^\d{4}-\d{2}-\d{2}$/
const DATE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/i
const DAY_MS = 24 * 60 * 60 * 1000

/** One bound or instant: a whole day for a date, an instant for a date-time. */
const parseTimeValue = (value: string, name: string): TimeRange => {
  const text = value.trim()
  const time = DATE.test(text) ? Date.parse(`${text}T00:00:00Z`) : DATE_TIME.test(text) ? Date.parse(text) : NaN
  if (Number.isNaN(time)) {
    throw invalid(
      `"${value}" is not a valid value for ${name}: use a date (2026-12-01), a date-time with a time zone ` +
        `(2026-12-01T10:00:00Z) or an interval (2026-12-01/.., ../2026-12-01T10:00:00Z, 2026-12-01/2026-12-08).`
    )
  }
  return DATE.test(text) ? { start: time, end: time + DAY_MS - 1 } : { start: time, end: time }
}

/** Date, date-time or interval `start/end` (`..` or empty for an open bound), as in the `datetime` parameter. */
export function parseTimeRange(value: string, name: string): TimeRange {
  const parts = value.split('/')
  if (parts.length === 1) return parseTimeValue(parts[0], name)
  if (parts.length !== 2) throw invalid(`"${value}" is not a valid interval for ${name}.`)
  const open = (part: string) => !part.trim() || part.trim() === '..'
  const [from, to] = parts
  if (open(from) && open(to)) throw invalid(`"${value}" is not a valid interval for ${name}: both ends are open.`)
  const range: TimeRange = {}
  if (!open(from)) range.start = parseTimeValue(from, name).start
  if (!open(to)) range.end = parseTimeValue(to, name).end
  if (range.start !== undefined && range.end !== undefined && range.start > range.end) {
    throw invalid(`"${value}" is not a valid interval for ${name}: it ends before it starts.`)
  }
  return range
}

export interface CatalogFilter {
  property: CatalogProperty
  /** Accepted values (OR); time ranges for date-time properties. */
  values: string[]
  ranges: TimeRange[]
}

/**
 * Queryables used as query parameters (`?status=failed,dismissed&processID=echo`).
 * Comma-separated values are alternatives, like the `status` and `processID`
 * parameters of OGC API - Processes; different parameters must all match.
 */
export function parseCatalogFilters(query: Record<string, unknown>, catalog: CatalogDefinition): CatalogFilter[] {
  const filters: CatalogFilter[] = []
  for (const property of catalog.properties) {
    if (!property.queryable || !(property.name in query)) continue
    const values = [...new Set(parameterValues(query[property.name]).map((value) => value.trim()).filter(Boolean))]
    if (!values.length) continue
    if (property.enum) {
      const unknown = values.filter((value) => !property.enum!.includes(value))
      if (unknown.length) {
        throw invalid(`"${unknown[0]}" is not a valid value for ${property.name}: use ${property.enum.join(', ')}.`)
      }
    }
    if (property.type === 'boolean' && values.some((value) => value !== 'true' && value !== 'false')) {
      throw invalid(`${property.name} accepts true or false.`)
    }
    const ranges = property.format === 'date-time' ? values.map((value) => parseTimeRange(value, property.name)) : []
    filters.push({ property, values, ranges })
  }
  return filters
}

const matchesFilter = (item: any, filter: CatalogFilter): boolean => {
  const { property } = filter
  const value = item?.[property.name]
  if (property.format === 'date-time') {
    const time = typeof value === 'string' ? Date.parse(value) : NaN
    if (Number.isNaN(time)) return false
    return filter.ranges.some(
      (range) => (range.start === undefined || time >= range.start) && (range.end === undefined || time <= range.end)
    )
  }
  if (property.type === 'boolean') return filter.values.includes(String(value === true))
  if (property.type === 'array') return Array.isArray(value) && value.some((entry) => filter.values.includes(String(entry)))
  return value !== undefined && value !== null && filter.values.includes(String(value))
}

export function matchesFilters(item: any, filters: CatalogFilter[]): boolean {
  return filters.every((filter) => matchesFilter(item, filter))
}

const collator = new Intl.Collator('en', { numeric: true, sensitivity: 'base' })

/** Comparable value of a property, or undefined when the item has none. */
const sortValue = (item: any, property: CatalogProperty): string | number | boolean | undefined => {
  const value = item?.[property.name]
  if (value === undefined || value === null || value === '') return undefined
  if (property.format === 'date-time') {
    const time = Date.parse(String(value))
    return Number.isNaN(time) ? undefined : time
  }
  if (property.type === 'integer') {
    const number = Number(value)
    return Number.isNaN(number) ? undefined : number
  }
  if (property.type === 'boolean') return value === true
  return String(value)
}

const compareValues = (a: string | number | boolean, b: string | number | boolean, property: CatalogProperty) => {
  if (typeof a === 'number' && typeof b === 'number') return a - b
  if (typeof a === 'boolean' && typeof b === 'boolean') return Number(a) - Number(b)
  if (property.enum) {
    // Known values in the order of the enumeration, unknown ones after them.
    const rank = (value: string) => {
      const index = property.enum!.indexOf(value)
      return index < 0 ? property.enum!.length : index
    }
    const difference = rank(String(a)) - rank(String(b))
    if (difference) return difference
  }
  return collator.compare(String(a), String(b))
}

/**
 * Items ordered by the sort keys. Strings ignore case and compare numbers inside
 * them by value (`job-2` before `job-10`); an enumerated property (`status`) follows
 * the order of its values; items without a value come last in both directions.
 * Ties are broken by the identifier, so that pages stay stable.
 */
export function sortCatalogItems<T = any>(items: T[], keys: CatalogSortKey[], catalog: CatalogDefinition): T[] {
  const sorters = keys
    .map((key) => ({ key, property: catalogProperty(catalog, key.field) }))
    .filter((sorter): sorter is { key: CatalogSortKey; property: CatalogProperty } => !!sorter.property)
  const id = (item: any) => String(item?.[catalog.idProperty] ?? '')
  return items
    .map((item, index) => ({ item, index }))
    .sort((x, y) => {
      for (const { key, property } of sorters) {
        const a = sortValue(x.item, property)
        const b = sortValue(y.item, property)
        if (a === undefined && b === undefined) continue
        if (a === undefined) return 1
        if (b === undefined) return -1
        const order = compareValues(a, b, property)
        if (order) return key.direction === 'desc' ? -order : order
      }
      return collator.compare(id(x.item), id(y.item)) || x.index - y.index
    })
    .map((entry) => entry.item)
}

export const CATALOG_DEFAULT_LIMIT = 100
export const CATALOG_MAX_LIMIT = 10000

const parseInteger = (raw: unknown, name: string, min: number): number | undefined => {
  const values = parameterValues(raw).map((value) => value.trim())
  if (!values.length || (values.length === 1 && !values[0])) return undefined
  if (values.length > 1 || !/^\d+$/.test(values[0]) || Number(values[0]) < min) {
    throw invalid(`${name} must be an integer of at least ${min}.`)
  }
  return Number(values[0])
}

/** `limit` (1 to CATALOG_MAX_LIMIT; a larger value is reduced to it) and `skip`. */
export function parseCatalogPaging(query: Record<string, unknown>): { limit: number; skip: number } {
  const limit = Math.min(parseInteger(query.limit, 'limit', 1) ?? CATALOG_DEFAULT_LIMIT, CATALOG_MAX_LIMIT)
  const skip = parseInteger(query.skip, 'skip', 0) ?? 0
  return { limit, skip }
}

export const REL_SORTABLES = 'http://www.opengis.net/def/rel/ogc/1.0/sortables'
export const REL_QUERYABLES = 'http://www.opengis.net/def/rel/ogc/1.0/queryables'

/**
 * Links of a list page: self, next and prev (same parameters, other `skip`), and the
 * sortables and queryables documents. `routeUrl` is the URL of the list without
 * query parameters.
 */
export function catalogLinks(
  routeUrl: string,
  query: Record<string, unknown>,
  page: { skip: number; limit: number; matched: number }
) {
  const pageUrl = (skip: number) => {
    const params = new URLSearchParams()
    for (const [name, raw] of Object.entries(query)) {
      if (name === 'skip' || name === 'limit' || raw === undefined || raw === null) continue
      for (const value of Array.isArray(raw) ? raw : [raw]) params.append(name, String(value))
    }
    params.set('limit', String(page.limit))
    if (skip > 0) params.set('skip', String(skip))
    return `${routeUrl}?${params.toString()}`
  }
  const links: Record<string, string>[] = [
    { rel: 'self', type: 'application/json', href: pageUrl(page.skip) }
  ]
  if (page.skip + page.limit < page.matched) {
    links.push({ rel: 'next', type: 'application/json', href: pageUrl(page.skip + page.limit) })
  }
  if (page.skip > 0) {
    links.push({ rel: 'prev', type: 'application/json', href: pageUrl(Math.max(0, page.skip - page.limit)) })
  }
  links.push(
    { rel: REL_SORTABLES, type: 'application/schema+json', title: 'Sortables', href: `${routeUrl}/sortables` },
    { rel: REL_QUERYABLES, type: 'application/schema+json', title: 'Queryables', href: `${routeUrl}/queryables` }
  )
  return links
}

export interface CatalogQueryResult<T = any> {
  items: T[]
  matched: number
  sortKeys: CatalogSortKey[]
  skip: number
  limit: number
}

/** Filter (queryables and `q`), sort (`sortby`) and page (`limit`, `skip`) a whole list. */
export function queryCatalog<T = any>(
  items: T[],
  query: Record<string, unknown>,
  catalog: CatalogDefinition
): CatalogQueryResult<T> {
  const sortKeys = parseSortby(query.sortby, catalog)
  const terms = parseSearchTerms(query.q)
  const filters = parseCatalogFilters(query, catalog)
  const { limit, skip } = parseCatalogPaging(query)
  const selected = items.filter((item) => matchesSearch(item, terms, catalog) && matchesFilters(item, filters))
  const sorted = sortCatalogItems(selected, sortKeys, catalog)
  return { items: sorted.slice(skip, skip + limit), matched: sorted.length, sortKeys, skip, limit }
}

export type CatalogFetchJson = (url: string, headers: Record<string, string>) => Promise<any>

export const isConnectionError = (err: any) => {
  const code = err?.cause?.code || err?.code || ''
  const message = String(err?.cause?.message || err?.message || '')
  return (
    ['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'ECONNRESET', 'ETIMEDOUT', 'UND_ERR_CONNECT_TIMEOUT'].includes(code) ||
    /ECONNREFUSED|ENOTFOUND|fetch failed/i.test(message)
  )
}

/**
 * URL of the next page announced by the kernel, on the address that answered. A
 * link to another server or outside the API is not followed.
 */
const nextPageUrl = (doc: any, api: URL, origin: string): string | null => {
  const link = Array.isArray(doc?.links) ? doc.links.find((entry: any) => entry?.rel === 'next') : null
  if (!link?.href) return null
  let url: URL
  try {
    url = new URL(String(link.href), `${api.origin}${api.pathname}/`)
  } catch {
    return null
  }
  if (url.origin !== api.origin && url.origin !== origin) return null
  if (!url.pathname.startsWith(`${api.pathname}/`)) return null
  return `${origin}${url.pathname}${url.search}`
}

export interface CatalogFetchOptions {
  api: URL
  catalog: CatalogDefinition
  /** Headers sent to the kernel: Accept, Authorization, Accept-Language. */
  headers: Record<string, string>
  origins: string[]
  fetchJson: CatalogFetchJson
  /** Pages read at most (a page holds catalog.upstreamPageSize items). */
  maxPages?: number
  warn?: (message: string) => void
}

/**
 * Every item of the list, read page by page by following the `next` links. Items
 * the kernel lists twice (same identifier) are kept once.
 */
export async function fetchCatalogItems(options: CatalogFetchOptions): Promise<any[]> {
  const { api, catalog, headers, origins, fetchJson, maxPages = 100, warn = console.warn } = options
  const query = new URLSearchParams({ f: 'json' })
  if (catalog.upstreamPageSize) query.set('limit', String(catalog.upstreamPageSize))
  const path = `${api.pathname}/${catalog.name}?${query.toString()}`

  let origin = ''
  let doc: any = null
  let lastError: any = null
  for (const candidate of origins) {
    try {
      doc = await fetchJson(`${candidate}${path}`, headers)
      origin = candidate
      break
    } catch (err) {
      lastError = err
      if (!isConnectionError(err)) throw err
      warn(`[catalog] ${candidate}${path} unreachable from the UI server, trying the next address`)
    }
  }
  if (!origin) throw lastError || new CatalogError(502, 'NoApplicableCode', 'The ZOO-Project server is unreachable.')

  const items: any[] = []
  const seen = new Set<string>()
  for (let page = 1; ; page++) {
    const list = doc?.[catalog.itemsKey]
    if (!Array.isArray(list)) {
      throw new CatalogError(502, 'NoApplicableCode', `The ZOO-Project server answered without a "${catalog.itemsKey}" list.`)
    }
    let added = 0
    for (const item of list) {
      const id = item?.[catalog.idProperty]
      if (id !== undefined && id !== null) {
        if (seen.has(String(id))) continue
        seen.add(String(id))
      }
      items.push(item)
      added++
    }
    const next = nextPageUrl(doc, api, origin)
    if (!next || !added) break
    if (page >= maxPages) {
      warn(`[catalog] ${catalog.name}: stopped after ${maxPages} pages (${items.length} items)`)
      break
    }
    doc = await fetchJson(next, headers)
  }
  return items
}
