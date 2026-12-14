/**
 * Glue between the Quasar tables of the jobs and processes pages and the catalog
 * routes (`/api/catalog`, docs/catalog-api.md): table state to `sortby`, `limit` and
 * `skip`, columns that can be sorted, and when to read a list in the browser
 * instead. Pure functions (unit tested).
 */

/** Largest page the catalog routes return (CATALOG_MAX_LIMIT on the server). */
export const CATALOG_PAGE_MAX = 10000

/**
 * `sortby` value for the sorted column of a table (`-created`), or undefined to keep
 * the default order of the list. `properties` maps column names to sortable
 * properties when they differ (`kind` → `mutable`).
 */
export function tableSortby(
  sortBy: string | null | undefined,
  descending: boolean,
  properties: Record<string, string> = {}
): string | undefined {
  if (!sortBy) return undefined
  const property = properties[sortBy] || sortBy
  return `${descending ? '-' : ''}${property}`
}

/** Table sort (`sortBy`, `descending`) of a `sortby` value such as `-created` (first key only). */
export function tableSortOf(
  sortby: string | null | undefined,
  properties: Record<string, string> = {}
): { sortBy: string; descending: boolean } | null {
  const first = String(sortby || '').split(',')[0].trim()
  if (!first) return null
  const descending = first.startsWith('-')
  const property = first.replace(/^[+-]/, '').trim()
  if (!property) return null
  const column = Object.entries(properties).find(([, value]) => value === property)?.[0] || property
  return { sortBy: column, descending }
}

/** `limit` and `skip` of a table page; 0 rows per page means "all". */
export function tablePage(page: number, rowsPerPage: number): { limit: number; skip: number } {
  if (!rowsPerPage || rowsPerPage < 0) return { limit: CATALOG_PAGE_MAX, skip: 0 }
  const current = Math.max(1, Math.floor(page) || 1)
  return { limit: rowsPerPage, skip: (current - 1) * rowsPerPage }
}

/** Page of the table (1-based) that holds the item at `index` of the ordered list. */
export function pageOfIndex(index: number, rowsPerPage: number): number {
  if (!rowsPerPage || rowsPerPage < 0 || index < 0) return 1
  return Math.floor(index / rowsPerPage) + 1
}

/** Last page that still holds items, when a page beyond the end was requested. */
export function lastPage(matched: number, rowsPerPage: number): number {
  if (!rowsPerPage || rowsPerPage < 0 || matched <= 0) return 1
  return Math.ceil(matched / rowsPerPage)
}

/** Property names of a sortables or queryables document (JSON Schema). */
export function schemaProperties(schema: any): Set<string> {
  const properties = schema && typeof schema === 'object' ? schema.properties : null
  return new Set(properties && typeof properties === 'object' ? Object.keys(properties) : [])
}

/** Allowed values of a property of a queryables document, when it lists them. */
export function schemaEnum(schema: any, name: string): string[] | undefined {
  const values = schema?.properties?.[name]?.enum
  return Array.isArray(values) && values.length ? values.map(String) : undefined
}

/** Query parameters without empty values; arrays become comma-separated lists. */
export function catalogQuery(params: Record<string, unknown>): Record<string, string | number> {
  const query: Record<string, string | number> = {}
  for (const [name, value] of Object.entries(params)) {
    if (value === undefined || value === null) continue
    if (Array.isArray(value)) {
      const list = value.map((entry) => String(entry).trim()).filter(Boolean)
      if (list.length) query[name] = list.join(',')
      continue
    }
    if (typeof value === 'number') {
      query[name] = value
      continue
    }
    const text = String(value).trim()
    if (text) query[name] = text
  }
  return query
}

/**
 * True when the UI server could not give the list for a reason the browser can work
 * around by reading the kernel itself: no answer at all, the route is missing, the
 * API is on another host than NUXT_ZOO_BASEURL (403), or the UI server cannot reach
 * the kernel (5xx). Invalid parameters (400) and authentication (401) are not.
 */
export function shouldReadInBrowser(err: any): boolean {
  const status = Number(err?.status ?? err?.statusCode)
  if (!status) return true
  return status === 403 || status === 404 || status >= 500
}
