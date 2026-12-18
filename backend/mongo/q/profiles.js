'use strict';
// Handlers for the SQL in profiles.js (contacts: push_profiles, push_profile_events,
// consent_events, plus the subscriptions / push_orders / lead_rewards links).
const L = require('../lib');

const EPOCH = new Date('1970-01-01T00:00:00Z');
const num = (v) => (v === null || v === undefined ? null : L.toNum(v));
const bool = (v) => !!L.toBool(v);
// pipeline-update expression: current boolean OR param
const orFlag = (field, v) => ({ $or: [{ $ifNull: [`$${field}`, false] }, L.lit(bool(v))] });
// pipeline-update expression: current boolean AND NOT param
const andNot = (field, v) => ({ $and: [{ $ifNull: [`$${field}`, false] }, { $not: [L.lit(bool(v))] }] });
// pipeline-update expression: COALESCE(field, param)
const fill = (field, v) => ({ $ifNull: [`$${field}`, L.lit(v === undefined ? null : v)] });
// pipeline-update expression: field || jsonb  (shallow merge)
const mergeJson = (field, v) => ({ $mergeObjects: [{ $ifNull: [`$${field}`, {}] }, L.lit(L.toJson(v) || {})] });

const LIST_COLS = ['id', 'customer_id', 'email', 'phone', 'first_name', 'last_name', 'push_consent', 'sms_consent', 'whatsapp_consent', 'email_consent', 'source',
  'orders_count', 'total_spent', 'currency', 'last_order_at', 'first_seen_at', 'last_seen_at', 'tags'];

const LIST_PREFIX = `SELECT p.id, p.customer_id, p.email, p.phone, p.first_name, p.last_name, p.push_consent, p.sms_consent, p.whatsapp_consent, p.email_consent, p.source, p.orders_count, p.total_spent, p.currency, p.last_order_at, p.first_seen_at, p.last_seen_at, p.tags, (SELECT COUNT(*)::int FROM subscriptions s WHERE s.profile_id = p.id AND (s.status IS NULL OR s.status = 'active')) AS devices, (SELECT MIN(s.id) FROM subscriptions s WHERE s.profile_id = p.id) AS subscriber_id FROM push_profiles p WHERE p.store_id = $1 AND p.merged_into IS NULL`;
const LIST_Q = ` AND (LOWER(COALESCE(p.email,'')) LIKE $2 OR COALESCE(p.phone,'') LIKE $2 OR LOWER(COALESCE(p.first_name,'') || ' ' || COALESCE(p.last_name,'')) LIKE $2 OR COALESCE(p.customer_id,'') LIKE $2)`;
const LIST_FILTERS = ['p.phone IS NOT NULL', 'p.email IS NOT NULL', '(p.phone IS NOT NULL OR p.email IS NOT NULL)', 'p.orders_count > 0', 'p.whatsapp_consent = TRUE'];
const LIST_RE = new RegExp('^' + L.esc(LIST_PREFIX) + '(' + L.esc(LIST_Q) + ')?( AND (' + LIST_FILTERS.map(L.esc).join('|') + '))? ORDER BY p\\.last_seen_at DESC LIMIT \\$(\\d+) OFFSET \\$(\\d+)$');

// LIKE '%text%' → regex on the inner text ('%' / '_' inside the text are escaped: the
// patterns the app builds come from user input, not wildcards).
function likeRegex(pattern, flags) {
  const inner = String(pattern).replace(/^%/, '').replace(/%$/, '');
  return new RegExp(L.esc(inner), flags);
}

module.exports = [
  // ------------------------------------------------------------ events
  ['INSERT INTO push_profile_events (store_id, profile_id, kind, data) VALUES ($1, $2, $3, $4)', async ([storeId, profileId, kind, data], ctx) => {
    await L.insert(ctx, 'push_profile_events', { store_id: storeId, profile_id: num(profileId), kind, data: L.toJson(data) || {} });
    return L.affected(1);
  }],

  // ------------------------------------------------------------ lookups
  ['SELECT id, merged_into FROM push_profiles WHERE id = $1', async ([id], ctx) => {
    const doc = await ctx.db.collection('push_profiles').findOne({ _id: num(id) }, { projection: { id: 1, merged_into: 1 } });
    return L.result(doc ? [L.row(doc, ['id', 'merged_into'])] : []);
  }],

  [/^SELECT id FROM push_profiles WHERE store_id = \$1 AND (customer_id|phone|email) = \$2 AND merged_into IS NULL LIMIT 1$/, async ([storeId, value], ctx, m) => {
    const doc = await ctx.db.collection('push_profiles').findOne({ store_id: storeId, [m[1]]: String(value), merged_into: null }, { projection: { id: 1 } });
    return L.result(doc ? [{ id: doc.id }] : []);
  }],

  ['SELECT profile_id FROM subscriptions WHERE store_id = $1 AND endpoint = $2 AND profile_id IS NOT NULL LIMIT 1', async ([storeId, endpoint], ctx) => {
    const doc = await ctx.db.collection('subscriptions').findOne({ store_id: storeId, endpoint, profile_id: { $ne: null } }, { projection: { profile_id: 1 } });
    return L.result(doc ? [{ profile_id: L.fromDb(doc.profile_id) }] : []);
  }],

  ['SELECT * FROM push_profiles WHERE id IN ($1, $2)', async ([a, b], ctx) => {
    const docs = await ctx.db.collection('push_profiles').find({ _id: { $in: [num(a), num(b)] } }).toArray();
    return L.result(L.rows(docs));
  }],

  ['SELECT * FROM push_profiles WHERE id = $1 AND store_id = $2', async ([id, storeId], ctx) => {
    const doc = await ctx.db.collection('push_profiles').findOne({ _id: num(id), store_id: storeId });
    return L.result(doc ? [L.row(doc)] : []);
  }],

  ['SELECT phone, email FROM push_profiles WHERE id = $1 AND store_id = $2', async ([id, storeId], ctx) => {
    const doc = await ctx.db.collection('push_profiles').findOne({ _id: num(id), store_id: storeId }, { projection: { phone: 1, email: 1 } });
    return L.result(doc ? [L.row(doc, ['phone', 'email'])] : []);
  }],

  // ------------------------------------------------------------ merge
  ['UPDATE push_profiles SET merged_into = $2, updated_at = NOW() WHERE id = $1', async ([loser, winner], ctx) => {
    const r = await ctx.db.collection('push_profiles').updateOne({ _id: num(loser) }, { $set: { merged_into: num(winner), updated_at: new Date() } });
    return L.affected(r.matchedCount);
  }],
  ['UPDATE push_profiles SET customer_id = NULL, email = NULL, phone = NULL WHERE id = $1 AND merged_into IS NOT NULL', async ([loser], ctx) => {
    const r = await ctx.db.collection('push_profiles').updateOne({ _id: num(loser), merged_into: { $ne: null } }, { $set: { customer_id: null, email: null, phone: null } });
    return L.affected(r.matchedCount);
  }],

  [`UPDATE push_profiles SET customer_id = $2, email = $3, phone = $4, first_name = $5, last_name = $6,
            push_consent = push_consent OR $7, sms_consent = sms_consent OR $8, whatsapp_consent = whatsapp_consent OR $9, email_consent = email_consent OR $10,
            consent_source = $11::jsonb, unsubscribed = $12::jsonb, orders_count = orders_count + $13, total_spent = total_spent + $14,
            last_order_at = NULLIF(GREATEST(COALESCE(last_order_at, '1970-01-01'), COALESCE($15::timestamptz, '1970-01-01')), '1970-01-01'::timestamptz), first_seen_at = LEAST(first_seen_at, $16::timestamptz), last_seen_at = GREATEST(last_seen_at, $17::timestamptz),
            tags = ARRAY(SELECT DISTINCT unnest(tags || $18::text[])), updated_at = NOW()
         WHERE id = $1`,
    async ([winner, customerId, email, phone, firstName, lastName, push, sms, whatsapp, emailC, cs, un, ordersCount, totalSpent, lastOrderAt, firstSeenAt, lastSeenAt, tags], ctx) => {
      const str = (v) => (v === null || v === undefined ? null : String(v));
      const r = await ctx.db.collection('push_profiles').updateOne({ _id: num(winner) }, [{
        $set: {
          customer_id: L.lit(str(customerId)), email: L.lit(str(email)), phone: L.lit(str(phone)), first_name: L.lit(str(firstName)), last_name: L.lit(str(lastName)),
          push_consent: orFlag('push_consent', push), sms_consent: orFlag('sms_consent', sms), whatsapp_consent: orFlag('whatsapp_consent', whatsapp), email_consent: orFlag('email_consent', emailC),
          consent_source: L.lit(L.toJson(cs) || {}), unsubscribed: L.lit(L.toJson(un) || {}),
          orders_count: { $add: [{ $ifNull: ['$orders_count', 0] }, L.lit(num(ordersCount) || 0)] },
          total_spent: { $add: [{ $ifNull: ['$total_spent', 0] }, L.lit(num(totalSpent) || 0)] },
          last_order_at: { $let: { vars: { t: { $max: [{ $ifNull: ['$last_order_at', EPOCH] }, L.lit(lastOrderAt ? L.toDate(lastOrderAt) : EPOCH)] } },
            in: { $cond: [{ $eq: ['$$t', EPOCH] }, null, '$$t'] } } },
          first_seen_at: { $min: [{ $ifNull: ['$first_seen_at', L.lit(L.toDate(firstSeenAt))] }, L.lit(L.toDate(firstSeenAt))] },
          last_seen_at: { $max: [{ $ifNull: ['$last_seen_at', L.lit(L.toDate(lastSeenAt))] }, L.lit(L.toDate(lastSeenAt))] },
          tags: { $setUnion: [{ $ifNull: ['$tags', []] }, L.lit((Array.isArray(tags) ? tags : []).map(String))] },
          updated_at: L.lit(new Date()),
        },
      }]);
      return L.affected(r.matchedCount);
    }],

  ['UPDATE subscriptions SET profile_id = $2 WHERE profile_id = $1', async ([from, to], ctx) => {
    const r = await ctx.db.collection('subscriptions').updateMany({ profile_id: num(from) }, { $set: { profile_id: num(to) } });
    return L.affected(r.matchedCount);
  }],
  ['UPDATE push_orders SET profile_id = $2 WHERE profile_id = $1', async ([from, to], ctx) => {
    const r = await ctx.db.collection('push_orders').updateMany({ profile_id: num(from) }, { $set: { profile_id: num(to) } });
    return L.affected(r.matchedCount);
  }],
  ['UPDATE push_profile_events SET profile_id = $2 WHERE profile_id = $1', async ([from, to], ctx) => {
    const r = await ctx.db.collection('push_profile_events').updateMany({ profile_id: num(from) }, { $set: { profile_id: num(to) } });
    return L.affected(r.matchedCount);
  }],

  // ------------------------------------------------------------ resolve
  [`INSERT INTO push_profiles (store_id, customer_id, email, phone, first_name, last_name, source) VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
    async ([storeId, customerId, email, phone, firstName, lastName, source], ctx) => {
      const r = await L.insert(ctx, 'push_profiles', { store_id: storeId, customer_id: customerId, email, phone, first_name: firstName, last_name: lastName, source });
      return L.result([{ id: r.id }]);
    }],

  [`UPDATE push_profiles SET customer_id = COALESCE(customer_id, $2), email = COALESCE(email, $3), phone = COALESCE(phone, $4),
                first_name = COALESCE(first_name, $5), last_name = COALESCE(last_name, $6), last_seen_at = NOW(), updated_at = NOW() WHERE id = $1`,
    async ([id, customerId, email, phone, firstName, lastName], ctx) => {
      const str = (v) => (v === null || v === undefined ? null : String(v));
      const now = new Date();
      const r = await ctx.db.collection('push_profiles').updateOne({ _id: num(id) }, [{
        $set: {
          customer_id: fill('customer_id', str(customerId)), email: fill('email', str(email)), phone: fill('phone', str(phone)),
          first_name: fill('first_name', str(firstName)), last_name: fill('last_name', str(lastName)),
          last_seen_at: L.lit(now), updated_at: L.lit(now),
        },
      }]);
      return L.affected(r.matchedCount);
    }],

  ['UPDATE subscriptions SET profile_id = $3 WHERE store_id = $1 AND endpoint = $2', async ([storeId, endpoint, profileId], ctx) => {
    const r = await ctx.db.collection('subscriptions').updateMany({ store_id: storeId, endpoint }, { $set: { profile_id: num(profileId) } });
    return L.affected(r.matchedCount);
  }],

  [`UPDATE push_profiles SET push_consent = push_consent OR $2, sms_consent = sms_consent OR $3, whatsapp_consent = whatsapp_consent OR $4, email_consent = email_consent OR $5,
                consent_source = consent_source || $6::jsonb, updated_at = NOW() WHERE id = $1`,
    async ([id, push, sms, whatsapp, email, src], ctx) => {
      const r = await ctx.db.collection('push_profiles').updateOne({ _id: num(id) }, [{
        $set: {
          push_consent: orFlag('push_consent', push), sms_consent: orFlag('sms_consent', sms), whatsapp_consent: orFlag('whatsapp_consent', whatsapp), email_consent: orFlag('email_consent', email),
          consent_source: mergeJson('consent_source', src), updated_at: L.lit(new Date()),
        },
      }]);
      return L.affected(r.matchedCount);
    }],

  // ------------------------------------------------------------ consent proof
  ['SELECT channel, status, event_ts FROM consent_events WHERE store_id = $1 AND subject_hash = $2 AND profile_id IS NULL ORDER BY event_ts DESC LIMIT 20', async ([storeId, hash], ctx) => {
    const docs = await ctx.db.collection('consent_events').find({ store_id: storeId, subject_hash: String(hash), profile_id: null }, { projection: { channel: 1, status: 1, event_ts: 1 } })
      .sort({ event_ts: -1 }).limit(20).toArray();
    return L.result(docs.map((d) => ({ channel: d.channel, status: d.status, event_ts: d.event_ts })));
  }],
  ['UPDATE push_profiles SET unsubscribed = unsubscribed || $2::jsonb WHERE id = $1', async ([id, un], ctx) => {
    const add = {};
    for (const [k, v] of Object.entries(L.toJson(un) || {})) if (k && k.charAt(0) !== '$' && k.indexOf('.') === -1) add[k] = v;
    const r = await ctx.db.collection('push_profiles').updateOne({ _id: num(id) }, [{ $set: { unsubscribed: { $mergeObjects: [{ $ifNull: ['$unsubscribed', {}] }, L.lit(add)] } } }]);
    return L.affected(r.matchedCount);
  }],
  [`INSERT INTO consent_events (store_id, profile_id, subject_hash, channel, purpose, status, source, text_shown, notice_version, popup_preset, game, page, ip_hash, ua_hash, event_ts)
             VALUES ($1, $2, $3, $4, 'marketing', $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)`,
    async ([storeId, profileId, hash, channel, status, source, text, noticeVersion, preset, game, page, ipHash, uaHash, eventTs], ctx) => {
      await L.insert(ctx, 'consent_events', {
        store_id: storeId, profile_id: num(profileId), subject_hash: hash, channel, purpose: 'marketing', status, source, text_shown: text,
        notice_version: noticeVersion, popup_preset: preset, game, page, ip_hash: ipHash, ua_hash: uaHash, event_ts: L.toDate(eventTs),
      });
      return L.affected(1);
    }],

  [`SELECT id, channel, purpose, status, source, text_shown, notice_version, popup_preset, game, page, event_ts, received_ts
         FROM consent_events WHERE store_id = $1 AND profile_id = $2 ORDER BY event_ts DESC, id DESC LIMIT $3`,
    async ([storeId, profileId, limit], ctx) => {
      const docs = await ctx.db.collection('consent_events').find({ store_id: storeId, profile_id: num(profileId) }).sort({ event_ts: -1, id: -1 }).limit(num(limit) || 100).toArray();
      return L.result(L.rows(docs, ['id', 'channel', 'purpose', 'status', 'source', 'text_shown', 'notice_version', 'popup_preset', 'game', 'page', 'event_ts', 'received_ts']));
    }],

  // ------------------------------------------------------------ orders
  [`UPDATE push_profiles SET orders_count = orders_count + 1, total_spent = total_spent + $2, currency = COALESCE($3, currency),
            last_order_at = GREATEST(COALESCE(last_order_at, $4), $4), updated_at = NOW() WHERE id = $1`,
    async ([id, total, currency, placed], ctx) => {
      const now = new Date();
      const at = L.toDate(placed) || now;
      const r = await ctx.db.collection('push_profiles').updateOne({ _id: num(id) }, [{
        $set: {
          orders_count: { $add: [{ $ifNull: ['$orders_count', 0] }, 1] },
          total_spent: { $add: [{ $ifNull: ['$total_spent', 0] }, L.lit(num(total) || 0)] },
          currency: { $ifNull: [L.lit(currency === undefined || currency === null ? null : String(currency)), '$currency'] },
          last_order_at: { $max: [{ $ifNull: ['$last_order_at', L.lit(at)] }, L.lit(at)] }, updated_at: L.lit(now),
        },
      }]);
      return L.affected(r.matchedCount);
    }],

  ['UPDATE push_orders SET profile_id = $3, email = COALESCE(email, $4), phone = COALESCE(phone, $5), customer_id = COALESCE(customer_id, $6) WHERE store_id = $1 AND order_id = $2',
    async ([storeId, orderId, profileId, email, phone, customerId], ctx) => {
      const str = (v) => (v === null || v === undefined ? null : String(v));
      const r = await ctx.db.collection('push_orders').updateMany({ store_id: storeId, order_id: String(orderId) }, [{
        $set: { profile_id: L.lit(num(profileId)), email: fill('email', str(email)), phone: fill('phone', str(phone)), customer_id: fill('customer_id', str(customerId)) },
      }]);
      return L.affected(r.matchedCount);
    }],

  // ------------------------------------------------------------ backfill
  [`SELECT endpoint, customer_id FROM subscriptions WHERE store_id = $1 AND profile_id IS NULL ORDER BY created_at LIMIT $2`, async ([storeId, limit], ctx) => {
    const docs = await ctx.db.collection('subscriptions').find({ store_id: storeId, profile_id: null }, { projection: { endpoint: 1, customer_id: 1, created_at: 1 } })
      .sort({ created_at: 1 }).limit(num(limit) || 500).toArray();
    return L.result(L.rows(docs, ['endpoint', 'customer_id']));
  }],

  // ------------------------------------------------------------ list
  [LIST_RE, async (params, ctx, m) => {
    const storeId = params[0];
    const filter = { store_id: storeId, merged_into: null };
    const ands = [];
    if (m[1]) {
      const pat = params[1];
      const ci = likeRegex(pat, 'i'), cs = likeRegex(pat, '');
      ands.push({
        $or: [
          { email: ci }, { phone: cs }, { customer_id: cs },
          { $expr: { $regexMatch: { input: { $concat: [{ $ifNull: ['$first_name', ''] }, ' ', { $ifNull: ['$last_name', ''] }] }, regex: ci.source, options: 'i' } } },
        ],
      });
    }
    const f = m[3];
    if (f === 'p.phone IS NOT NULL') ands.push({ phone: { $ne: null } });
    else if (f === 'p.email IS NOT NULL') ands.push({ email: { $ne: null } });
    else if (f === '(p.phone IS NOT NULL OR p.email IS NOT NULL)') ands.push({ $or: [{ phone: { $ne: null } }, { email: { $ne: null } }] });
    else if (f === 'p.orders_count > 0') ands.push({ orders_count: { $gt: 0 } });
    else if (f === 'p.whatsapp_consent = TRUE') ands.push({ whatsapp_consent: true });
    if (ands.length) filter.$and = ands;
    const limit = num(params[Number(m[4]) - 1]) || 50, offset = num(params[Number(m[5]) - 1]) || 0;
    const docs = await ctx.db.collection('push_profiles').find(filter).sort({ last_seen_at: -1, _id: 1 }).skip(offset).limit(limit).toArray();
    const ids = docs.map((d) => d.id);
    const devices = new Map(), minSub = new Map();
    if (ids.length) {
      const subs = await ctx.db.collection('subscriptions').find({ profile_id: { $in: ids } }, { projection: { id: 1, profile_id: 1, status: 1 } }).toArray();
      for (const s of subs) {
        if (s.status === null || s.status === undefined || s.status === 'active') devices.set(s.profile_id, (devices.get(s.profile_id) || 0) + 1);
        const cur = minSub.get(s.profile_id);
        if (cur === undefined || s.id < cur) minSub.set(s.profile_id, s.id);
      }
    }
    const out = docs.map((d) => Object.assign(L.row(d, LIST_COLS), { devices: devices.get(d.id) || 0, subscriber_id: minSub.has(d.id) ? minSub.get(d.id) : null }));
    return L.result(out);
  }],

  [`SELECT COUNT(*)::int AS total, COUNT(phone)::int AS with_phone, COUNT(email)::int AS with_email, COUNT(*) FILTER (WHERE orders_count > 0)::int AS buyers,
                COUNT(*) FILTER (WHERE whatsapp_consent)::int AS whatsapp, COUNT(*) FILTER (WHERE created_at > NOW() - INTERVAL '7 days' AND (phone IS NOT NULL OR email IS NOT NULL))::int AS leads_7d
         FROM push_profiles WHERE store_id = $1 AND merged_into IS NULL`,
    async ([storeId], ctx) => {
      const since = L.ago(7 * L.DAY);
      const nn = (f) => ({ $cond: [{ $ne: [{ $ifNull: [`$${f}`, null] }, null] }, 1, 0] });
      const [r] = await ctx.db.collection('push_profiles').aggregate([
        { $match: { store_id: storeId, merged_into: null } },
        { $group: {
          _id: null,
          total: { $sum: 1 },
          with_phone: { $sum: nn('phone') },
          with_email: { $sum: nn('email') },
          buyers: { $sum: { $cond: [{ $gt: [{ $ifNull: ['$orders_count', 0] }, 0] }, 1, 0] } },
          whatsapp: { $sum: { $cond: [{ $eq: ['$whatsapp_consent', true] }, 1, 0] } },
          leads_7d: { $sum: { $cond: [{ $and: [{ $gt: ['$created_at', since] }, { $or: [{ $ne: [{ $ifNull: ['$phone', null] }, null] }, { $ne: [{ $ifNull: ['$email', null] }, null] }] }] }, 1, 0] } },
        } },
      ]).toArray();
      const row = r ? { total: r.total, with_phone: r.with_phone, with_email: r.with_email, buyers: r.buyers, whatsapp: r.whatsapp, leads_7d: r.leads_7d }
        : { total: 0, with_phone: 0, with_email: 0, buyers: 0, whatsapp: 0, leads_7d: 0 };
      return L.result([row]);
    }],

  // ------------------------------------------------------------ get
  [`SELECT id, endpoint, status, created_at, last_seen_at, customer_id FROM subscriptions WHERE profile_id = $1 ORDER BY created_at`, async ([pid], ctx) => {
    const docs = await ctx.db.collection('subscriptions').find({ profile_id: num(pid) }).sort({ created_at: 1 }).toArray();
    return L.result(L.rows(docs, ['id', 'endpoint', 'status', 'created_at', 'last_seen_at', 'customer_id']));
  }],
  ['SELECT kind, data, at FROM push_profile_events WHERE profile_id = $1 ORDER BY at DESC LIMIT 50', async ([pid], ctx) => {
    const docs = await ctx.db.collection('push_profile_events').find({ profile_id: num(pid) }).sort({ at: -1 }).limit(50).toArray();
    return L.result(L.rows(docs, ['kind', 'data', 'at']));
  }],
  ['SELECT order_id, total_price, currency, created_at FROM push_orders WHERE profile_id = $1 ORDER BY created_at DESC LIMIT 20', async ([pid], ctx) => {
    const docs = await ctx.db.collection('push_orders').find({ profile_id: num(pid) }).sort({ created_at: -1 }).limit(20).toArray();
    return L.result(L.rows(docs, ['order_id', 'total_price', 'currency', 'created_at']));
  }],

  // ------------------------------------------------------------ redact
  ['UPDATE consent_events SET profile_id = NULL WHERE profile_id = $1', async ([pid], ctx) => {
    const r = await ctx.db.collection('consent_events').updateMany({ profile_id: num(pid) }, { $set: { profile_id: null } });
    return L.affected(r.matchedCount);
  }],
  ['UPDATE lead_rewards SET profile_id = NULL WHERE profile_id = $1', async ([pid], ctx) => {
    const r = await ctx.db.collection('lead_rewards').updateMany({ profile_id: num(pid) }, { $set: { profile_id: null } });
    return L.affected(r.matchedCount);
  }],
  ['UPDATE subscriptions SET profile_id = NULL, customer_id = NULL WHERE profile_id = $1', async ([pid], ctx) => {
    const r = await ctx.db.collection('subscriptions').updateMany({ profile_id: num(pid) }, { $set: { profile_id: null, customer_id: null } });
    return L.affected(r.matchedCount);
  }],
  ["SELECT id FROM webhook_events WHERE store_id = $1 AND payload->'data'->'customer'->>'profile_id' = $2", async ([storeId, pid], ctx) => {
    const docs = await ctx.db.collection('webhook_events').find({ store_id: storeId, 'payload.data.customer.profile_id': { $in: [num(pid), String(pid)] } }, { projection: { _id: 1, id: 1 } }).toArray();
    return L.result(docs.map((d) => ({ id: d.id !== undefined ? d.id : d._id })));
  }],
  ['DELETE FROM webhook_deliveries WHERE store_id = $1 AND event_id = ANY($2)', async ([storeId, ids], ctx) => {
    const r = await ctx.db.collection('webhook_deliveries').deleteMany({ store_id: storeId, event_id: { $in: (ids || []).map(String) } });
    return L.affected(r.deletedCount);
  }],
  ['DELETE FROM webhook_events WHERE store_id = $1 AND id = ANY($2)', async ([storeId, ids], ctx) => {
    const list = (ids || []).map(String);
    const r = await ctx.db.collection('webhook_events').deleteMany({ store_id: storeId, $or: [{ _id: { $in: list } }, { id: { $in: list } }] });
    return L.affected(r.deletedCount);
  }],
  ['DELETE FROM webhook_intent_log WHERE store_id = $1 AND profile_id = $2', async ([storeId, pid], ctx) => {
    const r = await ctx.db.collection('webhook_intent_log').deleteMany({ store_id: storeId, profile_id: num(pid) });
    return L.affected(r.deletedCount);
  }],
  [/^DELETE FROM (push_carts|push_product_views) WHERE store_id = \$1 AND endpoint IN \(SELECT endpoint FROM subscriptions WHERE profile_id = \$2\)$/, async ([storeId, pid], ctx, m) => {
    const eps = await ctx.db.collection('subscriptions').distinct('endpoint', { profile_id: num(pid) });
    if (!eps.length) return L.affected(0);
    const r = await ctx.db.collection(m[1]).deleteMany({ store_id: storeId, endpoint: { $in: eps } });
    return L.affected(r.deletedCount);
  }],
  ['UPDATE push_orders SET profile_id = NULL, email = NULL, phone = NULL, customer_id = NULL WHERE profile_id = $1', async ([pid], ctx) => {
    const r = await ctx.db.collection('push_orders').updateMany({ profile_id: num(pid) }, { $set: { profile_id: null, email: null, phone: null, customer_id: null } });
    return L.affected(r.matchedCount);
  }],
  [/^DELETE FROM abandoned_checkouts WHERE store_id = \$1 AND (profile_id|phone) = \$2$/, async ([storeId, value], ctx, m) => {
    const v = m[1] === 'profile_id' ? L.toNum(value) : String(value);
    const r = await ctx.db.collection('abandoned_checkouts').deleteMany({ store_id: storeId, [m[1]]: v });
    return L.affected(r.deletedCount);
  }],
  ['DELETE FROM abandoned_checkouts WHERE store_id = $1 AND LOWER(email) = $2', async ([storeId, mail], ctx) => {
    const r = await ctx.db.collection('abandoned_checkouts').deleteMany({ store_id: storeId, email: new RegExp('^' + L.esc(String(mail)) + '$', 'i') });
    return L.affected(r.deletedCount);
  }],
  [/^DELETE FROM (push_profile_events|push_profiles|consent_events|lead_rewards|subscriptions|subscription|push_carts|push_product_views|push_product_events|push_orders|abandoned_checkouts|push_automation_log|push_campaign_clicks|webhook_events|webhook_deliveries|webhook_intent_log|push_events|push_visitors|push_identity_log|pass_otps|pass_sessions|pass_events|push_merge_log|checkout_connectors|external_checkouts|checkout_webhook_log) WHERE store_id = \$1$/, async ([storeId], ctx, m) => {
    const r = await ctx.db.collection(m[1]).deleteMany({ store_id: storeId });
    return L.affected(r.deletedCount);
  }],
  ['DELETE FROM push_profile_events WHERE profile_id = $1', async ([pid], ctx) => {
    const r = await ctx.db.collection('push_profile_events').deleteMany({ profile_id: num(pid) });
    return L.affected(r.deletedCount);
  }],
  ['DELETE FROM push_profiles WHERE id = $1', async ([id], ctx) => {
    const r = await ctx.db.collection('push_profiles').deleteOne({ _id: num(id) });
    return L.affected(r.deletedCount);
  }],

  // ------------------------------------------------------------ withdraw
  [`UPDATE push_profiles SET whatsapp_consent = whatsapp_consent AND NOT $2, sms_consent = sms_consent AND NOT $3, email_consent = email_consent AND NOT $4,
            unsubscribed = unsubscribed || $5::jsonb, updated_at = NOW() WHERE id = $1`,
    async ([id, whatsapp, sms, email, un], ctx) => {
      const r = await ctx.db.collection('push_profiles').updateOne({ _id: num(id) }, [{
        $set: {
          whatsapp_consent: andNot('whatsapp_consent', whatsapp), sms_consent: andNot('sms_consent', sms), email_consent: andNot('email_consent', email),
          unsubscribed: mergeJson('unsubscribed', un), updated_at: L.lit(new Date()),
        },
      }]);
      return L.affected(r.matchedCount);
    }],
];
