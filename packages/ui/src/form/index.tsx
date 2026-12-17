import { MutationSubmitButton, useMutationForm, useMutationSubmit, useMutationSession } from '../dialog/mutation-lifecycle'
import { zodResolver } from '@hookform/resolvers/zod'
import { z } from 'zod'
import { Fragment, useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { FormProvider, type UseFormReturn } from 'react-hook-form'
import { Input } from '../components/ui/input'
import { Label } from '../components/ui/label'
import { Form } from '../components/form/Form'
import { RegisteredField, fieldValue, fieldReady, type FieldSeed, type FieldInstallation } from './field-lifecycle'
import { formValidator } from './validation'
import { editableSchema, fieldSpec, fieldNullable, fieldUI, type RegistrySchema } from './schema'
// Prevent the optional Zod JIT probe from violating script-src self.
z.config({ jitless: true })
const schema = z.object({ name: z.string().trim().min(1, 'Enter a name') })
export function NameForm({ label, submitLabel, onSubmit }: { label: string; submitLabel: string; onSubmit: (data: z.infer<typeof schema>) => void | Promise<unknown> }) {
  const id = useId()
  const form = useMutationForm({ resolver: zodResolver(schema), defaultValues: { name: '' } }); const submit = useMutationSubmit()
  const { register, handleSubmit, formState: { errors, isDirty, isSubmitting } } = form
  return <form noValidate onSubmit={handleSubmit(data => submit(() => Promise.resolve(onSubmit(data))))}><Label htmlFor={id}>{label}</Label>
    <Input id={id} {...register('name')} aria-invalid={!!errors.name} aria-describedby={errors.name ? `${id}-error` : undefined} />
    {errors.name && <p id={`${id}-error`} role="alert">{errors.name.message}</p>}<MutationSubmitButton type="submit" pending={isSubmitting} disabled={!isDirty}>{submitLabel}</MutationSubmitButton>
  </form>
}

/** JSON-schema resolution and normalization stay in the host; rendering uses source fields. */
export function RegistryForm({ schema: inputSchema, values = {}, lockedValues = {}, label, help, submitLabel, invalidLabel, pending, disabled, onSubmit, relation, serverInvalid = false, serverErrors = {}, inline = false, requireDirty = false, partial = false, seeds, onReadyChange, secondaryAction, optionLabel = value => value }: {
  schema: RegistrySchema; values?: Record<string, any>; lockedValues?: Record<string, any>; label: (name: string) => string; help?: (name: string) => string | undefined; submitLabel: string; invalidLabel: string; pending?: boolean; disabled?: boolean; serverInvalid?: boolean; serverErrors?: Record<string, string>; inline?: boolean; requireDirty?: boolean; partial?: boolean; optionLabel?: (value: string) => string
  onSubmit: (values: Record<string, any>) => void | Promise<unknown>
  seeds?: Record<string, FieldSeed>; onReadyChange?: (ready: boolean) => void
  secondaryAction?: React.ReactNode
  relation?: (name: string, value: string, change: (value: string) => void, error?: string) => React.ReactNode
}) {
  const schema = editableSchema(inputSchema)
  const properties = schema.properties ?? {}
  const order: string[] = schema['x-ui']?.fieldOrder ?? []
  const fields = [...new Set([...order, ...Object.keys(properties)])].filter(name => Object.hasOwn(properties, name)).map(name => [name, properties[name]] as [string, any])
  const convert = (raw: any, value: any) => {
    const spec = fieldSpec(raw)
    if (value === '') return fieldNullable(raw) ? null : undefined
    if (value == null) return value
    if (spec.type === 'integer' || spec.type === 'number') return Number(value)
    if (spec.format === 'date-time') { const date = new Date(value); return Number.isNaN(date.getTime()) ? value : date.toISOString() }
    if ((spec.type === 'array' || spec.type === 'object') && typeof value === 'string') { try { return JSON.parse(value) } catch { return value } }
    return value
  }
  const defaults = Object.fromEntries(fields.map(([name, raw]) => {
    const spec = fieldSpec(raw); let value = Object.hasOwn(lockedValues, name) ? lockedValues[name] : Object.hasOwn(values, name) ? values[name] : partial ? undefined : raw.default ?? spec.default
    return [name, fieldValue(raw, value, schema.required?.includes(name))]
  }))
  const installations = useRef(new Map<string, FieldInstallation>()).current
  const [, renderInstallation] = useState(0)
  const acknowledge = useCallback(() => renderInstallation(value => value + 1), [])
  const fieldSeed = (name: string): FieldSeed => seeds ? seeds[name] ?? { state: 'blocked' } : Object.hasOwn(values, name) || Object.hasOwn(lockedValues, name) || !partial ? { state: 'known', value: defaults[name] } : { state: 'unknown' }
  const ready = () => fields.every(([name]) => fieldReady(fieldSeed(name), installations.get(name)))
  const blocked = useRef<() => boolean>(() => false)
  blocked.current = () => !!disabled || !!pending || !ready()
  const installed = ready()
  useEffect(() => { onReadyChange?.(!disabled && installed) }, [installed, disabled, onReadyChange])

  const resolve = zodResolver(formValidator(schema) as any) as any
  const submit = useMutationSubmit(); const session = useMutationSession()
  const form: UseFormReturn<Record<string, any>> = useMutationForm<Record<string, any>>({ resolver: async (data, context, options) => {
    // An edit only validates and writes changed fields. Missing read values are unknown,
    // not an instruction to clear them, and create defaults must not fill them in.
    if (blocked.current()) return { values: {}, errors: { root: { type: 'readiness', message: invalidLabel } } }
    const submitted = partial ? fields.filter(([name]) => form.getFieldState(name).isDirty) : fields
    const validate = partial ? zodResolver(formValidator({ ...schema, properties: Object.fromEntries(submitted), required: schema.required?.filter(name => submitted.some(([field]) => field === name)) }) as any) as any : resolve
    const result = await validate(Object.fromEntries(submitted.map(([name, raw]) => [name, convert(raw, Object.hasOwn(lockedValues, name) ? lockedValues[name] : data[name])])), context, options)
    // Resolver messages are intentionally closed/localized, never raw Zod/server text.
    for (const error of Object.values(result.errors) as any[]) error.message = invalidLabel
    return result
  }, defaultValues: defaults })
  const serverKey = JSON.stringify(serverErrors)
  useEffect(() => {
    for (const name of Object.keys(form.formState.errors)) if (form.getFieldState(name).error?.type === 'server') form.clearErrors(name)
    for (const [name, message] of Object.entries(serverErrors)) if (Object.hasOwn(schema.properties ?? {}, name)) form.setError(name, { type: 'server', message })
  }, [serverKey])
  const clearServerError = (name: string) => { if (form.getFieldState(name).error?.type === 'server') form.clearErrors(name) }
  const busy = pending || session?.pending || form.formState.isSubmitting
  const submitValues = (data: Record<string, any>) => { if (!blocked.current()) return submit(() => Promise.resolve(onSubmit(data))) }
  const submitButton = <MutationSubmitButton data-inline-submit={inline ? '' : undefined} footer={!inline} type={inline ? 'button' : 'submit'} pending={busy} disabled={disabled || !installed || (requireDirty && !form.formState.isDirty)} onClick={inline ? form.handleSubmit(submitValues) : undefined}>{submitLabel}</MutationSubmitButton>
  // Fields stay siblings for their entire authorized lifetime. Section runs may
  // split/merge as the mask changes, so they must never own React field parents.
  const formId = useId()
  const fieldId = (name: string) => `${formId}-field-${encodeURIComponent(name)}`
  const sections = fields.map(([, raw]) => fieldUI(raw).section ?? '')
  // State belongs to the declared section identity, never to the changing first
  // authorized field. Undefined metadata preserves the existing static headings.
  const [disclosures, setDisclosures] = useState<Record<string, boolean>>({})
  const initialCollapsed = (section: string) => fields.some(([, raw]) => fieldUI(raw).section === section && fieldUI(raw).collapsed === true)
  const isCollapsed = (section: string) => disclosures[section] ?? initialCollapsed(section)
  const pendingFocus = useRef<string | undefined>(undefined)
  const errors = form.formState.errors
  const errorKey = JSON.stringify(fields.filter(([name]) => errors[name]).map(([name]) => [name, errors[name]?.type, errors[name]?.message]))
  useEffect(() => {
    const invalid = fields.filter(([name, raw]) => errors[name] && fieldUI(raw).section && isCollapsed(fieldUI(raw).section!))
    if (!invalid.length) return
    pendingFocus.current = invalid[0][0]
    setDisclosures(current => ({ ...current, ...Object.fromEntries(invalid.map(([, raw]) => [fieldUI(raw).section!, false])) }))
  }, [errorKey, form.formState.submitCount])
  // RHF's first focus attempt can happen while the field is hidden. Retry only
  // after React has revealed the same mounted field node.
  useLayoutEffect(() => {
    if (!pendingFocus.current) return
    form.setFocus(pendingFocus.current)
    pendingFocus.current = undefined
  }, [disclosures])
  const contents = <>{serverInvalid && <p role="alert">{invalidLabel}</p>}<div className="registry-form-grid grid grid-cols-1 gap-4 sm:grid-cols-2">{fields.map(([name, raw], index) => {
    const section = sections[index]
    const start = index === 0 || sections[index - 1] !== section
    const end = sections.findIndex((value, next) => next > index && value !== section)
    const controlled = fields.slice(index, end < 0 ? undefined : end).map(([field]) => fieldId(field)).join(' ')
    const disclosure = fields.some(([, raw]) => fieldUI(raw).section === section && fieldUI(raw).collapsed !== undefined)
    // aria-owns keeps the accessible section group while its fields have stable
    // DOM parents. IDs and ownership are local to this form, including repeats.
    return <Fragment key={name}>
      {start && section && <div role="group" aria-label={label(section)} aria-owns={controlled} data-form-section={section} className="registry-form-section text-sm font-medium sm:col-span-2">{disclosure ? <button type="button" className="registry-form-section-toggle" aria-expanded={!isCollapsed(section)} aria-controls={controlled} onClick={() => setDisclosures(current => ({ ...current, [section]: !isCollapsed(section) }))}><span>{label(section)}</span><span aria-hidden="true">{isCollapsed(section) ? '▸' : '▾'}</span></button> : label(section)}</div>}
      <RegisteredField hidden={!!section && isCollapsed(section)} id={fieldId(name)} startRow={start} name={name} raw={raw} required={!!schema.required?.includes(name)} form={form} seed={fieldSeed(name)} installations={installations} acknowledge={acknowledge} label={label(name)} help={help ? help(name) : typeof raw.description === 'string' ? raw.description : undefined} optionLabel={optionLabel} disabled={disabled || busy} locked={Object.hasOwn(lockedValues, name)} relation={relation} clearServerError={() => clearServerError(name)} />
    </Fragment>
  })}</div>{secondaryAction ? <div className="flex items-center gap-2">{submitButton}{secondaryAction}</div> : submitButton}</>
  return inline ? <FormProvider {...form}><div className="space-y-4" onKeyDown={event => {
    if (event.key !== 'Enter' || !(event.target instanceof HTMLInputElement) || event.nativeEvent.isComposing) return
    event.preventDefault(); event.stopPropagation()
    if (!busy && !disabled && !event.repeat) void form.handleSubmit(submitValues)()
  }}>{contents}</div></FormProvider> : <div onSubmitCapture={event => { if (blocked.current()) { event.preventDefault(); event.stopPropagation() } }}><Form form={form} className="space-y-4" pending={busy} onSubmit={submitValues}>{contents}</Form></div>
}

export { Form, useFormSubmissionState } from '../components/form/Form'
export { FormFieldWrapper } from '../components/form/FormFieldWrapper'
export { FormFieldInput } from '../components/form/FormFieldInput'
export { FormSubmitButton } from '../components/form/FormSubmitButton'
export { RegistryLabelsProvider, cs, enUS, type RegistrySchema } from './schema'

export { formValidator } from './validation'
