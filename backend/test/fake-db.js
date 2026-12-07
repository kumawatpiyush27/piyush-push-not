'use strict';
// Minimal stand-in for a pg Pool in unit tests: each handler is [regex, fn(params, sql)]
// and returns rows. Unmatched DDL (CREATE/ALTER) is ignored; anything else throws so a
// test notices an unexpected query.
class FakeDb {
    constructor(handlers) { this.handlers = handlers || []; this.log = []; }
    on(re, fn) { this.handlers.push([re, fn]); return this; }
    async query(sql, params = []) {
        const flat = String(sql).replace(/\s+/g, ' ').trim();
        this.log.push({ sql: flat, params });
        for (const [re, fn] of this.handlers) {
            if (re.test(flat)) {
                const rows = (await fn(params, flat)) || [];
                return { rows, rowCount: rows.length };
            }
        }
        if (/^(CREATE|ALTER)\b/i.test(flat)) return { rows: [], rowCount: 0 };
        throw new Error('FakeDb: unexpected query: ' + flat.slice(0, 160));
    }
}
module.exports = { FakeDb };
