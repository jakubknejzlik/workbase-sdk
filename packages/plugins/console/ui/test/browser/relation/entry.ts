declare const location: { search: string }
declare const document: { getElementById(id: string): Element | null }
import { createElement as h } from 'react'
import { createRoot } from 'react-dom/client'
import { createRootRoute, createRoute, createRouter, Outlet, RouterProvider } from '@tanstack/react-router'
import { AuthShell, createAuthI18n, Shell, RouteView } from '../../../src/react'
import { entityListPage, entityCreatePage, entityDetailPage, entityEditPage, related } from '../../../src/index'
import type { Manifest } from '../../../src/check'
const field = { required: false, readOnly: false, computed: false, userLink: false }
const entities: Manifest['entities'] = {
  company: { displayField: 'name', fields: { name: { ...field, type: 'text', required: true } } },
  contact: { displayField: 'name', fields: { name: { ...field, type: 'text', required: true }, company: { ...field, type: 'ref', ref: 'company', refDisplay: 'name' },
    position: { ...field, type: 'text' }, email: { ...field, type: 'text' }, former_company: { ...field, type: 'ref', ref: 'company', refDisplay: 'name' } } },
}
const booking = ['title', 'starts', 'seats', 'price', 'paid', 'notes']
entities.booking = { displayField: 'title', fields: Object.fromEntries(Object.entries({ title: 'text', starts: 'datetime', seats: 'int', price: 'float', paid: 'bool', notes: 'text' }).map(([name, type]) => [name, { ...field, type, required: name === 'title' }])) }
entities.deadline = { displayField: 'title', fields: { title: { ...field, type: 'text', required: true }, due: { ...field, type: 'datetime', required: true } } }
const definitions = [
  { path: '/deadlines/$deadlineId/edit', definition: entityEditPage('deadline', { title: 'deadlines.edit', recordParam: 'deadlineId', layout: ['title', 'due'] }) },
  { path: '/bookings', definition: entityListPage('booking', { title: 'bookings.list', layout: ['starts', 'seats', 'price', 'paid'] }) },
  { path: '/bookings/new', definition: entityCreatePage('booking', { title: 'bookings.new', layout: booking }) },
  { path: '/bookings/$bookingId', definition: entityDetailPage('booking', { title: 'bookings.detail', recordParam: 'bookingId', layout: booking }) },
  { path: '/bookings/$bookingId/edit', definition: entityEditPage('booking', { title: 'bookings.edit', recordParam: 'bookingId', layout: booking }) },
  { path: '/contacts', definition: entityListPage('contact', { title: 'contacts.list', layout: ['company'] }) },
  { path: '/contacts/new', definition: entityCreatePage('contact', { title: 'contacts.new', layout: ['name', 'company'] }) },
  { path: '/contacts/$contactId', definition: entityDetailPage('contact', { title: 'contacts.detail', recordParam: 'contactId', layout: ['name', 'company'] }) },
  { path: '/contacts/$contactId/edit', definition: entityEditPage('contact', { title: 'contacts.edit', recordParam: 'contactId', layout: ['name', 'company'] }) },
  { path: '/companies/$companyId', definition: entityDetailPage('company', { title: 'companies.detail', recordParam: 'companyId', layout: ['name',
    related('contact', 'company', ['position', 'email'], 'companies.contacts'), related('contact', 'former_company', [], 'companies.formerContacts')] }) },
]
const contactLinks = { list: { to: '/contacts', bind: {} }, detail: { to: '/contacts/$contactId', bind: { contactId: 'record.id' } }, edit: { to: '/contacts/$contactId/edit', bind: { contactId: 'record.id' } } }
const bookingLinks = { list: { to: '/bookings', bind: {} }, detail: { to: '/bookings/$bookingId', bind: { bookingId: 'record.id' } }, edit: { to: '/bookings/$bookingId/edit', bind: { bookingId: 'record.id' } } }
const companyLinks = { detail: { to: '/companies/$companyId', bind: { companyId: 'record.id' } } }
const routes = definitions.map(({ path, definition }) => ({ ...definition, path, source: 'ui' + path, links: definition.entity === 'contact' ? contactLinks : definition.entity === 'booking' ? bookingLinks : definition.entity === 'company' ? companyLinks : {} }))
const manifest: Manifest = { version: 3, configHash: 'relation', keys: {}, slots: {}, entities, routes, nav: [{ title: 'contacts.list', link: contactLinks.list }] }
const copy = (cs: boolean) => ({
  ui: cs ? { 'bookings.list': 'Rezervace', 'bookings.new': 'Nová rezervace', 'bookings.detail': 'Detail rezervace', 'bookings.edit': 'Úprava rezervace', 'contacts.list': 'Kontakty', 'contacts.new': 'Nový kontakt', 'contacts.detail': 'Detail kontaktu', 'contacts.edit': 'Úprava kontaktu', 'companies.detail': 'Detail firmy', 'companies.contacts': 'Kontakty firmy', 'companies.formerContacts': 'Bývalé kontakty', 'deadlines.edit': 'Úprava termínu' }
    : { 'bookings.list': 'Bookings', 'bookings.new': 'New booking', 'bookings.detail': 'Booking detail', 'bookings.edit': 'Edit booking', 'contacts.list': 'Contacts', 'contacts.new': 'New contact', 'contacts.detail': 'Contact detail', 'contacts.edit': 'Edit contact', 'companies.detail': 'Company detail', 'companies.contacts': 'Company contacts', 'companies.formerContacts': 'Former contacts', 'deadlines.edit': 'Edit deadline' },
  domain: { 'field.deadline.title': cs ? 'Název' : 'Title', 'field.deadline.due': cs ? 'Termín' : 'Due', 'entity.deadline_one': cs ? 'termín' : 'deadline', 'entity.deadline_few': cs ? 'termíny' : 'deadlines', 'entity.deadline_many': cs ? 'termínu' : 'deadlines', 'entity.deadline_other': cs ? 'termínů' : 'deadlines',
    ...Object.fromEntries(Object.entries({ title: ['Title', 'Název'], starts: ['Starts', 'Začátek'], seats: ['Seats', 'Místa'], price: ['Price', 'Cena'], paid: ['Paid', 'Zaplaceno'], notes: ['Notes', 'Poznámky'] }).map(([name, [en, czech]]) => ['field.booking.' + name, cs ? czech : en])),
    'entity.booking_one': cs ? 'rezervace' : 'booking', 'entity.booking_few': 'rezervace', 'entity.booking_many': 'rezervace', 'entity.booking_other': cs ? 'rezervací' : 'bookings', 'field.contact.name': cs ? 'Jméno' : 'Name', 'field.contact.company': cs ? 'Firma' : 'Company', 'field.company.name': cs ? 'Název' : 'Title',
    'field.contact.position': cs ? 'Pozice' : 'Position', 'field.contact.email': cs ? 'E-mail' : 'Email', 'field.contact.former_company': cs ? 'Předchozí firma' : 'Previous company',
    'entity.contact_one': cs ? 'kontakt' : 'contact', 'entity.contact_few': 'kontakty', 'entity.contact_many': 'kontaktu', 'entity.contact_other': cs ? 'kontaktů' : 'contacts' },
})
const i18n = createAuthI18n({ languages: ['en', 'cs'], catalogs: { en: copy(false), cs: copy(true) } })
const lang = new URLSearchParams(location.search).get('lang')
if (lang) void i18n.changeLanguage(lang)
const root = createRootRoute({ component: () => h(Shell, { manifest }, h(Outlet)) })
const tree = root.addChildren(routes.map(definition => {
  const route = createRoute({ getParentRoute: () => root, path: definition.path, component: () => h(RouteView, { definition, route: definition, routes, entities, params: route.useParams(), search: {} }) })
  return route
}))
const router = createRouter({ routeTree: tree })
createRoot(document.getElementById('app')!).render(h(AuthShell, { manifest, i18n, navigate: path => router.navigate({ to: path }) }, h(RouterProvider, { router })))
