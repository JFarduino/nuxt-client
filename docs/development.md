# Development

How the application works (the OGC API resources it relies on, the request and login flows,
the build) is described in [architecture.md](architecture.md); this page covers the commands and
the conventions for changing it.

## Prerequisites

- Node.js 22 or later (`engines` in `package.json`; the Docker image and the CI use Node 22),
  npm.
- An OGC API - Processes server to talk to. The easiest is the ZOO-Project skaffold stack
  (`skaffold dev -p hostpath,webui` in the ZOO-Project repository) which exposes the API on
  `http://localhost:8080` and `websocketd` on `ws://localhost:8888`.

## Setup

```bash
npm install          # also runs `nuxt prepare`, which generates .nuxt/
cp env_sample .env
```

`env_sample` is set for a local anonymous server (the skaffold stack above). To test the login,
uncomment the `NUXT_OIDC_*` variables; the identity provider must allow the redirect URI
`http://localhost:3000/api/auth/callback/keycloak`.

`nuxt dev` and `nuxt build` read `.env` and build its values into the application: the plain
names are enough here. A server built elsewhere, such as the Docker image, needs the
`NUXT_PUBLIC_*` names too, see [configuration.md](configuration.md#how-the-variables-are-read).

## Commands

```bash
npm run dev            # http://localhost:3000 with hot reload (use --port to change it)
npm run test           # vitest in watch mode; `npx vitest run` runs the tests once
npm run build          # production build in .output/
node .output/server/index.mjs    # run the build (honours HOST / PORT)
npx nuxi preview       # same, loading .env
```

`tests/metadata.test.ts` runs on the `.cwl` files of `tests/fixtures/`, which are not committed:
the CI downloads them (see the *Download CWL files* step of
[`.github/workflows/test.yml`](../.github/workflows/test.yml)), and the test is skipped when the
folder holds none.

## Project layout

```
app.vue                root component: loading bar, layout chosen in the settings, help-mode layer
error.vue              404 / 500 page
nuxt.config.ts         modules, runtimeConfig, i18n, auth, build workarounds
quasar.config.ts       Quasar plugins, brand colours, icon sets
pages/                 one file per route
  index.vue            home: landing page links, OpenAPI info, capability badges
  processes/           list, deploy / replace / undeploy dialog, process page (execution form)
  jobs/                list, job page
  conformance.vue, ogc-api.vue, swagger.vue, logout.vue
  all.vue              placeholder, not linked
layouts/               Default.vue, quasar.vue
components/
  common/              CwlGraph (cwl-svg), GeoPreview (OpenLayers), JsonBlock, CopyButton,
                       ConformanceBadges, LoadingBar
  processes/           ProcessPreview, ProcessMetadataPanel, MetadataValue
  jobs/                JobStatusChip, JobResultsPanel, JobLinksList
  layout/              headers and footers of the two layouts, shared/SettingsMenu
  help/                help mode (HelpModeLayer, HelpModeButton, HelpDialog) and page help texts
  modal/               AppDialog
  SwaggerUI.vue        Swagger UI wrapper
  catalogue/           not used by any page (older catalogue prototype)
composables/
  useOgcApiServer.ts   API root resolution, auth headers, readiness, apiFetch()
  useJobsApi.ts        /jobs endpoints
  useGlobalLoading.ts  loading bar shared by navigation and API calls
  useHelpMode.ts       help mode state
  utils/               pure helpers, most with a unit test: jobs, ogcError, auth, cwl, cwlGraph,
                       processMetadata, metadataParser, helpMode, ids, theme; useLandingLinks
                       (navigation tabs from the landing page)
server/
  api/auth/[...].ts    @sidebase/nuxt-auth handler (OIDC provider, token refresh)
  api/token.get.ts     tokens of the session, for the browser
  api/openapi.get.ts   bundles the server's OpenAPI document (external $ref) for Swagger UI
  middleware/csp.ts    Content-Security-Policy header (utils/csp.ts, utils/cspConfig.ts)
  shims/               next-auth/core shim, see architecture.md
stores/                auth.ts (token, user, session expiry), layout.ts (selected layout),
                       catalogue.ts (used by components/catalogue only)
plugins/               00.quasar-theme.ts (dark mode before rendering), auth.js (session ->
                       store, token refresh), quasar-config.client.js (brand colours as CSS
                       variables), vue3-openlayers.client.js
i18n/locales/          en.json, fr.json
config/csp.json        default Content-Security-Policy, read at run time
tests/                 vitest unit tests
docs/                  this documentation; docs/images holds the README screenshots
```

`index.html` (root) and `public/config.yaml` are ZOO-Project files (a kernel HTML template and an
OpenAPI configuration) that Nuxt does not use; `public/config.yaml` is still served as
`/config.yaml`.

## Adding a page

- Create the `.vue` file under `pages/`, use `useOgcApiServer()` / `useJobsApi()` for requests
  and `await waitUntilReady()` before the first call.
- The header tabs come from the server's landing page (see
  [architecture.md](architecture.md#landing-page-)): a page the server does not advertise needs
  its tab added to both headers.
- Give every control a `data-help` text for the help mode, and the tab a help text in
  `navHelpText()` ([`helpMode.ts`](../composables/utils/helpMode.ts)).
- Prefer the shared components (`JsonBlock`, `CopyButton`, `JobStatusChip`...) over ad-hoc
  markup; keep pure logic in `composables/utils/` with a unit test.

## Translations

Every label goes through `t('English text')`: the keys of
[`i18n/locales/`](../i18n/locales) are the English sentences. For a new label, add the key to
`en.json` (same text as value) and its translation to `fr.json`. Quasar's own texts (table
pagination, dialog buttons) follow the UI language through Quasar's language packs, set in
`app.vue`.

To add a language, add the file under `i18n/locales/`, declare it in `i18n.locales` of
`nuxt.config.ts` and in the options of `SettingsMenu.vue`, and map it to a Quasar language pack in
`app.vue`.

## Layouts

`app.vue` picks the layout component from the name stored in the `selected_layout` cookie
(`stores/layout.ts`): `Default` → `layouts/Default.vue`, `quasar` → `layouts/quasar.vue`. Each
layout has its header and footer under `components/layout/<name>/` and renders `<NuxtPage />`
inside `<q-page-container>`. To add a layout, create these files, add it to the map in `app.vue`
and to the options of `SettingsMenu.vue`, and include `SettingsMenu` in its header.

## Docker image

```bash
docker build -f Dockerfile.nuxt -t zooproject/nuxt-client:dev .
docker run --rm -p 3000:3000 --env-file ~/webui.env zooproject/nuxt-client:dev
```

The image is built without `.env`: write the environment file as shown in
[configuration.md](configuration.md#how-the-variables-are-read), and keep it out of the
repository since it holds secrets. The image and the release
workflow are described in [architecture.md](architecture.md#docker-image).
