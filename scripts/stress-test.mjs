import { spawn } from 'node:child_process';
import { performance } from 'node:perf_hooks';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
require('dotenv').config();
const pool = require('../db.js');

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const TEST_PORT = 3999;
const BASE_URL = `http://127.0.0.1:${TEST_PORT}`;
const TEST_EMAIL_PREFIX = 'stress_test_mero_';
const RUN_ID = Date.now();

// Βοηθητική συνάρτηση υπολογισμού στατιστικών latency (ms)
function calcLatencyStats(latencies) {
  if (!latencies.length) return { min: 0, avg: 0, p50: 0, p95: 0, p99: 0, max: 0 };
  const sorted = [...latencies].sort((a, b) => a - b);
  const sum = sorted.reduce((acc, v) => acc + v, 0);
  const pct = (p) => sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))];
  return {
    min: Number(sorted[0].toFixed(2)),
    avg: Number((sum / sorted.length).toFixed(2)),
    p50: Number(pct(50).toFixed(2)),
    p95: Number(pct(95).toFixed(2)),
    p99: Number(pct(99).toFixed(2)),
    max: Number(sorted[sorted.length - 1].toFixed(2)),
  };
}

// Εκτέλεση ενός HTTP request με μέτρηση χρόνου & καταγραφή status
async function timedRequest(endpoint, options = {}) {
  const start = performance.now();
  try {
    const res = await fetch(`${BASE_URL}${endpoint}`, options);
    const latency = performance.now() - start;
    let body = null;
    const text = await res.text();
    try {
      body = JSON.parse(text);
    } catch {
      body = text.slice(0, 200);
    }
    return {
      ok: res.ok,
      status: res.status,
      is5xx: res.status >= 500 && res.status < 600,
      latency,
      body,
      networkError: null,
    };
  } catch (err) {
    const latency = performance.now() - start;
    return {
      ok: false,
      status: 0,
      is5xx: false,
      latency,
      body: null,
      networkError: err.message,
    };
  }
}

// Εκτέλεση batch σύγχρονων (concurrent) requests
async function runConcurrentBatch(label, count, requestFactory) {
  const startBatch = performance.now();
  const promises = Array.from({ length: count }, (_, idx) => requestFactory(idx));
  const results = await Promise.all(promises);
  const totalDurationMs = Number((performance.now() - startBatch).toFixed(2));

  const latencies = results.map((r) => r.latency);
  const statusCounts = {};
  let success2xx = 0;
  let client4xx = 0;
  let server5xx = 0;
  let networkErrors = 0;

  for (const r of results) {
    statusCounts[r.status] = (statusCounts[r.status] || 0) + 1;
    if (r.networkError) networkErrors++;
    else if (r.status >= 200 && r.status < 300) success2xx++;
    else if (r.status >= 400 && r.status < 500) client4xx++;
    else if (r.status >= 500) server5xx++;
  }

  return {
    label,
    concurrency: count,
    totalDurationMs,
    rps: Number(((count / totalDurationMs) * 1000).toFixed(2)),
    statusCounts,
    success2xx,
    client4xx,
    server5xx,
    networkErrors,
    latencyMs: calcLatencyStats(latencies),
    rawResults: results,
  };
}

// Καθαρισμός όλων των test δεδομένων από τη βάση
async function cleanupTestData() {
  const client = await pool.getClient();
  try {
    await client.query('BEGIN');
    // Βρίσκουμε όλα τα test users και τα store_id τους
    const usersRes = await client.query(
      'SELECT id, store_id, email FROM users WHERE email LIKE $1',
      [`${TEST_EMAIL_PREFIX}%`]
    );
    const userIds = usersRes.rows.map((r) => r.id);

    if (userIds.length > 0) {
      await client.query('DELETE FROM password_reset_tokens WHERE user_id = ANY($1::int[])', [userIds]);
      await client.query('DELETE FROM users WHERE id = ANY($1::int[])', [userIds]);
      await client.query(`
        SELECT setval(
          'users_store_id_seq',
          COALESCE((SELECT MAX(store_id) FROM users), 1),
          (SELECT MAX(store_id) IS NOT NULL FROM users)
        );
      `);
    }
    await client.query('COMMIT');
    return usersRes.rows.length;
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('[Cleanup Error]', err.message);
    return 0;
  } finally {
    client.release();
  }
}

async function waitForServerReady(maxWaitMs = 15000) {
  const start = Date.now();
  while (Date.now() - start < maxWaitMs) {
    const res = await timedRequest('/api/keep_alive');
    if (res.status === 200) return true;
    await new Promise((r) => setTimeout(r, 250));
  }
  return false;
}

async function main() {
  console.log('================================================================');
  console.log('🚀 MEROKAMATAKI - STRESS & RESILIENCE TEST SUITE (LOCAL SANDBOX)');
  console.log('================================================================');

  // Προκαταρκτικός καθαρισμός τυχόν παλιών test εγγραφών
  await cleanupTestData();

  // Εκκίνηση απομονωμένου τοπικού server στο port 3999
  // Απενεργοποιούμε τα εξωτερικά email keys στο child process ώστε να μην φύγει ΠΟΤΕ πραγματικό email
  const serverProc = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    env: {
      ...process.env,
      PORT: String(TEST_PORT),
      BREVO_API_KEY: '',
      RESEND_API_KEY: '',
      EMAIL_USER: '',
      EMAIL_PASS: '',
      SMTP_USER: '',
      SMTP_PASS: '',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  let serverLogs = [];
  serverProc.stdout.on('data', (d) => serverLogs.push(d.toString()));
  serverProc.stderr.on('data', (d) => serverLogs.push(d.toString()));

  const report = {
    environment: `Local Sandbox (${BASE_URL})`,
    timestamp: new Date().toISOString(),
    concurrentBatches: [],
    raceConditionAnalysis: {},
    extremePayloads: [],
    postStressHealthCheck: null,
    cleanedUpUsersCount: 0,
  };

  try {
    const ready = await waitForServerReady();
    if (!ready) {
      throw new Error('Local test server failed to start within timeout.');
    }
    console.log(`[+] Local test server is UP on ${BASE_URL}`);

    // -------------------------------------------------------------------------
    // 1. CONCURRENT STRESS TESTS (20 - 50 ταυτόχρονα requests)
    // -------------------------------------------------------------------------

    // 1A. 50 Concurrent Health Checks (/api/keep_alive)
    console.log('[1/6] Running 50 concurrent requests on GET /api/keep_alive ...');
    const healthBatch = await runConcurrentBatch('GET /api/keep_alive (50 concurrent)', 50, () =>
      timedRequest('/api/keep_alive')
    );
    delete healthBatch.rawResults;
    report.concurrentBatches.push(healthBatch);

    // 1B. 25 Concurrent Unique Registrations (POST /api/register)
    // Ελέγχει ταυτόχρονο bcrypt hashing + DB queries + ανάθεση store_id
    console.log('[2/6] Running 25 concurrent unique registrations on POST /api/register ...');
    const regUniqueBatch = await runConcurrentBatch(
      'POST /api/register (25 concurrent UNIQUE test users)',
      25,
      (i) =>
        timedRequest('/api/register', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            email: `${TEST_EMAIL_PREFIX}${RUN_ID}_u${i}@merokamataki.test`,
            password: 'TestPassword123!',
            termsAccepted: true,
          }),
        })
    );

    // Έλεγχος Race Condition στα store_id που αποδόθηκαν στους 25 ταυτόχρονους χρήστες
    const assignedStoreIds = regUniqueBatch.rawResults
      .filter((r) => r.status === 201 && r.body && r.body.user)
      .map((r) => r.body.user.store_id);
    const uniqueStoreIds = new Set(assignedStoreIds);
    report.raceConditionAnalysis.uniqueUsersStoreIdCheck = {
      totalCreated: assignedStoreIds.length,
      distinctStoreIdsAssigned: uniqueStoreIds.size,
      collisionDetected: uniqueStoreIds.size < assignedStoreIds.length,
      sampleStoreIds: assignedStoreIds.slice(0, 10),
    };
    delete regUniqueBatch.rawResults;
    report.concurrentBatches.push(regUniqueBatch);

    // 1C. 20 Concurrent Duplicate Registrations (POST /api/register με ΙΔΙΟ email)
    // Ελέγχει race condition μεταξύ SELECT check και INSERT UNIQUE constraint
    console.log('[3/6] Running 20 concurrent duplicate registrations (same email race condition) ...');
    const dupEmail = `${TEST_EMAIL_PREFIX}${RUN_ID}_dup@merokamataki.test`;
    const regDupBatch = await runConcurrentBatch(
      'POST /api/register (20 concurrent DUPLICATE email)',
      20,
      () =>
        timedRequest('/api/register', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            email: dupEmail,
            password: 'TestPassword123!',
            termsAccepted: true,
          }),
        })
    );
    delete regDupBatch.rawResults;
    report.concurrentBatches.push(regDupBatch);

    // 1D. 30 Concurrent Login Requests (POST /api/login)
    console.log('[4/6] Running 30 concurrent logins on POST /api/login ...');
    const validLoginEmail = `${TEST_EMAIL_PREFIX}${RUN_ID}_u0@merokamataki.test`;
    const loginBatch = await runConcurrentBatch(
      'POST /api/login (30 concurrent valid logins - CPU/bcrypt stress)',
      30,
      () =>
        timedRequest('/api/login', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            email: validLoginEmail,
            password: 'TestPassword123!',
          }),
        })
    );
    const sampleToken =
      loginBatch.rawResults.find((r) => r.status === 200 && r.body?.token)?.body?.token || null;
    delete loginBatch.rawResults;
    report.concurrentBatches.push(loginBatch);

    // 1E. 50 Concurrent Auth Token Verification + Protected Routes (/api/check-token & /api/settings)
    console.log('[5/6] Running 50 concurrent protected requests on GET /api/check-token & /api/settings ...');
    const authCheckBatch = await runConcurrentBatch(
      'GET /api/check-token & /api/settings (50 concurrent authenticated)',
      50,
      (i) =>
        timedRequest(i % 2 === 0 ? '/api/check-token' : '/api/settings', {
          method: 'GET',
          headers: { Authorization: `Bearer ${sampleToken}` },
        })
    );
    delete authCheckBatch.rawResults;
    report.concurrentBatches.push(authCheckBatch);

    // 1F. 30 Concurrent Forgot-Password Requests (POST /api/auth/forgot-password)
    console.log('[6/6] Running 30 concurrent requests on POST /api/auth/forgot-password ...');
    const forgotBatch = await runConcurrentBatch(
      'POST /api/auth/forgot-password (30 concurrent non-existent emails)',
      30,
      (i) =>
        timedRequest('/api/auth/forgot-password', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            email: `${TEST_EMAIL_PREFIX}nonexistent_${i}@merokamataki.test`,
          }),
        })
    );
    delete forgotBatch.rawResults;
    report.concurrentBatches.push(forgotBatch);

    // -------------------------------------------------------------------------
    // 2. EXTREME & INVALID PAYLOADS (Fuzzing & Resilience Tests)
    // -------------------------------------------------------------------------
    console.log('[*] Running extreme/invalid payload resilience tests ...');

    const payloadTests = [
      {
        name: 'Empty body without Content-Type header on POST /api/login',
        endpoint: '/api/login',
        options: { method: 'POST' },
      },
      {
        name: 'Empty body without Content-Type header on POST /api/register',
        endpoint: '/api/register',
        options: { method: 'POST' },
      },
      {
        name: 'Empty JSON object {} on POST /api/login',
        endpoint: '/api/login',
        options: {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({}),
        },
      },
      {
        name: 'Malformed JSON string on POST /api/login',
        endpoint: '/api/login',
        options: {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: '{"email": "broken_json", "password": ',
        },
      },
      {
        name: 'JSON null literal as body on POST /api/login',
        endpoint: '/api/login',
        options: {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: 'null',
        },
      },
      {
        name: 'Wrong types: numeric password (123456) on POST /api/login',
        endpoint: '/api/login',
        options: {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email: validLoginEmail, password: 123456 }),
        },
      },
      {
        name: 'Wrong types: object password ({ "$ne": null }) on POST /api/register',
        endpoint: '/api/register',
        options: {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            email: `${TEST_EMAIL_PREFIX}${RUN_ID}_objpass@merokamataki.test`,
            password: { $ne: null },
            termsAccepted: true,
          }),
        },
      },
      {
        name: 'Wrong types: array/object email on POST /api/auth/forgot-password',
        endpoint: '/api/auth/forgot-password',
        options: {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email: ['array_email@test.com'] }),
        },
      },
      {
        name: 'Very long email string (5,000 chars > VARCHAR(255)) on POST /api/register',
        endpoint: '/api/register',
        options: {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            email: `${TEST_EMAIL_PREFIX}${'a'.repeat(5000)}@merokamataki.test`,
            password: 'TestPassword123!',
            termsAccepted: true,
          }),
        },
      },
      {
        name: 'Very long password string (50,000 chars) on POST /api/login',
        endpoint: '/api/login',
        options: {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            email: validLoginEmail,
            password: 'P'.repeat(50000),
          }),
        },
      },
      {
        name: 'Oversized JSON payload (250KB > Express default 100KB limit) on POST /api/login',
        endpoint: '/api/login',
        options: {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            email: validLoginEmail,
            password: 'X'.repeat(250000),
          }),
        },
      },
      {
        name: 'SQL Injection attempt in email on POST /api/login',
        endpoint: '/api/login',
        options: {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            email: `' OR 1=1; DROP TABLE users; --`,
            password: 'TestPassword123!',
          }),
        },
      },
      {
        name: 'Invalid month/year params (non-numeric) on GET /api/daily-records/abc/xyz',
        endpoint: '/api/daily-records/abc/xyz',
        options: {
          method: 'GET',
          headers: { Authorization: `Bearer ${sampleToken}` },
        },
      },
      {
        name: 'Invalid types in POST /api/daily-records (strings instead of numbers/dates)',
        endpoint: '/api/daily-records',
        options: {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${sampleToken}`,
          },
          body: JSON.stringify({
            date: 'not-a-valid-date',
            daily_revenue: 'not-a-number',
            total_expenses: null,
            food_cost_percentage: 'NaN',
          }),
        },
      },
      {
        name: 'Null/undefined employees in POST /api/employees/bulk (empty body)',
        endpoint: '/api/employees/bulk',
        options: {
          method: 'POST',
          headers: { Authorization: `Bearer ${sampleToken}` },
        },
      },
      {
        name: 'Invalid token format on protected route GET /api/settings',
        endpoint: '/api/settings',
        options: {
          method: 'GET',
          headers: { Authorization: 'Bearer malformed.jwt.token.value' },
        },
      },
    ];

    for (const pt of payloadTests) {
      const res = await timedRequest(pt.endpoint, pt.options);
      report.extremePayloads.push({
        test: pt.name,
        endpoint: pt.endpoint,
        status: res.status,
        is5xx: res.is5xx,
        latencyMs: Number(res.latency.toFixed(2)),
        responsePreview: typeof res.body === 'object' ? JSON.stringify(res.body) : String(res.body),
      });
    }

    // -------------------------------------------------------------------------
    // 3. ΕΠΙΒΕΒΑΙΩΣΗ ΕΠΙΒΙΩΣΗΣ SERVER ΜΕΤΑ ΤΑ STRESS & EXTREME PAYLOADS
    // -------------------------------------------------------------------------
    const finalHealth = await timedRequest('/api/keep_alive');
    report.postStressHealthCheck = {
      alive: finalHealth.status === 200,
      status: finalHealth.status,
      latencyMs: Number(finalHealth.latency.toFixed(2)),
    };
  } finally {
    // Τερματισμός του τοπικού test server
    serverProc.kill('SIGTERM');

    // Πλήρης καθαρισμός όλων των test δεδομένων από τη βάση
    const cleaned = await cleanupTestData();
    report.cleanedUpUsersCount = cleaned;
    console.log(`[+] Cleaned up ${cleaned} temporary test users from database.`);
  }

  console.log('\n================ JSON REPORT START ================');
  console.log(JSON.stringify(report, null, 2));
  console.log('================= JSON REPORT END =================');
  process.exit(0);
}

main().catch(async (err) => {
  console.error('Fatal error in stress test runner:', err);
  await cleanupTestData().catch(() => {});
  process.exit(1);
});
