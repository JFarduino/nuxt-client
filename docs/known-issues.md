# Known server-side issues

Problems found while exercising every page of the UI against a local ZOO-Project DRU stack
(chart `zoo-project-dru` 0.10.9, kernel 2.1.1-dev, November 2026). They belong to the kernel
or to the CWL runner, not to this client; the UI works around the ones it can. Each entry
gives a reproduction so that it can be reported upstream.

## Jobs

### A CWL job never leaves `running` when the subscriber block is sent twice

**Symptom.** A job of a deployed CWL process reaches `progress: 100`, message
`execution successful`, the stage-out is done and the results file exists, but the `services`
row keeps `fstate = Running`, `end_time` stays empty, the API answers `running` forever and
`GET /jobs/{id}/results` returns `404 ResultNotReady`.

**Trigger.** The execute request carries the subscriber URIs **both** at the top level
(`subscriber`, as in OGC API - Processes) and under `executionOptions.subscriber`. Seven runs
of the same process: both blocks present → stuck (2/2); only one of them, or none → `Succeeded`
(5/5). Built-in Python services (`echo`) are not affected.

```bash
# stuck
curl -X POST $API/processes/hello-jules/execution -H 'Content-Type: application/json' \
  -H 'Prefer: respond-async' -d '{"inputs":{"name":"x"},
  "subscriber":{"successUri":"http://zoo-project-dru-service/cgi-bin/publish.py?jobid=J&type=success",
                "inProgressUri":"http://zoo-project-dru-service/cgi-bin/publish.py?jobid=J&type=inProgress",
                "failedUri":"http://zoo-project-dru-service/cgi-bin/publish.py?jobid=J&type=failed"},
  "executionOptions":{"subscriber":{"successUri":"...","inProgressUri":"...","failedUri":"..."}}}'
```

The forked FPM worker exits without going through `recordResponse` (`zoo_service_loader.c`,
end of `runAsyncRequest`); the callback threads live in `service_callback.c`. The UI now sends
the standard `subscriber` block only.

### A failing CWL tool hides its error behind `KeyError: 'service_logs'`

When the tool exits with a non-zero code the job ends `failed` with a Python traceback instead
of the tool's message: `zoo_template_common/common_execution_handler.py`, line 231,
`self.conf["service_logs"]["length"] = str(cindex)` raises because no `service_logs` section
exists. No log link is published, and the job namespace (`<process>-<jobid>`) with its pods in
`Error` is not cleaned up.

### `GET /jobs/{id}/results` of a failed job answers 200

The body is an exception document (`NoApplicableCode`) but the status code is `200` instead of
an error code. The UI recognises exception documents and shows them as errors.

### The jobs list has no order

`GET /jobs` returns the rows in insertion order (oldest first) and ignores any sort parameter,
so clients paginating from `skip=0` show the oldest jobs first. The UI reads the end of the list
for its first page.

## Execution

### Synchronous responses with several outputs lack the CORS headers

`POST /processes/echo/execution` with `Prefer: respond-sync` and more than one output returns a
`multipart/related` body **without** `Access-Control-Allow-Origin` (the `X-Powered-By` headers
are missing too), so browsers block the response. With a single output, or with
`"response": "document"`, the headers are present. The UI requests `response: document` for
synchronous runs.

### `response: document` fails on empty outputs

Requesting an output whose value is empty (for instance `c` of `echo` when no `c` input was
given) with `"response": "document"` answers `400 InvalidParameterValue — ZOO-Kernel cannot
parse your POST data: None`, although the request is valid; the `raw` response returns `NULL`
for that output. The UI lets the user choose the outputs and, by default, does not request an
output named like a disabled optional input.

### Cosmetic

- Status line `HTTP/1.1 200 OK;` (trailing semicolon) on `response: raw` answers.
- A failing synchronous execution answers `500 Not Implemented` (reason phrase of a different
  status code).
- French kernel message: « Le noyau ZOO-Kernel a exécuter votre service avec succès ! »
  (« a exécuté »).

## Added on 2026-11-18 (second test campaign)

### Asynchronous CWL job stuck in `running` when the full response document is requested (blocking)

Asking for the response document on an asynchronous CWL (DRU) execution, either with
`"response": "document"` in the body or with `Prefer: respond-async;return=representation`,
makes the FPM worker crash right after the Python service succeeded: the job's
`<process>_final_<id>.json` holds `Status: 500 Not Implemented ... receiving signal 11 = SIGSEGV`,
the response file stays empty, `services.fstate` stays `Running` with no `end_time`, and
`/jobs/{id}/results` answers `404 ResultNotReady` forever. Reproduced 5 times (anonymous and
user namespace, with and without `subscriber`, after an FPM restart); the same request without
`response` or with `response: raw` succeeds. This is the actual cause of the "stuck job" noted
on 2026-11-17 (the duplicated `subscriber` was a coincidence). The UI no longer sends
`return=representation` for asynchronous runs.

```bash
curl -s -X POST http://localhost:8080/ogc-api/processes/hello-jules/execution \
  -H 'Content-Type: application/json' -H 'Prefer: respond-async' \
  -d '{"inputs":{"name":"x"},"outputs":{"results":{"transmissionMode":"reference"}},"response":"document"}'
# -> status stays "running" (progress 100, message "execution successful")
```

### Dismissing a running job re-executes it and blocks the worker (major)

`DELETE /jobs/{id}` on a running job kills the FPM consumer; its unacknowledged RabbitMQ message
goes back to `messages_ready` and the respawned consumer runs the (already deleted) job again.
With the effective one-worker pool, every later job waits for that invisible re-execution:
`echo` with `pause=1` measured at 31 s, 81 s, 84 s and 88 s after a dismiss (4 s otherwise).
`rabbitmqctl purge_queue zoo_service_queue` only drops the `ready` messages.

### About one second per OGC API request (medium)

Every OGC API request (landing page, `/conformance`, `/processes`, `/jobs`...) takes 0.9-1 s
while the WPS `GetCapabilities` answers in 0.2 s: the `securityIn` hook (`has_jwt_service=true`)
imports `jwt`, `redis` and `requests` on each request (about 680 ms of Python imports measured
in the kernel pod, on an emulated amd64 platform). The whole UI pays it on every call.

### Internal `cwl_pack` listed as a process (minor)

`cwl_pack` is the hook used by the multipart/related deployment (it reads `conf["cwl-parts"]`)
but it is listed in `/processes`; executed from the UI it fails with `500 No message provided`
(sync) or a `failed` job (async).

### Deleted job still listed right after the DELETE (minor)

Right after `DELETE /jobs/{id}` returns, `/jobs` may still list the job once; the UI now removes
the deleted rows itself and refreshes the list a moment later.

### Deleting finished jobs goes through the worker queue (medium)

`DELETE /jobs/{id}` on a finished job answers `200` and publishes a message in
`zoo_service_queue`; the worker picks these messages at its polling pace (about one every
20-30 s). Deleting 13 jobs in a row left 13 messages in the queue; an `echo` job with `pause=1`
submitted behind 8 of them completed after 284 s.

## Added on 2026-11-19

### `GET /processes/{id}/package` answers 406 for processes deployed anonymously (medium)

With `Accept: application/cwl+yaml` (or any `application/cwl*` value) the kernel looks for
`<processId>.cwl` next to `main.cfg`, then in the services namespace folder
(`searchForFile`, `service_json.c`). For the anonymous namespace `getServicesNamespacePath`
maps the namespace to the `main.cfg` folder itself (`/usr/lib/cgi-bin`), where no package copy
is ever written, so every anonymous process answers `406 NotAcceptable` ("The resource is not
available in the requested encoding") although its package exists at
`/opt/zooservices_user/anonymous/<processId>/app-package.cwl`. In a user namespace the kernel
keeps a copy at `/opt/zooservices_user/<user>/<processId>.cwl` after the deployment and the
same request answers `200`. The UI shows its "package not available" message in that case.

```bash
curl -s -o /dev/null -w '%{http_code}\n' -H 'Accept: application/cwl+yaml' \
  http://localhost:8080/ogc-api/processes/hello-jules/package          # 406
curl -s -o /dev/null -w '%{http_code}\n' -H 'Accept: application/cwl+yaml' \
  http://localhost:8080/jules/ogc-api/processes/hello-jules/package    # 200 (even anonymously)
```

## Added on 2026-11-20 (third test campaign, after the dependency upgrades)

### Packed `$graph` documents are rejected by `POST /processes` (minor)

A CWL document in packed form (`$graph` with the `Workflow` and its `CommandLineTool`s) sent
with `Content-Type: application/cwl+yaml` answers `400 WorkflowNotFound` with the detail
`Value is a array, but valid type for this field is an object` repeated five times, whatever
the identifier of the workflow (`main`, `#main` or a custom one). The same workflow with the
tool inlined in the step's `run` is accepted (`201`). The kernel itself stores every package in
packed form (`app-package.cwl` of `hello-jules`) and the multipart/related deployment builds a
packed document, so only the direct upload of a packed file is refused. The UI deploy dialog
shows the server message; `cwltool --pack` users have to unpack their document first.
Naming the workflow in the `w` query parameter works around it (`POST /processes?w=<workflow id>`
answered `201` for a packed `helloworld_pipeline` on 2026-11-24); the deploy dialog sends it
when it detects the identifier.

```bash
curl -s -X POST http://localhost:8080/ogc-api/processes -H 'Content-Type: application/cwl+yaml' \
  -H 'Accept: application/json' --data-binary @packed.cwl -w '%{http_code}\n'      # 400
```

### `GET /ogc-api/?f=json` answers 400 (minor)

The landing page refuses the `f=json` query parameter (`400 BadRequest`, "The resource is
not available") while `/ogc-api/` with `Accept: application/json` answers `200` and the other
routes (`/conformance`, `/jobs`, `/jobs/{id}`...) accept `f=json`. The UI's landing JSON page
sent `f=json` and showed the error; it now relies on the `Accept` header only.

```bash
curl -s -o /dev/null -w '%{http_code}\n' -H 'Accept: application/json' http://localhost:8080/ogc-api/          # 200
curl -s -o /dev/null -w '%{http_code}\n' -H 'Accept: application/json' 'http://localhost:8080/ogc-api/?f=json' # 400
```

## Added on 2026-11-24

### Tool log links answer 500 when the process identifier contains `_` (medium)

The `related` links of a CWL job ("Tool log step_x.log") point to
`<tmpUrl>/<process identifier>-<job id>/<log>`, but the runner copies the logs into its working
directory, named after the job's Kubernetes namespace: `_` becomes `-` and the name is cut to 63
characters. For `helloworld_pipeline` the links use `helloworld_pipeline-<job id>` while the
files are in `helloworld-pipeline-<job id>`, so every log answers `500` ("Unable to access the
file"). The UI shows the server error in the *Logs* panel. The URL is built in
`CommonExecutionHandler.handle_outputs()` of zoo-template-common (0.1.8, also on `main`);
building it from the real location of each file fixes it:
`os.path.join(tmpUrl, os.path.relpath(os.path.abspath(tool_log), conf["main"]["tmpPath"]))`.
Jobs already run keep the wrong URLs in `<job id>_logs.cfg`.

```bash
# job of helloworld_pipeline: the published link, then the real folder
curl -s -o /dev/null -w '%{http_code}\n' http://localhost:8080/<user>/temp/helloworld_pipeline-<job id>/step_2stac.log   # 500
curl -s -o /dev/null -w '%{http_code}\n' http://localhost:8080/<user>/temp/helloworld-pipeline-<job id>/step_2stac.log   # 200
```

### Empty process description replaced by the translation header in French (minor)

A process deployed without CWL `doc` has an empty description. With `Accept-Language: fr-FR`
the kernel returns the header of its French message catalog instead (`Project-Id-Version:
ZOO-Kernel Internationalization ...`), shown as is in the processes list and the metadata
panel: `service_json.c` passes the value to `gettext`, which returns the catalog header for an
empty string. In English the description stays empty. Translating only non-empty values fixes it.

```bash
curl -s -H 'Accept: application/json' -H 'Accept-Language: fr-FR' \
  http://localhost:8080/ogc-api/processes/helloworld_pipeline | jq -r .description | head -1
# Project-Id-Version: ZOO-Kernel Internationalization
```

## Added on 2026-11-25

### A process listed twice in a user's process list (minor)

`GET /<user>/ogc-api/processes` can list the same process twice, as two identical entries
(same identifier, same `href`): on 2026-11-25 the list of a local test user held
`helloworld_pipeline` twice, while the anonymous list held it once. With the
identifier as row key the processes table showed two rows, and unfolding one unfolded the other
too. The UI now keeps the first entry of each identifier; the cause on the server side (how the
user's processes and the shared ones are merged) is not identified yet.

```bash
curl -s -H 'Accept: application/json' 'http://localhost:8080/<user>/ogc-api/processes?limit=100' \
  | jq -r '.processes[].id' | sort | uniq -d
# helloworld_pipeline
```

## Added on 2026-11-29

### Every deployment error reads `file not found` in a user namespace (medium)

`POST /<user>/ogc-api/processes` and `PUT /<user>/ogc-api/processes/{id}` answer
`400 WorkflowNotFound` with the detail `file not found` whatever went wrong (a page instead of
a CWL file, a `w` that names no Workflow of the package, a replacement package without the
Workflow `{id}`, a package the CWL parser refuses). The same requests on `/ogc-api/` (global
namespace) give the real message. `DeployProcess` sets the right message; the kernel then runs
the `securityOut` filter, and `fetchService()` looks for it in the user's folder first
(`search_path=true`): `readServiceFile()` fails there and writes `file not found` into
`lenv.message`, the lookup in `/usr/lib/cgi-bin` succeeds, and the exception is printed with
the overwritten message. Seen with chart 0.12.0 (image built from `main` at 9835b2a); a kernel
patch that restores the message when the fallback lookup succeeds was tested on the local
stack (a page instead of a CWL file, a refused package and a replacement without the Workflow then give their own message). The UI now checks the Workflow
identifier before sending and adds a hint to a `file not found` answer. Kernel fix proposed
upstream: [ZOO-Project/ZOO-Project#175](https://github.com/ZOO-Project/ZOO-Project/pull/175).

```bash
curl -s -X POST 'http://localhost:8080/<user>/ogc-api/processes?w=pattern-11' \
  -H 'Content-Type: application/ogcapppkg+json' -H 'Accept: application/json' \
  -d '{"executionUnit":{"href":"https://raw.githubusercontent.com/eoap/application-package-patterns/refs/heads/main/cwl-workflow/pattern-1.cwl","type":"application/cwl+yaml"}}'
# {"title":"WorkflowNotFound",...,"detail":"file not found"}
# same request on /ogc-api/processes: "Value is a array, but valid type for this field is an object." (x5)
```

### The `main` version of `pattern-1` cannot be deployed (minor)

`cwl-workflow/pattern-1.cwl` on the `main` branch of `eoap/application-package-patterns`
(CWL v1.2, `s:softwareVersion` 2.0.0) is refused by every deployment route, with or without
`w=pattern-1`: `cwl_loader` 0.28.0 / `cwl_utils` 0.47 raise `Value is a array, but valid type
for this field is an object.` five times while parsing the `$graph` (removing the schema.org
metadata, the `SchemaDefRequirement`s, the input defaults or the map forms does not change it;
cause not identified). The release asset
`https://github.com/eoap/application-package-patterns/releases/download/0.3.0/pattern-1.0.3.0.cwl`
(CWL v1.0, upgraded on load) deploys, without `w` too (`201` on 2026-11-29).

