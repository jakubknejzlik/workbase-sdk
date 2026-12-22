import { createRoot } from 'react-dom/client'
import { useState } from 'react'
import { SchemaFormDialog, RegistryForm, ActionDialog, ConfirmDialog, DeleteDialog } from '../../src'
import '../../src/styles.css'
import { FormDialog } from '../../src/components/dialog/FormDialog'
import { DialogClose } from '../../src/components/ui/dialog'
import { Button } from '../../src/button'
import { MutationLabelsProvider } from '../../src/dialog/mutation-lifecycle'
const cs = new URLSearchParams(location.search).get('locale') === 'cs'
const labels = cs ? { trigger: 'Upravit dlouhý záznam', title: 'Dlouhý záznam', description: 'Před uložením zkontrolujte celý záznam.', cancel: 'Zrušit', save: 'Uložit', invalid: 'Neplatné' } : { trigger: 'Edit long record', title: 'Long record', description: 'Review the complete record before saving.', cancel: 'Cancel', save: 'Save', invalid: 'Invalid' }
function AutofocusFixture() {
  const [mode, setMode] = useState('')
  return <><button onClick={() => setMode('default')}>Default focus</button><button onClick={() => setMode('first-hidden')}>First hidden</button><button onClick={() => setMode('all-hidden')}>All hidden</button><button onClick={() => setMode('override')}>Host override</button>
    <FormDialog open={!!mode} onOpenChange={open => { if (!open) setMode('') }} title="Autofocus" description="Real CSS focus candidates" onOpenAutoFocus={mode === 'override' ? event => { event.preventDefault(); document.querySelector<HTMLElement>('[aria-label="Second candidate"]')!.focus() } : undefined}>
      <input aria-label="First candidate" style={{ display: mode.includes('hidden') ? 'none' : undefined }} />
      <input aria-label="Second candidate" style={{ visibility: mode === 'all-hidden' ? 'hidden' : undefined }} />
    </FormDialog></>
}
function HeaderFixture() {
  const [mode, setMode] = useState('')
  return <>{['left', 'right', 'center', 'no-close', 'footer-host'].map(align => <button key={align} onClick={() => setMode(align)}>Header {align}</button>)}
    <FormDialog open={!!mode} onOpenChange={open => { if (!open) setMode('') }} title="Header alignment" description="Host description remains below the heading row."
      headerClassName={mode === 'right' ? 'text-right' : mode === 'center' ? 'text-center' : undefined} showCloseButton={mode !== 'no-close'} closeLabel="Localized close">
      <input aria-label="Header body field" /><div data-slot="mutation-footer"><Button variant="outline">Cancel</Button><Button className={mode === 'footer-host' ? 'bg-secondary h-8 rounded-full border-destructive shadow-none text-foreground px-6' : undefined}>Save</Button></div>
    </FormDialog>
  </>
}
function VisualFixtures() {
  const [mode, setMode] = useState('')
  return <>{['default', 'host', 'confirm', 'delete'].map(name => <button key={name} onClick={() => setMode(name)}>Visual {name}</button>)}
    <FormDialog open={mode === 'default' || mode === 'host'} onOpenChange={open => { if (!open) setMode('') }} title="Visual dialog" description="Reference chrome" maxWidth={mode === 'host' ? 'sm:max-w-[425px] transition-opacity' : 'sm:max-w-[600px]'}>
      <input aria-label="Visual field" /><div data-slot="mutation-footer" className="flex justify-end gap-2"><Button variant="outline">Cancel</Button><Button className={mode === 'host' ? 'px-6' : undefined}>Save</Button></div>
    </FormDialog>
    <ConfirmDialog open={mode === 'confirm'} onOpenChange={open => { if (!open) setMode('') }} title="Visual confirm" description="Unchanged shared dialog" onConfirm={() => {}} />
    <DeleteDialog open={mode === 'delete'} onOpenChange={open => { if (!open) setMode('') }} entityType="Record" entityName="Visual delete" onConfirm={() => {}} />
  </>
}
function CloseOverrideFixture() {
  const [open, setOpen] = useState(false)
  const overrides = 'bg-secondary rounded-full h-8 w-8 border-destructive hover:bg-transparent focus-visible:outline-2 focus-visible:outline-ring focus-visible:-outline-offset-1'
  return <><button onClick={() => setOpen(true)}>Close override</button>
    <FormDialog open={open} onOpenChange={setOpen} title="Host close override" showCloseButton={false}>
      <input aria-label="Override field" />
      <DialogClose className={`wb-bounded-dialog-close ${overrides}`}>Host close</DialogClose>
      <div data-slot="mutation-footer"><Button className={overrides}>Host footer</Button></div>
    </FormDialog></>
}
const schema = { type: 'object', required: ['name'], properties: Object.fromEntries(['name', ...Array.from({ length: 28 }, (_, i) => `field${i}`)].map(name => [name, { type: 'string' }])) }
function Fixture() {
  const [submitted, setSubmitted] = useState(0)
  return <><AutofocusFixture /><CloseOverrideFixture /><HeaderFixture /><VisualFixtures /><output aria-label="Submissions">{submitted}</output>
    <SchemaFormDialog schema={schema} trigger={labels.trigger} title={labels.title} description={labels.description} cancelLabel={labels.cancel}>{controls => <>
      {/* The nested trigger is exercised explicitly below, outside the form's
          initial autofocus/tab sequence; keep it before the form so the native
          mutation footer remains the body's final row. */}
      <div ref={node => { node?.querySelector('button')?.setAttribute('tabindex', '-1') }}><ActionDialog trigger="Open nested" title="Nested record" description="Nested dialog keeps the parent mounted." cancelLabel="Cancel">{() => <input aria-label="Nested name" />}</ActionDialog></div>
      <RegistryForm schema={schema} label={name => cs ? name === 'name' ? 'Název' : `Pole ${name.slice(5)}` : name} submitLabel={labels.save} invalidLabel={labels.invalid} onSubmit={async () => { setSubmitted(count => count + 1); await new Promise(resolve => setTimeout(resolve, 1200)); controls.close() }} />
    </>}</SchemaFormDialog>
  </>
}
createRoot(document.getElementById('root')!).render(cs ? <MutationLabelsProvider value={{ saving: 'Ukládání…', saved: 'Uloženo', close: 'Zavřít', discardTitle: 'Zahodit změny?', discardMessage: 'Neuložené změny budou ztraceny.', discard: 'Zahodit', continueEditing: 'Pokračovat v úpravách' }}><Fixture /></MutationLabelsProvider> : <Fixture />)
