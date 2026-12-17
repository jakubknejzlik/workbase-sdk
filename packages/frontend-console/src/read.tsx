import { useLocation, useRouter } from '@tanstack/react-router'
import { entityNavigationLabel } from './navigation'
import { useTranslation } from 'react-i18next'
import { ResourcePage } from '@workbasehq/ui'
import { useState, useEffect, useRef } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { type Result } from '@workbasehq/console-generated/read'
import { GeneratedReadPage } from '@workbasehq/console-generated/screens'
import { GeneratedActions, GeneratedRowActions, GeneratedCreateDialog, HeaderCommands, resourceCreateLabel } from '@workbasehq/console-generated/writes'
import { ContextCreateAction } from '../../console-generated/src/write-screens'
import { listCommandActions } from '../../console-generated/src/write'
import { useOrganization } from './api/queries'
import { api, sessionRequestsAllowed } from './api/client'
import { importFingerprint } from '../../console-generated/src/import-model'
import type { WriteMetadata } from '../../console-generated/src/write-screens'
import type { RuntimeConsole } from './api/runtime-model'
import type { Me } from './api/queries'
import { ReferenceAuthority } from '../../console-generated/src/reference-authority'
import { useRuntimeModel, refreshRuntimeModel, runtimeModelOptions } from './api/runtime-model'
import { Failure, Loading, QueryError } from './screens'
export function ReadPage({ orgId, entity, id }: { orgId: string; entity: string; id?: string }) {
  const { t, i18n } = useTranslation()
  const location = useLocation()
  const router = useRouter()
  const [createOpen, setCreateOpen] = useState(false)
  const [createValues, setCreateValues] = useState<Record<string, string>>({})
  const createTrigger = useRef<HTMLElement | null>(null)
  useEffect(() => { setCreateOpen(false) }, [orgId, entity, id])
  const client = useQueryClient()
  const importLive = useRef({ active: true, orgId, entity })
  importLive.current = { active: true, orgId, entity }
  useEffect(() => { importLive.current.active = true; return () => { importLive.current.active = false } }, [])
  // Resource refusals stay closed; command refusals suppress only that command.
  const deniedKey = ['resource-denied', orgId, entity, id ?? '']
  const denied = useQuery({ queryKey: deniedKey, queryFn: () => false, initialData: false, enabled: false, gcTime: Infinity }).data
  const deniedCommandsKey = ['command-denied', orgId, entity, id ?? '']
  const deniedCommands = useQuery({ queryKey: deniedCommandsKey, queryFn: (): string[] => [], initialData: [] as string[], enabled: false, gcTime: Infinity }).data
  const runtime = useRuntimeModel(orgId)
  const me = useOrganization(orgId)
  if (denied) return <ResourcePage title={t('forbidden')}><p>{t('resourceForbidden', { resource: t(`entity_${entity}`).toLocaleLowerCase(i18n.language) })}</p></ResourcePage>
  if (deniedCommands.length && me.isSuccess && (!me.data.user || !me.data.memberships.some(membership => membership.organization_id === orgId))) return <Failure kind="forbidden" />
  const unavailable = me.error ? <QueryError error={me.error} /> : runtime.error ? <QueryError error={runtime.error} /> : undefined
  if (!runtime.data) return unavailable ?? <Loading />
  const { model, capabilities, console: registry } = runtime.data
  const caps = deniedCommands.length ? { ...capabilities, commands: capabilities.commands.filter(command => !deniedCommands.includes(command)) } : capabilities
  if (!Object.hasOwn(model.entities, entity)) return <Failure kind="notFound" />
  const request = (query: import('@workbasehq/console-generated/read').ReadQuery) => api<Result>('/query', { method: 'POST', body: query, orgId })
  // A routine identity poll retains loaded authority; pending/error/foreign scope does not.
  const readBlocked = runtime.isFetching || runtime.isError || !me.isSuccess || !me.data.user || !me.data.memberships.some(membership => membership.organization_id === orgId)
  const mutation = { readBlocked, onDenied: (command?: string) => {
    if (command) client.setQueryData<string[]>(deniedCommandsKey, previous => [...new Set([...(previous ?? []), command])])
    else client.setQueryData(deniedKey, true)
    void refreshRuntimeModel(client, orgId)
  }, model, caps, orgId, entity, request, write: (path: string, method: string, body?: unknown, key?: string, metadata?: WriteMetadata) => {
    // Check the cache at dispatch too: a queued mutation may hold pre-denial props.
    if (readBlocked || client.getQueryData(deniedKey) || (path.startsWith('/commands/') && client.getQueryData<string[]>(deniedCommandsKey)?.includes(path.slice('/commands/'.length)))) return Promise.reject({ code: 'action_unavailable' })
    return api(path, { method, body, orgId, idempotencyKey: key, ...metadata })
  } }
  const expectedImportAuthority = me.data?.user ? importFingerprint(model, capabilities, orgId, entity, me.data.user.id) : undefined
  const currentImportAuthority = () => {
    const target = router.latestLocation.pathname.replace(/\/$/, '').split('/').map(segment => { try { return decodeURIComponent(segment) } catch { return segment } })
    if (JSON.stringify(target) !== JSON.stringify(['', 'o', orgId, 'e', entity])) return undefined
    if (!importLive.current.active || importLive.current.orgId !== orgId || importLive.current.entity !== entity || !sessionRequestsAllowed() || client.getQueryData(deniedKey)) return undefined
    const liveRuntime = client.getQueryState<RuntimeConsole>(['console-model', orgId])
    const liveMe = client.getQueryState<Me>(['organization', orgId])
    if (liveRuntime?.status !== 'success' || liveMe?.status !== 'success' || !liveMe.data?.user || !liveMe.data.memberships.some(item => item.organization_id === orgId)) return undefined
    const live = importFingerprint(liveRuntime.data!.model, liveRuntime.data!.capabilities, orgId, entity, liveMe.data.user.id)
    return live === expectedImportAuthority ? live : undefined
  }
  const importAuthority = { current: currentImportAuthority, organization: () => {
    if (!currentImportAuthority()) return undefined
    const membership = client.getQueryData<Me>(['organization', orgId])?.memberships.find(item => item.organization_id === orgId)
    return { id: orgId, ...(membership?.name ? { name: membership.name } : {}) }
  }, pending: () => client.getQueryState(['console-model', orgId])?.fetchStatus === 'fetching', refresh: async (beforeSend?: () => Promise<void>) => {
    if (!currentImportAuthority()) return undefined
    await beforeSend?.()
    if (!currentImportAuthority()) return undefined
    const nextMe = await api<Me>('/me?scope=organization', { orgId })
    if (!currentImportAuthority()) return undefined
    await beforeSend?.()
    if (!currentImportAuthority()) return undefined
    const next = await runtimeModelOptions(orgId).queryFn()
    if (!currentImportAuthority()) return undefined
    client.setQueryData(['organization', orgId], nextMe)
    // An unchanged access recheck must not refetch the list before commit.
    if (!nextMe.user || importFingerprint(next.model, next.capabilities, orgId, entity, nextMe.user.id) !== expectedImportAuthority) client.setQueryData(['console-model', orgId], next)
    return currentImportAuthority()
  } }
  return <ReferenceAuthority.Provider value={{ actor: me.isSuccess ? me.data.user?.id : undefined, observedAt: runtime.dataUpdatedAt }}><GeneratedReadPage key={id ? JSON.stringify([model.instance, me.data?.user?.id, orgId, entity, id]) : `${orgId}/${entity}`} {...mutation} importAuthority={importAuthority} unavailable={unavailable} savedViewsScope={me.isSuccess && me.data.user && me.data.memberships.some(membership => membership.organization_id === orgId) ? { instance: model.instance, userId: me.data.user.id, orgId } : undefined} id={id} title={t(entityNavigationLabel(registry.modelUi?.navigation, entity, (location.search as { view?: string }).view))}
    primaryAction={!id && (caps.entities[entity]?.operations.includes('create') || listCommandActions(model, entity, caps).create) ? { label: resourceCreateLabel(model, entity, i18n.language, t, caps), onAction: () => { createTrigger.current = document.activeElement as HTMLElement; setCreateValues({}); setCreateOpen(true) } } : undefined}
    calendarCreate={values => { createTrigger.current = document.activeElement as HTMLElement; setCreateValues(values); setCreateOpen(true) }}
    embeddedCreate={(target, lockedValues) => <ContextCreateAction key={`${target}/${JSON.stringify(lockedValues)}`} {...mutation} entity={target} lockedValues={lockedValues} />}
    rowActions={(row, disabled) => <GeneratedRowActions {...mutation} row={row} disabled={disabled} />}
    actions={(row, blocked) => row ? <GeneratedActions {...mutation} readBlocked={mutation.readBlocked || blocked} row={row} /> : <HeaderCommands {...mutation} />} />
    {!unavailable && <GeneratedCreateDialog initialValues={createValues} key={JSON.stringify([model.instance, me.data?.user?.id, orgId, entity])} {...mutation} open={createOpen} onOpenChange={setCreateOpen} onCloseAutoFocus={event => { if (createTrigger.current?.isConnected) { event.preventDefault(); createTrigger.current.focus() } }} />}
  </ReferenceAuthority.Provider>
}
