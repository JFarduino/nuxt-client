import { defineEventHandler, getHeader, getQuery, getRequestURL, getRouterParam, setHeader, setResponseStatus } from 'h3'
import { catalogByName, catalogLinks, fetchCatalogItems, formatSortby, queryCatalog } from '../../utils/catalog'
import {
  catalogCacheKey,
  catalogErrorResponse,
  catalogUpstreamOrigins,
  createCatalogCache,
  resolveCatalogApi
} from '../../utils/catalogUpstream'

/**
 * GET /api/catalog/jobs and GET /api/catalog/processes
 *
 * The jobs or processes list of the ZOO-Project, sorted, searched, filtered and
 * paged by the UI server while the kernel cannot do it (ZOO-Project/ZOO-Project#177):
 *
 *   api      OGC API root used by the browser (required), e.g. http://localhost:8080/ogc-api
 *   sortby   OGC API - Records sort keys, e.g. -created or processID,-created
 *   q        text search: comma-separated terms (OR), words of a term in that order
 *   <queryable>=value[,value]   filters, see /api/catalog/{jobs|processes}/queryables
 *   limit, skip                 page
 *
 * The answer has the shape of the kernel's (`jobs` or `processes`, `links`) plus
 * numberMatched, numberReturned and the sort applied. See docs/catalog-api.md.
 */

// Short enough for a new job to show up quickly, long enough for paging and sorting.
const cache = createCatalogCache(5000)

export default defineEventHandler(async (event) => {
  try {
    const catalog = catalogByName(getRouterParam(event, 'collection'))
    const query = getQuery(event) as Record<string, unknown>
    const api = resolveCatalogApi(query.api, process.env.NUXT_ZOO_BASEURL)

    const authorization = getHeader(event, 'authorization') || undefined
    const language = (getHeader(event, 'accept-language') || '').split(',')[0].trim()
    const headers: Record<string, string> = { Accept: 'application/json' }
    if (authorization) headers.Authorization = authorization
    if (language) headers['Accept-Language'] = language

    const key = catalogCacheKey({ authorization, language, api: api.href, catalog: catalog.name })
    const items = await cache.get(key, () =>
      fetchCatalogItems({
        api,
        catalog,
        headers,
        origins: catalogUpstreamOrigins(api.origin, process.env),
        fetchJson: (url, requestHeaders) => $fetch(url, { headers: requestHeaders })
      })
    )

    const result = queryCatalog(items, query, catalog)
    const url = getRequestURL(event, { xForwardedHost: true, xForwardedProto: true })
    setHeader(event, 'Cache-Control', 'no-store')
    return {
      [catalog.itemsKey]: result.items,
      numberMatched: result.matched,
      numberReturned: result.items.length,
      // Same member as the kernel's list, for clients written against it.
      numberTotal: result.matched,
      sortby: formatSortby(result.sortKeys),
      defaultSortOrder: catalog.defaultSortOrder,
      links: catalogLinks(`${url.origin}${url.pathname}`, query, {
        skip: result.skip,
        limit: result.limit,
        matched: result.matched
      })
    }
  } catch (err) {
    const { status, body } = catalogErrorResponse(err)
    if (status >= 500) console.warn('[catalog]', body.detail)
    setResponseStatus(event, status)
    setHeader(event, 'Cache-Control', 'no-store')
    return body
  }
})
