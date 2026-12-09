// Shared logic: every time someone opens the red packet, send a push notification.
// Used by the Vercel function in /api and by the local dev server (server.js).

function describeDevice(ua = '') {
  const os = /iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) ? 'iPad' : /Android/.test(ua) ? 'Android'
    : /Mac OS X/.test(ua) ? 'Mac' : /Windows/.test(ua) ? 'Windows' : /Linux/.test(ua) ? 'Linux' : 'Unknown device';
  const app = /MicroMessenger/.test(ua) ? 'WeChat' : /Instagram/.test(ua) ? 'Instagram' : /FBAN|FBAV/.test(ua) ? 'Facebook'
    : /Edg\//.test(ua) ? 'Edge' : /CriOS|Chrome\//.test(ua) ? 'Chrome' : /Firefox|FxiOS/.test(ua) ? 'Firefox'
    : /Safari\//.test(ua) ? 'Safari' : 'browser';
  return `${os} · ${app}`;
}

// Vercel adds approximate location headers in production.
function describeLocation(req) {
  const city = req.headers['x-vercel-ip-city'];
  const parts = [city && decodeURIComponent(city), req.headers['x-vercel-ip-country-region'], req.headers['x-vercel-ip-country']].filter(Boolean);
  return parts.length ? parts.join(', ') : null;
}

function formatTime(date) {
  try {
    return date.toLocaleString('en-US', { timeZone: process.env.NOTIFY_TIMEZONE || undefined, dateStyle: 'medium', timeStyle: 'medium' });
  } catch {
    return date.toISOString();
  }
}

// Works with ntfy (https://ntfy.sh/<topic>) and Discord webhook URLs.
async function notify(title, text) {
  const url = process.env.NOTIFY_URL;
  if (!url) {
    console.log(`[notify skipped: NOTIFY_URL not set] ${title}\n${text}`);
    return;
  }
  const isDiscord = /discord(app)?\.com\/api\/webhooks/.test(url);
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 5000);
  try {
    // ntfy takes title/tags/priority as query params (avoids non-ASCII header issues).
    const ntfyUrl = `${url}${url.includes('?') ? '&' : '?'}title=${encodeURIComponent(title)}&tags=red_envelope&priority=high`;
    const r = await fetch(isDiscord ? url : ntfyUrl, isDiscord
      ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ content: `**${title}**\n${text}` }), signal: ctrl.signal }
      : { method: 'POST', headers: { 'Content-Type': 'text/plain; charset=utf-8' }, body: text, signal: ctrl.signal });
    if (!r.ok) console.error('notify failed:', r.status, await r.text().catch(() => ''));
  } catch (e) {
    console.error('notify failed:', e.message);
  } finally {
    clearTimeout(timer);
  }
}

function cookies(req) {
  const out = {};
  for (const part of (req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

// Light per-instance throttle so someone mashing refresh can't flood your phone.
const recent = new Map();
function throttled(key) {
  const now = Date.now();
  if (recent.size > 5000) recent.clear();
  const last = recent.get(key) || 0;
  recent.set(key, now);
  return now - last < 15_000;
}

async function open(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Content-Type', 'application/json');
  if (req.method !== 'POST') {
    res.statusCode = 405;
    return res.end('{"error":"POST only"}');
  }

  const ua = String(req.headers['user-agent'] || '').slice(0, 300);
  const ip = String(req.headers['x-forwarded-for'] || req.socket?.remoteAddress || '').split(',')[0].trim();
  const times = (parseInt(cookies(req).rp_opens, 10) || 0) + 1;

  if (!throttled(ip + ua)) {
    const location = describeLocation(req);
    // Await so the notification goes out before a serverless function is frozen.
    await notify(
      times > 1 ? `Red packet opened again (${times}×)` : 'Your red packet was opened!',
      [`When: ${formatTime(new Date())}`, `Device: ${describeDevice(ua)}`, location && `Location: ~${location}`].filter(Boolean).join('\n'),
    );
  }

  const secure = req.headers['x-forwarded-proto'] === 'https' || process.env.VERCEL ? '; Secure' : '';
  res.setHeader('Set-Cookie', `rp_opens=${times}; Path=/; HttpOnly; SameSite=Lax; Max-Age=31536000${secure}`);
  res.statusCode = 200;
  res.end('{"ok":true}');
}

module.exports = { open };
