import { expect, it } from 'vitest'
import { formValidator } from '../src/form/validation'
it('C7 F03 shared validator enforces implicit-type conditional constraints with safe field paths', () => {
  const schema = { type: 'object', properties: { status: { type: 'string' }, amount: { type: 'number' } }, allOf: [{ if: { properties: { status: { const: 'active' } }, required: ['status'] }, then: { properties: { amount: { multipleOf: 2 } }, required: ['amount'] } }] }
  const result = formValidator(schema).safeParse({ status: 'active', amount: 3 })
  expect(result.success).toBe(false)
  if (!result.success) expect(result.error.issues.some(issue => issue.path[0] === 'amount')).toBe(true)
  expect(formValidator(schema).safeParse({ status: 'inactive', amount: 3 }).success).toBe(true)
  expect(formValidator({ multipleOf: 2 }).safeParse('unrestricted').success).toBe(true)
})
