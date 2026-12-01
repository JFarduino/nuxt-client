import { describe, expect, it } from 'vitest'
import { missingWorkflow, summarizeCwl, toRawPackageUrl, validateCwlText, workflowlessClass } from '../composables/utils/cwl'

const single = `
cwlVersion: v1.2
class: CommandLineTool
id: echo-tool
label: Echo
baseCommand: echo
inputs: {}
outputs: {}
`

const graph = `
cwlVersion: v1.0
$namespaces:
  s: https://schema.org/
s:softwareVersion: 1.2.3
$graph:
  - class: CommandLineTool
    id: step
    baseCommand: ls
    inputs: {}
    outputs: {}
  - class: Workflow
    id: water-bodies
    label: Water bodies
    doc: Detects water bodies
    inputs: {}
    outputs: {}
    steps: {}
`

describe('summarizeCwl', () => {
  it('summarises a single document', () => {
    const s = summarizeCwl(single)
    expect(s.id).toBe('echo-tool')
    expect(s.cwlClass).toBe('CommandLineTool')
    expect(s.cwlVersion).toBe('v1.2')
    expect(s.graphSize).toBe(0)
  })
  it('picks the Workflow of a $graph and reads schema.org version', () => {
    const s = summarizeCwl(graph)
    expect(s.id).toBe('water-bodies')
    expect(s.cwlClass).toBe('Workflow')
    expect(s.graphSize).toBe(2)
    expect(s.version).toBe('1.2.3')
  })
  it('tolerates garbage', () => {
    expect(summarizeCwl('not: [valid').id).toBeNull()
  })
})

describe('validateCwlText', () => {
  it('accepts valid packages and rejects broken ones', () => {
    expect(validateCwlText(graph).ok).toBe(true)
    expect(validateCwlText('').ok).toBe(false)
    expect(validateCwlText('class: Workflow').error).toMatch(/cwlVersion/)
    expect(validateCwlText('not: [valid').error).toMatch(/Invalid YAML/)
  })
})

describe('workflow identifiers', () => {
  const twoWorkflows = `
cwlVersion: v1.2
$graph:
  - class: Workflow
    id: '#first'
    inputs: {}
    outputs: {}
    steps: {}
  - class: CommandLineTool
    id: clt
    baseCommand: ls
    inputs: {}
    outputs: {}
  - class: Workflow
    id: second
    inputs: {}
    outputs: {}
    steps: {}
`
  it('lists every Workflow of a package, first one first', () => {
    expect(summarizeCwl(twoWorkflows).workflowIds).toEqual(['first', 'second'])
    expect(summarizeCwl(graph).workflowIds).toEqual(['water-bodies'])
    expect(summarizeCwl(single).workflowIds).toEqual([])
    expect(summarizeCwl('cwlVersion: v1.2\nclass: Workflow\nid: solo\ninputs: {}\noutputs: {}\nsteps: {}').workflowIds).toEqual(['solo'])
  })
  it('reports a requested Workflow the package does not contain', () => {
    const s = summarizeCwl(twoWorkflows)
    expect(missingWorkflow(s, 'second')).toBeNull()
    expect(missingWorkflow(s, ' first ')).toBeNull()
    expect(missingWorkflow(s, 'pattern-11')).toEqual(['first', 'second'])
    // Replacing pattern-1 with the helloworld_pipeline package (report of 2026-11-27)
    expect(missingWorkflow(summarizeCwl(graph), 'pattern-1')).toEqual(['water-bodies'])
    expect(missingWorkflow(s, '')).toBeNull()
    expect(missingWorkflow(summarizeCwl(single), 'anything')).toBeNull()
    expect(missingWorkflow(null, 'x')).toBeNull()
  })
  it('reports a package without any Workflow', () => {
    // A CommandLineTool on its own, without id (report of 2026-12-01): the server answers
    // "'CommandLineTool' object is not iterable"
    const tool = 'cwlVersion: v1.2\nclass: CommandLineTool\nbaseCommand: [python, run.py]\ninputs: {}\noutputs: {}'
    expect(workflowlessClass(summarizeCwl(tool))).toBe('CommandLineTool')
    expect(workflowlessClass(summarizeCwl(single))).toBe('CommandLineTool')
    const toolsOnly = 'cwlVersion: v1.2\n$graph:\n  - class: CommandLineTool\n    id: a\n    inputs: {}\n    outputs: {}\n  - class: ExpressionTool\n    id: b\n    inputs: {}\n    outputs: {}\n    expression: "${return {};}"'
    expect(workflowlessClass(summarizeCwl(toolsOnly))).toBe('CommandLineTool')
    expect(workflowlessClass(summarizeCwl(twoWorkflows))).toBeNull()
    expect(workflowlessClass(summarizeCwl(graph))).toBeNull()
    // A Workflow without id is still a Workflow
    expect(workflowlessClass(summarizeCwl('cwlVersion: v1.2\nclass: Workflow\ninputs: {}\noutputs: {}\nsteps: {}'))).toBeNull()
    expect(workflowlessClass(summarizeCwl('not: cwl'))).toBeNull()
    expect(workflowlessClass(summarizeCwl('<html></html>'))).toBeNull()
    expect(workflowlessClass(null)).toBeNull()
  })
})

describe('toRawPackageUrl', () => {
  it('turns GitHub file pages into raw file links', () => {
    expect(toRawPackageUrl('https://github.com/eoap/application-package-patterns/blob/main/cwl-workflow/pattern-1.cwl')).toBe(
      'https://raw.githubusercontent.com/eoap/application-package-patterns/main/cwl-workflow/pattern-1.cwl'
    )
    expect(toRawPackageUrl(' https://github.com/o/r/blob/v1.0/a/b.cwl?plain=1#L10 ')).toBe('https://raw.githubusercontent.com/o/r/v1.0/a/b.cwl')
    expect(toRawPackageUrl('https://github.com/o/r/raw/main/b.cwl')).toBe('https://raw.githubusercontent.com/o/r/main/b.cwl')
  })
  it('turns GitLab file pages into raw file links', () => {
    expect(toRawPackageUrl('https://gitlab.com/group/sub/project/-/blob/main/app.cwl?ref_type=heads')).toBe(
      'https://gitlab.com/group/sub/project/-/raw/main/app.cwl'
    )
  })
  it('leaves other links alone', () => {
    const release = 'https://github.com/eoap/application-package-patterns/releases/download/0.3.0/pattern-1.0.3.0.cwl'
    expect(toRawPackageUrl(release)).toBe(release)
    expect(toRawPackageUrl('https://raw.githubusercontent.com/o/r/main/b.cwl')).toBe('https://raw.githubusercontent.com/o/r/main/b.cwl')
    expect(toRawPackageUrl('https://github.com/o/r')).toBe('https://github.com/o/r')
    expect(toRawPackageUrl('not a url')).toBe('not a url')
  })
})
