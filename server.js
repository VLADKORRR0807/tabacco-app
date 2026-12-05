const http = require('http');
const fs = require('fs');
const path = require('path');
const url = require('url');

const PORT = process.env.PORT || 3000;
const DATA_FILE = path.join(__dirname, 'data.json');
const INDEX_FILE = path.join(__dirname, 'index.html');

// ---------- хранилище ----------
let db = { items: [], initialStock: {}, orders: [], counts: [] };

function load() {
  try {
    if (fs.existsSync(DATA_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
      db = {
        items: parsed.items || [],
        initialStock: parsed.initialStock || {},
        orders: parsed.orders || [],
        counts: parsed.counts || []
      };
    }
  } catch (e) { console.error('load error', e); }
}
function save() {
  const tmp = DATA_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(db, null, 2));
  fs.renameSync(tmp, DATA_FILE);
}
load();

const uid = () => Math.random().toString(36).slice(2, 10);

// ---------- helpers ----------
function send(res, status, data, type = 'application/json') {
  const body = type === 'application/json' ? JSON.stringify(data) : data;
  res.writeHead(status, {
    'Content-Type': type,
    'Cache-Control': 'no-store',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET,POST,PUT,DELETE,OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type'
  });
  res.end(body);
}
function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', c => chunks.push(c));
    req.on('end', () => {
      try {
        const raw = Buffer.concat(chunks).toString('utf8');
        resolve(raw ? JSON.parse(raw) : {});
      } catch (e) { reject(e); }
    });
    req.on('error', reject);
  });
}
const CATS = ['light', 'medium', 'premium'];

// ---------- API ----------
async function api(req, res, pathname) {
  let m;

  // GET /api/state — всё состояние
  if (pathname === '/api/state' && req.method === 'GET') {
    return send(res, 200, db);
  }

  // POST /api/import — полная замена (для бэкапа/восстановления)
  if (pathname === '/api/import' && req.method === 'POST') {
    const b = await readBody(req);
    if (!b || !Array.isArray(b.items)) return send(res, 400, { error: 'bad payload' });
    db = {
      items: b.items || [],
      initialStock: b.initialStock || {},
      orders: b.orders || [],
      counts: b.counts || []
    };
    save();
    return send(res, 200, { ok: true });
  }

  // ITEMS
  if (pathname === '/api/items' && req.method === 'POST') {
    const b = await readBody(req);
    const item = {
      id: uid(),
      name: String(b.name || '').trim(),
      category: CATS.includes(b.category) ? b.category : 'light',
      containerWeight: Math.max(0, Number(b.containerWeight) || 0)
    };
    if (!item.name) return send(res, 400, { error: 'name required' });
    db.items.push(item);
    if (db.initialStock[item.id] === undefined) db.initialStock[item.id] = 0;
    save();
    return send(res, 200, item);
  }
  if ((m = pathname.match(/^\/api\/items\/([\w-]+)$/))) {
    const item = db.items.find(i => i.id === m[1]);
    if (!item) return send(res, 404, { error: 'not found' });
    if (req.method === 'PUT') {
      const b = await readBody(req);
      if (b.name !== undefined) item.name = String(b.name).trim();
      if (CATS.includes(b.category)) item.category = b.category;
      if (b.containerWeight !== undefined) item.containerWeight = Math.max(0, Number(b.containerWeight) || 0);
      save();
      return send(res, 200, item);
    }
    if (req.method === 'DELETE') {
      db.items = db.items.filter(i => i.id !== m[1]);
      delete db.initialStock[m[1]];
      db.counts.forEach(c => { if (c.rows) delete c.rows[m[1]]; });
      save();
      return send(res, 200, { ok: true });
    }
  }

  // INITIAL STOCK
  if ((m = pathname.match(/^\/api\/initial\/([\w-]+)$/)) && req.method === 'PUT') {
    const b = await readBody(req);
    db.initialStock[m[1]] = Math.max(0, Number(b.qty) || 0);
    save();
    return send(res, 200, { ok: true });
  }

  // ORDERS
  if (pathname === '/api/orders' && req.method === 'POST') {
    const b = await readBody(req);
    const order = {
      id: uid(),
      date: String(b.date || ''),
      itemId: String(b.itemId || ''),
      qty: Math.max(0, Number(b.qty) || 0)
    };
    if (!order.date || !order.itemId || !order.qty) return send(res, 400, { error: 'bad data' });
    db.orders.push(order);
    save();
    return send(res, 200, order);
  }
  if ((m = pathname.match(/^\/api\/orders\/([\w-]+)$/)) && req.method === 'DELETE') {
    db.orders = db.orders.filter(o => o.id !== m[1]);
    save();
    return send(res, 200, { ok: true });
  }

  // COUNTS
  if (pathname === '/api/counts' && req.method === 'POST') {
    const b = await readBody(req);
    const date = String(b.date || '');
    if (!date) return send(res, 400, { error: 'date required' });
    let existing = db.counts.find(c => c.date === date);
    if (existing) {
      if (!existing.rows) existing.rows = {};
      db.items.forEach(it => {
        if (!existing.rows[it.id]) existing.rows[it.id] = { containers: 0, gross: 0 };
      });
      save();
      return send(res, 200, existing);
    }
    const count = { id: uid(), date, rows: {} };
    db.items.forEach(it => { count.rows[it.id] = { containers: 0, gross: 0 }; });
    db.counts.push(count);
    save();
    return send(res, 200, count);
  }
  if ((m = pathname.match(/^\/api\/counts\/([\w-]+)\/rows\/([\w-]+)$/)) && req.method === 'PUT') {
    const count = db.counts.find(c => c.id === m[1]);
    if (!count) return send(res, 404, { error: 'count not found' });
    const b = await readBody(req);
    if (!count.rows) count.rows = {};
    count.rows[m[2]] = {
      containers: Math.max(0, Number(b.containers) || 0),
      gross: Math.max(0, Number(b.gross) || 0)
    };
    save();
    return send(res, 200, { ok: true });
  }
  if ((m = pathname.match(/^\/api\/counts\/([\w-]+)$/))) {
    const count = db.counts.find(c => c.id === m[1]);
    if (!count) return send(res, 404, { error: 'not found' });
    if (req.method === 'DELETE') {
      db.counts = db.counts.filter(c => c.id !== m[1]);
      save();
      return send(res, 200, { ok: true });
    }
  }

  return send(res, 404, { error: 'unknown route' });
}

// ---------- HTTP server ----------
async function handler(req, res) {
  const pathname = url.parse(req.url, true).pathname;
  if (req.method === 'OPTIONS') return send(res, 204, '');

  if (pathname === '/' || pathname === '/index.html') {
    try {
      const html = fs.readFileSync(INDEX_FILE, 'utf8');
      return send(res, 200, html, 'text/html; charset=utf-8');
    } catch (e) {
      return send(res, 500, 'index.html not found next to server.js', 'text/plain');
    }
  }

  if (pathname.startsWith('/api/')) {
    try { return await api(req, res, pathname); }
    catch (e) { console.error(e); return send(res, 500, { error: String(e) }); }
  }

  send(res, 404, 'Not found', 'text/plain');
}

http.createServer(handler).listen(PORT, () => {
  console.log(`✅ Сервер запущен: http://localhost:${PORT}`);
  console.log(`   Данные: ${DATA_FILE}`);
});