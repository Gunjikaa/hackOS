/**
 * Integration tests for Public Event Discovery (GET /api/v1/events)
 *
 * Run: node backend/tests/integration/events_discovery.test.mjs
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
const runTag = `disc_${suffix}`;
const TEST_EMAIL = `evdisc_${suffix}@example.com`;
const TEST_PASS = 'Discover123!';

const createdUserIds = [];
const createdEventIds = [];

try {
  // Register and login an organizer to own test events
  const reg = await request(server, 'POST', '/api/v1/auth/register', {
    body: { email: TEST_EMAIL, password: TEST_PASS, displayName: 'Discovery Organizer' },
  });
  assert(reg.status === 201, `Registration failed: ${JSON.stringify(reg.body)}`);
  const ownerId = reg.body.data.id;
  createdUserIds.push(ownerId);

  const login = await request(server, 'POST', '/api/v1/auth/login', {
    body: { email: TEST_EMAIL, password: TEST_PASS },
  });
  assert(login.status === 200, `Login failed: ${JSON.stringify(login.body)}`);
  const token = extractSessionCookie(login.headers);
  const cookie = `hackos_session=${token}`;

  // 1. Event created via POST /api/v1/events defaults to DRAFT (non-public)
  const postDraftRes = await request(server, 'POST', '/api/v1/events', {
    cookie,
    body: { name: `${runTag} API Created Draft` },
  });
  assert(postDraftRes.status === 201, `POST /events failed: ${JSON.stringify(postDraftRes.body)}`);
  const apiDraftEvent = postDraftRes.body.data;
  createdEventIds.push(apiDraftEvent.id);
  assert(apiDraftEvent.status === 'DRAFT', `Expected newly created event status DRAFT, got ${apiDraftEvent.status}`);

  // 2. Seed additional non-public (DRAFT, ARCHIVED) and PUBLISHED events with deterministic timestamps & IDs
  const baseTime = new Date('2026-12-01T10:00:00.000Z');
  const tieTime = new Date('2026-12-03T10:00:00.000Z');
  const newestTime = new Date('2026-12-05T10:00:00.000Z');

  // Deterministic UUIDs for tie-breaking check (tieHighId > tieLowId lexicographically)
  const tieLowId = '00000000-0000-4000-8000-000000000001';
  const tieHighId = 'ffffffff-ffff-4fff-8fff-ffffffffffff';
  // Ensure no accidental collision by appending random hex if needed — wait: use random prefix + 1/f suffix?
  // Let's generate two random UUIDs and sort them so tests never collide across runs!
  const randIds = [crypto.randomUUID(), crypto.randomUUID()].sort();
  const smallerTieId = randIds[0];
  const largerTieId = randIds[1];

  const seeded = await Promise.all([
    prisma.event.create({
      data: {
        ownerId,
        name: `${runTag} Draft Hidden`,
        slug: `${runTag}-draft-hidden`,
        status: 'DRAFT',
        createdAt: newestTime,
      },
    }),
    prisma.event.create({
      data: {
        ownerId,
        name: `${runTag} Archived Hidden`,
        slug: `${runTag}-archived-hidden`,
        status: 'ARCHIVED',
        publishedAt: baseTime,
        createdAt: newestTime,
      },
    }),
    prisma.event.create({
      data: {
        ownerId,
        name: `${runTag} Alpha Oldest`,
        slug: `${runTag}-alpha-oldest`,
        description: 'Oldest published event',
        timezone: 'UTC',
        status: 'PUBLISHED',
        publishedAt: baseTime,
        createdAt: baseTime,
      },
    }),
    prisma.event.create({
      data: {
        id: smallerTieId,
        ownerId,
        name: `${runTag} Beta Tie Low`,
        slug: `${runTag}-beta-tie-low`,
        status: 'PUBLISHED',
        publishedAt: tieTime,
        createdAt: tieTime,
      },
    }),
    prisma.event.create({
      data: {
        id: largerTieId,
        ownerId,
        name: `${runTag} Gamma Tie High`,
        slug: `${runTag}-gamma-tie-high`,
        status: 'PUBLISHED',
        publishedAt: tieTime,
        createdAt: tieTime,
      },
    }),
    prisma.event.create({
      data: {
        ownerId,
        name: `${runTag} Delta Newest`,
        slug: `${runTag}-delta-newest`,
        description: 'Newest published event',
        timezone: 'Asia/Kolkata',
        status: 'PUBLISHED',
        publishedAt: newestTime,
        createdAt: newestTime,
      },
    }),
    prisma.event.create({
      data: {
        ownerId,
        name: `Unrelated_${suffix} Summit`,
        slug: `unrelated-${suffix}`,
        status: 'PUBLISHED',
        publishedAt: newestTime,
        createdAt: newestTime,
      },
    }),
  ]);

  for (const ev of seeded) {
    createdEventIds.push(ev.id);
  }

  const [
    _draftHidden,
    _archivedHidden,
    pubOldest,
    pubTieLow,
    pubTieHigh,
    pubNewest,
    pubUnrelated,
  ] = seeded;

  console.log('\n  Public Event Discovery (GET /api/v1/events)\n');

  // Test 1: Public listing works unauthenticated and returns default pagination + only PUBLISHED events
  await test('Public listing succeeds without auth and returns only PUBLISHED events', async () => {
    const res = await request(server, 'GET', '/api/v1/events');
    assert(res.status === 200, `Expected 200, got ${res.status}: ${JSON.stringify(res.body)}`);
    assert(Array.isArray(res.body?.data), 'Expected data array');
    assert(res.body?.pagination?.page === 1, 'Expected default page 1');
    assert(res.body?.pagination?.limit === 20, 'Expected default limit 20');
    assert(typeof res.body?.pagination?.total === 'number', 'Expected numeric total');
    assert(typeof res.body?.pagination?.totalPages === 'number', 'Expected numeric totalPages');

    for (const item of res.body.data) {
      assert(item.status === 'PUBLISHED', `Non-published event leaked into discovery: ${item.id} (${item.status})`);
    }
  });

  // Test 2: Excludes DRAFT and ARCHIVED events and exposes only safe public fields
  await test('Excludes DRAFT/ARCHIVED events and never exposes private user fields', async () => {
    const res = await request(server, 'GET', `/api/v1/events?search=${encodeURIComponent(runTag)}`);
    assert(res.status === 200, `Expected 200, got ${res.status}`);
    const ids = res.body.data.map((e) => e.id);

    assert(res.body.pagination.total === 4, `Expected 4 matching published events, got ${res.body.pagination.total}`);
    assert(!ids.includes(apiDraftEvent.id), 'API-created DRAFT event must not appear');
    assert(!ids.includes(_draftHidden.id), 'DRAFT event must not appear');
    assert(!ids.includes(_archivedHidden.id), 'ARCHIVED event must not appear');
    assert(!ids.includes(pubUnrelated.id), 'Non-matching event must not appear in filtered search');

    const sample = res.body.data[0];
    assert(typeof sample.id === 'string', 'Missing id');
    assert(typeof sample.name === 'string', 'Missing name');
    assert(typeof sample.slug === 'string', 'Missing slug');
    assert('description' in sample, 'Missing description');
    assert(typeof sample.timezone === 'string', 'Missing timezone');
    assert(sample.status === 'PUBLISHED', 'Expected PUBLISHED status');
    assert('publishedAt' in sample, 'Missing publishedAt');
    assert(typeof sample.createdAt === 'string', 'Missing createdAt');

    // Never expose private user data
    assert(!('ownerId' in sample), 'Must not expose ownerId publicly');
    assert(!('owner' in sample), 'Must not expose owner');
    assert(!('email' in sample), 'Must not expose email');
    assert(!('members' in sample), 'Must not expose members');
    assert(!('passwordHash' in sample), 'Must not expose passwordHash');
  });

  // Test 3: Case-insensitive name search
  await test('Optional case-insensitive search filters by event name', async () => {
    const res = await request(
      server,
      'GET',
      `/api/v1/events?search=${encodeURIComponent(`${runTag.toUpperCase()} delta`)}`
    );
    assert(res.status === 200, `Expected 200, got ${res.status}`);
    assert(res.body.pagination.total === 1, `Expected 1 result, got ${res.body.pagination.total}`);
    assert(res.body.data.length === 1, 'Expected 1 item');
    assert(res.body.data[0].id === pubNewest.id, 'Expected Delta Newest event');
  });

  // Test 4: Pagination and stable ordering (createdAt desc, id desc)
  await test('Pagination and stable ordering (newest first, then ID desc) across pages', async () => {
    const p1 = await request(
      server,
      'GET',
      `/api/v1/events?search=${encodeURIComponent(runTag)}&page=1&limit=2`
    );
    assert(p1.status === 200, `Page 1 failed: ${p1.status}`);
    assert(p1.body.pagination.page === 1, 'Page 1 mismatch');
    assert(p1.body.pagination.limit === 2, 'Limit 2 mismatch');
    assert(p1.body.pagination.total === 4, 'Total 4 mismatch');
    assert(p1.body.pagination.totalPages === 2, 'TotalPages 2 mismatch');
    assert(p1.body.data.length === 2, 'Expected 2 items on page 1');
    assert(p1.body.data[0].id === pubNewest.id, 'First item must be newest event');
    assert(p1.body.data[1].id === pubTieHigh.id, 'Second item must break createdAt tie by id desc (higher ID first)');

    const p2 = await request(
      server,
      'GET',
      `/api/v1/events?search=${encodeURIComponent(runTag)}&page=2&limit=2`
    );
    assert(p2.status === 200, `Page 2 failed: ${p2.status}`);
    assert(p2.body.data.length === 2, 'Expected 2 items on page 2');
    assert(p2.body.data[0].id === pubTieLow.id, 'Third item must be lower-ID tie event');
    assert(p2.body.data[1].id === pubOldest.id, 'Fourth item must be oldest event');

    const p3 = await request(
      server,
      'GET',
      `/api/v1/events?search=${encodeURIComponent(runTag)}&page=3&limit=2`
    );
    assert(p3.status === 200, `Page 3 failed: ${p3.status}`);
    assert(p3.body.data.length === 0, 'Out-of-range page must return empty array');
    assert(p3.body.pagination.total === 4, 'Total should remain 4 on empty page');
  });

  // Test 5: Zod query validation
  await test('Zod validation rejects invalid page, limit, and overly long search with 400', async () => {
    const invalidQueries = [
      '/api/v1/events?page=0',
      '/api/v1/events?page=-2',
      '/api/v1/events?page=abc',
      '/api/v1/events?page=1.5',
      '/api/v1/events?limit=0',
      '/api/v1/events?limit=51',
      `/api/v1/events?search=${'a'.repeat(101)}`,
    ];

    for (const q of invalidQueries) {
      const res = await request(server, 'GET', q);
      assert(res.status === 400, `Expected 400 for "${q}", got ${res.status}`);
      assert(
        res.body?.error?.code === 'VALIDATION_ERROR',
        `Expected VALIDATION_ERROR for "${q}", got ${res.body?.error?.code}`
      );
    }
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
