# Sorting and searching jobs and processes (`/api/catalog`)

The ZOO-Project kernel cannot sort or search its job and process lists yet
([ZOO-Project/ZOO-Project#177](https://github.com/ZOO-Project/ZOO-Project/issues/177)):

- it ignores `sortby`;
- it returns jobs in no defined order;
- it has no `/sortables` or `/queryables` resources.

Until it can, the UI server provides these features itself, under `/api/catalog`. It reads
the whole list from the kernel, then filters, sorts and pages it.

The parameters and documents follow two OGC standards, so the UI can later call a kernel that
implements them without changing how it builds its requests:

- [OGC API - Records - Part 1: Core 1.0](https://docs.ogc.org/is/20-004r1/20-004r1.html)
  defines `sortby` ("Sorting", §7.6), `q` ("Record Core Query Parameters", §7.4) and the local
  resources catalogs (§8.4).
- [OGC API - Common - Part 3: Schemas 1.0](https://docs.ogc.org/is/23-058r2/23-058r2.html)
  defines the sortables and queryables documents.

## Endpoints

| Endpoint | Answer |
|----------|--------|
| `GET /api/catalog/jobs?api=...` | Jobs list, `application/json` |
| `GET /api/catalog/processes?api=...` | Processes list, `application/json` |
| `GET /api/catalog/jobs/sortables`, `/api/catalog/processes/sortables` | JSON Schema of the properties accepted by `sortby`, `application/schema+json` |
| `GET /api/catalog/jobs/queryables`, `/api/catalog/processes/queryables` | JSON Schema of the properties usable as filters, `application/schema+json` |

## Parameters of the lists

| Parameter | Description |
|-----------|-------------|
| `api` | **Required.** The OGC API root that the browser uses, for example `http://localhost:8080/ogc-api` or `http://localhost:8080/jules/ogc-api` for a user namespace. It must be on the server set in `NUXT_ZOO_BASEURL`; any other server gets `403`. |
| `sortby` | A comma-separated list of sortables, each with an optional `+` (ascending, the default) or `-` (descending) prefix, for example `-created` or `processID,-created`. Encode `+` as `%2B`: unencoded, it arrives as a space, which also means ascending. An unknown property gets `400`. |
| `q` | Text search, case- and accent-insensitive. Comma-separated terms are alternatives (OR). The words of one term must appear together and in that order. Jobs are searched in `jobID`, `processID` and `message`; processes in `id`, `title`, `description` and `keywords`. |
| *queryable* | Any queryable used as a parameter filters the list, for example `status=failed,dismissed&processID=echo`. Comma-separated values are alternatives (OR), and different parameters must all match (AND). Date-time queryables accept a day (`2026-12-01`), an instant with a time zone (`2026-12-01T10:00:00Z`) or an interval (`2026-12-01/..`, `../2026-12-08`, `2026-12-01/2026-12-08`). An invalid value gets `400`. |
| `limit` | Page size, from 1 to 10000 (default 100). A larger value is reduced to 10000. |
| `skip` | Number of items to skip (default 0). |

Default order: newest jobs first (`-created`), processes by identifier (`id`).

## How sorting works

- Text is compared without case, and numbers inside text are compared by value (`job-2` comes
  before `job-10`).
- `status` follows the life of a job: accepted, running, successful, failed, dismissed.
- Items without a value for a sort key come last, whatever the direction.
- Ties are broken by the identifier (`jobID`, `id`), so each page continues the previous one.

## Answer

The list has the kernel's shape (`jobs` or `processes`, `links`) plus a few members:

```json
{
  "jobs": [ { "jobID": "…", "processID": "echo", "status": "successful", "created": "…" } ],
  "numberMatched": 71,
  "numberReturned": 20,
  "numberTotal": 71,
  "sortby": "-created",
  "defaultSortOrder": [ { "field": "created", "direction": "desc" } ],
  "links": [
    { "rel": "self", "href": "…/api/catalog/jobs?api=…&limit=20" },
    { "rel": "next", "href": "…/api/catalog/jobs?api=…&limit=20&skip=20" },
    { "rel": "http://www.opengis.net/def/rel/ogc/1.0/sortables", "href": "…/api/catalog/jobs/sortables" },
    { "rel": "http://www.opengis.net/def/rel/ogc/1.0/queryables", "href": "…/api/catalog/jobs/queryables" }
  ]
}
```

- `numberMatched` counts the items that match the search and filters. `numberTotal` repeats it,
  so that code written for the kernel's list keeps working.
- `sortby` is the order that was applied.
- `defaultSortOrder` is the order used when `sortby` is absent. Records Part 1 uses the same
  structure.

Errors are OGC exception documents (`{ "type", "title", "status", "detail" }`). An error from
the kernel is returned as the kernel sent it: for example, a `401` for an expired token.

## Sortables and queryables

| List | Sortables | Queryables |
|------|-----------|------------|
| jobs | `jobID`, `processID`, `type`, `status`, `created`, `started`, `finished`, `updated`, `progress` | `jobID`, `processID`, `type`, `status` (enumerated), `created`, `started`, `finished`, `updated`, `message` |
| processes | `id`, `title`, `version`, `mutable` | `id`, `version`, `mutable`, `keywords`, `jobControlOptions` |

These are the lists proposed in ZOO-Project#177.

Each document meets the requirements of Common Part 3:
- `"$schema": "https://json-schema.org/draft/2020-12/schema"`;
- `$id` is the URI of the document without its query;
- `"type": "object"` and `"additionalProperties": false`;
- every property has a `type` and a `title`, and dates have `"format": "date-time"`;
- the identifier has `"x-ogc-role": "id"`.

## Reading the kernel

- **Reading the lists.** The jobs are read page by page (`limit=1000`) by following the `next`
  links. The processes are read in one request, because the kernel applies `limit`
  inconsistently on `/processes`. An item listed twice is kept once (some user namespaces list
  a process twice).
- **Reaching the kernel.** The UI server tries `NUXT_ZOO_INTERNAL_BASEURL` first, then the
  public URL, then the origin of `SUBSCRIBERURL`, like `/api/openapi`. It forwards the
  caller's `Authorization` and `Accept-Language` headers.
- **Cache.** A list is kept for 5 seconds, so turning pages or changing the sort does not
  read it again. Identical requests that arrive together share one read. The cache key holds a
  SHA-256 hash of the `Authorization` header, never the token itself.
- **Cost.** Each read gets the whole list. This matches what the browser would otherwise have
  to do, but on a server with many thousands of jobs it costs time (see
  [ZOO-Project#133](https://github.com/ZOO-Project/ZOO-Project/issues/133)). The real fix is on
  the kernel side (ZOO-Project#177).

## Use in the tables

The jobs and processes pages call these routes through `composables/useCatalogApi.ts`:

- **Sort.** The sorted column of the table becomes `sortby`, so a sort applies to the whole
  list and the next pages follow it. A column gets a sort arrow when its property is in
  `/sortables`. The processes column *Kind* sorts on `mutable`.
- **Search and filters.** The search box becomes `q`. The status filter of the jobs page and
  its values come from `/queryables` (`status` enumeration).
- **Address.** The jobs page keeps `q` and `sortby` in its address, next to `status` and
  `processID`.
- **Processes table.** It pages on the server too. To open `?process=<id>`, the page asks for
  the whole list in the same order (`limit=10000`) to find the right page.

**Fallback in the browser.** The browser reads the kernel itself and applies the same rules
(the functions of `server/utils/catalog.ts`) when the UI server cannot give a list:
- it does not answer;
- the API is on another host than `NUXT_ZOO_BASEURL` (`403`);
- it cannot reach the kernel (`5xx`).

The browser then keeps doing so for one minute. Invalid parameters (`400`) and authentication
errors (`401`) are reported as usual.

## Not covered

- The CQL2 `filter` parameter (Records "Filtering", §7.7). The queryables are only usable as
  query parameters.
- A conformance declaration. These routes belong to the UI server, not to the OGC API of the
  kernel.

The code is in:
- `server/utils/catalog.ts`: pure functions, shared with the browser and unit tested in
  `tests/catalog.test.ts`. They read a list page by page, then sort, search, filter and page it,
  and build the schema documents.
- `server/utils/catalogUpstream.ts`: which server may be read and at which addresses, the cache,
  and the error answers.
- `server/api/catalog/`: the routes.
- `composables/useCatalogApi.ts` and `composables/utils/catalogTable.ts`: the tables' side and
  the browser fallback. The pure helpers are unit tested in `tests/catalogTable.test.ts`.
