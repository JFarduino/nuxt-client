# Architecture

How the WebUI is put together: what runs where, what it expects from the server (the OGC API -
Common resources `/`, `/conformance` and `/api`), how a request reaches the ZOO-Project, and how
the application is built. The settings themselves are described in
[configuration.md](configuration.md), the day-to-day commands and conventions in
[development.md](development.md).

## Overview

The WebUI is a [Nuxt 3](https://nuxt.com) application (Vue 3, [Quasar](https://quasar.dev),
Pinia) served by its own Node server ([Nitro](https://nitro.build)). Pages are rendered on the
server, then hydrated and run in the browser.

**The browser calls the ZOO-Project API directly.** The UI server is not a proxy: it renders the
pages and only handles what cannot run in the browser, namely the OpenID Connect login, the
bundling of the OpenAPI document for Swagger UI and the `Content-Security-Policy` header.

```
                      UI server (Nitro: node .output/server/index.mjs)
                     +-------------------------------------------------+
                     | pages              server-side rendering        |
 Browser ----------->| /api/auth/*        OIDC login (nuxt-auth)  ---------> identity provider
    |                | /api/token         tokens of the session        |
    |                | /api/openapi       bundled OpenAPI document ---------> ZOO-Project .../api
    |                | middleware         Content-Security-Policy      |
    |                +-------------------------------------------------+
    |
    |-- OGC API requests (Bearer token when signed in) -----> ZOO-Project <NUXT_ZOO_BASEURL>/ogc-api/...
    |-- WebSocket: progress of asynchronous jobs -----------> websocketd (NUXT_WS_URL)
    `-- sign-in redirect, account page, logout ------------> identity provider (NUXT_OIDC_ISSUER)

 ZOO-Project -- subscriber callbacks (SUBSCRIBERURL = publish.py) --> websocketd --> browser
```

Consequences for a deployment:

- `NUXT_ZOO_BASEURL` must be the address **the browser** uses, and the ZOO-Project must answer
  with CORS headers (`cors=true` in `main.cfg`).
- The UI server must reach the identity provider (code exchange, token refresh) and, for the
  Swagger page, the ZOO-Project and the hosts of the OGC schemas.
- The browser only contacts the servers allowed by the `Content-Security-Policy`
  (`connect-src`): see [configuration.md](configuration.md#content-security-policy).

Two different things are called `/api` here: the **UI server's own routes** (`/api/auth`,
`/api/token`, `/api/openapi`) and the **API definition of the ZOO-Project**
(`<root>/api`), which the UI shows on its `/swagger` page.

## What the UI expects from the server: OGC API - Common

The UI has no fixed list of features: it discovers the server through the three resources that
every OGC API serves ([OGC API - Common - Part 1: Core](https://docs.ogc.org/is/19-072/19-072.html)).
The paths below are relative to the API root (see [Resolving the API root](#resolving-the-api-root)).

### Landing page `/`

| Field | Read by | Used for |
|-------|---------|----------|
| `links` | [`useLandingLinks.ts`](../composables/utils/useLandingLinks.ts), used by both headers | **the navigation tabs** |
| `links` | [`pages/index.vue`](../pages/index.vue) | the *Links* card of the home page, grouped by `title` |
| whole document | [`pages/ogc-api.vue`](../pages/ogc-api.vue) | raw JSON view (route `/ogc-api`) |

The headers ([`default/Header.vue`](../components/layout/default/Header.vue),
[`quasar/Header.vue`](../components/layout/quasar/Header.vue)) turn the links into tabs as
follows:

1. The link with `rel=self` gives the prefix removed from the other links
   (`http://localhost:8080/ogc-api/`).
2. The link ending in `index.html` produces the **Home** tab (route `/`).
3. The other links are kept when their `type` is `application/json` or their `rel` is
   `service-desc`, and their `href` contains no `index`. What remains once the prefix is removed
   becomes the route: `processes` → `/processes`, `jobs` → `/jobs`,
   `conformance` → `/conformance`, and `api` → `/swagger` (special case).
4. The label is the last segment of the link, capitalised; the `service-desc` link is labelled
   *Swagger*.

A tab therefore only appears if the server advertises the link, and it only works if a page
exists under [`pages/`](../pages) for its route: a server that also advertised `collections`
would get a *Collections* tab leading to the 404 page. To add a page that the server does not
advertise, add its tab to the headers by hand.

Current limitations:

- `useLandingLinks` reads `<NUXT_ZOO_BASEURL>/ogc-api/` directly, **without the bearer token**
  and without the per-user API root, once per page load. A server that refuses anonymous
  requests on its landing page leaves the header without tabs.
- `pages/index.vue` chooses the sentence shown under each link by matching the end of its
  `href` (`/ogc-api/processes`, `/ogc-api/conformance.html`...): it assumes the ZOO-Project URL
  layout.
- The landing page is requested without `f=json`: the ZOO-Project answers 400 to it on that
  route (see [known-issues.md](known-issues.md)).

### Conformance `/conformance`

| Field | Read by | Used for |
|-------|---------|----------|
| `conformsTo` | [`ConformanceBadges.vue`](../components/common/ConformanceBadges.vue) | capability badges of the home page, matched on the end of the class URI: Core, JSON, HTML, OpenAPI 3.0, Process description, Job list, Dismiss, Callback, Deploy / Replace / Undeploy, CWL packages, OGC Application Package |
| `conformsTo` | [`pages/conformance.vue`](../pages/conformance.vue) | the full list, each class linked to its definition |
| `conformsTo` | [`pages/processes/index.vue`](../pages/processes/index.vue) | **shows the Deploy button** only when `http://www.opengis.net/spec/ogcapi-processes-2/1.0/conf/deploy-replace-undeploy` is declared |

### API definition `/api`

| Field | Read by | Used for |
|-------|---------|----------|
| `servers[].url` | [`useOgcApiServer.ts`](../composables/useOgcApiServer.ts) | **the root of every API request** (next section) |
| `info` | [`pages/index.vue`](../pages/index.vue) | the service card: `title`, `version`, `description` (Markdown), `contact`, `license`, and the ZOO-Project extensions `x-keywords` and `x-ows-servicecontact` |
| whole document | [`SwaggerUI.vue`](../components/SwaggerUI.vue) through `/api/openapi` | the Swagger page |

### Resolving the API root

Once a user is signed in, the ZOO-Project DRU serves that user's own API (own processes and
jobs) under a per-user URL, which it announces in the `servers` list of its OpenAPI document.
[`useOgcApiServer()`](../composables/useOgcApiServer.ts) therefore builds every URL in two
steps:

1. `resolveOpenApiServerBase()` reads `<NUXT_ZOO_BASEURL>/ogc-api/api` (with the bearer token
   when there is one) and keeps the first `servers[].url`, made absolute against
   `NUXT_ZOO_BASEURL`. The result is kept for the lifetime of the page, and calls made at the
   same time share one request.
2. `buildOgcApiUrl(path)` returns that root followed by `path`, or
   `<NUXT_ZOO_BASEURL>/ogc-api` followed by `path` when the document cannot be read or has no
   `servers`.

When `ZOO_IAM_ENABLED=true`, the Swagger page uses `<NUXT_ZOO_BASEURL>/ogc-api` instead, since
the IAM gateway may protect the per-user URL.

## Requests to the server

Pages call the API through `useOgcApiServer()` (or `useJobsApi()`, a thin wrapper for the job
endpoints):

1. `getRequestHeaders()` adds `Accept-Language` (the UI language, so that the server answers in
   it) and `Authorization: Bearer ...` when the auth store holds a usable token.
2. `waitUntilReady()` refreshes an expired token, then, when
   `ZOO_OGCAPI_REQUIRES_BEARER_TOKEN=true`, waits up to 4 s for a token. Pages call it before
   their first request, so that anonymous and protected deployments share the same code.
3. `apiFetch(path, options)` wraps `$fetch`, drives the loading bar and turns failures into
   `OgcApiError` objects (`status`, `title`, `detail`, `message`, see
   [`ogcError.ts`](../composables/utils/ogcError.ts)) that pages show with `errorSummary()`. A
   `401` received with a token marks the session as expired and, when anonymous calls are
   allowed, the request is sent once more without the token.

A few calls still use `fetch` with `buildOgcApiUrl()` and `getRequestHeaders()` directly (the
deploy, replace and undeploy requests, the conformance checks), and `useLandingLinks` uses
neither (see above).

### OGC API - Processes endpoints

| Request | Sent by | Notes |
|---------|---------|-------|
| `GET /processes?f=json` | processes list | |
| `GET /processes/{id}?f=json` | process page, process preview | |
| `GET /processes/{id}/package` | process preview, *CWL package* dialog | `Accept: application/cwl+yaml` |
| `POST /processes?w={workflow}` | deploy dialog | body `application/cwl+yaml` (file or pasted text) or `application/ogcapppkg+json` with `executionUnit.href` (URL mode); `w` names the workflow to deploy from a packed `$graph` document |
| `PUT /processes/{id}` | *Replace* | same bodies |
| `DELETE /processes/{id}` | *Delete* (undeploy) | |
| `POST /processes/{id}/execution` | process page | `Prefer: respond-async` with a `subscriber` block, or synchronous with `"response": "document"` |
| `GET /jobs?limit=&skip=&status=&processID=&f=json` | jobs list | the server lists the oldest jobs first and cannot sort: the UI reads the total, then the window at the end of the list, so that page 1 shows the latest jobs |
| `GET /jobs/{id}?f=json` | job page, process page while a job runs | polled every 2 s on the process page; every 3 s, then every 10 s, on the job page |
| `GET /jobs/{id}/results?f=json` | job page | |
| `DELETE /jobs/{id}` | dismiss a running job, delete a finished one | |
| links of a job | job page | logs (`rel=related`, `text/plain`) are fetched as text |

### Progress of asynchronous jobs

1. The process page generates a channel id and sends, in the `subscriber` block of the execute
   request, three URIs built on `SUBSCRIBERURL` (the ZOO-Project's `publish.py`):
   `?jobid=JOBSOCKET-<channel>&type=success|inProgress|failed`.
2. It opens a WebSocket on `NUXT_WS_URL` (`websocketd`) and sends `SUB JOBSOCKET-<channel>`.
   Without `NUXT_WS_URL`, the address is derived from the page: `ws(s)://<host>/`, with a leading
   `webui.` in the host name replaced by `ws.`.
3. While the job runs, the ZOO-Project calls the subscriber URIs, `publish.py` forwards them to
   `websocketd`, and the page updates the progress bar.
4. `GET /jobs/{id}` is polled at the same time and takes over when the WebSocket is unavailable.

`SUBSCRIBERURL` is called by the ZOO-Project, not by the browser: it must be reachable from the
kernel (the in-cluster service URL with the Helm chart).

## The UI server

| Route | File | Role |
|-------|------|------|
| `/api/auth/*` | [`server/api/auth/[...].ts`](../server/api/auth/%5B...%5D.ts) | [@sidebase/nuxt-auth](https://sidebase.io/nuxt-auth) handler (authjs provider, next-auth 4): sign-in, callback `/api/auth/callback/keycloak`, session, sign-out, token refresh |
| `GET /api/token` | [`server/api/token.get.ts`](../server/api/token.get.ts) | returns the decoded session token (access, refresh and ID tokens) to the browser |
| `GET /api/openapi?url=` | [`server/api/openapi.get.ts`](../server/api/openapi.get.ts) | fetches the OpenAPI document and bundles its external `$ref` with json-schema-ref-parser; refuses any origin other than `NUXT_ZOO_BASEURL`; forwards the bearer token; caches each document 10 minutes (per URL, language, anonymous or signed in); reaches the kernel through `NUXT_ZOO_INTERNAL_BASEURL`, then the public URL, then the origin of `SUBSCRIBERURL` |
| every response | [`server/middleware/csp.ts`](../server/middleware/csp.ts) | `Content-Security-Policy` built from `config/csp.json` ([`server/utils/csp.ts`](../server/utils/csp.ts), [`cspConfig.ts`](../server/utils/cspConfig.ts)) |

## Authentication

1. *Authenticate* calls `signIn('keycloak')`: the browser goes to the issuer's authorization
   endpoint, found in `<issuer>/.well-known/openid-configuration` (scopes
   `openid profile email`, `prompt=login`).
2. Back on `/api/auth/callback/keycloak`, the UI server exchanges the code and keeps the access,
   refresh and ID tokens in the session, a JWT stored in a cookie encrypted with
   `NUXT_AUTH_SECRET`.
3. [`plugins/auth.js`](../plugins/auth.js) reads the session, fetches `/api/token` and fills the
   Pinia store [`stores/auth.ts`](../stores/auth.ts). `useOgcApiServer` takes the bearer token
   from that store.
4. Refresh: on the server, the `jwt` callback renews the access token with the refresh token
   when it expires within 30 s, each time the session is read. In the browser, the plugin
   schedules a refresh shortly before expiry, and `apiFetch` asks for one
   (`$refreshAuthToken`) before sending a request with an expired token.
5. When the refresh fails (SSO session over), the server drops the tokens and flags the session
   with `RefreshAccessTokenError`; the store is marked as expired and the header shows
   *Session expired* with the sign-in button.
6. Logout ([`pages/logout.vue`](../pages/logout.vue)) closes the nuxt-auth session, then calls the
   issuer's logout endpoint with `id_token_hint`.

When `NUXT_OIDC_ISSUER`, `NUXT_OIDC_CLIENT_ID` and `NUXT_OIDC_CLIENT_SECRET` are not all set, no
provider is registered and the UI works anonymously.

The provider id is `keycloak`, and three URLs follow the Keycloak layout instead of the
discovery document: the token refresh (`<issuer>/protocol/openid-connect/token`), the logout
(`<issuer>/protocol/openid-connect/logout`) and the account page (`<issuer>/account/`). Another
OpenID Connect provider needs these three adapted.

## Configuration: build time and run time

[`nuxt.config.ts`](../nuxt.config.ts) copies the environment variables into
`runtimeConfig.public`, which is sent to the browser. That copy happens **when the application
is built** (or when `nuxt dev` starts), from the environment and the `.env` file. A built server
replaces those values at start-up only from variables named `NUXT_PUBLIC_<KEY>`, e.g.
`NUXT_PUBLIC_NUXT_ZOO_BASEURL`. The server-side code (login, `/api/openapi`, CSP file) reads the
plain names from its environment at start-up.

So `npm run dev` and a local build only need the plain names in `.env`, while the Docker image,
built without `.env`, needs both forms for the public variables. The Helm chart sets both. The
list of variables and their two forms is in
[configuration.md](configuration.md#how-the-variables-are-read).

## Front end

- [`app.vue`](../app.vue) renders the loading bar, the layout chosen in the settings and the
  help-mode layer, and keeps the theme and Quasar's language pack in step with the settings.
- **Layouts**: `Default` ([`layouts/Default.vue`](../layouts/Default.vue), white header) and
  `quasar` ([`layouts/quasar.vue`](../layouts/quasar.vue), coloured header), each with its header
  and footer under [`components/layout/`](../components/layout). The choice is stored in the
  `selected_layout` cookie by [`stores/layout.ts`](../stores/layout.ts); `app.vue` maps the name
  to the component. Both headers build the same tabs from the landing page.
- **Settings menu** ([`SettingsMenu.vue`](../components/layout/shared/SettingsMenu.vue)):
  language, dark mode and layout, shared by both headers.
- **Languages**: [@nuxtjs/i18n](https://i18n.nuxtjs.org) with the `no_prefix` strategy (URLs do
  not change with the language), `en-US` and `fr-FR` loaded lazily from
  [`i18n/locales/`](../i18n/locales). The keys are the English sentences themselves
  (`t('Deploy process')`). The language is stored in the `i18n_redirected` cookie (first visit:
  the browser language), and changing it reloads the page. It is also sent to the server as
  `Accept-Language`.
- **Theme**: the `dark_mode` cookie (`1` or `0`) or `?theme=dark|light`; without either, the
  system setting. [`plugins/00.quasar-theme.ts`](../plugins/00.quasar-theme.ts) sets Quasar's
  dark mode before rendering, so the server-rendered page already has the right theme. Brand
  colours are in [`quasar.config.ts`](../quasar.config.ts).
- **Help mode**: the `?` button shows the `data-help` text of the control under the pointer
  ([`components/help/`](../components/help), [`helpMode.ts`](../composables/utils/helpMode.ts)).
- **Maps** use OpenLayers through vue3-openlayers (client-only plugin); projection definitions
  come from `epsg.io`. **CWL graphs** are drawn by cwl-svg and cwlts in
  [`CwlGraph.vue`](../components/common/CwlGraph.vue).

## Build

- `npm run build` (`nuxt build`) produces `.output/`: `.output/public` (static assets) and
  `.output/server/index.mjs`, a standalone Node server with the dependencies it uses copied into
  `.output/server/node_modules`. Running it needs nothing else: `node .output/server/index.mjs`,
  listening on `HOST`/`PORT` (or `NITRO_HOST`/`NITRO_PORT`).
- `npm install` runs `nuxt prepare` (`postinstall`), which generates `.nuxt/` (types, aliases).
- `nuxt dev` and `nuxt build` load `.env`: its values become the defaults of the build (see
  above). `.dockerignore` keeps `.env` out of the image for that reason.
- Workarounds in [`nuxt.config.ts`](../nuxt.config.ts):
  - `vite.optimizeDeps.include` lists the CommonJS modules of cwl-svg and cwlts, so that Vite
    pre-bundles them for the dev server.
  - `nitro.alias` and `nitro.externals.traceInclude` point `next-auth/core` to
    [`server/shims/next-auth-core.mjs`](../server/shims/next-auth-core.mjs): @sidebase/nuxt-auth
    0.9 imports that subpath, which next-auth no longer exports since 4.22, and the patched
    4.24.x releases are needed for security advisories.
  - `app.vue` imports Quasar's language packs with their `.js` extension, which the production
    build needs.

### Docker image

[`Dockerfile.nuxt`](../Dockerfile.nuxt) has two stages: `node:22-bookworm-slim` installs every
dependency and runs `npm run build`, then a second `node:22-bookworm-slim` stage applies the
Debian security updates, removes npm, npx and corepack, and copies `.output/` and `config/`
(the default CSP file). It runs `node .output/server/index.mjs` as the `node` user on port 3000.

### Continuous integration

| Workflow | When | What |
|----------|------|------|
| [`test.yml`](../.github/workflows/test.yml) | push and pull request on `main` and `develop`, release | Node 22, `npm install`, downloads the `.cwl` files of three repositories into `tests/fixtures`, `npm run test` |
| [`vulnerabilities.yml`](../.github/workflows/vulnerabilities.yml) | push on `main` and `develop`, any pull request, release | Trivy scans of the sources and of the image built from `Dockerfile.nuxt`; the scan of the sources is also uploaded to GitHub code scanning (SARIF) |
| [`docker-multiarch.yml`](../.github/workflows/docker-multiarch.yml) | release published | builds `Dockerfile.nuxt` for `linux/amd64` and `linux/arm64` and pushes `zooproject/nuxt-client:<tag>` and `:latest` |
