/**
 * Integration tests for Participant Registration, Approval/Rejection, and Member Listing:
 *   - POST /api/v1/events/:eventId/registrations
 *   - GET /api/v1/events/:eventId/registrations
 *   - PATCH /api/v1/registrations/:registrationId/status
 *   - GET /api/v1/events/:eventId/members
 *
 * Run: node backend/tests/integration/registrations.test.mjs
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
const PASSWORD = 'RegSecure123!';

const createdUserIds = [];
const createdEventIds = [];

async function registerAndLogin(label) {
  const email = `reg_${label}_${suffix}@example.com`;
  const reg = await request(server, 'POST', '/api/v1/auth/register', {
    body: {
      email,
      password: PASSWORD,
      displayName: `User ${label}`,
      collegeName: 'HackOS University',
    },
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
  const otherOrganizer = await registerAndLogin('other_org');
  const judge = await registerAndLogin('judge');
  const autoApplicant = await registerAndLogin('auto_applicant');
  const manualApproveApplicant = await registerAndLogin('manual_approve');
  const manualRejectApplicant = await registerAndLogin('manual_reject');
  const outsider = await registerAndLogin('outsider');

  // Create and publish an AUTO-approval event
  const createAuto = await request(server, 'POST', '/api/v1/events', {
    cookie: organizer.cookie,
    body: {
      name: `Auto Hack ${suffix}`,
      slug: `auto-hack-${suffix.replace(/_/g, '-')}`,
    },
  });
  assert(createAuto.status === 201, `Create auto event failed: ${JSON.stringify(createAuto.body)}`);
  const autoEvent = createAuto.body.data;
  createdEventIds.push(autoEvent.id);
  assert(autoEvent.approvalMode === 'AUTO', 'Default approvalMode must be AUTO');

  const pubAuto = await request(server, 'POST', `/api/v1/events/${autoEvent.id}/publish`, {
    cookie: organizer.cookie,
  });
  assert(pubAuto.status === 200, `Publish auto event failed: ${JSON.stringify(pubAuto.body)}`);

  // Assign a JUDGE to autoEvent
  await prisma.eventMember.create({
    data: {
      eventId: autoEvent.id,
      userId: judge.id,
      role: 'JUDGE',
      status: 'ACTIVE',
    },
  });

  // Create and publish a MANUAL-approval event
  const createManual = await request(server, 'POST', '/api/v1/events', {
    cookie: organizer.cookie,
    body: {
      name: `Manual Hack ${suffix}`,
      slug: `manual-hack-${suffix.replace(/_/g, '-')}`,
      approvalMode: 'MANUAL',
    },
  });
  assert(createManual.status === 201, `Create manual event failed: ${JSON.stringify(createManual.body)}`);
  const manualEvent = createManual.body.data;
  createdEventIds.push(manualEvent.id);
  assert(manualEvent.approvalMode === 'MANUAL', 'Expected MANUAL approvalMode');

  const pubManual = await request(server, 'POST', `/api/v1/events/${manualEvent.id}/publish`, {
    cookie: organizer.cookie,
  });
  assert(pubManual.status === 200, `Publish manual event failed`);

  // Create a DRAFT event (owned by otherOrganizer) and an ARCHIVED event
  const draftEvent = await prisma.event.create({
    data: {
      ownerId: otherOrganizer.id,
      name: `Draft Reg ${suffix}`,
      slug: `draft-reg-${suffix.replace(/_/g, '-')}`,
      status: 'DRAFT',
    },
  });
  createdEventIds.push(draftEvent.id);
  await prisma.eventMember.create({
    data: {
      eventId: draftEvent.id,
      userId: otherOrganizer.id,
      role: 'ORGANIZER',
      status: 'ACTIVE',
    },
  });

  const archivedEvent = await prisma.event.create({
    data: {
      ownerId: otherOrganizer.id,
      name: `Archived Reg ${suffix}`,
      slug: `arch-reg-${suffix.replace(/_/g, '-')}`,
      status: 'ARCHIVED',
      publishedAt: new Date('2026-11-01T10:00:00.000Z'),
    },
  });
  createdEventIds.push(archivedEvent.id);

  console.log('\n  Participant Registration & Organizer Review\n');

  // 1. Auth & validation guards
  await test('Unauthenticated registration and invalid UUIDs rejected (401 / 400)', async () => {
    const unauth = await request(server, 'POST', `/api/v1/events/${autoEvent.id}/registrations`);
    assert(unauth.status === 401, `Expected 401, got ${unauth.status}`);

    const badEventId = await request(server, 'POST', '/api/v1/events/not-a-uuid/registrations', {
      cookie: autoApplicant.cookie,
    });
    assert(badEventId.status === 400, `Expected 400 for invalid eventId, got ${badEventId.status}`);
    assert(badEventId.body?.error?.code === 'VALIDATION_ERROR', 'Expected VALIDATION_ERROR');

    const badRegId = await request(server, 'PATCH', '/api/v1/registrations/not-a-uuid/status', {
      cookie: organizer.cookie,
      body: { status: 'APPROVED' },
    });
    assert(badRegId.status === 400, `Expected 400 for invalid registrationId, got ${badRegId.status}`);
  });

  // 2. Non-published events cannot accept registrations
  await test('Cannot register for DRAFT or ARCHIVED events', async () => {
    const draftOutsiderRes = await request(server, 'POST', `/api/v1/events/${draftEvent.id}/registrations`, {
      cookie: autoApplicant.cookie,
    });
    assert(draftOutsiderRes.status === 404, `Expected 404 for outsider on DRAFT event, got ${draftOutsiderRes.status}`);

    const draftOrgRes = await request(server, 'POST', `/api/v1/events/${draftEvent.id}/registrations`, {
      cookie: otherOrganizer.cookie,
    });
    assert(draftOrgRes.status === 409, `Expected 409 for active member on DRAFT event, got ${draftOrgRes.status}`);

    const archRes = await request(server, 'POST', `/api/v1/events/${archivedEvent.id}/registrations`, {
      cookie: autoApplicant.cookie,
    });
    assert(archRes.status === 409, `Expected 409 for ARCHIVED event, got ${archRes.status}`);
  });

  // 3. AUTO-approval registration on PUBLISHED event creates Registration + ACTIVE PARTICIPANT EventMember
  await test('AUTO registration on PUBLISHED event creates APPROVED registration and ACTIVE PARTICIPANT EventMember', async () => {
    const res = await request(server, 'POST', `/api/v1/events/${autoEvent.id}/registrations`, {
      cookie: autoApplicant.cookie,
    });
    assert(res.status === 201, `Expected 201, got ${res.status}: ${JSON.stringify(res.body)}`);
    const { registration, membership } = res.body?.data ?? {};
    assert(registration?.status === 'APPROVED', `Expected APPROVED registration, got ${registration?.status}`);
    assert(registration?.reviewedBy === null, 'Auto-approved reviewedBy should be null');
    assert(membership?.role === 'PARTICIPANT', 'Expected PARTICIPANT role');
    assert(membership?.status === 'ACTIVE', 'Expected ACTIVE status');

    const authCtx = await verifyEventMembership(autoApplicant.id, autoEvent.id, ['PARTICIPANT']);
    assert(authCtx.eventMember.role === 'PARTICIPANT', 'Participant must pass verifyEventMembership');

    const audit = await prisma.auditLog.findMany({
      where: { eventId: autoEvent.id, entityId: registration.id, action: 'REGISTRATION_SUBMITTED' },
    });
    assert(audit.length === 1, 'Expected REGISTRATION_SUBMITTED audit log');
  });

  // 4. Duplicate registration and ADR-012 role conflict prevention
  await test('Duplicate registration and existing ORGANIZER/JUDGE role conflicts return 409 CONFLICT', async () => {
    const dupRes = await request(server, 'POST', `/api/v1/events/${autoEvent.id}/registrations`, {
      cookie: autoApplicant.cookie,
    });
    assert(dupRes.status === 409, `Expected 409 on duplicate registration, got ${dupRes.status}`);
    assert(dupRes.body?.error?.code === 'CONFLICT', 'Expected CONFLICT');

    const orgRes = await request(server, 'POST', `/api/v1/events/${autoEvent.id}/registrations`, {
      cookie: organizer.cookie,
    });
    assert(orgRes.status === 409, `Expected 409 for ORGANIZER registering, got ${orgRes.status}`);

    const judgeRes = await request(server, 'POST', `/api/v1/events/${autoEvent.id}/registrations`, {
      cookie: judge.cookie,
    });
    assert(judgeRes.status === 409, `Expected 409 for JUDGE registering, got ${judgeRes.status}`);
  });

  // 5. MANUAL-approval registration starts PENDING without EventMember; duplicate pending rejected
  let pendingApproveRegId = null;
  let pendingRejectRegId = null;

  await test('MANUAL registration creates PENDING registration without EventMember and blocks duplicates', async () => {
    const res1 = await request(server, 'POST', `/api/v1/events/${manualEvent.id}/registrations`, {
      cookie: manualApproveApplicant.cookie,
    });
    assert(res1.status === 201, `Expected 201, got ${res1.status}: ${JSON.stringify(res1.body)}`);
    assert(res1.body?.data?.registration?.status === 'PENDING', 'Expected PENDING status');
    assert(res1.body?.data?.membership === null, 'Pending applicant must not get EventMember yet');
    pendingApproveRegId = res1.body.data.registration.id;

    // Duplicate pending registration prevented
    const dupPending = await request(server, 'POST', `/api/v1/events/${manualEvent.id}/registrations`, {
      cookie: manualApproveApplicant.cookie,
    });
    assert(dupPending.status === 409, `Expected 409 on duplicate pending registration, got ${dupPending.status}`);

    const res2 = await request(server, 'POST', `/api/v1/events/${manualEvent.id}/registrations`, {
      cookie: manualRejectApplicant.cookie,
    });
    assert(res2.status === 201, `Expected 201 for second manual applicant, got ${res2.status}`);
    pendingRejectRegId = res2.body.data.registration.id;
  });

  // 6. Authorization enforcement on organizer list & review endpoints
  await test('Event-scoped authorization blocks non-organizers from viewing registrations/members and reviewing', async () => {
    for (const [label, cookie] of [
      ['participant', autoApplicant.cookie],
      ['judge', judge.cookie],
      ['outsider', outsider.cookie],
      ['otherOrganizer (cross-event)', otherOrganizer.cookie],
    ]) {
      const regList = await request(server, 'GET', `/api/v1/events/${autoEvent.id}/registrations`, { cookie });
      assert(regList.status === 403, `${label} should get 403 on GET registrations, got ${regList.status}`);

      const memList = await request(server, 'GET', `/api/v1/events/${autoEvent.id}/members`, { cookie });
      assert(memList.status === 403, `${label} should get 403 on GET members, got ${memList.status}`);

      const review = await request(server, 'PATCH', `/api/v1/registrations/${pendingApproveRegId}/status`, {
        cookie,
        body: { status: 'APPROVED' },
      });
      assert(review.status === 403, `${label} should get 403 on PATCH registration status, got ${review.status}`);
    }
  });

  // 7. Organizer views registrations & members safely
  await test('ORGANIZER can list event registrations and members without exposing sensitive user fields', async () => {
    const regList = await request(
      server,
      'GET',
      `/api/v1/events/${manualEvent.id}/registrations?status=PENDING`,
      { cookie: organizer.cookie }
    );
    assert(regList.status === 200, `Expected 200, got ${regList.status}: ${JSON.stringify(regList.body)}`);
    assert(regList.body?.pagination?.total === 2, `Expected 2 pending registrations, got ${regList.body?.pagination?.total}`);
    const firstReg = regList.body.data[0];
    assert(firstReg.applicant?.email, 'Expected applicant email');
    assert(firstReg.applicant?.displayName, 'Expected applicant displayName');
    assert(!('passwordHash' in firstReg.applicant), 'Must never expose passwordHash');

    const memList = await request(
      server,
      'GET',
      `/api/v1/events/${autoEvent.id}/members?role=PARTICIPANT`,
      { cookie: organizer.cookie }
    );
    assert(memList.status === 200, `Expected 200 on members, got ${memList.status}`);
    assert(memList.body?.pagination?.total === 1, 'Expected 1 PARTICIPANT member in autoEvent');
    assert(memList.body.data[0].userId === autoApplicant.id, 'Participant userId mismatch');
    assert(!('passwordHash' in memList.body.data[0].user), 'Must never expose passwordHash in members');
  });

  // 8. Organizer approves and rejects PENDING registrations
  await test('ORGANIZER approves PENDING registration → creates ACTIVE PARTICIPANT EventMember & audit log', async () => {
    const badStatus = await request(server, 'PATCH', `/api/v1/registrations/${pendingApproveRegId}/status`, {
      cookie: organizer.cookie,
      body: { status: 'PENDING' },
    });
    assert(badStatus.status === 400, `Expected 400 for invalid target status, got ${badStatus.status}`);

    const approveRes = await request(server, 'PATCH', `/api/v1/registrations/${pendingApproveRegId}/status`, {
      cookie: organizer.cookie,
      body: { status: 'APPROVED' },
    });
    assert(approveRes.status === 200, `Expected 200 on approve, got ${approveRes.status}: ${JSON.stringify(approveRes.body)}`);
    const { registration, membership } = approveRes.body?.data ?? {};
    assert(registration?.status === 'APPROVED', 'Expected APPROVED registration');
    assert(registration?.reviewedBy === organizer.id, 'Expected reviewedBy organizer.id');
    assert(membership?.role === 'PARTICIPANT' && membership?.status === 'ACTIVE', 'Expected ACTIVE PARTICIPANT membership');

    const authCtx = await verifyEventMembership(manualApproveApplicant.id, manualEvent.id, ['PARTICIPANT']);
    assert(authCtx.eventMember.role === 'PARTICIPANT', 'Approved participant must gain event access');

    // Cannot re-review already approved registration
    const reReview = await request(server, 'PATCH', `/api/v1/registrations/${pendingApproveRegId}/status`, {
      cookie: organizer.cookie,
      body: { status: 'REJECTED' },
    });
    assert(reReview.status === 409, `Expected 409 on re-review, got ${reReview.status}`);

    const audit = await prisma.auditLog.findMany({
      where: { eventId: manualEvent.id, entityId: pendingApproveRegId, action: 'REGISTRATION_APPROVED' },
    });
    assert(audit.length === 1, 'Expected REGISTRATION_APPROVED audit log');
  });

  await test('ORGANIZER rejects PENDING registration → REJECTED without EventMember & records audit log', async () => {
    const rejectRes = await request(server, 'PATCH', `/api/v1/registrations/${pendingRejectRegId}/status`, {
      cookie: organizer.cookie,
      body: { status: 'REJECTED' },
    });
    assert(rejectRes.status === 200, `Expected 200 on reject, got ${rejectRes.status}`);
    assert(rejectRes.body?.data?.registration?.status === 'REJECTED', 'Expected REJECTED status');
    assert(rejectRes.body?.data?.membership === null, 'Rejected applicant must not receive EventMember');

    const dbMember = await prisma.eventMember.findUnique({
      where: { eventId_userId: { eventId: manualEvent.id, userId: manualRejectApplicant.id } },
    });
    assert(dbMember === null, 'Rejected applicant must have no EventMember in DB');

    // Rejected user cannot bypass rejection by registering again
    const retryRes = await request(server, 'POST', `/api/v1/events/${manualEvent.id}/registrations`, {
      cookie: manualRejectApplicant.cookie,
    });
    assert(retryRes.status === 409, `Expected 409 on re-register after rejection, got ${retryRes.status}`);

    const audit = await prisma.auditLog.findMany({
      where: { eventId: manualEvent.id, entityId: pendingRejectRegId, action: 'REGISTRATION_REJECTED' },
    });
    assert(audit.length === 1, 'Expected REGISTRATION_REJECTED audit log');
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
