import { createHash } from 'node:crypto'
import { CatalogError } from './catalog'

/**
 * Server side of the catalog routes (server/api/catalog/): which kernel may be read
 * and at which addresses, the short cache of the lists, and the error answers. The
 * lists themselves are read by fetchCatalogItems() (server/utils/catalog.ts), which
 * the browser also uses when the UI server cannot reach the kernel. See
 * docs/catalog-api.md.
 */

/**
 * Base URL of the OGC API to read (the `api` parameter, e.g.
 * `http://localhost:8080/ogc-api` or `http://localhost:8080/jules/ogc-api`). Only the
 * server configured in NUXT_ZOO_BASEURL may be read: the caller's token is
 * forwarded to it.
 */
export function resolveCatalogApi(api: unknown, configuredBase: string | undefined): URL {
  const base = (configuredBase || '').trim()
  if (!base) throw new CatalogError(503, 'NoApplicableCode', 'NUXT_ZOO_BASEURL is not configured.')
  let allowed: URL
  try {
    allowed = new URL(base)
  } catch {
    throw new CatalogError(503, 'NoApplicableCode', 'NUXT_ZOO_BASEURL is not a valid URL.')
  }
  if (typeof api !== 'string' || !api.trim()) {
    throw new CatalogError(
      400,
      'MissingParameterValue',
      'The "api" parameter (URL of the OGC API of the ZOO-Project server) is required.'
    )
  }
  let target: URL
  try {
    target = new URL(api.trim())
  } catch {
    throw new CatalogError(400, 'InvalidParameterValue', 'The "api" parameter is not a valid URL.')
  }
  if (target.origin !== allowed.origin) {
    throw new CatalogError(403, 'Forbidden', 'Only the configured ZOO-Project server can be read.')
  }
  target.search = ''
  target.hash = ''
  target.pathname = target.pathname.replace(/\/+$/, '')
  return target
}

const originOf = (value?: string) => {
  try {
    return value ? new URL(value).origin : ''
  } catch {
    return ''
  }
}

/**
 * Addresses to reach the kernel from the UI server, in order: NUXT_ZOO_INTERNAL_BASEURL,
 * the public address, then the origin of SUBSCRIBERURL (as server/api/openapi.get.ts).
 */
export function catalogUpstreamOrigins(
  publicOrigin: string,
  env: { NUXT_ZOO_INTERNAL_BASEURL?: string; SUBSCRIBERURL?: string }
): string[] {
  const origins = [originOf(env.NUXT_ZOO_INTERNAL_BASEURL), publicOrigin, originOf(env.SUBSCRIBERURL)]
  return [...new Set(origins.filter(Boolean))]
}

/** Cache key of a list: who asks (hash of the Authorization header), language, API and catalog. */
export function catalogCacheKey(parts: { authorization?: string; language?: string; api: string; catalog: string }) {
  const who = parts.authorization ? createHash('sha256').update(parts.authorization).digest('hex') : 'anonymous'
  return `${who}|${parts.language || ''}|${parts.api}|${parts.catalog}`
}

/**
 * Lists kept for `ttlMs` so that turning pages or changing the sort does not read
 * the whole list again, and one read shared by identical requests in flight.
 */
export function createCatalogCache(ttlMs: number, maxEntries = 200, now = () => Date.now()) {
  const entries = new Map<string, { at: number; items: any[] }>()
  const pending = new Map<string, Promise<any[]>>()
  return {
    get(key: string, load: () => Promise<any[]>): Promise<any[]> {
      const hit = entries.get(key)
      if (hit && now() - hit.at < ttlMs) return Promise.resolve(hit.items)
      const running = pending.get(key)
      if (running) return running
      const promise = load()
        .then((items) => {
          entries.delete(key)
          entries.set(key, { at: now(), items })
          while (entries.size > maxEntries) entries.delete(entries.keys().next().value as string)
          return items
        })
        .finally(() => pending.delete(key))
      pending.set(key, promise)
      return promise
    },
    clear() {
      entries.clear()
    }
  }
}

/**
 * Status and OGC exception document to answer with for an error: ours, or the
 * kernel's (a 401 for an expired token goes back to the client unchanged).
 */
export function catalogErrorResponse(err: any): { status: number; body: Record<string, any> } {
  if (err instanceof CatalogError) {
    return { status: err.status, body: { type: err.title, title: err.title, status: err.status, detail: err.message } }
  }
  const status = Number(err?.statusCode ?? err?.status ?? err?.response?.status)
  const data = err?.data ?? err?.response?._data
  if (status >= 400 && status < 600) {
    if (data && typeof data === 'object' && ('title' in data || 'detail' in data)) return { status, body: data }
    return {
      status,
      body: { type: 'NoApplicableCode', title: 'NoApplicableCode', status, detail: String(err?.message || `HTTP ${status}`) }
    }
  }
  return {
    status: 502,
    body: {
      type: 'NoApplicableCode',
      title: 'NoApplicableCode',
      status: 502,
      detail: `The ZOO-Project server could not be read: ${String(err?.message || err)}`
    }
  }
}
