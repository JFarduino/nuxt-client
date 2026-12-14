import { defineEventHandler, getRequestURL, getRouterParam, setHeader, setResponseStatus } from 'h3'
import { CatalogError, catalogByName, catalogSchema } from '../../../utils/catalog'
import { catalogErrorResponse } from '../../../utils/catalogUpstream'

/**
 * GET /api/catalog/{jobs|processes}/sortables and .../queryables
 *
 * JSON Schema (application/schema+json) of the properties that `sortby` accepts
 * (sortables) and of those that can be used as filters (queryables), as defined by
 * OGC API - Common - Part 3: Schemas. See docs/catalog-api.md.
 */
export default defineEventHandler((event) => {
  try {
    const catalog = catalogByName(getRouterParam(event, 'collection'))
    const kind = getRouterParam(event, 'schema')
    if (kind !== 'sortables' && kind !== 'queryables') {
      throw new CatalogError(404, 'NotFound', `Unknown resource "${String(kind)}": use sortables or queryables`)
    }
    const url = getRequestURL(event, { xForwardedHost: true, xForwardedProto: true })
    setHeader(event, 'Content-Type', 'application/schema+json')
    return JSON.stringify(catalogSchema(catalog, kind, `${url.origin}${url.pathname}`))
  } catch (err) {
    const { status, body } = catalogErrorResponse(err)
    setResponseStatus(event, status)
    return body
  }
})
