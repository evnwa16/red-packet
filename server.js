// One-time red packet server. Zero dependencies (Node 18+).
// The first person to submit a claim wins; everyone after sees "already opened".

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

// ---------- config ----------
loadDotEnv(path.join(__dirname, '.env'));

const PORT = Number(process.env.PORT) || 3000;
const AMOUNT = process.env.PACKET_AMOUNT || '8.88';
const CURRENCY = (process.env.PACKET_CURRENCY || 'USD').toUpperCase();
const MESSAGE = process.env.PACKET_MESSAGE || '恭喜发财! Happy New Year!';
const FROM = process.env.PACKET_FROM || 'A friend';
const MODE = (process.env.PAYOUT_MODE || 'manual').toLowerCase(); // manual | paypal
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || '';
const NOTIFY_WEBHOOK_URL = process.env.NOTIFY_WEBHOOK_URL || '';
const PAYPAL_ENV = (process.env.PAYPAL_ENV || 'sandbox').toLowerCase(); // sandbox | live
const PAYPAL_CLIENT_ID = process.env.PAYPAL_CLIENT_ID || '';
const PAYPAL_CLIENT_SECRET = process.env.PAYPAL_CLIENT_SECRET || '';
const PAYPAL_BASE = PAYPAL_ENV === 'live' ? 'https://api-m.paypal.com' : 'https://api-m.sandbox.paypal.com';

const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const STATE_FILE = path.join(DATA_DIR, 'packet.json');
const PUBLIC_DIR = path.join(__dirname, 'public');

if (!/^\d+(\.\d{1,2})?$/.test(AMOUNT)) {
  console.error(`PACKET_AMOUNT must look like 8.88 (got "${AMOUNT}")`);
  process.exit(1);
}
if (MODE === 'paypal' && (!PAYPAL_CLIENT_ID || !PAYPAL_CLIENT_SECRET)) {
  console.error('PAYOUT_MODE=paypal needs PAYPAL_CLIENT_ID and PAYPAL_CLIENT_SECRET');
  process.exit(1);
}
if (!ADMIN_PASSWORD) console.warn('ADMIN_PASSWORD not set: the admin page is disabled.');

// ---------- state ----------
// Node runs JS on one thread, so the check-and-set in claim() can't be interleaved
// by another request. The state is written to disk synchronously before any reply
// or payout, so a restart never "un-claims" the packet.
function freshState() {
  return { claimed: false };
}
function loadState() {
  try {
    return JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
  } catch {
    return freshState();
  }
}
function saveState(s) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const tmp = STATE_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(s, null, 2));
  fs.renameSync(tmp, STATE_FILE);
}
let state = loadState();

// ---------- helpers ----------
function loadDotEnv(file) {
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch { return; }
  for (const line of text.split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
    if (!m || line.trim().startsWith('#')) continue;
    let v = m[2];
    if (/^(['"]).*\1$/.test(v)) v = v.slice(1, -1);
    if (!(m[1] in process.env)) process.env[m[1]] = v;
  }
}

function send(res, code, body, headers = {}) {
  const isJson = typeof body !== 'string' && !Buffer.isBuffer(body);
  res.writeHead(code, {
    'Content-Type': isJson ? 'application/json' : 'text/plain; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    ...headers,
  });
  res.end(isJson ? JSON.stringify(body) : body);
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > 10_000) { reject(new Error('too large')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')); }
      catch { reject(new Error('bad json')); }
    });
    req.on('error', reject);
  });
}

function parseCookies(req) {
  const out = {};
  for (const part of (req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

function safeEqual(a, b) {
  const ha = crypto.createHash('sha256').update(String(a)).digest();
  const hb = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(ha, hb);
}

function isAdmin(req) {
  return ADMIN_PASSWORD && safeEqual(req.headers['x-admin-password'] || '', ADMIN_PASSWORD);
}

const EMAIL_RE = /^[^\s@]{1,64}@[^\s@]{1,255}\.[^\s@]{2,}$/;

function maskEmail(e) {
  const [u, d] = String(e).split('@');
  return `${u.slice(0, 2)}${'*'.repeat(Math.max(1, u.length - 2))}@${d}`;
}

// Tiny per-IP rate limit for /api/claim (10 tries / minute).
const hits = new Map();
function rateLimited(ip) {
  const now = Date.now();
  const list = (hits.get(ip) || []).filter((t) => now - t < 60_000);
  list.push(now);
  hits.set(ip, list);
  return list.length > 10;
}

async function notify(text) {
  if (!NOTIFY_WEBHOOK_URL) return;
  try {
    // Works with Discord webhooks ({content}) and ntfy.sh (plain body is fine too).
    await fetch(NOTIFY_WEBHOOK_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ content: text, text }),
    });
  } catch (e) {
    console.error('notify failed:', e.message);
  }
}

async function paypalPayout(email, batchId) {
  const auth = Buffer.from(`${PAYPAL_CLIENT_ID}:${PAYPAL_CLIENT_SECRET}`).toString('base64');
  const tokRes = await fetch(`${PAYPAL_BASE}/v1/oauth2/token`, {
    method: 'POST',
    headers: { Authorization: `Basic ${auth}`, 'Content-Type': 'application/x-www-form-urlencoded' },
    body: 'grant_type=client_credentials',
  });
  if (!tokRes.ok) throw new Error(`PayPal auth failed (${tokRes.status}): ${await tokRes.text()}`);
  const { access_token } = await tokRes.json();

  const payRes = await fetch(`${PAYPAL_BASE}/v1/payments/payouts`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${access_token}`,
      'Content-Type': 'application/json',
      'PayPal-Request-Id': batchId, // idempotency: a retry can't pay twice
    },
    body: JSON.stringify({
      sender_batch_header: {
        sender_batch_id: batchId,
        email_subject: 'You opened a red packet 🧧',
        email_message: MESSAGE,
      },
      items: [{
        recipient_type: 'EMAIL',
        amount: { value: AMOUNT, currency: CURRENCY },
        receiver: email,
        note: MESSAGE,
        sender_item_id: batchId,
      }],
    }),
  });
  const body = await payRes.json().catch(() => ({}));
  if (!payRes.ok) throw new Error(`PayPal payout failed (${payRes.status}): ${JSON.stringify(body)}`);
  return body.batch_header?.payout_batch_id || null;
}

// ---------- handlers ----------
function publicStatus(req) {
  const youClaimed = state.claimed && parseCookies(req).rp_claim === state.claimToken;
  return {
    claimed: state.claimed,
    from: FROM,
    youClaimed,
    ...(youClaimed ? { amount: AMOUNT, currency: CURRENCY, message: MESSAGE, payoutStatus: state.payoutStatus } : {}),
  };
}

async function handleClaim(req, res) {
  const ip = req.headers['x-forwarded-for']?.split(',')[0].trim() || req.socket.remoteAddress;
  if (rateLimited(ip)) return send(res, 429, { error: 'Too many tries. Wait a minute.' });

  let body;
  try { body = await readJson(req); } catch { return send(res, 400, { error: 'Bad request' }); }
  const email = String(body.email || '').trim().toLowerCase();
  const name = String(body.name || '').trim().slice(0, 60);
  if (!EMAIL_RE.test(email) || email.length > 254) return send(res, 400, { error: 'Enter a valid PayPal email.' });

  // ---- atomic check-and-set (no await between the check and the save) ----
  if (state.claimed) return send(res, 409, { error: 'already_claimed', ...publicStatus(req) });
  const claimToken = crypto.randomBytes(24).toString('hex');
  const batchId = 'rp_' + crypto.randomBytes(8).toString('hex');
  state = {
    claimed: true,
    claimToken,
    batchId,
    claimedAt: new Date().toISOString(),
    email,
    name,
    ip,
    amount: AMOUNT,
    currency: CURRENCY,
    mode: MODE,
    payoutStatus: MODE === 'paypal' ? 'sending' : 'awaiting_manual_send',
  };
  saveState(state);
  // ---- packet is now locked forever (until an admin resets it) ----

  const cookie = `rp_claim=${claimToken}; Path=/; HttpOnly; SameSite=Lax; Max-Age=31536000`;

  if (MODE === 'paypal') {
    try {
      state.payoutBatchId = await paypalPayout(email, batchId);
      state.payoutStatus = 'sent';
    } catch (e) {
      console.error(e.message);
      state.payoutStatus = 'failed';
      state.payoutError = e.message.slice(0, 500);
    }
    saveState(state);
  }

  notify(`🧧 Red packet claimed by ${name || '(no name)'} <${email}> — ${AMOUNT} ${CURRENCY} — status: ${state.payoutStatus}`);
  console.log(`Claimed by ${email} (${state.payoutStatus})`);
  send(res, 200, publicStatus({ headers: { cookie: `rp_claim=${claimToken}` } }), { 'Set-Cookie': cookie });
}

async function handleAdmin(req, res, action) {
  if (!isAdmin(req)) return send(res, 401, { error: 'Wrong password' });
  if (action === 'status') {
    const { claimToken, ...rest } = state;
    return send(res, 200, { config: { amount: AMOUNT, currency: CURRENCY, mode: MODE, paypalEnv: PAYPAL_ENV }, state: rest });
  }
  if (action === 'mark-sent') {
    if (!state.claimed) return send(res, 400, { error: 'Not claimed yet' });
    state.payoutStatus = 'sent';
    saveState(state);
    return send(res, 200, { ok: true });
  }
  if (action === 'reset') {
    state = freshState();
    saveState(state);
    console.log('Packet reset by admin');
    return send(res, 200, { ok: true });
  }
  send(res, 404, { error: 'Unknown action' });
}

const MIME = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon' };

function serveStatic(req, res, urlPath) {
  const rel = urlPath === '/' ? 'index.html' : urlPath === '/admin' ? 'admin.html' : urlPath.slice(1);
  const file = path.normalize(path.join(PUBLIC_DIR, rel));
  if (!file.startsWith(PUBLIC_DIR + path.sep)) return send(res, 404, 'Not found');
  fs.readFile(file, (err, data) => {
    if (err) return send(res, 404, 'Not found');
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff' });
    res.end(data);
  });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  try {
    if (url.pathname === '/api/status' && req.method === 'GET') return send(res, 200, publicStatus(req));
    if (url.pathname === '/api/claim' && req.method === 'POST') return await handleClaim(req, res);
    const m = url.pathname.match(/^\/api\/admin\/(status|reset|mark-sent)$/);
    if (m && req.method === 'POST') return await handleAdmin(req, res, m[1]);
    if (req.method === 'GET') return serveStatic(req, res, url.pathname);
    send(res, 405, 'Method not allowed');
  } catch (e) {
    console.error(e);
    if (!res.headersSent) send(res, 500, { error: 'Server error' });
  }
});

server.listen(PORT, () => {
  console.log(`🧧 Red packet on http://localhost:${PORT}  (mode: ${MODE}${MODE === 'paypal' ? `, ${PAYPAL_ENV}` : ''}, ${AMOUNT} ${CURRENCY})`);
  console.log(`   Status: ${state.claimed ? `already claimed by ${maskEmail(state.email)}` : 'unclaimed'}`);
});
