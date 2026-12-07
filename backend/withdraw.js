'use strict';
// Shopper-facing "stop messages" page, served on the merchant's own domain through
// the Shopify app proxy (https://<store>/apps/push/withdraw). Withdrawal only:
// nothing here can grant consent. The answer is the same whether or not the number
// is known, so the page cannot be used to check who is on a store's list.
const crypto = require('crypto');

const CHANNELS = [['whatsapp', 'WhatsApp'], ['sms', 'SMS'], ['email', 'Email']];

// Shopify app proxy signature: every query param except `signature`, sorted,
// "key=value" (array values joined with ","), concatenated, HMAC-SHA256 hex.
function verifyProxy(query, secret, { now = Date.now(), toleranceSec = 600 } = {}) {
    if (!query || !secret || typeof query.signature !== 'string') return false;
    const msg = Object.keys(query).filter((k) => k !== 'signature').sort()
        .map((k) => k + '=' + (Array.isArray(query[k]) ? query[k].join(',') : query[k])).join('');
    const expected = crypto.createHmac('sha256', secret).update(msg).digest('hex');
    const a = Buffer.from(expected, 'hex'), b = Buffer.from(query.signature, 'hex');
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return false;
    const ts = parseInt(query.timestamp, 10);
    return !!ts && Math.abs(now / 1000 - ts) <= toleranceSec;
}

function storeOf(query) { return String((query && query.shop) || '').split('.')[0].toLowerCase().replace(/[^a-z0-9-]/g, ''); }

function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"'{}]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;', '{': '&#123;', '}': '&#125;' }[c]));
}

const CSS = `<style>
.rw,.rw *{box-sizing:border-box}.rw{width:100%;max-width:440px;margin:48px auto;padding:0 20px;font:15px/1.55 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif;color:#1d1d1f}
.rw h1{font-size:24px;margin:0 0 6px;font-weight:650}.rw p{margin:0 0 18px;color:#555}
.rw label.f{display:block;font-weight:600;margin:0 0 6px}.rw input[type=text]{width:100%;box-sizing:border-box;padding:12px 14px;border:1px solid #ccc;border-radius:10px;font-size:16px}
.rw .ch{display:flex;gap:18px;margin:16px 0 20px;flex-wrap:wrap}.rw .ch label{display:flex;gap:8px;align-items:center}
.rw button{width:100%;padding:13px;border:0;border-radius:10px;background:#111;color:#fff;font-size:16px;font-weight:600;cursor:pointer}
.rw small{display:block;margin-top:16px;color:#777}.rw .ok{background:#eefaf2;border:1px solid #bfe6cc;border-radius:12px;padding:16px;margin:0 0 16px;color:#1d1d1f}
.rw .err{color:#b3261e;margin:0 0 12px}
</style>`;

function formHtml({ action, error } = {}) {
    return CSS + `<div class="rw"><h1>Stop marketing messages</h1>
<p>Enter the phone number or email you gave this store. We will stop the messages you choose below.</p>
${error ? `<p class="err">${esc(error)}</p>` : ''}
<form method="post" action="${esc(action || '/apps/push/withdraw')}">
<label class="f" for="rw-id">Phone number or email</label>
<input type="text" id="rw-id" name="id" autocomplete="tel" inputmode="email" maxlength="120" required placeholder="98765 43210 or you@example.com">
<div class="ch">${CHANNELS.map(([k, n]) => `<label><input type="checkbox" name="ch" value="${k}" checked> ${n}</label>`).join('')}</div>
<button type="submit">Stop messages</button>
</form>
<small>Push notifications are separate: turn them off in your browser’s site settings for this store.</small></div>`;
}

function doneHtml(channels) {
    const names = CHANNELS.filter(([k]) => channels.indexOf(k) !== -1).map(([, n]) => n);
    return CSS + `<div class="rw"><div class="ok"><b>Done.</b> If this number or email is on this store’s list, ${esc(names.length > 1 ? names.slice(0, -1).join(', ') + ' and ' + names[names.length - 1] : names[0])} marketing messages are now stopped.</div>
<p>A message that was already on its way may still arrive. Order updates (like delivery messages) are not marketing and may continue.</p></div>`;
}

// Parses the form: returns { phone, email, channels } or { error }.
function parseForm(body) {
    const raw = String((body && body.id) || '').trim().slice(0, 120);
    let ch = body && body.ch;
    ch = (Array.isArray(ch) ? ch : ch ? [ch] : []).filter((c) => CHANNELS.some(([k]) => k === c));
    if (!raw) return { error: 'Enter your phone number or email.' };
    if (!ch.length) return { error: 'Choose at least one kind of message to stop.' };
    if (raw.indexOf('@') !== -1) return { email: raw, channels: ch };
    if (raw.replace(/\D/g, '').length < 8) return { error: 'That does not look like a phone number or email.' };
    return { phone: raw, channels: ch };
}

module.exports = { verifyProxy, storeOf, formHtml, doneHtml, parseForm, CHANNELS };
