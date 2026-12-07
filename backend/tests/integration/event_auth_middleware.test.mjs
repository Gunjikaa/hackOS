/**
 * Integration tests for Task 2.5 — Event-Scoped Authorization Middleware
 * Tests verifyEventMembership and requireEventRole against real PostgreSQL data.
 *
 * Run: node backend/tests/integration/event_auth_middleware.test.mjs
 */

import http from 'node:http';
import crypto from 'node:crypto';
import express from 'express';
import cookieParser from 'cookie-parser';
import { authRouter } from '../../dist/modules/auth/auth.routes.js';
import { requireAuth } from '../../dist/middleware/requireAuth.js';
import { requireEventRole } from '../../dist/middleware/requireEventRole.js';
import { errorHandler } from '../../dist/middleware/errorHandler.js';
import { prisma } from '../../dist/lib/db.js';

function request(server, method, path, { body, cookie } = {}) {
  return new Promise((resolve, reject) => {
    const addr = server.address();
    const options = {
      hostname: '127.0.0.1',
      port: addr.port,
      path,
      method,
      headers: { 'Content-Type': 'application/json' },
    };
    if (cookie) options.headers['Cookie'] = cookie;

    const req = http.request(options, (res) => {
      let data = '';
      res.on('data', (c) => (data += c));
      res.on('end', () => {
        let json;
        try {
          json = JSON.parse(data);
        } catch {
          json = null;
        }
        resolve({ status: res.statusCode, headers: res.headers, body: json });
      });
    });
    req.on('error', reject);
    if (body) req.write(JSON.stringify(body));
    req.end();
  });
}

let passed = 0;
let failed = 0;

function assert(condition, message) {
  if (!condition) throw new Error(`Assertion failed: ${message}`);
}

async function test(name, fn) {
  try {
    await fn();
    console.log(`  ✓ ${name}`);
    passed++;
  } catch (err) {
    console.error(`  ✗ ${name}`);
    console.error(`    ${err.message}`);
    failed++;
  }
}

function extractSessionCookie(headers) {
  const setCookie = headers['set-cookie'];
  if (!setCookie) return null;
  const cookies = Array.isArray(setCookie) ? setCookie : [setCookie];
  for (const c of cookies) {
    const match = c.match(/^hackos_session=([^;]*)/);
    if (match) return match[1];
  }
  return null;
}

// Build an isolated test Express app so no dummy routes are added to src/app.ts
function createTestApp() {
  const app = express();
  app.use(cookieParser());
  app.use(express.json());
  app.use('/api/v1/auth', authRouter);

  const sendContext = (req, res) => {
    res.status(200).json({
      data: {
        user: req.user,
        event: req.event,
        eventMember: req.eventMember,
      },
    });
  };

  app.get('/test/events/:eventId/organizer', requireAuth, requireEventRole(['ORGANIZER']), sendContext);
  app.get('/test/events/:eventId/participant', requireAuth, requireEventRole(['PARTICIPANT']), sendContext);
  app.get('/test/events/:eventId/judge', requireAuth, requireEventRole(['JUDGE']), sendContext);
  app.get('/test/events/:eventId/staff', requireAuth, requireEventRole(['ORGANIZER', 'JUDGE']), sendContext);
  app.get('/test/events/:eventId/empty-roles', requireAuth, requireEventRole([]), sendContext);
  app.get('/test/custom/:customId/organizer', requireAuth, requireEventRole(['ORGANIZER'], { paramName: 'customId' }), sendContext);
  app.get('/test/no-auth/:eventId', requireEventRole(['ORGANIZER']), sendContext);

  app.use(errorHandler);
  return app;
}

const app = createTestApp();
const server = http.createServer(app);
await new Promise((r) => server.listen(0, '127.0.0.1', r));

const suffix = `${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
const PASSWORD = 'EventAuth123!';

const createdUserIds = [];
const createdEventIds = [];

async function registerAndLogin(label) {
  const email = `evauth_${label}_${suffix}@example.com`;
  const reg = await request(server, 'POST', '/api/v1/auth/register', {
    body: { email, password: PASSWORD, displayName: `User ${label}` },
  });
  assert(reg.status === 201, `Register failed for ${label}: ${JSON.stringify(reg.body)}`);
  const userId = reg.body.data.id;
  createdUserIds.push(userId);

  const login = await request(server, 'POST', '/api/v1/auth/login', {
    body: { email, password: PASSWORD },
  });
  assert(login.status === 200, `Login failed for ${label}: ${JSON.stringify(login.body)}`);
  const token = extractSessionCookie(login.headers);
  assert(token, `No cookie for ${label}`);

  return { id: userId, email, cookie: `hackos_session=${token}` };
}

try {
  // Users:
  // - organizerUser: ORGANIZER (ACTIVE) in Event A, PARTICIPANT (ACTIVE) in Event B
  // - participantUser: PARTICIPANT (ACTIVE) in Event A
  // - judgeUser: JUDGE (ACTIVE) in Event A
  // - nonMemberUser: no membership in Event A or Event B
  // - invitedUser: ORGANIZER (INVITED) in Event A
  // - suspendedOwnerUser: Event C ownerId, but SUSPENDED EventMember in Event C
  // - ownerWithoutMembershipUser: Event D ownerId, with NO EventMember row in Event D
  const organizerUser = await registerAndLogin('organizer');
  const participantUser = await registerAndLogin('participant');
  const judgeUser = await registerAndLogin('judge');
  const nonMemberUser = await registerAndLogin('nonmember');
  const invitedUser = await registerAndLogin('invited');
  const suspendedOwnerUser = await registerAndLogin('suspended_owner');
  const ownerWithoutMembershipUser = await registerAndLogin('owner_no_member');

  const eventA = await prisma.event.create({
    data: {
      ownerId: organizerUser.id,
      name: 'HackOS Alpha',
      slug: `hackos-alpha-${suffix}`,
    },
  });
  createdEventIds.push(eventA.id);

  const eventB = await prisma.event.create({
    data: {
      ownerId: judgeUser.id,
      name: 'HackOS Beta',
      slug: `hackos-beta-${suffix}`,
    },
  });
  createdEventIds.push(eventB.id);

  const eventC = await prisma.event.create({
    data: {
      ownerId: suspendedOwnerUser.id,
      name: 'HackOS Gamma',
      slug: `hackos-gamma-${suffix}`,
    },
  });
  createdEventIds.push(eventC.id);

  const eventD = await prisma.event.create({
    data: {
      ownerId: ownerWithoutMembershipUser.id,
      name: 'HackOS Delta',
      slug: `hackos-delta-${suffix}`,
    },
  });
  createdEventIds.push(eventD.id);

  await prisma.eventMember.createMany({
    data: [
      { eventId: eventA.id, userId: organizerUser.id, role: 'ORGANIZER', status: 'ACTIVE' },
      { eventId: eventA.id, userId: participantUser.id, role: 'PARTICIPANT', status: 'ACTIVE' },
      { eventId: eventA.id, userId: judgeUser.id, role: 'JUDGE', status: 'ACTIVE' },
      { eventId: eventA.id, userId: invitedUser.id, role: 'ORGANIZER', status: 'INVITED' },
      { eventId: eventB.id, userId: organizerUser.id, role: 'PARTICIPANT', status: 'ACTIVE' },
      { eventId: eventB.id, userId: judgeUser.id, role: 'ORGANIZER', status: 'ACTIVE' },
      { eventId: eventC.id, userId: suspendedOwnerUser.id, role: 'ORGANIZER', status: 'SUSPENDED' },
    ],
  });

  console.log('\n  Task 2.5 — Event-scoped authorization middleware\n');

  // 1. Unauthenticated access
  await test('Unauthenticated request → 401 UNAUTHENTICATED', async () => {
    const res = await request(server, 'GET', `/test/events/${eventA.id}/organizer`);
    assert(res.status === 401, `Expected 401, got ${res.status}`);
    assert(res.body?.error?.code === 'UNAUTHENTICATED', `Unexpected code: ${res.body?.error?.code}`);
  });

  await test('requireEventRole without req.user → 401 UNAUTHENTICATED', async () => {
    const res = await request(server, 'GET', `/test/no-auth/${eventA.id}`);
    assert(res.status === 401, `Expected 401, got ${res.status}`);
    assert(res.body?.error?.code === 'UNAUTHENTICATED', `Unexpected code: ${res.body?.error?.code}`);
  });

  // 2. Malformed UUID (must not query DB)
  await test('Malformed eventId UUID → 400 VALIDATION_ERROR without DB lookup', async () => {
    const originalFindUnique = prisma.event.findUnique.bind(prisma.event);
    let dbCalls = 0;
    prisma.event.findUnique = (...args) => {
      dbCalls++;
      return originalFindUnique(...args);
    };
    try {
      const res = await request(server, 'GET', '/test/events/not-a-uuid/organizer', {
        cookie: organizerUser.cookie,
      });
      assert(res.status === 400, `Expected 400, got ${res.status}`);
      assert(res.body?.error?.code === 'VALIDATION_ERROR', `Unexpected code: ${res.body?.error?.code}`);
      assert(dbCalls === 0, `Expected 0 DB calls, got ${dbCalls}`);
    } finally {
      prisma.event.findUnique = originalFindUnique;
    }
  });

  // 3. Missing event
  await test('Missing event UUID → 404 NOT_FOUND', async () => {
    const missingId = crypto.randomUUID();
    const res = await request(server, 'GET', `/test/events/${missingId}/organizer`, {
      cookie: organizerUser.cookie,
    });
    assert(res.status === 404, `Expected 404, got ${res.status}`);
    assert(res.body?.error?.code === 'NOT_FOUND', `Unexpected code: ${res.body?.error?.code}`);
  });

  // 4. Non-member
  await test('Authenticated non-member → 403 FORBIDDEN', async () => {
    const res = await request(server, 'GET', `/test/events/${eventA.id}/participant`, {
      cookie: nonMemberUser.cookie,
    });
    assert(res.status === 403, `Expected 403, got ${res.status}`);
    assert(res.body?.error?.code === 'FORBIDDEN', `Unexpected code: ${res.body?.error?.code}`);
  });

  // 5. ORGANIZER permissions & request context attachment
  await test('Active ORGANIZER succeeds on organizer/staff routes and attaches req.event & req.eventMember', async () => {
    const res = await request(server, 'GET', `/test/events/${eventA.id}/organizer`, {
      cookie: organizerUser.cookie,
    });
    assert(res.status === 200, `Expected 200, got ${res.status}: ${JSON.stringify(res.body)}`);
    const data = res.body?.data;
    assert(data?.event?.id === eventA.id, 'req.event.id mismatch');
    assert(data?.event?.ownerId === organizerUser.id, 'req.event.ownerId mismatch');
    assert(data?.event?.slug === eventA.slug, 'req.event.slug mismatch');
    assert(data?.event?.name === eventA.name, 'req.event.name mismatch');
    assert(data?.eventMember?.eventId === eventA.id, 'req.eventMember.eventId mismatch');
    assert(data?.eventMember?.userId === organizerUser.id, 'req.eventMember.userId mismatch');
    assert(data?.eventMember?.role === 'ORGANIZER', 'req.eventMember.role mismatch');
    assert(data?.eventMember?.status === 'ACTIVE', 'req.eventMember.status mismatch');

    const staffRes = await request(server, 'GET', `/test/events/${eventA.id}/staff`, {
      cookie: organizerUser.cookie,
    });
    assert(staffRes.status === 200, `Expected 200 on staff route, got ${staffRes.status}`);

    const customParamRes = await request(server, 'GET', `/test/custom/${eventA.id}/organizer`, {
      cookie: organizerUser.cookie,
    });
    assert(customParamRes.status === 200, `Expected 200 with custom paramName, got ${customParamRes.status}`);

    const participantRouteRes = await request(server, 'GET', `/test/events/${eventA.id}/participant`, {
      cookie: organizerUser.cookie,
    });
    assert(participantRouteRes.status === 403, `Expected 403 on participant-only route, got ${participantRouteRes.status}`);
  });

  // 6. PARTICIPANT permissions
  await test('Active PARTICIPANT allowed on participant route, denied on organizer/judge routes', async () => {
    const okRes = await request(server, 'GET', `/test/events/${eventA.id}/participant`, {
      cookie: participantUser.cookie,
    });
    assert(okRes.status === 200, `Expected 200, got ${okRes.status}`);
    assert(okRes.body?.data?.eventMember?.role === 'PARTICIPANT', 'Expected PARTICIPANT role');

    const orgRes = await request(server, 'GET', `/test/events/${eventA.id}/organizer`, {
      cookie: participantUser.cookie,
    });
    assert(orgRes.status === 403, `Expected 403 on organizer route, got ${orgRes.status}`);
    assert(orgRes.body?.error?.code === 'FORBIDDEN', 'Expected FORBIDDEN');

    const judgeRes = await request(server, 'GET', `/test/events/${eventA.id}/judge`, {
      cookie: participantUser.cookie,
    });
    assert(judgeRes.status === 403, `Expected 403 on judge route, got ${judgeRes.status}`);
  });

  // 7. JUDGE permissions
  await test('Active JUDGE allowed on judge/staff routes, denied on organizer/participant routes', async () => {
    const okRes = await request(server, 'GET', `/test/events/${eventA.id}/judge`, {
      cookie: judgeUser.cookie,
    });
    assert(okRes.status === 200, `Expected 200, got ${okRes.status}`);
    assert(okRes.body?.data?.eventMember?.role === 'JUDGE', 'Expected JUDGE role');

    const staffRes = await request(server, 'GET', `/test/events/${eventA.id}/staff`, {
      cookie: judgeUser.cookie,
    });
    assert(staffRes.status === 200, `Expected 200 on staff route, got ${staffRes.status}`);

    const orgRes = await request(server, 'GET', `/test/events/${eventA.id}/organizer`, {
      cookie: judgeUser.cookie,
    });
    assert(orgRes.status === 403, `Expected 403 on organizer route, got ${orgRes.status}`);

    const partRes = await request(server, 'GET', `/test/events/${eventA.id}/participant`, {
      cookie: judgeUser.cookie,
    });
    assert(partRes.status === 403, `Expected 403 on participant route, got ${partRes.status}`);
  });

  // 8. Cross-event role isolation
  await test('Cross-event role isolation: ORGANIZER in Event A is denied organizer access in Event B (PARTICIPANT)', async () => {
    const eventARes = await request(server, 'GET', `/test/events/${eventA.id}/organizer`, {
      cookie: organizerUser.cookie,
    });
    assert(eventARes.status === 200, `Expected 200 in Event A, got ${eventARes.status}`);

    const eventBOrgRes = await request(server, 'GET', `/test/events/${eventB.id}/organizer`, {
      cookie: organizerUser.cookie,
    });
    assert(eventBOrgRes.status === 403, `Expected 403 in Event B organizer route, got ${eventBOrgRes.status}`);
    assert(eventBOrgRes.body?.error?.code === 'FORBIDDEN', 'Expected FORBIDDEN');

    const eventBPartRes = await request(server, 'GET', `/test/events/${eventB.id}/participant`, {
      cookie: organizerUser.cookie,
    });
    assert(eventBPartRes.status === 200, `Expected 200 in Event B participant route, got ${eventBPartRes.status}`);
  });

  // 9. Inactive memberships & ownerId non-bypass
  await test('INVITED membership → 403 FORBIDDEN even when role matches', async () => {
    const res = await request(server, 'GET', `/test/events/${eventA.id}/organizer`, {
      cookie: invitedUser.cookie,
    });
    assert(res.status === 403, `Expected 403 for INVITED member, got ${res.status}`);
    assert(res.body?.error?.code === 'FORBIDDEN', 'Expected FORBIDDEN');
  });

  await test('SUSPENDED membership → 403 FORBIDDEN (Event.ownerId does not bypass)', async () => {
    const res = await request(server, 'GET', `/test/events/${eventC.id}/organizer`, {
      cookie: suspendedOwnerUser.cookie,
    });
    assert(res.status === 403, `Expected 403 for SUSPENDED owner, got ${res.status}`);
    assert(res.body?.error?.code === 'FORBIDDEN', 'Expected FORBIDDEN');
  });

  await test('Event.ownerId without EventMember row → 403 FORBIDDEN', async () => {
    const res = await request(server, 'GET', `/test/events/${eventD.id}/organizer`, {
      cookie: ownerWithoutMembershipUser.cookie,
    });
    assert(res.status === 403, `Expected 403 when owner has no EventMember row, got ${res.status}`);
    assert(res.body?.error?.code === 'FORBIDDEN', 'Expected FORBIDDEN');
  });

  await test('Empty allowedRoles fails closed → 403 FORBIDDEN', async () => {
    const res = await request(server, 'GET', `/test/events/${eventA.id}/empty-roles`, {
      cookie: organizerUser.cookie,
    });
    assert(res.status === 403, `Expected 403, got ${res.status}`);
    assert(res.body?.error?.code === 'FORBIDDEN', 'Expected FORBIDDEN');
  });

  // 10. Database error forwarding
  await test('Database error during event membership lookup forwards to next(error) → 500', async () => {
    const originalFindUnique = prisma.event.findUnique.bind(prisma.event);
    prisma.event.findUnique = () => Promise.reject(new Error('Simulated event authz DB failure'));
    try {
      const res = await request(server, 'GET', `/test/events/${eventA.id}/organizer`, {
        cookie: organizerUser.cookie,
      });
      assert(res.status === 500, `Expected 500, got ${res.status}`);
      assert(
        res.body?.error?.code === 'INTERNAL_SERVER_ERROR',
        `Expected INTERNAL_SERVER_ERROR, got ${res.body?.error?.code}`
      );
    } finally {
      prisma.event.findUnique = originalFindUnique;
    }
  });
} finally {
  // Exact-ID cleanup: delete events first (Event.ownerId has onDelete: Restrict on User,
  // and EventMember has onDelete: Cascade on Event + Restrict on User).
  try {
    if (createdEventIds.length > 0) {
      await prisma.event.deleteMany({ where: { id: { in: createdEventIds } } });
    }
    if (createdUserIds.length > 0) {
      await prisma.user.deleteMany({ where: { id: { in: createdUserIds } } });
    }
  } catch (cleanupErr) {
    console.error('  [warn] Cleanup error:', cleanupErr.message);
  }
  await prisma.$disconnect();
  server.close();
}

console.log(`\n  ${passed} passed, ${failed} failed\n`);
if (failed > 0) process.exit(1);
