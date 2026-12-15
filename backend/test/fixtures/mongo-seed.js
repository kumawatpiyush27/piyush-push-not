'use strict';
// A small, realistic store for the Mongo read-path tests (analytics, dashboard,
// segments, contacts). The tests used to pick "the busiest store" from a
// restored production export; this seeds the same shapes so they run on an
// empty test database too.
//
//   const seed = require('./fixtures/mongo-seed');
//   await seed.seedStore(ctx, '__seed_x');   // ctx = { db, nextId }
//   await seed.dropStore(rawDb, '__seed_x');
const L = require('../../mongo/lib');

const DAY = 864e5;
const TABLES = ['stores', 'subscriptions', 'push_profiles', 'push_carts', 'push_automation_log', 'campaigns',
  'push_campaign_clicks', 'push_orders', 'push_product_views'];

const ENDPOINTS = [
  'https://fcm.googleapis.com/fcm/send/',
  'https://web.push.apple.com/',
  'https://updates.push.services.mozilla.com/wpush/v2/',
  'https://wns2-par02p.notify.windows.com/w/?token=',
];

async function seedStore(ctx, storeId, { now = Date.now() } = {}) {
  const at = (days, hours = 0) => new Date(now - days * DAY - hours * 36e5);
  const ep = (i) => `${ENDPOINTS[i % ENDPOINTS.length]}${storeId}-${i}`;

  await L.insert(ctx, 'stores', { store_id: storeId, store_name: 'Seed store', password: 'x', welcome_enabled: true, welcome_title: 'Hi', welcome_body: 'Welcome' });

  // 6 contacts; each has 1-2 browsers, one of them expired.
  const profiles = [];
  for (let p = 0; p < 6; p++) {
    profiles.push(await L.insert(ctx, 'push_profiles', {
      store_id: storeId, email: `seed${p}@example.com`, first_name: `Seed${p}`, push_consent: true,
      source: 'push', orders_count: p % 3, total_spent: (p % 3) * 499, currency: 'INR',
      first_seen_at: at(25 - p), last_seen_at: at(p, p), created_at: at(25 - p), updated_at: at(p),
    }));
  }

  // 14 subscribers over the last 3 weeks across 4 browsers; 2 expired, 2 idle for 40 days.
  const subs = [];
  for (let i = 0; i < 14; i++) {
    const expired = i === 3 || i === 9;
    subs.push(await L.insert(ctx, 'subscriptions', {
      endpoint: ep(i), keys: { p256dh: 'k', auth: 'a' }, store_id: storeId, store_name: 'Seed store',
      created_at: at(i * 1.5, i), last_seen_at: i >= 12 ? at(40) : at(i % 5, 2),
      status: expired ? 'expired' : 'active', expired_at: expired ? at(1) : null,
      profile_id: profiles[i % profiles.length].id,
    }));
  }

  // Carts: reminded (active, reminders sent), recovered (purchased after a reminder),
  // purchased without a reminder, open, empty.
  const carts = [];
  const cart = async (i, status, extra = {}) => {
    const c = await L.insert(ctx, 'push_carts', {
      store_id: storeId, endpoint: subs[i].endpoint, cart_token: `${storeId}-cart-${i}`, item_count: status === 'empty' ? 0 : 2,
      total_price: 1000 + i * 100, currency: 'INR', status: status === 'empty' ? 'active' : status,
      items: [{ product_title: `Product ${i}`, quantity: 1, price: 500 }, { product_title: `Extra ${i}`, quantity: 1, price: 500 }],
      created_at: at(i, 5), updated_at: at(i, 4), steps_sent: 0, ...extra,
    });
    carts.push(c);
    return c;
  };
  const reminded = [await cart(0, 'active', { steps_sent: 1, last_sent_at: at(0, 3) }), await cart(1, 'active', { steps_sent: 2, last_sent_at: at(1, 2), clicked_at: at(1, 1) })];
  const recovered = await cart(2, 'purchased', { steps_sent: 1, last_sent_at: at(2, 3), clicked_at: at(2, 2), purchased_at: at(2, 1) });
  await cart(4, 'purchased', { purchased_at: at(4, 1) });
  await cart(5, 'active');
  await cart(6, 'empty');

  const log = async (automation, i, sentAt, extra = {}) => L.insert(ctx, 'push_automation_log', {
    store_id: storeId, automation, step: 0, endpoint: subs[i].endpoint, status: 'sent', sent_at: sentAt, ...extra,
  });
  await log('abandoned_cart', 0, at(0, 3), { ref_id: String(reminded[0].id) });
  await log('abandoned_cart', 1, at(1, 3), { ref_id: String(reminded[1].id) });
  await log('abandoned_cart', 1, at(1, 2), { ref_id: String(reminded[1].id), step: 1, clicked_at: at(1, 1) });
  await log('abandoned_cart', 2, at(2, 3), { ref_id: String(recovered.id), clicked_at: at(2, 2) });
  await log('abandoned_cart', 5, at(0, 1), { ref_id: String(carts[3].id), status: 'failed', error: 'gone' });
  for (let i = 0; i < 8; i++) await log('welcome', i, at(i * 1.5, i - 0.01), i % 3 === 0 ? { clicked_at: at(i * 1.5, i - 0.5) } : {});
  await log('browse_abandonment', 7, at(3, 1), { ref_id: 'p1' });
  await log('test', 8, at(0, 1));

  const camps = [];
  for (let k = 0; k < 3; k++) {
    camps.push(await L.insert(ctx, 'campaigns', {
      store_id: storeId, title: `Sale ${k}`, message: 'Big sale', url: '/', sent_count: 10 + k, created_at: at(k * 5, 1),
      status: 'sent', type: 'broadcast', revenue: k * 100, clicks: k, clicked_count: k,
    }));
  }
  for (let k = 0; k < 3; k++) await L.insert(ctx, 'push_campaign_clicks', { campaign_id: camps[k].id, store_id: storeId, clicked_at: at(k * 5, 0.5) });

  await L.insert(ctx, 'push_orders', {
    store_id: storeId, order_id: `${storeId}-o1`, endpoint: subs[2].endpoint, cart_token: recovered.cart_token, total_price: 1200, currency: 'INR',
    items: [{ title: 'Product 2' }], created_at: at(2, 1), attributed_automation: 'abandoned_cart', source: 'webhook',
  });
  await L.insert(ctx, 'push_orders', {
    store_id: storeId, order_id: `${storeId}-o2`, endpoint: subs[4].endpoint, total_price: 1400, currency: 'INR',
    items: [{ title: 'Product 4' }, { title: 'X' }], created_at: at(4, 1), source: 'webhook',
  });
  for (let v = 0; v < 3; v++) {
    await L.insert(ctx, 'push_product_views', {
      store_id: storeId, endpoint: subs[v + 7].endpoint, product_id: `p${v}`, product: { title: `Viewed ${v}`, image: 'https://cdn.example.com/x.png' },
      viewed_at: at(v, 6), view_count: v + 1,
    });
  }
  return { profiles, subs, carts, campaigns: camps };
}

async function dropStore(raw, storeId) {
  await Promise.all(TABLES.map((t) => raw.collection(t).deleteMany({ store_id: storeId })));
}

module.exports = { seedStore, dropStore, TABLES };
