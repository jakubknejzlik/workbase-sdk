import { z } from 'zod'
import type { RegistrySchema } from './schema'

/** Zod's JSON Schema reader lacks conditionals. Evaluate their branches against
 * the complete input and retain field paths so the production form shows errors. */
export function formValidator(schema: RegistrySchema): z.ZodType {
  const { allOf, if: condition, then: consequent, else: alternate, ...base } = schema
  const validator = z.fromJSONSchema(base as any)
  const constraints = (allOf ?? []).map((child: RegistrySchema) => formValidator(child))
  const predicate = condition === undefined ? undefined : formValidator(condition)
  const yes = consequent === undefined ? undefined : formValidator(consequent)
  const no = alternate === undefined ? undefined : formValidator(alternate)
  return validator.superRefine((data, ctx) => {
    // JSON Schema keywords also constrain values when `type` is omitted. Zod's
    // reader skips those constraints; retain their JSON type-conditional meaning.
    const implicit = (spec: RegistrySchema, value: unknown, path: (string | number)[] = []) => {
      const object = value !== null && typeof value === 'object' && !Array.isArray(value)
      const kind = object && (spec.properties || spec.required) ? 'object'
        : typeof value === 'number' && ['multipleOf', 'minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum'].some(key => key in spec) ? 'number'
        : typeof value === 'string' && ['minLength', 'maxLength', 'pattern', 'format'].some(key => key in spec) ? 'string' : undefined
      if (spec.type === undefined && kind) {
        const result = z.fromJSONSchema({ ...spec, type: kind } as any).safeParse(value)
        if (!result.success) for (const issue of result.error.issues) ctx.addIssue({ ...issue, path: [...path, ...issue.path] })
      }
      if (object) for (const [name, child] of Object.entries(spec.properties ?? {})) {
        if (Object.hasOwn(value, name)) implicit(child, (value as Record<string, unknown>)[name], [...path, name])
      }
    }
    implicit(base, data)
    const branch = predicate ? predicate.safeParse(data).success ? yes : no : undefined
    for (const constraint of [...constraints, ...(branch ? [branch] : [])]) {
      const result = constraint.safeParse(data)
      if (!result.success) for (const issue of result.error.issues) ctx.addIssue(issue)
    }
  })
}
