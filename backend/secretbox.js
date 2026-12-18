'use strict';
// Seals small secrets (provider API keys) before they are stored in the database.
// AES-256-GCM; the key comes from SECRETS_KEY, or SESSION_SECRET when that is not
// set. Changing that env value makes stored secrets unreadable: they are then
// simply entered again in the master admin.
const crypto = require('crypto');

function key() {
    const s = process.env.SECRETS_KEY || process.env.SESSION_SECRET;
    if (!s) throw new Error('SECRETS_KEY (or SESSION_SECRET) is not set');
    return crypto.createHash('sha256').update('retner-secretbox:' + s).digest();
}
const b64 = (buf) => buf.toString('base64url');

function seal(text) {
    const iv = crypto.randomBytes(12);
    const c = crypto.createCipheriv('aes-256-gcm', key(), iv);
    const ct = Buffer.concat([c.update(String(text), 'utf8'), c.final()]);
    return ['v1', b64(iv), b64(c.getAuthTag()), b64(ct)].join('.');
}
// Returns the text, or null when the value is not ours or the key changed.
function open(sealed) {
    const p = String(sealed || '').split('.');
    if (p.length !== 4 || p[0] !== 'v1') return null;
    try {
        const d = crypto.createDecipheriv('aes-256-gcm', key(), Buffer.from(p[1], 'base64url'));
        d.setAuthTag(Buffer.from(p[2], 'base64url'));
        return Buffer.concat([d.update(Buffer.from(p[3], 'base64url')), d.final()]).toString('utf8');
    } catch (e) { return null; }
}
const isSealed = (v) => typeof v === 'string' && /^v1\.[\w-]+\.[\w-]+\.[\w-]*$/.test(v);

module.exports = { seal, open, isSealed };
