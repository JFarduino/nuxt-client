import { describe, expect, it } from 'vitest'
import {
  CATALOGS,
  CatalogError,
  catalogByName,
  catalogLinks,
  catalogSchema,
  fetchCatalogItems,
  formatSortby,
  matchesFilters,
  matchesSearch,
  parseCatalogFilters,
  parseCatalogPaging,
  parseSearchTerms,
  parseSortby,
  parseTimeRange,
  queryCatalog,
  REL_QUERYABLES,
  REL_SORTABLES,
  sortCatalogItems
} from '../server/utils/catalog'
import {
  catalogCacheKey,
  catalogErrorResponse,
  catalogUpstreamOrigins,
  createCatalogCache,
  resolveCatalogApi
} from '../server/utils/catalogUpstream'

const jobs = CATALOGS.jobs
const processes = CATALOGS.processes

const thrown = (fn: () => unknown): CatalogError => {
  try {
    fn()
  } catch (err) {
    if (err instanceof CatalogError) return err
    throw err
  }
  throw new Error('no error thrown')
}

const job = (jobID: string, extra: Record<string, any> = {}) => ({ jobID, id: jobID, type: 'process', ...extra })

describe('catalogSchema (OGC API - Common - Part 3)', () => {
  for (const catalog of [jobs, processes]) {
    for (const kind of ['sortables', 'queryables'] as const) {
      it(`${catalog.name}/${kind} is a valid schema document`, () => {
        const id = `http://ui.example/api/catalog/${catalog.name}/${kind}`
        const doc = catalogSchema(catalog, kind, id)
        expect(doc.$schema).toBe('https://json-schema.org/draft/2020-12/schema')
        expect(doc.$id).toBe(id)
        expect(doc.type).toBe('object')
        expect(doc.additionalProperties).toBe(false)
        const properties = Object.values(doc.properties)
        expect(properties.length).toBeGreaterThan(0)
        for (const property of properties) {
          expect(typeof property.type).toBe('string')
          expect(typeof property.title).toBe('string')
          if (property.type === 'array') expect(property.items).toEqual(expect.objectContaining({ type: 'string' }))
          if (kind === 'sortables') expect(['object', 'array']).not.toContain(property.type)
        }
        const ids = properties.filter((property) => property['x-ogc-role'] === 'id')
        expect(ids).toHaveLength(1)
        expect(ids[0].type).toBe('string')
      })
    }
  }

  it('lists the properties of ZOO-Project#177', () => {
    expect(Object.keys(catalogSchema(jobs, 'sortables', 'x').properties)).toEqual([
      'jobID', 'processID', 'type', 'status', 'created', 'started', 'finished', 'updated', 'progress'
    ])
    expect(Object.keys(catalogSchema(jobs, 'queryables', 'x').properties)).toEqual([
      'jobID', 'processID', 'type', 'status', 'created', 'started', 'finished', 'updated', 'message'
    ])
    const queryables = catalogSchema(jobs, 'queryables', 'x').properties as Record<string, any>
    expect(queryables.status.enum).toEqual(['accepted', 'running', 'successful', 'failed', 'dismissed'])
    expect(queryables.created.format).toBe('date-time')
    expect(Object.keys(catalogSchema(processes, 'sortables', 'x').properties)).toEqual(['id', 'title', 'version', 'mutable'])
  })

  it('rejects unknown catalogs', () => {
    expect(catalogByName('jobs')).toBe(jobs)
    expect(thrown(() => catalogByName('collections')).status).toBe(404)
  })
})

describe('parseSortby (OGC API - Records - Part 1, Sorting)', () => {
  it('uses the default sort order without sortby', () => {
    expect(parseSortby(undefined, jobs)).toEqual([{ field: 'created', direction: 'desc' }])
    expect(parseSortby('', processes)).toEqual([{ field: 'id', direction: 'asc' }])
  })
  it('reads directions, ascending by default', () => {
    expect(parseSortby('processID,-created,+status', jobs)).toEqual([
      { field: 'processID', direction: 'asc' },
      { field: 'created', direction: 'desc' },
      { field: 'status', direction: 'asc' }
    ])
  })
  it('accepts a "+" decoded as a space and repeated parameters', () => {
    expect(parseSortby([' created', '-status'], jobs)).toEqual([
      { field: 'created', direction: 'asc' },
      { field: 'status', direction: 'desc' }
    ])
  })
  it('keeps the first key of a repeated property', () => {
    expect(parseSortby('-created,created', jobs)).toEqual([{ field: 'created', direction: 'desc' }])
  })
  it('answers 400 for a property that is not sortable', () => {
    const error = thrown(() => parseSortby('message', jobs))
    expect(error.status).toBe(400)
    expect(error.title).toBe('InvalidParameterValue')
    expect(error.message).toContain('Sortables: jobID, processID')
    expect(thrown(() => parseSortby('-unknown', processes)).status).toBe(400)
  })
  it('formats sort keys back', () => {
    expect(formatSortby(parseSortby('processID,-created', jobs))).toBe('processID,-created')
  })
})

describe('q (OGC API - Records - Part 1, text search)', () => {
  const items = [
    { id: 'echo', title: 'Echo input', description: 'Simply echo the value', keywords: ['demo'] },
    { id: 'water-bodies', title: 'Détection des plans d’eau', description: 'Water  bodies from Sentinel-2', keywords: ['EO', 'water'] },
    { id: 'hello', title: 'Hello', description: 'Says hello', keywords: [] }
  ]
  const search = (q: string) => items.filter((item) => matchesSearch(item, parseSearchTerms(q), processes)).map((p) => p.id)

  it('matches any comma-separated term (OR), ignoring case', () => {
    expect(search('ECHO,hello')).toEqual(['echo', 'hello'])
  })
  it('needs the words of a term together and in order', () => {
    expect(search('water bodies')).toEqual(['water-bodies'])
    expect(search('bodies water')).toEqual([])
  })
  it('ignores accents and searches the keywords', () => {
    expect(search('detection')).toEqual(['water-bodies'])
    expect(search('demo')).toEqual(['echo'])
  })
  it('keeps every item without terms', () => {
    expect(parseSearchTerms(' , ')).toEqual([])
    expect(search('')).toHaveLength(3)
  })
  it('searches the job identifier, process and message, not the status', () => {
    const list = [job('a1', { processID: 'echo', message: 'Done', status: 'failed' })]
    expect(list.filter((item) => matchesSearch(item, parseSearchTerms('ech'), jobs))).toHaveLength(1)
    expect(list.filter((item) => matchesSearch(item, parseSearchTerms('failed'), jobs))).toHaveLength(0)
  })
})

describe('queryables as query parameters', () => {
  const list = [
    job('j1', { processID: 'echo', status: 'successful', created: '2026-12-01T10:00:00.000Z' }),
    job('j2', { processID: 'water', status: 'failed', created: '2026-12-02T23:59:59.000Z' }),
    job('j3', { processID: 'echo', status: 'dismissed', created: '2026-12-03T00:00:00.000Z' }),
    job('j4', { processID: 'echo', status: 'running' })
  ]
  const ids = (query: Record<string, unknown>) =>
    list.filter((item) => matchesFilters(item, parseCatalogFilters(query, jobs))).map((item) => item.jobID)

  it('accepts comma-separated values (OR) and combines parameters (AND)', () => {
    expect(ids({ status: 'failed,dismissed' })).toEqual(['j2', 'j3'])
    expect(ids({ status: 'failed,dismissed', processID: 'echo' })).toEqual(['j3'])
  })
  it('filters dates by day, instant or interval', () => {
    expect(ids({ created: '2026-12-02' })).toEqual(['j2'])
    expect(ids({ created: '2026-12-01T10:00:00Z' })).toEqual(['j1'])
    expect(ids({ created: '2026-12-02/..' })).toEqual(['j2', 'j3'])
    expect(ids({ created: '../2026-12-02' })).toEqual(['j1', 'j2'])
    expect(ids({ created: '2026-12-01T12:00:00Z/2026-12-03T00:00:00+00:00' })).toEqual(['j2', 'j3'])
  })
  it('ignores parameters that are not queryables', () => {
    expect(ids({ progress: '50', api: 'x', sortby: 'created' })).toHaveLength(4)
  })
  it('answers 400 for invalid values', () => {
    expect(thrown(() => parseCatalogFilters({ status: 'done' }, jobs)).message).toContain('accepted, running')
    expect(thrown(() => parseCatalogFilters({ created: '12/01/2026' }, jobs)).status).toBe(400)
    expect(thrown(() => parseCatalogFilters({ created: '2026-12-01T10:00:00' }, jobs)).status).toBe(400)
    expect(thrown(() => parseTimeRange('2026-12-03/2026-12-01', 'created')).message).toContain('ends before')
    expect(thrown(() => parseTimeRange('../..', 'created')).message).toContain('both ends')
    expect(thrown(() => parseCatalogFilters({ mutable: 'yes' }, processes)).status).toBe(400)
  })
  it('filters booleans and arrays of the processes', () => {
    const items = [
      { id: 'a', mutable: true, keywords: ['eo'], jobControlOptions: ['async-execute'] },
      { id: 'b', mutable: false, keywords: ['demo'], jobControlOptions: ['sync-execute', 'async-execute'] },
      { id: 'c' }
    ]
    const select = (query: Record<string, unknown>) =>
      items.filter((item) => matchesFilters(item, parseCatalogFilters(query, processes))).map((item) => item.id)
    expect(select({ mutable: 'true' })).toEqual(['a'])
    expect(select({ mutable: 'false' })).toEqual(['b', 'c'])
    expect(select({ keywords: 'demo,eo' })).toEqual(['a', 'b'])
    expect(select({ jobControlOptions: 'sync-execute' })).toEqual(['b'])
  })
})

describe('sortCatalogItems', () => {
  const sorted = (items: any[], sortby: string, catalog = jobs) =>
    sortCatalogItems(items, parseSortby(sortby, catalog), catalog).map((item) => item[catalog.idProperty])

  it('sorts dates and puts items without a value last in both directions', () => {
    const items = [
      job('a', { created: '2026-12-02T00:00:00Z' }),
      job('b'),
      job('c', { created: '2026-11-30T00:00:00Z' })
    ]
    expect(sorted(items, 'created')).toEqual(['c', 'a', 'b'])
    expect(sorted(items, '-created')).toEqual(['a', 'c', 'b'])
  })
  it('orders the status as the life of a job', () => {
    const items = ['failed', 'accepted', 'successful', 'running', 'dismissed'].map((status, i) => job(`j${i}`, { status }))
    expect(sortCatalogItems(items, parseSortby('status', jobs), jobs).map((item) => item.status)).toEqual([
      'accepted', 'running', 'successful', 'failed', 'dismissed'
    ])
  })
  it('compares numbers inside strings by value and ignores case', () => {
    const items = [{ id: 'job-10' }, { id: 'Job-2' }, { id: 'job-1' }]
    expect(sorted(items, 'id', processes)).toEqual(['job-1', 'Job-2', 'job-10'])
  })
  it('sorts on several keys and breaks ties by identifier', () => {
    const items = [
      job('z', { processID: 'echo', status: 'failed' }),
      job('y', { processID: 'water', status: 'failed' }),
      job('x', { processID: 'echo', status: 'failed' })
    ]
    expect(sorted(items, 'status,-processID')).toEqual(['y', 'x', 'z'])
  })
  it('sorts integers and booleans', () => {
    expect(sorted([job('a', { progress: 100 }), job('b', { progress: 5 })], 'progress')).toEqual(['b', 'a'])
    expect(sorted([{ id: 'a', mutable: true }, { id: 'b', mutable: false }], 'mutable', processes)).toEqual(['b', 'a'])
  })
})

describe('paging and links', () => {
  it('uses defaults, reduces a large limit and rejects invalid values', () => {
    expect(parseCatalogPaging({})).toEqual({ limit: 100, skip: 0 })
    expect(parseCatalogPaging({ limit: '50000', skip: '20' })).toEqual({ limit: 10000, skip: 20 })
    expect(thrown(() => parseCatalogPaging({ limit: '0' })).status).toBe(400)
    expect(thrown(() => parseCatalogPaging({ skip: '-1' })).status).toBe(400)
    expect(thrown(() => parseCatalogPaging({ limit: 'ten' })).status).toBe(400)
  })
  it('links the next and previous pages with the same parameters', () => {
    const route = 'http://ui.example/api/catalog/jobs'
    const query = { api: 'http://zoo/ogc-api', sortby: '-created', limit: '2', skip: '2' }
    const links = catalogLinks(route, query, { skip: 2, limit: 2, matched: 5 })
    const href = (rel: string) => links.find((link) => link.rel === rel)?.href
    expect(href('self')).toBe(`${route}?api=http%3A%2F%2Fzoo%2Fogc-api&sortby=-created&limit=2&skip=2`)
    expect(href('next')).toContain('skip=4')
    expect(href('prev')).toBe(`${route}?api=http%3A%2F%2Fzoo%2Fogc-api&sortby=-created&limit=2`)
    expect(href(REL_SORTABLES)).toBe(`${route}/sortables`)
    expect(href(REL_QUERYABLES)).toBe(`${route}/queryables`)
    const last = catalogLinks(route, query, { skip: 4, limit: 2, matched: 5 })
    expect(last.some((link) => link.rel === 'next')).toBe(false)
  })
})

describe('queryCatalog', () => {
  it('filters, searches, sorts and pages the whole list', () => {
    const list = Array.from({ length: 30 }, (_, i) =>
      job(`job-${i}`, {
        processID: i % 2 ? 'echo' : 'water',
        status: i % 3 ? 'successful' : 'failed',
        created: new Date(Date.UTC(2026, 11, 1, 0, i)).toISOString()
      })
    )
    const result = queryCatalog(list, { processID: 'echo', q: 'job-1,job-2', sortby: '-created', limit: '3', skip: '1' }, jobs)
    // echo jobs matching "job-1" or "job-2": 1, 11, 13, 15, 17, 19, 21, 23, 25, 27, 29 → newest first, skip 1
    expect(result.matched).toBe(11)
    expect(result.items.map((item) => item.jobID)).toEqual(['job-27', 'job-25', 'job-23'])
    expect(formatSortby(result.sortKeys)).toBe('-created')
  })
})

describe('resolveCatalogApi', () => {
  const base = 'http://localhost:8080'
  it('accepts the configured server, under any namespace', () => {
    expect(resolveCatalogApi('http://localhost:8080/jules/ogc-api/', base).href).toBe('http://localhost:8080/jules/ogc-api')
    expect(resolveCatalogApi('http://localhost:8080/ogc-api?f=json#x', base).href).toBe('http://localhost:8080/ogc-api')
  })
  it('refuses another server, a missing parameter or a missing configuration', () => {
    expect(thrown(() => resolveCatalogApi('http://evil.example/ogc-api', base)).status).toBe(403)
    expect(thrown(() => resolveCatalogApi('http://localhost:9999/ogc-api', base)).status).toBe(403)
    expect(thrown(() => resolveCatalogApi(undefined, base)).status).toBe(400)
    expect(thrown(() => resolveCatalogApi('not a url', base)).status).toBe(400)
    expect(thrown(() => resolveCatalogApi('http://localhost:8080/ogc-api', '')).status).toBe(503)
  })
})

describe('catalogUpstreamOrigins', () => {
  it('tries the internal address, the public one, then the kernel service', () => {
    expect(
      catalogUpstreamOrigins('http://localhost:8080', {
        NUXT_ZOO_INTERNAL_BASEURL: 'http://zoo-project-dru-service/',
        SUBSCRIBERURL: 'http://zoo-project-dru-kernel:80/'
      })
    ).toEqual(['http://zoo-project-dru-service', 'http://localhost:8080', 'http://zoo-project-dru-kernel'])
    expect(catalogUpstreamOrigins('http://localhost:8080', { SUBSCRIBERURL: 'http://localhost:8080/x' })).toEqual([
      'http://localhost:8080'
    ])
  })
})

describe('fetchCatalogItems', () => {
  const api = new URL('http://localhost:8080/jules/ogc-api')
  const silent = () => {}
  const pages: Record<string, any> = {
    'http://internal/jules/ogc-api/jobs?f=json&limit=1000': {
      jobs: [job('a'), job('b')],
      links: [{ rel: 'next', href: 'http://localhost:8080/jules/ogc-api/jobs?limit=1000&skip=2' }]
    },
    'http://internal/jules/ogc-api/jobs?limit=1000&skip=2': {
      jobs: [job('b'), job('c')],
      links: [{ rel: 'next', href: 'http://localhost:8080/jules/ogc-api/jobs?limit=1000&skip=4' }]
    },
    'http://internal/jules/ogc-api/jobs?limit=1000&skip=4': { jobs: [], links: [] }
  }
  const fetchFrom = (book: Record<string, any>, calls: string[] = []) => async (url: string) => {
    calls.push(url)
    if (url.startsWith('http://down')) throw Object.assign(new Error('fetch failed'), { cause: { code: 'ECONNREFUSED' } })
    if (!(url in book)) throw Object.assign(new Error('Not Found'), { statusCode: 404, data: { title: 'NotFound' } })
    return book[url]
  }

  it('follows the next links on the address that answered and keeps each job once', async () => {
    const calls: string[] = []
    const items = await fetchCatalogItems({
      api,
      catalog: jobs,
      headers: {},
      origins: ['http://down', 'http://internal'],
      fetchJson: fetchFrom(pages, calls),
      warn: silent
    })
    expect(items.map((item) => item.jobID)).toEqual(['a', 'b', 'c'])
    expect(calls).toEqual([
      'http://down/jules/ogc-api/jobs?f=json&limit=1000',
      'http://internal/jules/ogc-api/jobs?f=json&limit=1000',
      'http://internal/jules/ogc-api/jobs?limit=1000&skip=2',
      'http://internal/jules/ogc-api/jobs?limit=1000&skip=4'
    ])
  })

  it('reads the processes in one request and does not follow links elsewhere', async () => {
    const book = {
      'http://localhost:8080/jules/ogc-api/processes?f=json': {
        processes: [{ id: 'echo' }, { id: 'echo' }, { id: 'water' }],
        links: [{ rel: 'next', href: 'http://evil.example/jules/ogc-api/processes?skip=3' }]
      }
    }
    const items = await fetchCatalogItems({
      api,
      catalog: processes,
      headers: {},
      origins: ['http://localhost:8080'],
      fetchJson: fetchFrom(book),
      warn: silent
    })
    expect(items.map((item) => item.id)).toEqual(['echo', 'water'])
  })

  it('passes on the errors of the kernel and checks the answer', async () => {
    const options = { api, catalog: jobs, headers: {}, origins: ['http://localhost:8080'], warn: silent }
    await expect(fetchCatalogItems({ ...options, fetchJson: fetchFrom({}) })).rejects.toMatchObject({ statusCode: 404 })
    await expect(
      fetchCatalogItems({ ...options, fetchJson: async () => ({ processes: [] }) })
    ).rejects.toMatchObject({ status: 502 })
  })

  it('stops after maxPages', async () => {
    let n = 0
    const endless = async () => ({ jobs: [job(`j${n++}`)], links: [{ rel: 'next', href: `/jules/ogc-api/jobs?skip=${n}` }] })
    const warnings: string[] = []
    const items = await fetchCatalogItems({
      api,
      catalog: jobs,
      headers: {},
      origins: ['http://localhost:8080'],
      fetchJson: endless,
      maxPages: 3,
      warn: (message) => warnings.push(message)
    })
    expect(items).toHaveLength(3)
    expect(warnings[0]).toContain('stopped after 3 pages')
  })
})

describe('catalog cache', () => {
  it('keeps a list for the TTL and shares a read in flight', async () => {
    let time = 0
    let loads = 0
    const cache = createCatalogCache(5000, 2, () => time)
    const load = async () => {
      loads++
      return [loads]
    }
    const [first, second] = await Promise.all([cache.get('k', load), cache.get('k', load)])
    expect(first).toEqual([1])
    expect(second).toBe(first)
    time = 4999
    expect(await cache.get('k', load)).toEqual([1])
    time = 5000
    expect(await cache.get('k', load)).toEqual([2])
    expect(loads).toBe(2)
  })
  it('forgets a failed read', async () => {
    const cache = createCatalogCache(5000)
    await expect(cache.get('k', async () => Promise.reject(new Error('boom')))).rejects.toThrow('boom')
    expect(await cache.get('k', async () => ['ok'])).toEqual(['ok'])
  })
  it('keys by a hash of the Authorization header, never the token itself', () => {
    const key = catalogCacheKey({ authorization: 'Bearer secret-token', language: 'fr', api: 'http://x/ogc-api', catalog: 'jobs' })
    expect(key).not.toContain('secret-token')
    expect(key).toMatch(/^[0-9a-f]{64}\|fr\|http:\/\/x\/ogc-api\|jobs$/)
    expect(catalogCacheKey({ api: 'a', catalog: 'jobs' })).toBe('anonymous||a|jobs')
  })
})

describe('catalogErrorResponse', () => {
  it('answers with our errors, the kernel exceptions or 502', () => {
    expect(catalogErrorResponse(new CatalogError(400, 'InvalidParameterValue', 'bad'))).toEqual({
      status: 400,
      body: { type: 'InvalidParameterValue', title: 'InvalidParameterValue', status: 400, detail: 'bad' }
    })
    const kernel = { title: 'NoApplicableCode', detail: 'Invalid JWT token' }
    expect(catalogErrorResponse({ statusCode: 401, data: kernel })).toEqual({ status: 401, body: kernel })
    expect(catalogErrorResponse({ statusCode: 500, data: '<html>' }).body.title).toBe('NoApplicableCode')
    expect(catalogErrorResponse(new Error('fetch failed')).status).toBe(502)
  })
})
