import { expect, test } from 'vitest'
import { buildPath, entityDetailPage, param, parseParams } from '../src/index'

test('data params, required recordParam and exact buildPath bindings', () => {
  const page = entityDetailPage('worker', { title: 'worker.detail', recordParam: 'workerId' })
  expect(page.params).toEqual({ workerId: { kind: 'id', entity: 'worker' } })
  expect(buildPath('/workers/$workerId', { workerId: 'a/b' })).toBe('/workers/a%2Fb')
  expect(() => buildPath('/workers/$workerId', {})).toThrow('params')
  expect(() => buildPath('/workers/$workerId', { workerId: 'a', id: 'b' })).toThrow('params')
  expect(parseParams({ q: param.string({ default: '' }), n: param.int({ min: 1 }) }, { n: '2' })).toEqual({ q: '', n: 2 })
  expect(() => parseParams({ n: param.int({ min: 1 }) }, { n: '2oops' })).toThrow()
})

// Consumer type imports retain defineEntity's literal field names.
import type worker from '../../../../core/test/fixtures/config-era/schema/worker'
import { layout, related } from '../src/index'
layout<typeof worker>(['name'])
// @ts-expect-error unknown field must fail without typing through config
layout<typeof worker>(['not_a_field'])
// A related card belongs in the typed layout of the record that it points to.
layout<typeof worker>(['name', related<typeof worker>('worker', 'name', ['name'], 'workers.related')])
entityDetailPage<typeof worker>('worker', { title: 'worker.detail', recordParam: 'workerId', layout: [related('worker', 'name', [], 'workers.related')] })
// @ts-expect-error columns of a typed related card are fields of the related entity
related<typeof worker>('worker', 'name', ['not_a_field'], 'workers.related')
// @ts-expect-error detail pages never assume an id parameter
entityDetailPage('worker', { title: 'worker.detail' })

test('build tools are optional peers declared for the packed runtime inventory', async () => {
  const { default: manifest } = await import('../../../package.json')
  for (const name of ['vite', '@tanstack/router-generator', 'es-module-lexer'] as const) {
    expect(manifest.peerDependencies[name]).toBeTruthy()
    expect(manifest.peerDependenciesMeta[name].optional).toBe(true)
  }
})
