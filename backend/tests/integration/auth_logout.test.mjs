/**
 * Integration tests for Task 2.4 — Logout and current-session revocation
 * Tests POST /api/v1/auth/logout and interaction with GET /api/v1/auth/me.
 *
 * Run: node backend/tests/integration/auth_logout.test.mjs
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

function getClearedSessionCookieHeader(headers) {
  const setCookie = headers['set-cookie'];
  if (!setCookie) return null;
  const cookies = Array.isArray(setCookie) ? setCookie : [setCookie];
  return cookies.find((c) => c.startsWith('hackos_session=;')) ?? null;
}

function hashToken(rawToken) {
  return crypto.createHash('sha256').update(rawToken).digest('hex');
}

const app = createApp();
const server = http.createServer(app);
await new Promise((r) => server.listen(0, '127.0.0.1', r));

const TEST_EMAIL = `logout_test_${Date.now()}_${crypto.randomBytes(4).toString('hex')}@example.com`;
const TEST_PASS = 'LogoutSecure123!';
const TEST_NAME = 'Logout Tester';

let userId = null;

try {
  // Setup: register user and create two independent sessions via login
  const reg = await request(server, 'POST', '/api/v1/auth/register', {
    body: { email: TEST_EMAIL, password: TEST_PASS, displayName: TEST_NAME },
  });
  assert(reg.status === 201, `Registration failed: ${JSON.stringify(reg.body)}`);
  userId = reg.body.data.id;

  const login1 = await request(server, 'POST', '/api/v1/auth/login', {
    body: { email: TEST_EMAIL, password: TEST_PASS },
  });
  assert(login1.status === 200, `Login 1 failed: ${JSON.stringify(login1.body)}`);
  const token1 = extractSessionCookie(login1.headers);
  assert(token1, 'No hackos_session cookie in login 1 response');

  const login2 = await request(server, 'POST', '/api/v1/auth/login', {
    body: { email: TEST_EMAIL, password: TEST_PASS },
  });
  assert(login2.status === 200, `Login 2 failed: ${JSON.stringify(login2.body)}`);
  const token2 = extractSessionCookie(login2.headers);
  assert(token2, 'No hackos_session cookie in login 2 response');
  assert(token1 !== token2, 'Two logins must produce distinct session tokens');

  console.log('\n  Task 2.4 — Logout and current-session revocation\n');

  // 1. Unauthenticated POST /logout -> 401
  await test('Unauthenticated POST /logout → 401 UNAUTHENTICATED', async () => {
    const res = await request(server, 'POST', '/api/v1/auth/logout');
    assert(res.status === 401, `Expected 401, got ${res.status}`);
    assert(res.body?.error?.code === 'UNAUTHENTICATED', `Unexpected error code: ${res.body?.error?.code}`);
  });

  // 2. Successful logout returns 200, clears cookie with right attributes, revokes only session 1
  await test('Successful logout returns 200 and expected body', async () => {
    const res = await request(server, 'POST', '/api/v1/auth/logout', {
      cookie: `hackos_session=${token1}`,
    });
    assert(res.status === 200, `Expected 200, got ${res.status}: ${JSON.stringify(res.body)}`);
    assert(
      res.body?.data?.message === 'Logged out successfully.',
      `Unexpected message: ${JSON.stringify(res.body)}`
    );

    const clearedCookie = getClearedSessionCookieHeader(res.headers);
    assert(clearedCookie, `Expected cleared hackos_session cookie, got ${JSON.stringify(res.headers['set-cookie'])}`);
    assert(clearedCookie.includes('HttpOnly'), 'Cleared cookie must include HttpOnly');
    assert(clearedCookie.includes('SameSite=Lax'), 'Cleared cookie must include SameSite=Lax');
    assert(clearedCookie.includes('Path=/'), 'Cleared cookie must include Path=/');
    assert(
      clearedCookie.includes('Expires=Thu, 01 Jan 1970'),
      `Cleared cookie must expire immediately: ${clearedCookie}`
    );
    if (process.env.NODE_ENV === 'production') {
      assert(clearedCookie.includes('Secure'), 'Cleared cookie must include Secure in production');
    } else {
      assert(!clearedCookie.includes('Secure'), 'Cleared cookie must not include Secure outside production');
    }
  });

  // 3. Current session in DB gets non-null revokedAt; other session remains active
  await test('Current session has non-null revokedAt while second session remains unrevoked', async () => {
    const session1 = await prisma.session.findUnique({
      where: { tokenHash: hashToken(token1) },
      select: { id: true, revokedAt: true },
    });
    const session2 = await prisma.session.findUnique({
      where: { tokenHash: hashToken(token2) },
      select: { id: true, revokedAt: true },
    });

    assert(session1 !== null, 'Session 1 record should still exist in DB');
    assert(session1.revokedAt instanceof Date, 'Session 1 revokedAt must be set to a Date');
    assert(session2 !== null, 'Session 2 record should exist in DB');
    assert(session2.revokedAt === null, 'Session 2 must NOT be revoked when logging out session 1');
  });

  // 4. Subsequent GET /api/v1/auth/me with revoked session returns 401
  await test('Subsequent GET /api/v1/auth/me with logged-out token → 401 UNAUTHENTICATED', async () => {
    const res = await request(server, 'GET', '/api/v1/auth/me', {
      cookie: `hackos_session=${token1}`,
    });
    assert(res.status === 401, `Expected 401, got ${res.status}`);
    assert(res.body?.error?.code === 'UNAUTHENTICATED', `Expected UNAUTHENTICATED, got ${res.body?.error?.code}`);
    assert(getClearedSessionCookieHeader(res.headers) !== null, 'Should clear cookie on rejected revoked session');
  });

  // 5. Subsequent GET /api/v1/auth/me with second session still works
  await test('Subsequent GET /api/v1/auth/me with second active session → 200', async () => {
    const res = await request(server, 'GET', '/api/v1/auth/me', {
      cookie: `hackos_session=${token2}`,
    });
    assert(res.status === 200, `Expected 200, got ${res.status}: ${JSON.stringify(res.body)}`);
    assert(res.body?.data?.id === userId, 'Expected authenticated user id');
  });

  // 6. Database error during revocation clears browser cookie and forwards to next(error) -> 500
  await test('DB error during revocation clears cookie and forwards to next(error) → 500', async () => {
    const originalUpdateMany = prisma.session.updateMany.bind(prisma.session);
    prisma.session.updateMany = () => Promise.reject(new Error('Simulated logout DB failure'));
    try {
      const res = await request(server, 'POST', '/api/v1/auth/logout', {
        cookie: `hackos_session=${token2}`,
      });
      assert(res.status === 500, `Expected 500, got ${res.status}`);
      assert(
        res.body?.error?.code === 'INTERNAL_SERVER_ERROR',
        `Expected INTERNAL_SERVER_ERROR, got ${res.body?.error?.code}`
      );
      const clearedCookie = getClearedSessionCookieHeader(res.headers);
      assert(clearedCookie, 'Browser cookie must still be cleared even if DB revocation fails');
    } finally {
      prisma.session.updateMany = originalUpdateMany;
    }
  });
} finally {
  try {
    if (userId) {
      await prisma.user.deleteMany({ where: { id: userId } });
    }
  } catch (cleanupErr) {
    console.error('  [warn] Cleanup error:', cleanupErr.message);
  }
  await prisma.$disconnect();
  server.close();
}

console.log(`\n  ${passed} passed, ${failed} failed\n`);
if (failed > 0) process.exit(1);
