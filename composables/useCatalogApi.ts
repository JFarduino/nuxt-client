import { useI18n } from 'vue-i18n'
import {
  CATALOGS,
  catalogSchema,
  fetchCatalogItems,
  formatSortby,
  queryCatalog,
  type CatalogName,
  type CatalogSchemaKind
} from '~/server/utils/catalog'
import { catalogQuery, shouldReadInBrowser } from '~/composables/utils/catalogTable'

export interface CatalogPage<T = any> {
  items: T[]
  /** Items matching the search and filters, on every page. */
  numberMatched: number
  /** Order applied, e.g. `-created`. */
  sortby: string
  /** `server`: sorted by the UI server; `browser`: read and sorted here (fallback). */
  source: 'server' | 'browser'
}

// After the UI server failed to read the kernel, the lists are read in the browser for
// a while instead of asking it again on every page.
const BROWSER_FALLBACK_MS = 60_000
let browserUntil = 0

/**
 * Sorted, searched and paged jobs and processes lists (`/api/catalog`, see
 * docs/catalog-api.md). When the UI server cannot read the kernel, the browser reads
 * the whole list itself and applies the same rules (server/utils/catalog.ts).
 */
export function useCatalogApi() {
  const { apiFetch, buildOgcApiUrl } = useOgcApiServer()
  const { locale } = useI18n()

  const readInBrowser = async <T>(name: CatalogName, api: string, query: Record<string, string | number>) => {
    const catalog = CATALOGS[name]
    const root = new URL(api)
    const items = await fetchCatalogItems({
      api: root,
      catalog,
      headers: {},
      origins: [root.origin],
      fetchJson: (url) => apiFetch(url, { acceptLanguage: locale.value })
    })
    const result = queryCatalog<T>(items, query, catalog)
    return {
      items: result.items,
      numberMatched: result.matched,
      sortby: formatSortby(result.sortKeys),
      source: 'browser'
    } as CatalogPage<T>
  }

  /** One page of a list: `params` holds sortby, q, queryables, limit and skip. */
  const list = async <T = any>(name: CatalogName, params: Record<string, unknown>): Promise<CatalogPage<T>> => {
    const api = await buildOgcApiUrl('', { acceptLanguage: locale.value })
    const query = catalogQuery(params)
    if (Date.now() >= browserUntil) {
      try {
        const doc = await apiFetch<any>(`/api/catalog/${name}`, {
          uiRoute: true,
          query: { ...query, api },
          acceptLanguage: locale.value
        })
        return {
          items: doc?.[CATALOGS[name].itemsKey] || [],
          numberMatched: Number(doc?.numberMatched ?? 0),
          sortby: String(doc?.sortby || ''),
          source: 'server'
        }
      } catch (err: any) {
        if (!shouldReadInBrowser(err)) throw err
        console.warn(`[catalog] the UI server could not list the ${name} (${err?.message || err}): reading them in the browser`)
        browserUntil = Date.now() + BROWSER_FALLBACK_MS
      }
    }
    return readInBrowser<T>(name, api, query)
  }

  /** Sortables or queryables document of a list (the built-in one when the UI server does not answer). */
  const schema = async (name: CatalogName, kind: CatalogSchemaKind): Promise<any> => {
    try {
      return await apiFetch<any>(`/api/catalog/${name}/${kind}`, {
        uiRoute: true,
        accept: 'application/schema+json, application/json'
      })
    } catch {
      return catalogSchema(CATALOGS[name], kind, '')
    }
  }

  return { list, schema }
}
