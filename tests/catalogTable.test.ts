import { describe, expect, it } from 'vitest'
import {
  CATALOG_PAGE_MAX,
  catalogQuery,
  lastPage,
  pageOfIndex,
  schemaEnum,
  schemaProperties,
  shouldReadInBrowser,
  tablePage,
  tableSortby,
  tableSortOf
} from '../composables/utils/catalogTable'
import { CATALOGS, catalogSchema } from '../server/utils/catalog'

describe('table sort and sortby', () => {
  it('turns the sorted column into a sortby value', () => {
    expect(tableSortby('created', true)).toBe('-created')
    expect(tableSortby('processID', false)).toBe('processID')
    expect(tableSortby('kind', true, { kind: 'mutable' })).toBe('-mutable')
    expect(tableSortby(null, true)).toBeUndefined()
  })
  it('reads the table sort back from a sortby value', () => {
    expect(tableSortOf('-created')).toEqual({ sortBy: 'created', descending: true })
    expect(tableSortOf('status,-created')).toEqual({ sortBy: 'status', descending: false })
    expect(tableSortOf('+mutable', { kind: 'mutable' })).toEqual({ sortBy: 'kind', descending: false })
    expect(tableSortOf('')).toBeNull()
    expect(tableSortOf('-')).toBeNull()
  })
})

describe('table pages', () => {
  it('gives limit and skip of a page, and "all" for 0 rows per page', () => {
    expect(tablePage(1, 20)).toEqual({ limit: 20, skip: 0 })
    expect(tablePage(3, 20)).toEqual({ limit: 20, skip: 40 })
    expect(tablePage(0, 10)).toEqual({ limit: 10, skip: 0 })
    expect(tablePage(4, 0)).toEqual({ limit: CATALOG_PAGE_MAX, skip: 0 })
  })
  it('finds the page of an item and the last page', () => {
    expect(pageOfIndex(0, 10)).toBe(1)
    expect(pageOfIndex(10, 10)).toBe(2)
    expect(pageOfIndex(25, 0)).toBe(1)
    expect(lastPage(41, 20)).toBe(3)
    expect(lastPage(0, 20)).toBe(1)
    expect(lastPage(41, 0)).toBe(1)
  })
})

describe('sortables and queryables documents', () => {
  it('lists the properties and the allowed values', () => {
    const sortables = catalogSchema(CATALOGS.jobs, 'sortables', 'x')
    const queryables = catalogSchema(CATALOGS.jobs, 'queryables', 'x')
    expect(schemaProperties(sortables).has('status')).toBe(true)
    expect(schemaProperties(sortables).has('message')).toBe(false)
    expect(schemaEnum(queryables, 'status')).toEqual(['accepted', 'running', 'successful', 'failed', 'dismissed'])
    expect(schemaEnum(queryables, 'processID')).toBeUndefined()
    expect(schemaProperties(null).size).toBe(0)
    expect(schemaProperties({ properties: 'x' }).size).toBe(0)
  })
})

describe('catalogQuery', () => {
  it('drops empty values and joins lists', () => {
    expect(
      catalogQuery({ sortby: '-created', q: '  ', status: ['failed', ' ', 'dismissed'], processID: null, limit: 20, skip: 0, x: undefined })
    ).toEqual({ sortby: '-created', status: 'failed,dismissed', limit: 20, skip: 0 })
    expect(catalogQuery({ status: [], q: ' echo ' })).toEqual({ q: 'echo' })
  })
})

describe('shouldReadInBrowser', () => {
  it('falls back when the UI server cannot give the list', () => {
    expect(shouldReadInBrowser(new Error('fetch failed'))).toBe(true)
    expect(shouldReadInBrowser({ status: 502 })).toBe(true)
    expect(shouldReadInBrowser({ status: 503 })).toBe(true)
    expect(shouldReadInBrowser({ status: 404 })).toBe(true)
    expect(shouldReadInBrowser({ statusCode: 403 })).toBe(true)
  })
  it('does not fall back for invalid parameters or authentication', () => {
    expect(shouldReadInBrowser({ status: 400 })).toBe(false)
    expect(shouldReadInBrowser({ status: 401 })).toBe(false)
  })
})
