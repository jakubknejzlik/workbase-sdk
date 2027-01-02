declare const location: { search: string }
declare const document: { getElementById(id: string): Element | null }
import { createElement as h } from 'react'
import { createRoot } from 'react-dom/client'
import { createRootRoute, createRoute, createRouter, Outlet, RouterProvider } from '@tanstack/react-router'
import { AuthShell, createAuthI18n, Shell, RouteView } from '../../../src/react'
import { entityListPage, entityDetailPage, parseSearch } from '../../../src/index'
import type { Manifest } from '../../../src/check'
const field = { required: false, readOnly: false, computed: false, userLink: false }
const named = { ...field, type: 'string', required: true }
const entities: Manifest['entities'] = {
  users: { displayField: 'name', fields: { name: { ...field, type: 'string' } } },
  person: { displayField: 'name', fields: { name: named, user: { ...field, type: 'ref', ref: 'users', userLink: true } } },
  project: { displayField: 'name', fields: { name: named } },
  task: { displayField: 'title', fields: { title: named, status: { ...field, type: 'enum', values: ['open', 'waiting', 'done'] },
    owner: { ...field, type: 'ref', ref: 'person', refDisplay: 'name' }, project: { ...field, type: 'ref', ref: 'project', refDisplay: 'name' },
    done: { ...field, type: 'bool' }, due: { ...field, type: 'datetime' }, estimate: { ...field, type: 'int' } } },
}
const definitions = [
  { path: '/tasks', definition: entityListPage('task', { title: 'tasks.list', layout: ['status', 'owner', 'project', 'due'],
    filters: ['status', 'owner', 'project', 'done', 'due', 'estimate'],
    views: [
      { id: 'open', title: 'tasks.open', where: { status: { in: ['open', 'waiting'] } }, sort: { key: 'due', direction: 'desc' }, default: true },
      { id: 'mine', title: 'tasks.mine', where: { owner: { me: true }, done: { eq: false } }, sort: { key: 'due', direction: 'asc' } },
      { id: 'month', title: 'tasks.month', where: { due: { period: 'this_month' } } },
      { id: 'mine_month', title: 'tasks.mineMonth', where: { owner: { me: true }, due: { period: 'this_month' } } },
    ] }) },
  { path: '/tasks/$taskId', definition: entityDetailPage('task', { title: 'tasks.detail', recordParam: 'taskId', layout: ['title', 'status'], omit: ['owner', 'project', 'done', 'due', 'estimate'] }) },
]
const links = { list: { to: '/tasks', bind: {} }, detail: { to: '/tasks/$taskId', bind: { taskId: 'record.id' } } }
const routes = definitions.map(({ path, definition }) => ({ ...definition, path, source: 'ui' + path, links }))
const manifest: Manifest = { version: 3, configHash: 'filters', keys: {}, slots: {}, entities, routes, nav: [{ title: 'tasks.list', link: links.list }] }
const words = (cs: boolean) => {
  const pick = (values: Record<string, [string, string]>) => Object.fromEntries(Object.entries(values).map(([key, [en, czech]]) => [key, cs ? czech : en]))
  const plural = (entity: string, en: [string, string], czech: [string, string, string]) => cs
    ? { ['entity.' + entity + '_one']: czech[0], ['entity.' + entity + '_few']: czech[1], ['entity.' + entity + '_many']: czech[2], ['entity.' + entity + '_other']: czech[2] }
    : { ['entity.' + entity + '_one']: en[0], ['entity.' + entity + '_other']: en[1] }
  return {
    ui: pick({ 'tasks.list': ['Tasks', 'Úkoly'], 'tasks.detail': ['Task detail', 'Detail úkolu'], 'tasks.open': ['Unfinished', 'Rozpracované'], 'tasks.mine': ['My open', 'Moje otevřené'], 'tasks.month': ['This month', 'Tento měsíc'], 'tasks.mineMonth': ['My month', 'Můj měsíc'] }),
    domain: { ...plural('task', ['task', 'tasks'], ['úkol', 'úkoly', 'úkolů']), ...pick({
      'field.task.title': ['Title', 'Název'], 'field.task.status': ['Status', 'Stav'], 'field.task.owner': ['Owner', 'Řešitel'], 'field.task.project': ['Project', 'Projekt'], 'field.task.done': ['Closed', 'Uzavřeno'], 'field.task.due': ['Due', 'Termín'], 'field.task.estimate': ['Estimate', 'Odhad'],
      'enum.task.status.open': ['Open', 'Otevřený'], 'enum.task.status.waiting': ['Waiting', 'Čeká'], 'enum.task.status.done': ['Done', 'Hotovo'] }) },
  }
}
const i18n = createAuthI18n({ languages: ['en', 'cs'], catalogs: { en: words(false), cs: words(true) } })
const lang = new URLSearchParams(location.search).get('lang')
if (lang) void i18n.changeLanguage(lang)
const root = createRootRoute({ component: () => h(Shell, { manifest }, h(Outlet)) })
const tree = root.addChildren(routes.map(definition => {
  const route = createRoute({ getParentRoute: () => root, path: definition.path, validateSearch: (search: Record<string, unknown>) => parseSearch(definition, search.lang ? Object.fromEntries(Object.entries(search).filter(([key]) => key !== 'lang')) : search),
    component: () => h(RouteView, { definition, route: definition, routes, entities, params: route.useParams(), search: {} }) })
  return route
}))
const router = createRouter({ routeTree: tree })
createRoot(document.getElementById('app')!).render(h(AuthShell, { manifest, i18n, navigate: path => router.navigate({ to: path }) }, h(RouterProvider, { router })))
