import '@workbasehq/plugins/local-auth/better-auth-als-preseed'
import { createApp, type RuntimeEnv } from '@workbasehq/core'
import { bootstrap } from '@workbasehq/test-support/bootstrap'
import { filtersFixture } from './config'
const config = filtersFixture()
let app: ReturnType<typeof createApp> | undefined
let publicOrigin: string | undefined
export default { async fetch(request: Request, env: RuntimeEnv, ctx: ExecutionContext) {
  const url = new URL(request.url)
  if (url.pathname.startsWith('/__test/') && request.headers.get('X-Test-Control') === 'synthetic-ui-control') {
    if (url.pathname === '/__test/seed') {
      const candidate = request.headers.get('X-Test-Origin') ?? ''
      if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(candidate)) return new Response('Invalid test origin', { status: 400 })
      publicOrigin = candidate
      await bootstrap(env.DB, config)
      await seed(env.DB)
    } else if (url.pathname === '/__test/mail') {
      return Response.json({ link: await env.DB.prepare('SELECT body FROM email_outbox WHERE recipient=? ORDER BY created_at DESC LIMIT 1').bind(url.searchParams.get('email')).first('body') })
    }
    return Response.json({ ok: true })
  }
  if (!publicOrigin) return new Response('Seed first', { status: 503 })
  const runtime = { ...env, IDENTITY: { baseURL: publicOrigin, secret: 'synthetic-access-secret-at-least-32' } }
  const headers = new Headers(request.headers); headers.set('Host', new URL(publicOrigin).host)
  const original = new Request<unknown, CfProperties>(publicOrigin + url.pathname + url.search, new Request(request, { headers }))
  app ??= createApp(config, runtime)
  return app.fetch(original, runtime, ctx)
} }
/** Two linked people and a third role, and tasks on both sides of the month boundary of Europe/Prague. */
async function seed(db: D1Database) {
  const now = new Date().toISOString()
  await db.exec("INSERT INTO organizations VALUES ('org-a','A')")
  for (const [id, role] of [['alice', 'staff'], ['bob', 'staff'], ['carol', 'limited']] as const) {
    const email = id + '@example.test'
    await db.prepare('INSERT INTO users (id,organization_id,email,name,created_at,updated_at) VALUES (?,?,?,?,?,?)').bind(id, 'org-a', email, id, now, now).run()
    await db.prepare('INSERT INTO "user" (id,name,email,"emailVerified","createdAt","updatedAt") VALUES (?,?,?,1,?,?)').bind(id, id, email, now, now).run()
    await db.prepare('INSERT INTO identity_profiles (user_id,first_name,last_name,updated_at) VALUES (?,?,?,?)').bind(id, 'Synthetic', 'Person', now).run()
    await db.prepare("INSERT INTO identities VALUES (?,'local','local',?,?)").bind(id, id, now).run()
    await db.prepare('INSERT INTO memberships VALUES (?,?,?)').bind(id, 'org-a', role).run()
  }
  for (const [id, name, user] of [['person-a', 'Person A', 'alice'], ['person-b', 'Person B', 'bob']] as const)
    await db.prepare('INSERT INTO person (id,organization_id,name,user,created_at,updated_at) VALUES (?,?,?,?,?,?)').bind(id, 'org-a', name, user, now, now).run()
  for (const [id, name] of [['project-a', 'Project Alpha'], ['project-b', 'Project Beta']] as const)
    await db.prepare('INSERT INTO project (id,organization_id,name,created_at,updated_at) VALUES (?,?,?,?,?)').bind(id, 'org-a', name, now, now).run()
  const tasks = [
    ['Task 1', 'open', 'person-a', 'project-a', 0, '2027-03-31T21:59:59.000Z', 1],
    ['Task 2', 'open', 'person-a', 'project-b', 0, '2027-03-31T22:00:00.000Z', 3],
    ['Task 3', 'done', 'person-a', 'project-a', 1, '2027-04-30T21:59:59.000Z', 5],
    ['Task 4', 'open', 'person-b', 'project-a', 0, '2027-04-15T10:00:00.000Z', 8],
    ['Task 5', 'waiting', 'person-b', 'project-b', 0, '2027-04-30T22:00:00.000Z', 13],
    ['Task 6', 'open', 'person-b', 'project-b', 1, '2027-05-10T10:00:00.000Z', 2],
  ] as const
  for (const [title, status, owner, project, done, due, estimate] of tasks)
    await db.prepare('INSERT INTO task (id,organization_id,title,status,owner,project,done,due,estimate,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)')
      .bind('task-' + title.slice(-1), 'org-a', title, status, owner, project, done, due, estimate, now, now).run()
}
