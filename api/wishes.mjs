// Wishes for Norea, stored in Upstash Redis via its REST API (no SDK needed).
// Reading the wishes needs a signed cookie, set once the visitor has blown out the candles (PUT).
import { createHmac, timingSafeEqual } from 'node:crypto';

const sign = at => createHmac('sha256', process.env.KV_REST_API_TOKEN).update('view:' + at).digest('hex');
const validToken = t => {
  const [at, sig] = String(t || '').split('.');
  if (!at || !sig || sig.length !== 64) return false;
  return timingSafeEqual(Buffer.from(sig), Buffer.from(sign(at)));
};
const redis = cmds =>
  fetch(`${process.env.KV_REST_API_URL}/pipeline`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${process.env.KV_REST_API_TOKEN}` },
    body: JSON.stringify(cmds),
  }).then(r => {
    if (!r.ok) throw new Error(`redis ${r.status}`);
    return r.json();
  });

const json = (data, status = 200, extra = {}) =>
  new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store', ...extra } });
const cookieToken = req => (req.headers.get('cookie') || '').match(/(?:^|;\s*)wish_view=([^;]+)/)?.[1];
const viewCookie = () => { const at = Date.now(); return { 'set-cookie': `wish_view=${at}.${sign(at)}; Path=/; Max-Age=31536000; HttpOnly; Secure; SameSite=Lax` }; };

// candles blown out: remember it in a cookie
export function PUT() {
  return json({ ok: true }, 200, viewCookie());
}

export async function GET(request) {
  if (!validToken(cookieToken(request))) return json({ error: 'Blaas eerst de kaarsjes uit' }, 401);
  const [{ result }] = await redis([['LRANGE', 'wishes', '0', '199']]);
  return json(result.map(s => JSON.parse(s)));
}

export async function POST(request) {
  let body;
  try { body = await request.json(); } catch { return json({ error: 'Ongeldige invoer' }, 400); }
  const name = String(body?.name ?? '').trim().slice(0, 40);
  const wish = String(body?.wish ?? '').trim().slice(0, 500);
  if (body?.website) return json({ error: 'Ongeldige invoer' }, 400); // honeypot field bots fill in
  if (!name || !wish) return json({ error: 'Vul je naam en je wens in' }, 400);

  // ponytail: per-IP limit of 5 wishes per 10 min, enough to stop casual spam
  const ip = (request.headers.get('x-forwarded-for') || 'unknown').split(',')[0].trim();
  const [{ result: count }] = await redis([['INCR', `rl:${ip}`], ['EXPIRE', `rl:${ip}`, '600', 'NX']]);
  if (count > 5) return json({ error: 'Even geduld, probeer het straks opnieuw' }, 429);

  const entry = { name, wish, at: Date.now() };
  await redis([['LPUSH', 'wishes', JSON.stringify(entry)], ['LTRIM', 'wishes', '0', '499']]);
  return json(entry, 201, viewCookie());
}
