import '@workbasehq/plugins/local-auth/better-auth-als-preseed'
import { createApp, type RuntimeEnv } from '@workbasehq/core'
import { bootstrap } from '@workbasehq/test-support/bootstrap'
import { relationFixture } from './config'
const config = relationFixture()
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
    } else if (url.pathname === '/__test/booking') {
      return Response.json(await env.DB.prepare('SELECT title,starts,seats,price,paid,notes FROM booking WHERE title=?').bind(url.searchParams.get('title')).first())
    } else if (url.pathname === '/__test/deadline') {
      return Response.json(await env.DB.prepare('SELECT due FROM deadline WHERE id=?').bind('deadline-a').first())
    } else if (url.pathname === '/__test/contact') {
      return Response.json(await env.DB.prepare('SELECT name,company FROM contact WHERE name=?').bind(url.searchParams.get('name')).first())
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
/** A staff member and a guest who may not read contacts, three companies (one withheld from staff) and a full page of contacts. */
async function seed(db: D1Database) {
  const now = new Date().toISOString(), email = 'staff@example.test'
  await db.exec("INSERT INTO organizations VALUES ('org-a','A')")
  await db.prepare('INSERT INTO users (id,email,password_hash,salt,organization_id,name,role,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)').bind('staff', email, 'x', 'x', 'org-a', 'staff', 'staff', now, now).run()
  await db.prepare('INSERT INTO "user" (id,name,email,"emailVerified","createdAt","updatedAt") VALUES (?,?,?,1,?,?)').bind('staff', 'staff', email, now, now).run()
  await db.prepare('INSERT INTO identity_profiles (user_id,first_name,last_name,updated_at) VALUES (?,?,?,?)').bind('staff', 'Staff', 'Example', now).run()
  await db.prepare("INSERT INTO identities VALUES ('staff','local','local','staff',?)").bind(now).run()
  await db.prepare("INSERT INTO memberships VALUES ('staff','org-a','staff')").run()
  await db.prepare('INSERT INTO users (id,email,password_hash,salt,organization_id,name,role,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)').bind('guest', 'guest@example.test', 'x', 'x', 'org-a', 'guest', 'guest', now, now).run()
  await db.prepare('INSERT INTO "user" (id,name,email,"emailVerified","createdAt","updatedAt") VALUES (?,?,?,1,?,?)').bind('guest', 'guest', 'guest@example.test', now, now).run()
  await db.prepare('INSERT INTO identity_profiles (user_id,first_name,last_name,updated_at) VALUES (?,?,?,?)').bind('guest', 'Guest', 'Example', now).run()
  await db.prepare("INSERT INTO identities VALUES ('guest','local','local','guest',?)").bind(now).run()
  await db.prepare("INSERT INTO memberships VALUES ('guest','org-a','guest')").run()
  for (const [id, name, restricted] of [['company-a', 'Alpha Example', 0], ['company-b', 'Beta Example', 0], ['company-hidden', 'Withheld Example', 1]] as const)
    await db.prepare('INSERT INTO company (id,organization_id,name,restricted,created_at,updated_at) VALUES (?,?,?,?,?,?)').bind(id, 'org-a', name, restricted, now, now).run()
  await db.prepare('INSERT INTO booking (id,organization_id,title,starts,seats,price,paid,notes,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)').bind('booking-precise', 'org-a', 'Precise booking', '2026-07-01T10:00:30.500Z', 12345, 1234.5, 1, 'First line\nSecond line', now, now).run()
  await db.prepare('INSERT INTO booking (id,organization_id,title,starts,created_at,updated_at) VALUES (?,?,?,?,?,?)').bind('booking-plain', 'org-a', 'Plain booking', '2026-03-01T08:00:00.000Z', now, now).run()
  // A display value far longer than its neighbours, for the alignment of the table's columns.
  await db.prepare('INSERT INTO booking (id,organization_id,title,seats,created_at,updated_at) VALUES (?,?,?,?,?,?)').bind('booking-long', 'org-a', 'A booking with an unusually long synthetic title that does not fit into its column at any tested width', 7, now, now).run()
  await db.prepare('INSERT INTO deadline (id,organization_id,title,due,created_at,updated_at) VALUES (?,?,?,?,?,?)').bind('deadline-a', 'org-a', 'Required deadline', '2026-07-01T10:00:00.000Z', now, now).run()
  for (let i = 1; i <= 25; i++) {
    const name = 'Contact ' + String(i).padStart(2, '0')
    await db.prepare('INSERT INTO contact (id,organization_id,name,company,created_at,updated_at) VALUES (?,?,?,?,?,?)').bind('contact-' + i, 'org-a', name, i === 2 ? 'company-hidden' : 'company-a', now, now).run()
  }
  // More than one page of members for the related card; they sort after the contacts above.
  for (let i = 1; i <= 27; i++) {
    const number = String(i).padStart(2, '0')
    await db.prepare('INSERT INTO contact (id,organization_id,name,company,position,email,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)').bind('member-' + i, 'org-a', 'Member ' + number, 'company-b', 'Role ' + number, `member${number}@example.test`, now, now).run()
  }
}
