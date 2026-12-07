/**
 * Integration tests for Event Creation (POST /api/v1/events)
 *
 * Run: node backend/tests/integration/events_create.test.mjs
 */

import http from 'node:http';
import crypto from 'node:crypto';
import { createApp } from '../../dist/app.js';
import { prisma } from '../../dist/lib/db.js';
import { verifyEventMembership } from '../../dist/middleware/requireEventRole.js';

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
const TEST_EMAIL = `evcreate_${suffix}@example.com`;
const TEST_PASS = 'EventCreate123!';
const TEST_NAME = 'Event Creator';

const createdUserIds = [];
const createdEventIds = [];

try {
  // Register and login user
  const reg = await request(server, 'POST', '/api/v1/auth/register', {
    body: { email: TEST_EMAIL, password: TEST_PASS, displayName: TEST_NAME },
  });
  assert(reg.status === 201, `Registration failed: ${JSON.stringify(reg.body)}`);
  const userId = reg.body.data.id;
  createdUserIds.push(userId);

  const login = await request(server, 'POST', '/api/v1/auth/login', {
    body: { email: TEST_EMAIL, password: TEST_PASS },
  });
  assert(login.status === 200, `Login failed: ${JSON.stringify(login.body)}`);
  const token = extractSessionCookie(login.headers);
  assert(token, 'Missing session cookie from login');
  const cookie = `hackos_session=${token}`;

  console.log('\n  Event Creation (POST /api/v1/events)\n');

  // 1. Unauthenticated access
  await test('Unauthenticated POST /api/v1/events → 401 UNAUTHENTICATED', async () => {
    const res = await request(server, 'POST', '/api/v1/events', {
      body: { name: 'Unauth Hackathon' },
    });
    assert(res.status === 401, `Expected 401, got ${res.status}`);
    assert(res.body?.error?.code === 'UNAUTHENTICATED', `Unexpected error code: ${res.body?.error?.code}`);
  });

  // 2. Success with auto-generated slug, atomic ORGANIZER membership, and AuditLog
  const autoEventName = `Spring Hack ${suffix}`;
  await test('Success with auto-generated slug creates Event, ACTIVE ORGANIZER EventMember, and AuditLog atomically', async () => {
    const res = await request(server, 'POST', '/api/v1/events', {
      cookie,
      body: { name: `  ${autoEventName}  ` },
    });
    assert(res.status === 201, `Expected 201, got ${res.status}: ${JSON.stringify(res.body)}`);

    const ev = res.body?.data;
    assert(ev?.id, 'Expected created event id');
    createdEventIds.push(ev.id);

    assert(ev.ownerId === userId, 'ownerId mismatch');
    assert(ev.name === autoEventName, `Expected trimmed name "${autoEventName}", got "${ev.name}"`);
    assert(ev.slug === `spring-hack-${suffix.replace(/_/g, '-')}`, `Unexpected generated slug: ${ev.slug}`);
    assert(ev.timezone === 'UTC', `Expected default UTC timezone, got ${ev.timezone}`);
    assert(ev.description === null, 'Expected null description when omitted');
    assert(ev.membership?.role === 'ORGANIZER', 'Expected ORGANIZER role in response');
    assert(ev.membership?.status === 'ACTIVE', 'Expected ACTIVE status in response');

    // Verify DB records
    const dbMember = await prisma.eventMember.findUnique({
      where: { eventId_userId: { eventId: ev.id, userId } },
    });
    assert(dbMember !== null, 'Expected EventMember row in PostgreSQL');
    assert(dbMember.role === 'ORGANIZER', 'Expected ORGANIZER role in DB');
    assert(dbMember.status === 'ACTIVE', 'Expected ACTIVE status in DB');

    const dbAuditLogs = await prisma.auditLog.findMany({
      where: { eventId: ev.id, action: 'EVENT_CREATED' },
    });
    assert(dbAuditLogs.length === 1, `Expected 1 EVENT_CREATED audit log, got ${dbAuditLogs.length}`);
    assert(dbAuditLogs[0].actorUserId === userId, 'Audit log actorUserId mismatch');
    assert(dbAuditLogs[0].entityType === 'Event', 'Audit log entityType mismatch');
    assert(dbAuditLogs[0].entityId === ev.id, 'Audit log entityId mismatch');
    assert(dbAuditLogs[0].metadata?.eventSlug === ev.slug, 'Audit log metadata.eventSlug mismatch');
    assert(dbAuditLogs[0].metadata?.eventName === ev.name, 'Audit log metadata.eventName mismatch');

    // Verify creator immediately satisfies event organizer authorization
    const authCtx = await verifyEventMembership(userId, ev.id, ['ORGANIZER']);
    assert(authCtx.eventMember.role === 'ORGANIZER', 'Creator must pass verifyEventMembership as ORGANIZER');
  });

  // 3. Auto-generated slug disambiguation on same name
  await test('Creating another event with same name and no explicit slug allocates a distinct unique slug', async () => {
    const res = await request(server, 'POST', '/api/v1/events', {
      cookie,
      body: { name: autoEventName },
    });
    assert(res.status === 201, `Expected 201, got ${res.status}: ${JSON.stringify(res.body)}`);
    const ev = res.body?.data;
    assert(ev?.id, 'Expected second event id');
    createdEventIds.push(ev.id);
    assert(ev.slug !== `spring-hack-${suffix.replace(/_/g, '-')}`, 'Second event slug must be disambiguated');
    assert(/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(ev.slug), `Invalid generated slug format: ${ev.slug}`);
  });

  // 4. Success with explicit slug, description, and custom IANA timezone
  const explicitSlug = `custom-hack-${suffix.replace(/_/g, '-')}`;
  await test('Success with explicit slug, description, and IANA timezone', async () => {
    const res = await request(server, 'POST', '/api/v1/events', {
      cookie,
      body: {
        name: 'Custom Timezone Hack',
        slug: `  ${explicitSlug.toUpperCase()}  `,
        description: 'Annual college buildathon.',
        timezone: 'Asia/Kolkata',
      },
    });
    assert(res.status === 201, `Expected 201, got ${res.status}: ${JSON.stringify(res.body)}`);
    const ev = res.body?.data;
    createdEventIds.push(ev.id);
    assert(ev.slug === explicitSlug, `Expected normalized slug "${explicitSlug}", got "${ev.slug}"`);
    assert(ev.description === 'Annual college buildathon.', 'Description mismatch');
    assert(ev.timezone === 'Asia/Kolkata', 'Timezone mismatch');
  });

  // 5. Duplicate explicit slug → 409 CONFLICT
  await test('Duplicate explicit slug → 409 CONFLICT without creating duplicate records', async () => {
    const res = await request(server, 'POST', '/api/v1/events', {
      cookie,
      body: {
        name: 'Another Event Name',
        slug: explicitSlug,
      },
    });
    assert(res.status === 409, `Expected 409, got ${res.status}: ${JSON.stringify(res.body)}`);
    assert(res.body?.error?.code === 'CONFLICT', `Expected CONFLICT, got ${res.body?.error?.code}`);

    const count = await prisma.event.count({ where: { slug: explicitSlug } });
    assert(count === 1, `Expected exactly 1 event with slug ${explicitSlug}, found ${count}`);
  });

  // 6. Validation errors
  await test('Validation rejects short/missing name, invalid slug format, and invalid timezone with 400', async () => {
    const shortName = await request(server, 'POST', '/api/v1/events', {
      cookie,
      body: { name: 'ab' },
    });
    assert(shortName.status === 400, `Expected 400 for short name, got ${shortName.status}`);
    assert(shortName.body?.error?.code === 'VALIDATION_ERROR', 'Expected VALIDATION_ERROR');

    const badSlug = await request(server, 'POST', '/api/v1/events', {
      cookie,
      body: { name: 'Valid Name', slug: 'bad slug!!' },
    });
    assert(badSlug.status === 400, `Expected 400 for bad slug, got ${badSlug.status}`);
    assert(badSlug.body?.error?.code === 'VALIDATION_ERROR', 'Expected VALIDATION_ERROR');

    const badTz = await request(server, 'POST', '/api/v1/events', {
      cookie,
      body: { name: 'Valid Name', timezone: 'Mars/Olympus' },
    });
    assert(badTz.status === 400, `Expected 400 for invalid timezone, got ${badTz.status}`);
    assert(badTz.body?.error?.code === 'VALIDATION_ERROR', 'Expected VALIDATION_ERROR');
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
