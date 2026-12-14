import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { inputKey, layoutProvenance, stepKey } from '../composables/utils/provenance'
import {
  PROV_FORMATS,
  activityName,
  childRuns,
  declaresProvenance,
  engineOffset,
  isProvJson,
  isSecretName,
  jobActivity,
  maskSecrets,
  nestedDocuments,
  part5Level,
  provDocumentNames,
  provStore,
  provTime,
  recordsSteps,
  rootRun,
  runTrail,
  sameOrigin,
  secretValues
} from '../composables/utils/provPart5'

/*
 * tests/data/part5: the PROV-JSON documents of a CWLProv research object written by
 * `cwltool --provenance` for a copy of the Water Bodies workflow (the case of the OGC OSPD 2026
 * report, Annex E.2.3): a wrapping workflow (the Application `app` and `stage_out_0`), the
 * Application (the scattered sub-workflow `node_water_bodies`, then `node_stac`), and the
 * sub-workflow (`node_crop` scattered over the bands, `node_normalized_difference`, `node_otsu`),
 * in two documents for the two iterations. The main document was completed like ZOO-Project-DRU
 * does (Listing E.2): job activity, process entity, server agents. The S3 credentials of the
 * stage-out are fake ones.
 */
const dir = path.join(__dirname, 'data', 'part5')
const read = (name: string) => JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8'))
const main = read('primary.cwlprov.json')
const nested = fs
  .readdirSync(dir)
  .filter((name) => name.startsWith('workflow_'))
  .sort()
  .map(read)

const JOB_ID = '7b0e1f3a-d6a1-11f1-9c2e-42a3136c8e64'
const job = { jobID: JOB_ID, processID: 'water-bodies', status: 'successful' }
const APP = 'id:bfcda496-ff0b-49dd-9939-cdaae7a4c6c3'
const DETECT = 'id:415753aa-4637-418d-8ed1-ea84172057d7'

const store = () => provStore([main, ...nested])
const edgesOf = (prov: { edges: Array<{ from: string; to: string }> }) => prov.edges.map((edge) => `${edge.from} > ${edge.to}`)

describe('Part 5 documents', () => {
  it('finds the conformance class of Part 5, spelled with http or https', () => {
    expect(declaresProvenance(['http://www.opengis.net/spec/ogcapi-processes-5/1.0/conf/provenance'])).toBe(true)
    expect(declaresProvenance(['https://www.opengis.net/spec/ogcapi-processes-5/1.0/conf/job-prov'])).toBe(true)
    expect(declaresProvenance(['http://www.opengis.net/spec/ogcapi-processes-1/1.0/conf/core'])).toBe(false)
    expect(declaresProvenance(undefined)).toBe(false)
  })

  it('recognises PROV-JSON', () => {
    expect(isProvJson(main)).toBe(true)
    expect(isProvJson({ type: 'process', detail: 'no provenance' })).toBe(false)
    expect(isProvJson('text')).toBe(false)
  })

  it('names the nested documents after their file in the research object', () => {
    expect(nestedDocuments(provStore([main]))).toEqual([{ name: 'workflow_20app.bfcda496-ff0b-49dd-9939-cdaae7a4c6c3.cwlprov' }])
    // The two documents of the scattered sub-workflow, each listed in six serialisations.
    expect(nestedDocuments(store(), DETECT).map((doc) => doc.name)).toEqual([
      'workflow_20node_water_bodies.415753aa-4637-418d-8ed1-ea84172057d7.cwlprov',
      'workflow_20node_water_bodies_2.415753aa-4637-418d-8ed1-ea84172057d7.cwlprov'
    ])
    const linked = provStore([
      {
        activity: {
          'id:a': {
            'prov:has_provenance': [
              'https://zoo.example.org/ogc-api/jobs/x/prov/sub.cwlprov.ttl',
              'https://zoo.example.org/ogc-api/jobs/x/prov/sub.cwlprov.json'
            ]
          }
        }
      }
    ])
    expect(nestedDocuments(linked)).toEqual([{ name: 'sub.cwlprov', href: 'https://zoo.example.org/ogc-api/jobs/x/prov/sub.cwlprov.json' }])
  })

  it('asks for a nested document by its name without .cwlprov first, like ZOO-Project-DRU documents it', () => {
    expect(provDocumentNames('workflow_20app.9c4f8bbe.cwlprov')).toEqual([
      'workflow_20app.9c4f8bbe',
      'workflow_20app.9c4f8bbe.cwlprov',
      'workflow_20app.9c4f8bbe.cwlprov.json'
    ])
    expect(provDocumentNames('sub')).toEqual(['sub', 'sub.json'])
  })

  it('only follows the links that go to the server of the API', () => {
    const api = 'https://zoo.example.org/ogc-api/'
    expect(sameOrigin('https://zoo.example.org/ogc-api/jobs/x/prov/sub', api)).toBe(true)
    expect(sameOrigin('https://zoo.example.org.evil.example/prov/sub', api)).toBe(false)
    expect(sameOrigin('http://zoo.example.org/prov/sub', api)).toBe(false)
    expect(sameOrigin('arcp://uuid,x/metadata/provenance/sub', api)).toBe(false)
  })

  it('asks for one media type per request, the one of Part 5 first', () => {
    expect(Object.fromEntries(PROV_FORMATS.map((format) => [format.id, format.accept[0]]))).toEqual({
      json: 'application/json',
      jsonld: 'application/ld+json',
      xml: 'application/provenance+xml',
      provn: 'text/provenance-notation',
      ttl: 'text/turtle',
      nt: 'application/n-triples'
    })
    for (const format of PROV_FORMATS) for (const type of format.accept) expect(type).toMatch(/^[a-z]+\/[a-z+-]+$/)
  })

  it('reads the times of the engine as UTC, or with the offset of its clock', () => {
    expect(provTime('2026-09-28T12:53:28.254158', -4 * 3600_000)).toBe('2026-09-28T16:53:28.254Z')
    expect(provTime('2026-09-28T16:53:26.705+00:00', -4 * 3600_000)).toBe('2026-09-28T16:53:26.705+00:00')
    expect(provTime('2026-12-11T13:44:25.132712')).toBe('2026-12-11T13:44:25.132712Z')
    expect(provTime('2026-12-11T13:44:03.44+00:00')).toBe('2026-12-11T13:44:03.44+00:00')
    expect(provTime('not a time')).toBeUndefined()
  })

  it('finds the run of the main workflow, the job activity and the levels', () => {
    const merged = store()
    const root = rootRun(merged) as string
    expect(activityName(merged, root)).toBe('main')
    expect(jobActivity(merged, JOB_ID)).toBe(`id:${JOB_ID}`)
    expect(childRuns(merged, root).map((id) => activityName(merged, id))).toEqual(['app', 'stage_out_0'])
    expect(runTrail(merged, root, DETECT)).toEqual([root, APP, DETECT])
  })
})

describe('engineOffset', () => {
  const run = (start: string, jobActivityTimes?: [string, string]) =>
    provStore([
      {
        activity: {
          'id:run': { 'prov:type': 'wfprov:WorkflowRun', 'prov:startTime': start },
          ...(jobActivityTimes ? { 'id:job-1': { 'prov:startTime': jobActivityTimes[0], 'prov:endTime': jobActivityTimes[1] } } : {})
        }
      }
    ])
  const hours = (value: number) => value * 3600_000

  it('is zero for an engine in UTC (the times of Listing E.2, ZOO-Project-DRU)', () => {
    const merged = run('2026-10-14T13:28:49.969635', ['2026-10-14T13:28:27.440000+00:00', '2026-10-14T13:34:42.183971+00:00'])
    expect(engineOffset(merged, { jobID: 'job-1' })).toBe(0)
    expect(engineOffset(store(), job)).toBe(0)
  })

  it('is deduced from the times of the job for an engine in local time', () => {
    const times = { started: '2026-09-28T16:53:26.705Z', finished: '2026-09-28T17:03:20Z' }
    expect(engineOffset(run('2026-09-28T12:53:28.254158'), times)).toBe(hours(-4))
    expect(engineOffset(run('2026-09-28T18:53:28'), times)).toBe(hours(2))
    expect(engineOffset(run('2026-09-28T22:23:28'), times)).toBe(hours(5.5))
    // The workflow waited 40 minutes in the queue of a job that ran for hours.
    expect(engineOffset(run('2026-09-28T13:33:00'), { started: '2026-09-28T16:53:00Z', finished: '2026-09-28T22:00:00Z' })).toBe(hours(-4))
  })

  it('is zero when the times of the job do not tell', () => {
    expect(engineOffset(run('2026-09-28T12:53:28'), {})).toBe(0)
    expect(engineOffset(run('2026-09-28T12:53:28+02:00'), { started: '2026-01-01T00:00:00Z' })).toBe(0)
    expect(engineOffset(run('2026-09-20T12:53:28'), { started: '2026-09-28T16:53:26Z', finished: '2026-09-28T17:03:20Z' })).toBe(0)
  })
})

describe('part5Level, documents with less detail', () => {
  // The minimal document of Part 5: the job, what it used and generated, without any workflow.
  const simple = {
    activity: { 'job:run': { 'prov:type': { $: 'wfprov:ProcessRun', type: 'xsd:QName' }, 'prov:label': 'Execution of the echo process' } },
    entity: { 'job:inputs/message': { 'prov:value': 'hello' }, 'job:results/output': { 'prov:value': 'https://zoo.example.org/out.txt' } },
    used: { '_:u': { 'prov:activity': 'job:run', 'prov:entity': 'job:inputs/message', 'prov:role': { $: 'input:message', type: 'xsd:QName' } } },
    wasGeneratedBy: { '_:g': { 'prov:activity': 'job:run', 'prov:entity': 'job:results/output', 'prov:role': { $: 'output:output', type: 'xsd:QName' } } },
    wasStartedBy: { '_:s': { 'prov:activity': 'job:run', 'prov:trigger': 'job:status', 'prov:time': '2026-01-15T16:46:10+00:00' } }
  }

  it('shows a process that is not a workflow as one step', () => {
    const merged = provStore([simple])
    const root = rootRun(merged) as string
    expect(root).toBe('job:run')
    const prov = part5Level(merged, root, { job: { jobID: 'x', processID: 'echo' } }, { root: true })
    expect(prov.wiring).toBe('observed')
    expect(prov.steps.map((step) => [step.id, step.start, step.subworkflow])).toEqual([['echo', '2026-01-15T16:46:10.000Z', undefined]])
    expect(edgesOf(prov)).toEqual(['input:message > step:echo', 'step:echo > result:output:output'])
  })

  // Like the document of Weaver in the OSPD 2026 report (Annex E.6.3): data for the whole run
  // only, start times without offset, a relation written backwards.
  const run = 'id:d6f937f0'
  const started = (activity: string, starter: string, time: string) => ({ 'prov:activity': activity, 'prov:starter': starter, 'prov:time': time })
  const coarse = {
    activity: {
      [run]: { 'prov:type': 'wfprov:WorkflowRun', 'prov:label': 'Run of workflow/packed.cwl#main', 'prov:startTime': '2026-09-28T12:53:28.25' },
      'id:list': { 'prov:type': 'wfprov:ProcessRun', 'prov:label': 'Run of workflow/packed.cwl#main/list' },
      'id:predict': { 'prov:type': 'wfprov:ProcessRun', 'prov:label': 'Run of workflow/packed.cwl#main/predict' }
    },
    entity: { 'data:1': { 'prov:value': '2024-05-02' }, 'id:files': { 'cwlprov:basename': 'files.txt' }, 'id:zarr': { 'cwlprov:basename': 'out.zarr' } },
    used: { '_:u': { 'prov:activity': run, 'prov:entity': 'data:1', 'prov:role': 'wf:main/date' } },
    wasGeneratedBy: {
      '_:g0': { 'prov:activity': 'data:15401f8d', 'prov:entity': run },
      '_:g1': { 'prov:activity': run, 'prov:entity': 'id:files', 'prov:role': 'wf:main/primary/files' },
      '_:g2': { 'prov:activity': run, 'prov:entity': 'id:zarr', 'prov:role': 'wf:main/primary/prediction' }
    },
    wasStartedBy: {
      '_:s1': started('id:list', run, '2026-09-28T12:53:28.80'),
      '_:s2': started('id:predict', run, '2026-09-28T12:54:12.29')
    }
  }
  const coarseJob = { jobID: 'd6f937f0', processID: 'downscaling', started: '2026-09-28T16:53:26.7Z', finished: '2026-09-28T17:03:20Z' }

  it('does not say the links are observed when the server records none for the steps', () => {
    const merged = provStore([coarse])
    expect(recordsSteps(merged, run)).toBe(false)
    expect(recordsSteps(store(), rootRun(store()) as string)).toBe(true)
    const prov = part5Level(merged, run, { job: coarseJob }, { root: true })
    expect(prov.wiring).toBe('times')
    expect(prov.steps.map((step) => step.start)).toEqual(['2026-09-28T16:53:28.800Z', '2026-09-28T16:54:12.290Z'])
    expect(edgesOf(prov)).toEqual([
      'input:date > step:list',
      'step:list > step:predict',
      'step:predict > result:output:files',
      'step:predict > result:output:prediction'
    ])
  })

  it('takes these links from the application package when there is one', () => {
    const cwl = {
      cwlVersion: 'v1.2',
      class: 'Workflow',
      id: 'downscaling',
      inputs: { date: 'string' },
      steps: {
        list: { run: 'list', in: { date: 'date' }, out: ['files'] },
        predict: { run: 'predict', in: { files: 'list/files', date: 'date' }, out: ['zarr'] }
      },
      outputs: { files: { type: 'File', outputSource: 'list/files' }, prediction: { type: 'Directory', outputSource: 'predict/zarr' } }
    }
    const prov = part5Level(provStore([coarse]), run, { job: coarseJob, cwl }, { root: true })
    expect(prov.wiring).toBe('package')
    expect(edgesOf(prov).sort()).toEqual([
      'input:date > step:list',
      'input:date > step:predict',
      'step:list > result:output:files',
      'step:list > step:predict',
      'step:predict > result:output:prediction'
    ])
  })
})

describe('part5Level', () => {
  it('gives the top level: inputs with their values, the steps and the output', () => {
    const merged = store()
    const prov = part5Level(merged, rootRun(merged) as string, { job }, { root: true })
    expect(prov.source).toBe('part5')
    expect(prov.wiring).toBe('observed')
    expect(prov.started).toBe('2026-12-11T13:44:03.440000+00:00')
    expect(prov.namespace).toBe(`water-bodies-${JOB_ID}`)
    expect(prov.steps.map((step) => [step.id, step.platform, !!step.subworkflow])).toEqual([
      ['app', false, true],
      ['stage_out_0', true, false]
    ])
    expect(prov.steps[1].image).toBe('busybox:1.36')

    const input = (id: string) => prov.inputs.find((item) => item.id === id)
    expect(input('aoi')?.value).toBe('-121.399,39.834,-120.74,40.472')
    expect(input('bands')?.values).toEqual(['green', 'nir'])
    expect(input('stac_items')?.values).toHaveLength(2)
    expect(input('aoi')?.platform).toBe(false)
    expect(input('STAGEOUT_AWS_REGION')).toMatchObject({ platform: true, secret: false, value: 'us-east-1' })

    expect(prov.results).toEqual([
      {
        key: 'result:output:stac',
        kind: 'output',
        outputId: 'stac',
        label: 'catalog.json',
        href: 's3://results/processing-results/water-bodies/catalog.json'
      }
    ])
    expect(edgesOf(prov)).toEqual(
      expect.arrayContaining([
        'input:aoi > step:app',
        'input:bands > step:app',
        'input:stac_items > step:app',
        'input:STAGEOUT_AWS_SECRET_ACCESS_KEY > step:stage_out_0',
        'step:app > step:stage_out_0',
        'step:stage_out_0 > result:output:stac'
      ])
    )
    expect(edgesOf(prov)).not.toContain('input:aoi > step:stage_out_0')
  })

  it('does not open a sub-workflow whose document could not be read', () => {
    const merged = provStore([main])
    const prov = part5Level(merged, rootRun(merged) as string, { job }, { root: true })
    expect(prov.steps.map((step) => [step.id, step.subworkflow])).toEqual([
      ['app', undefined],
      ['stage_out_0', undefined]
    ])
  })

  it('never keeps the value of a secret', () => {
    const merged = store()
    const prov = part5Level(merged, rootRun(merged) as string, { job }, { root: true })
    for (const id of ['STAGEOUT_AWS_ACCESS_KEY_ID', 'STAGEOUT_AWS_SECRET_ACCESS_KEY']) {
      const input = prov.inputs.find((item) => item.id === id)
      expect(input).toMatchObject({ secret: true, platform: true })
      expect(input?.value).toBeUndefined()
      expect(input?.values).toBeUndefined()
    }
    expect(JSON.stringify(prov)).not.toContain('test-secret-value')
    expect(JSON.stringify(prov)).not.toContain('test-access-key')
  })

  it('gives the Application: the scattered sub-workflow, then the STAC step and its files', () => {
    const merged = store()
    const prov = part5Level(merged, APP, { job })
    const detect = prov.steps.find((step) => step.id === 'node_water_bodies')
    expect(detect).toMatchObject({ runs: 2, subworkflow: DETECT })
    expect(prov.steps.map((step) => step.id)).toEqual(['node_water_bodies', 'node_stac'])
    expect(prov.results.map((result) => [result.kind, result.label])).toEqual([
      ['output', 'catalog'],
      ['file', 'mask_2.tif'],
      ['file', 'mask_1.tif'],
      ['file', 'catalog.json']
    ])
    expect(prov.results[1].sha1).toBe('35911dfd26dcda19a6f115c45f1509defa28e991')
    const edges = edgesOf(prov)
    expect(edges).toEqual(
      expect.arrayContaining([
        'input:aoi > step:node_water_bodies',
        'input:stac_items > step:node_stac',
        'step:node_water_bodies > step:node_stac',
        'step:node_stac > result:output:stac_catalog'
      ])
    )
    // The masks of the catalog are copies made by node_stac: not produced by the sub-workflow.
    expect(edges.filter((edge) => edge.startsWith('step:node_water_bodies > result:'))).toEqual([])
  })

  it('groups the scattered copies of a step and deduces the input of each iteration', () => {
    const merged = store()
    const prov = part5Level(merged, DETECT, { job })
    expect(prov.steps.map((step) => [step.id, step.runs])).toEqual([
      ['node_crop', 4],
      ['node_normalized_difference', 2],
      ['node_otsu', 2]
    ])
    // Not recorded as an input of the sub-workflow run (one per iteration), only used by its steps.
    const item = prov.inputs.find((input) => input.id === 'item')
    expect(item).toMatchObject({ inferred: true })
    expect(item?.values).toHaveLength(2)
    expect(prov.inputs.find((input) => input.id === 'bands')?.values).toEqual(['green', 'nir'])
    expect(prov.results[0].label).toBe('otsu.tif ×2')
    expect(edgesOf(prov)).toEqual([
      'input:aoi > step:node_crop',
      'input:bands > step:node_crop',
      'input:epsg > step:node_crop',
      'input:item > step:node_crop',
      'step:node_crop > step:node_normalized_difference',
      'step:node_normalized_difference > step:node_otsu',
      'step:node_otsu > result:output:detected_water_body'
    ])
  })

  it('adds the usage report and the logs of the platform, by step name', () => {
    const merged = store()
    const prov = part5Level(
      merged,
      rootRun(merged) as string,
      {
        job,
        usage: [{ id: 'stage_out_0', status: 'succeeded', exitCode: 0, cpus: 1, ramMegabytes: 512, platform: true }],
        logs: [{ step: 'stage_out_0', href: 'https://zoo.example.org/temp/stage_out_0.log' }]
      },
      { root: true }
    )
    expect(prov.steps[1]).toMatchObject({ cpus: 1, ramMegabytes: 512, exitCode: 0, logHref: 'https://zoo.example.org/temp/stage_out_0.log' })
  })

  it('lists the files of the results document with the top level outputs', () => {
    const merged = store()
    const results = {
      type: 'FeatureCollection',
      features: [{ id: 'S2A-water', assets: { water: { href: 'https://s3.example.org/water.tif', type: 'image/tiff; application=geotiff' } } }]
    }
    const prov = part5Level(merged, rootRun(merged) as string, { job, results }, { root: true })
    expect(prov.results.map((result) => result.label)).toEqual(['catalog.json', 'water.tif'])
    expect(edgesOf(prov)).toContain('step:stage_out_0 > result:file:0')
  })

  it('takes its agents from the documents and the process description', () => {
    const merged = store()
    const process = { id: 'water-bodies', version: '1.0.0', metadata: [] }
    const prov = part5Level(merged, rootRun(merged) as string, { job, process }, { root: true })
    expect(prov.agents).toEqual([
      { kind: 'user', name: 'Alice Example', detail: 'alice' },
      { kind: 'process', name: 'water-bodies', detail: '1.0.0' },
      { kind: 'platform', name: 'ZOO-Project-DRU 2.1.0' },
      { kind: 'platform', name: 'ZOO-FPM 2.1.0' },
      { kind: 'platform', name: 'zoo-calrissian-runner 0.4.0' },
      { kind: 'engine', name: 'cwltool 3.3.20261106131234' }
    ])
  })

  it('lays out each level in columns', () => {
    const merged = store()
    const layout = layoutProvenance(part5Level(merged, DETECT, { job }))
    const column = (key: string) => layout.nodes.find((node) => node.key === key)?.column
    expect(column(inputKey('item'))).toBe(0)
    expect(column(stepKey('node_crop'))).toBe(1)
    expect(column(stepKey('node_otsu'))).toBe(3)
    expect(column('result:output:detected_water_body')).toBe(4)
  })
})

describe('secrets', () => {
  it('recognises the names of secrets', () => {
    expect(isSecretName('STAGEOUT_AWS_SECRET_ACCESS_KEY')).toBe(true)
    expect(isSecretName('STAGEOUT_AWS_ACCESS_KEY_ID')).toBe(true)
    expect(isSecretName('api_token')).toBe(true)
    expect(isSecretName('STAGEOUT_AWS_REGION')).toBe(false)
    expect(isSecretName('aoi')).toBe(false)
  })

  it('masks their values in the documents a user downloads, whatever the format', () => {
    const secrets = secretValues(store())
    expect(secrets).toEqual(['test-secret-value', 'test-access-key'])
    const json = maskSecrets(JSON.stringify(main), secrets)
    expect(json).not.toContain('test-secret-value')
    expect(json).toContain('[redacted]')
    expect(JSON.parse(json)).toBeTruthy()
    expect(maskSecrets('<prov:value>a&b</prov:value>', ['a&b'])).toBe('<prov:value>[redacted]</prov:value>')
    expect(maskSecrets('entity(data:x, [prov:value="test-access-key"])', secrets)).toBe('entity(data:x, [prov:value="[redacted]"])')
  })
})
