/**
 * Integration tests for Event Details, Editing, and Publishing:
 *   - GET /api/v1/events/:eventId
 *   - PATCH /api/v1/events/:eventId
 *   - POST /api/v1/events/:eventId/publish
 *
 * Run: node backend/tests/integration/events_details_publish.test.mjs
 */

import http from 'node:http';
import crypto from 'node:crypto';
import { createApp } from '../../dist/app.js';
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
    if (body !== undefined) req.write(JSON.stringify(body));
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

const app = createApp();
const server = http.createServer(app);
await new Promise((r) => server.listen(0, '127.0.0.1', r));

const suffix = `${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
const PASSWORD = 'DetailsPublish123!';

const createdUserIds = [];
const createdEventIds = [];

async function registerAndLogin(label) {
  const email = `evdp_${label}_${suffix}@example.com`;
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
  const organizer = await registerAndLogin('organizer');
  const participant = await registerAndLogin('participant');
  const judge = await registerAndLogin('judge');
  const outsider = await registerAndLogin('outsider');
  const invited = await registerAndLogin('invited');
  const suspended = await registerAndLogin('suspended');
  const otherOrganizer = await registerAndLogin('other_org');

  // Create draft event via POST /api/v1/events
  const createDraftRes = await request(server, 'POST', '/api/v1/events', {
    cookie: organizer.cookie,
    body: {
      name: `Draft Event ${suffix}`,
      slug: `draft-ev-${suffix.replace(/_/g, '-')}`,
      description: 'Initial draft description',
      timezone: 'UTC',
    },
  });
  assert(createDraftRes.status === 201, `Create draft failed: ${JSON.stringify(createDraftRes.body)}`);
  const draftEvent = createDraftRes.body.data;
  createdEventIds.push(draftEvent.id);

  // Add ACTIVE participant, ACTIVE judge, INVITED, and SUSPENDED members to draftEvent
  await prisma.eventMember.createMany({
    data: [
      { eventId: draftEvent.id, userId: participant.id, role: 'PARTICIPANT', status: 'ACTIVE' },
      { eventId: draftEvent.id, userId: judge.id, role: 'JUDGE', status: 'ACTIVE' },
      { eventId: draftEvent.id, userId: invited.id, role: 'PARTICIPANT', status: 'INVITED' },
      { eventId: draftEvent.id, userId: suspended.id, role: 'PARTICIPANT', status: 'SUSPENDED' },
    ],
  });

  // Create a PUBLISHED event (owned by otherOrganizer) and an ARCHIVED event (owned by organizer)
  const publishedEvent = await prisma.event.create({
    data: {
      ownerId: otherOrganizer.id,
      name: `Published Event ${suffix}`,
      slug: `pub-ev-${suffix.replace(/_/g, '-')}`,
      description: 'Public hackathon',
      timezone: 'America/New_York',
      status: 'PUBLISHED',
      publishedAt: new Date('2026-12-01T12:00:00.000Z'),
    },
  });
  createdEventIds.push(publishedEvent.id);

  await prisma.eventMember.create({
    data: {
      eventId: publishedEvent.id,
      userId: otherOrganizer.id,
      role: 'ORGANIZER',
      status: 'ACTIVE',
    },
  });

  const archivedEvent = await prisma.event.create({
    data: {
      ownerId: organizer.id,
      name: `Archived Event ${suffix}`,
      slug: `arch-ev-${suffix.replace(/_/g, '-')}`,
      status: 'ARCHIVED',
      publishedAt: new Date('2026-11-01T12:00:00.000Z'),
    },
  });
  createdEventIds.push(archivedEvent.id);

  await prisma.eventMember.createMany({
    data: [
      { eventId: archivedEvent.id, userId: organizer.id, role: 'ORGANIZER', status: 'ACTIVE' },
      { eventId: archivedEvent.id, userId: participant.id, role: 'PARTICIPANT', status: 'ACTIVE' },
    ],
  });

  console.log('\n  Event Details, Editing, and Publishing\n');

  // ── Visibility: GET /api/v1/events/:eventId ──────────────────────────────

  await test('GET /events/:eventId validates UUID and returns 404 for missing UUID', async () => {
    const badRes = await request(server, 'GET', '/api/v1/events/not-a-uuid');
    assert(badRes.status === 400, `Expected 400, got ${badRes.status}`);
    assert(badRes.body?.error?.code === 'VALIDATION_ERROR', 'Expected VALIDATION_ERROR');

    const missRes = await request(server, 'GET', `/api/v1/events/${crypto.randomUUID()}`);
    assert(missRes.status === 404, `Expected 404, got ${missRes.status}`);
    assert(missRes.body?.error?.code === 'NOT_FOUND', 'Expected NOT_FOUND');
  });

  await test('GET /events/:eventId returns public details only for PUBLISHED event (unauthenticated & non-member)', async () => {
    const anonRes = await request(server, 'GET', `/api/v1/events/${publishedEvent.id}`);
    assert(anonRes.status === 200, `Expected 200 for anon on published event, got ${anonRes.status}`);
    const d = anonRes.body?.data;
    assert(d?.id === publishedEvent.id, 'id mismatch');
    assert(d?.name === publishedEvent.name, 'name mismatch');
    assert(d?.slug === publishedEvent.slug, 'slug mismatch');
    assert(d?.status === 'PUBLISHED', 'status mismatch');
    assert(!('ownerId' in d), 'Must not expose ownerId publicly');
    assert(!('membership' in d), 'Must not include membership for anonymous viewer');

    const outsiderRes = await request(server, 'GET', `/api/v1/events/${publishedEvent.id}`, {
      cookie: outsider.cookie,
    });
    assert(outsiderRes.status === 200, `Expected 200 for non-member on published event, got ${outsiderRes.status}`);
    assert(!('ownerId' in outsiderRes.body.data), 'Must not expose ownerId to non-member');
    assert(!('membership' in outsiderRes.body.data), 'Non-member must not have membership field');
  });

  await test('GET /events/:eventId hides DRAFT and ARCHIVED events from unauthenticated, non-member, INVITED, and SUSPENDED users (404)', async () => {
    for (const [label, cookie] of [
      ['unauthenticated', undefined],
      ['outsider', outsider.cookie],
      ['invited', invited.cookie],
      ['suspended', suspended.cookie],
    ]) {
      const draftRes = await request(server, 'GET', `/api/v1/events/${draftEvent.id}`, { cookie });
      assert(draftRes.status === 404, `${label} should get 404 on DRAFT event, got ${draftRes.status}`);

      const archRes = await request(server, 'GET', `/api/v1/events/${archivedEvent.id}`, { cookie });
      assert(archRes.status === 404, `${label} should get 404 on ARCHIVED event, got ${archRes.status}`);
    }
  });

  await test('GET /events/:eventId allows ACTIVE members (ORGANIZER, PARTICIPANT, JUDGE) to view their DRAFT/ARCHIVED events', async () => {
    for (const [label, user, expectedRole] of [
      ['organizer', organizer, 'ORGANIZER'],
      ['participant', participant, 'PARTICIPANT'],
      ['judge', judge, 'JUDGE'],
    ]) {
      const res = await request(server, 'GET', `/api/v1/events/${draftEvent.id}`, {
        cookie: user.cookie,
      });
      assert(res.status === 200, `${label} should view DRAFT event (got ${res.status})`);
      assert(res.body?.data?.status === 'DRAFT', 'Expected DRAFT status');
      assert(res.body?.data?.membership?.role === expectedRole, `Expected ${expectedRole} membership`);
      assert(res.body?.data?.membership?.status === 'ACTIVE', 'Expected ACTIVE membership status');
    }

    const partArchRes = await request(server, 'GET', `/api/v1/events/${archivedEvent.id}`, {
      cookie: participant.cookie,
    });
    assert(partArchRes.status === 200, `Participant should view own ARCHIVED event (got ${partArchRes.status})`);
    assert(partArchRes.body?.data?.status === 'ARCHIVED', 'Expected ARCHIVED status');
  });

  // ── Editing: PATCH /api/v1/events/:eventId ───────────────────────────────

  await test('PATCH /events/:eventId enforces ORGANIZER-only authorization and cross-event isolation', async () => {
    const unauth = await request(server, 'PATCH', `/api/v1/events/${draftEvent.id}`, {
      body: { name: 'Hacked Name' },
    });
    assert(unauth.status === 401, `Expected 401, got ${unauth.status}`);

    for (const [label, cookie] of [
      ['participant', participant.cookie],
      ['judge', judge.cookie],
      ['outsider', outsider.cookie],
      ['invited', invited.cookie],
      ['suspended', suspended.cookie],
      ['otherOrganizer (cross-event)', otherOrganizer.cookie],
    ]) {
      const res = await request(server, 'PATCH', `/api/v1/events/${draftEvent.id}`, {
        cookie,
        body: { name: 'Unauthorized Edit Attempt' },
      });
      assert(res.status === 403, `${label} should get 403 on PATCH, got ${res.status}`);
      assert(res.body?.error?.code === 'FORBIDDEN', `Expected FORBIDDEN for ${label}`);
    }
  });

  await test('PATCH /events/:eventId validates input and rejects duplicate slugs', async () => {
    const emptyBody = await request(server, 'PATCH', `/api/v1/events/${draftEvent.id}`, {
      cookie: organizer.cookie,
      body: {},
    });
    assert(emptyBody.status === 400, `Expected 400 for empty body, got ${emptyBody.status}`);
    assert(emptyBody.body?.error?.code === 'VALIDATION_ERROR', 'Expected VALIDATION_ERROR');

    const badTz = await request(server, 'PATCH', `/api/v1/events/${draftEvent.id}`, {
      cookie: organizer.cookie,
      body: { timezone: 'Invalid/Zone' },
    });
    assert(badTz.status === 400, `Expected 400 for bad timezone, got ${badTz.status}`);

    const dupSlug = await request(server, 'PATCH', `/api/v1/events/${draftEvent.id}`, {
      cookie: organizer.cookie,
      body: { slug: publishedEvent.slug },
    });
    assert(dupSlug.status === 409, `Expected 409 for duplicate slug, got ${dupSlug.status}`);
    assert(dupSlug.body?.error?.code === 'CONFLICT', 'Expected CONFLICT');
  });

  await test('PATCH /events/:eventId updates event fields for ORGANIZER and records EVENT_UPDATED audit log', async () => {
    const newSlug = `updated-ev-${suffix.replace(/_/g, '-')}`;
    const res = await request(server, 'PATCH', `/api/v1/events/${draftEvent.id}`, {
      cookie: organizer.cookie,
      body: {
        name: `Updated Draft ${suffix}`,
        slug: `  ${newSlug.toUpperCase()}  `,
        description: null,
        timezone: 'Asia/Kolkata',
        status: 'PUBLISHED', // must be ignored by updateEventSchema
      },
    });
    assert(res.status === 200, `Expected 200, got ${res.status}: ${JSON.stringify(res.body)}`);
    const d = res.body?.data;
    assert(d.name === `Updated Draft ${suffix}`, 'Updated name mismatch');
    assert(d.slug === newSlug, 'Updated slug mismatch');
    assert(d.description === null, 'Updated description should allow null');
    assert(d.timezone === 'Asia/Kolkata', 'Updated timezone mismatch');
    assert(d.status === 'DRAFT', 'PATCH must never bypass publish flow to alter status');

    const logs = await prisma.auditLog.findMany({
      where: { eventId: draftEvent.id, action: 'EVENT_UPDATED' },
    });
    assert(logs.length === 1, `Expected 1 EVENT_UPDATED audit log, got ${logs.length}`);
    assert(logs[0].actorUserId === organizer.id, 'Audit actor mismatch');
    assert(logs[0].metadata?.eventSlug === newSlug, 'Audit eventSlug mismatch');
  });

  // ── Publishing: POST /api/v1/events/:eventId/publish ─────────────────────

  await test('POST /events/:eventId/publish enforces ORGANIZER-only authorization', async () => {
    const unauth = await request(server, 'POST', `/api/v1/events/${draftEvent.id}/publish`);
    assert(unauth.status === 401, `Expected 401, got ${unauth.status}`);

    for (const [label, cookie] of [
      ['participant', participant.cookie],
      ['judge', judge.cookie],
      ['outsider', outsider.cookie],
      ['otherOrganizer', otherOrganizer.cookie],
    ]) {
      const res = await request(server, 'POST', `/api/v1/events/${draftEvent.id}/publish`, {
        cookie,
      });
      assert(res.status === 403, `${label} should get 403 on publish, got ${res.status}`);
    }
  });

  await test('POST /events/:eventId/publish atomically publishes DRAFT event, sets publishedAt, logs audit, and exposes publicly', async () => {
    const pubRes = await request(server, 'POST', `/api/v1/events/${draftEvent.id}/publish`, {
      cookie: organizer.cookie,
    });
    assert(pubRes.status === 200, `Expected 200, got ${pubRes.status}: ${JSON.stringify(pubRes.body)}`);
    const d = pubRes.body?.data;
    assert(d.status === 'PUBLISHED', `Expected PUBLISHED status, got ${d.status}`);
    assert(typeof d.publishedAt === 'string' && d.publishedAt.length > 0, 'Expected non-null publishedAt');

    const firstPublishedAt = d.publishedAt;

    const logs = await prisma.auditLog.findMany({
      where: { eventId: draftEvent.id, action: 'EVENT_PUBLISHED' },
    });
    assert(logs.length === 1, `Expected 1 EVENT_PUBLISHED audit log, got ${logs.length}`);
    assert(logs[0].actorUserId === organizer.id, 'Publish audit actor mismatch');

    // Now visible on unauthenticated GET /events/:eventId and GET /events
    const anonDetail = await request(server, 'GET', `/api/v1/events/${draftEvent.id}`);
    assert(anonDetail.status === 200, `Expected 200 on newly published event, got ${anonDetail.status}`);
    assert(anonDetail.body?.data?.status === 'PUBLISHED', 'Expected PUBLISHED detail');

    const discRes = await request(
      server,
      'GET',
      `/api/v1/events?search=${encodeURIComponent(`Updated Draft ${suffix}`)}`
    );
    assert(discRes.status === 200, `Expected 200 on discovery, got ${discRes.status}`);
    assert(
      discRes.body?.data?.some((e) => e.id === draftEvent.id),
      'Newly published event must appear in public discovery'
    );

    // Idempotent re-publish preserves original publishedAt and does not add duplicate audit logs
    const repubRes = await request(server, 'POST', `/api/v1/events/${draftEvent.id}/publish`, {
      cookie: organizer.cookie,
    });
    assert(repubRes.status === 200, `Expected 200 on idempotent publish, got ${repubRes.status}`);
    assert(repubRes.body?.data?.publishedAt === firstPublishedAt, 'publishedAt must remain unchanged on re-publish');

    const logsAfter = await prisma.auditLog.findMany({
      where: { eventId: draftEvent.id, action: 'EVENT_PUBLISHED' },
    });
    assert(logsAfter.length === 1, 'Idempotent publish must not create duplicate audit logs');
  });

  await test('POST /events/:eventId/publish rejects ARCHIVED event with 409 CONFLICT', async () => {
    const res = await request(server, 'POST', `/api/v1/events/${archivedEvent.id}/publish`, {
      cookie: organizer.cookie,
    });
    assert(res.status === 409, `Expected 409 for ARCHIVED publish, got ${res.status}`);
    assert(res.body?.error?.code === 'CONFLICT', 'Expected CONFLICT');
  });
} finally {
  try {
    if (createdEventIds.length > 0) {
      await prisma.auditLog.deleteMany({ where: { eventId: { in: createdEventIds } } });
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
