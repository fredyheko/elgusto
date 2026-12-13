// ============================================================
//  Хранилище заказов: Firebase (боевой режим) или localStorage (тест).
//  Одинаковый API для сайта и для приложения оператора.
// ============================================================
const FB_VER = "10.12.2";
const cfg = window.FIREBASE_CONFIG || {};
// Свой сервер (PHP на хостинге): задаётся window.API_URL в config.js
const API = window.API_URL || "";
export const LIVE = !!API || !!cfg.apiKey;

export const STATUSES = ["new", "accepted", "cooking", "ready", "delivery", "done", "cancelled"];

let fb = null; // {db, auth, m: firestore module, a: auth module}

async function loadFirebase() {
  if (fb) return fb;
  const base = `https://www.gstatic.com/firebasejs/${FB_VER}/`;
  const [app, m, a] = await Promise.all([
    import(base + "firebase-app.js"),
    import(base + "firebase-firestore.js"),
    import(base + "firebase-auth.js"),
  ]);
  const inst = app.initializeApp(cfg);
  fb = { db: m.getFirestore(inst), auth: a.getAuth(inst), m, a };
  return fb;
}

// ---------- тестовый режим (localStorage) ----------
const LS = {
  get(k, d) { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch (e) { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} emit(k); },
};
const listeners = {};
function emit(k) { (listeners[k] || []).forEach((f) => f()); }
function on(k, f) {
  (listeners[k] = listeners[k] || []).push(f);
  const h = (e) => { if (e.key === k) f(); };
  addEventListener("storage", h);
  return () => { listeners[k] = listeners[k].filter((x) => x !== f); removeEventListener("storage", h); };
}
const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36);

// ---------- телефон ----------
// Молдавские номера приводим к виду 0XXXXXXXX, иностранные — к +цифры.
export function normPhone(p) {
  const raw = String(p || "").trim(), d = raw.replace(/\D/g, "");
  let r = null;
  if (/^0[2-9]\d{7}$/.test(d)) r = d;
  else if (/^373[2-9]\d{7}$/.test(d)) r = "0" + d.slice(3);
  else if (/^00\d{8,15}$/.test(d)) r = "+" + d.slice(2);
  else if (raw.startsWith("+") && d.length >= 8 && d.length <= 15) r = "+" + d;
  if (!r) return null;
  if (/(\d)\1{5}/.test(r.slice(-8)) || /12345678|23456789|87654321/.test(r)) return null; // 060000000, 012345678…
  return r;
}

// ---------- защита: лимит и блокировка ----------
export const LIMIT = { perHour: 3 };
const HOUR = 3600e3;
export class OrderRefused extends Error { constructor(code) { super(code); this.code = code; } }


// ---------- свой сервер (PHP API) ----------
async function call(a, { method = "GET", body, q = "" } = {}) {
  const r = await fetch(`${API}?a=${a}${q}`, { method, credentials: "same-origin", cache: "no-store",
    headers: body ? { "Content-Type": "application/json" } : {}, body: body ? JSON.stringify(body) : undefined });
  let j = null; try { j = await r.json(); } catch (e) {}
  if (!r.ok) { const code = (j && j.error) || "net"; if (["phone", "blocked", "limit", "closed"].includes(code)) throw new OrderRefused(code);
    // сервер забыл вход оператора — показываем окно входа, а не ошибку
    if (code === "auth" && a !== "me" && a !== "login") setTimeout(() => authEmit(null), 0);
    const e = new Error(code); e.code = code; throw e; }
  return j;
}
const refreshers = new Set();
const refreshAll = () => refreshers.forEach((f) => f());
function poll(fn, ms, cb, onErr) {
  let stop = false, t = null, last = "";
  const tick = async () => {
    if (stop) return;
    try { const v = await fn(); const k = JSON.stringify(v); if (k !== last) { last = k; cb(v); } }
    catch (e) { last = ""; onErr && onErr(e); }
    if (!stop) t = setTimeout(tick, document.hidden ? ms * 3 : ms);
  };
  tick();
  const now = () => { if (!stop) { clearTimeout(t); tick(); } };
  const vis = () => { if (!document.hidden) now(); };
  refreshers.add(now);
  document.addEventListener("visibilitychange", vis);
  return () => { stop = true; clearTimeout(t); refreshers.delete(now); document.removeEventListener("visibilitychange", vis); };
}
const api = {
  create: (order) => call("create", { method: "POST", body: order }),
  watchOrder: (id, cb) => poll(() => call("order", { q: "&id=" + encodeURIComponent(id) }), 5000, cb, () => {}),
  watchOrders: (since, cb, onErr) => poll(() => call("orders", { q: "&since=" + since }), 4000, cb, onErr),
  setStatus: (id, status, extra) => call("status", { method: "POST", body: { ...(extra || {}), id, status } }).then((r) => { refreshAll(); return r; }),
  watchBlocked: (cb) => poll(() => call("blocked"), 15000, cb, () => cb([])),
  watchFeedback: (cb) => poll(() => call("feedback"), 15000, cb, () => {}),
  sendFeedback: (f) => call("feedback", { method: "POST", body: f }),
  setFeedbackDone: (id, done) => call("feedback_done", { method: "POST", body: { id, done } }).then((r) => { refreshAll(); return r; }),
  setBlocked: (phone, on_, name) => call("blocked", { method: "POST", body: { phone, on: on_, name } }).then((r) => { refreshAll(); return r; }),
  phoneStats: (phone) => call("stats", { q: "&phone=" + encodeURIComponent(phone) }),
  watchSettings: (cb) => poll(() => call("settings"), 20000, (v) => cb({ ...DEF, ...(v || {}) }), () => {}),
  setSettings: (patch) => call("settings", { method: "POST", body: patch }).then((r) => { refreshAll(); return r; }),
};
// ---------- пароль для цен ----------
// без своего сервера (тестовый режим) пароль не нужен
export const adminState = () => (API ? call("admin") : Promise.resolve({ set: true, left: 99999, demo: true }));
export const adminUnlock = (password) => (API ? call("admin", { method: "POST", body: { password } }) : Promise.resolve({ set: true, left: 99999, demo: true }));
export const adminLock = () => (API ? call("admin", { method: "POST", body: { lock: 1 } }).catch(() => {}) : Promise.resolve());
const authL = [];
const authEmit = (u) => authL.forEach((f) => f(u));

// ---------- заказы ----------
export async function createOrder(o) {
  const order = {
    items: o.items, subtotal: o.subtotal, deliveryFee: o.deliveryFee, total: o.total,
    mode: o.mode, zone: o.zone || "", loc: String(o.loc || "").slice(0, 60), name: o.name, phone: o.phone, addr: o.addr || "", comment: o.comment || "", pay: o.pay || "cash",
    lang: o.lang, status: "new",
  };
  const ph = normPhone(o.phone);
  if (!ph) throw new OrderRefused("phone");
  order.phone = ph;
  if (API) return api.create(order);
  if (!LIVE) {
    if (LS.get("lg_blocked", {})[ph]) throw new OrderRefused("blocked");
    const recent = Object.values(LS.get("lg_orders", {})).filter((x) => x.phone === ph && Date.now() - x.createdAt < HOUR);
    if (recent.length >= LIMIT.perHour) throw new OrderRefused("limit");
    const n = LS.get("lg_counter", 0) + 1; LS.set("lg_counter", n);
    const id = uid(), now = Date.now();
    const all = LS.get("lg_orders", {});
    all[id] = { ...order, id, num: n, createdAt: now, updatedAt: now };
    LS.set("lg_orders", all);
    return { id, num: n };
  }
  const { db, m } = await loadFirebase();
  const counter = m.doc(db, "meta", "counter");
  const ref = m.doc(m.collection(db, "orders"));
  const lim = m.doc(db, "limits", ph), blk = m.doc(db, "blocked", ph);
  const num = await m.runTransaction(db, async (tx) => {
    const [snap, ls, bs] = await Promise.all([tx.get(counter), tx.get(lim), tx.get(blk)]);
    if (bs.exists()) throw new OrderRefused("blocked");
    const now = m.serverTimestamp(), L0 = ls.exists() ? ls.data() : null;
    if (L0 && Date.now() - tsToMs(L0.win) < HOUR) {
      if (L0.n >= LIMIT.perHour) throw new OrderRefused("limit");
      tx.set(lim, { win: L0.win, n: L0.n + 1, at: now });
    } else tx.set(lim, { win: now, n: 1, at: now });
    const n = (snap.exists() ? snap.data().n : 0) + 1;
    tx.set(counter, { n });
    tx.set(ref, { ...order, num: n, createdAt: m.serverTimestamp(), updatedAt: m.serverTimestamp() });
    return n;
  });
  return { id: ref.id, num };
}

const tsToMs = (t) => (t && t.toMillis ? t.toMillis() : t || Date.now());
const norm = (id, d) => ({ ...d, id, createdAt: tsToMs(d.createdAt), updatedAt: tsToMs(d.updatedAt) });

// Клиент следит за своим заказом
export function watchOrder(id, cb) {
  if (API) return api.watchOrder(id, cb);
  if (!LIVE) {
    const f = () => { const o = LS.get("lg_orders", {})[id]; cb(o || null); };
    f(); return on("lg_orders", f);
  }
  let off = () => {};
  loadFirebase().then(({ db, m }) => {
    off = m.onSnapshot(m.doc(db, "orders", id), (s) => cb(s.exists() ? norm(s.id, s.data()) : null), () => cb(null));
  });
  return () => off();
}

// Оператор, история: заказы за период [from, to) одним запросом
export async function ordersBetween(from, to) {
  if (API) return call("orders", { q: "&since=" + from + "&until=" + to });
  if (!LIVE) return Object.values(LS.get("lg_orders", {})).filter((o) => o.createdAt >= from && o.createdAt < to).sort((a, b) => b.createdAt - a.createdAt);
  const { db, m } = await loadFirebase();
  const q = m.query(m.collection(db, "orders"), m.where("createdAt", ">=", m.Timestamp.fromMillis(from)), m.where("createdAt", "<", m.Timestamp.fromMillis(to)), m.orderBy("createdAt", "desc"));
  return (await m.getDocs(q)).docs.map((d) => norm(d.id, d.data()));
}

// Оператор: все заказы с указанного момента, новые сверху
export function watchOrders(sinceMs, cb, onErr) {
  if (API) return api.watchOrders(sinceMs, cb, onErr);
  if (!LIVE) {
    const f = () => cb(Object.values(LS.get("lg_orders", {})).filter((o) => o.createdAt >= sinceMs).sort((a, b) => b.createdAt - a.createdAt));
    f(); return on("lg_orders", f);
  }
  let off = () => {};
  loadFirebase().then(({ db, m }) => {
    const q = m.query(m.collection(db, "orders"), m.where("createdAt", ">=", m.Timestamp.fromMillis(sinceMs)), m.orderBy("createdAt", "desc"));
    off = m.onSnapshot(q, (s) => cb(s.docs.map((d) => norm(d.id, d.data()))), (e) => onErr && onErr(e));
  });
  return () => off();
}

export async function setStatus(id, status, extra) {
  const rd = extra && extra.readyIn ? { readyIn: extra.readyIn, readyAt: Date.now() + extra.readyIn * 60000 } : {};
  if (API) return api.setStatus(id, status, extra);
  if (!LIVE) {
    const all = LS.get("lg_orders", {});
    if (all[id]) { Object.assign(all[id], rd, { status, updatedAt: Date.now() }); LS.set("lg_orders", all); }
    return;
  }
  const { db, m } = await loadFirebase();
  await m.updateDoc(m.doc(db, "orders", id), { ...rd, status, updatedAt: m.serverTimestamp() });
}

// ---------- оператор: блокировка номеров и история клиента ----------
export function watchBlocked(cb) {
  if (API) return api.watchBlocked(cb);
  if (!LIVE) { const f = () => cb(Object.entries(LS.get("lg_blocked", {})).map(([phone, v]) => ({ phone, ...v }))); f(); return on("lg_blocked", f); }
  let off = () => {};
  loadFirebase().then(({ db, m }) => {
    off = m.onSnapshot(m.collection(db, "blocked"), (s) => cb(s.docs.map((d) => ({ phone: d.id, ...d.data(), at: tsToMs(d.data().at) }))), () => cb([]));
  });
  return () => off();
}
export async function setBlocked(phone, on_, name = "") {
  const ph = normPhone(phone) || phone;
  if (API) return api.setBlocked(ph, on_, name);
  if (!LIVE) { const b = LS.get("lg_blocked", {}); if (on_) b[ph] = { name, at: Date.now() }; else delete b[ph]; LS.set("lg_blocked", b); return; }
  const { db, m } = await loadFirebase();
  const ref = m.doc(db, "blocked", ph);
  if (on_) await m.setDoc(ref, { name: String(name).slice(0, 60), at: m.serverTimestamp() }); else await m.deleteDoc(ref);
}
// Сколько заказов было с этого номера всего и сколько из них отменено
export async function phoneStats(phone) {
  if (API) return api.phoneStats(phone);
  if (!LIVE) {
    const xs = Object.values(LS.get("lg_orders", {})).filter((x) => x.phone === phone);
    return { total: xs.length, cancelled: xs.filter((x) => x.status === "cancelled").length };
  }
  const { db, m } = await loadFirebase();
  const col = m.collection(db, "orders");
  const [a, c] = await Promise.all([
    m.getCountFromServer(m.query(col, m.where("phone", "==", phone))),
    m.getCountFromServer(m.query(col, m.where("phone", "==", phone), m.where("status", "==", "cancelled"))),
  ]);
  return { total: a.data().count, cancelled: c.data().count };
}

// ---------- настройки (приём заказов, стоп-лист) ----------
const DEF = { open: true, stop: [], rec: null, prices: null, discounts: null, grams: null, tv: null }; // prices: {id: цена} — цены, изменённые оператором // rec: null = список по умолчанию из config.js
export function watchSettings(cb) {
  if (API) return api.watchSettings(cb);
  if (!LIVE) { const f = () => cb({ ...DEF, ...LS.get("lg_settings", {}) }); f(); return on("lg_settings", f); }
  let off = () => {};
  loadFirebase().then(({ db, m }) => {
    off = m.onSnapshot(m.doc(db, "meta", "settings"), (s) => cb({ ...DEF, ...(s.exists() ? s.data() : {}) }), () => cb(DEF));
  });
  return () => off();
}
export async function setSettings(patch) {
  if (API) return api.setSettings(patch);
  if (!LIVE) { LS.set("lg_settings", { ...DEF, ...LS.get("lg_settings", {}), ...patch }); return; }
  const { db, m } = await loadFirebase();
  await m.setDoc(m.doc(db, "meta", "settings"), patch, { mergeFields: Object.keys(patch) });
}

// ---------- вход оператора ----------
export function onAuth(cb) {
  if (API) { authL.push(cb); call("me").then(cb).catch(() => cb(null)); return () => authL.splice(authL.indexOf(cb), 1); }
  if (!LIVE) { const f = () => cb(LS.get("lg_auth", null)); f(); return on("lg_auth", f); }
  let off = () => {};
  loadFirebase().then(({ auth, a }) => { off = a.onAuthStateChanged(auth, (u) => cb(u ? { email: u.email } : null)); });
  return () => off();
}
export async function login(email, pass) {
  if (API) { const u = await call("login", { method: "POST", body: { login: email, password: pass } }); authEmit(u); return; }
  if (!LIVE) { if (!email || !pass) throw new Error("empty"); LS.set("lg_auth", { email }); return; }
  const { auth, a } = await loadFirebase();
  await a.setPersistence(auth, a.browserLocalPersistence);
  await a.signInWithEmailAndPassword(auth, email, pass);
}
export async function logout() {
  if (API) { await call("logout", { method: "POST" }).catch(() => {}); authEmit(null); return; }
  if (!LIVE) { LS.set("lg_auth", null); return; }
  const { auth, a } = await loadFirebase();
  await a.signOut(auth);
}

// ---------- жалобы и пожелания ----------
export async function sendFeedback(f) {
  if (API) return api.sendFeedback(f);
  const all = LS.get("lg_feedback", []); all.unshift({ ...f, id: Math.random().toString(36).slice(2), done: false, at: Date.now() });
  LS.set("lg_feedback", all.slice(0, 300)); return { ok: true };
}
export function watchFeedback(cb) {
  if (API) return api.watchFeedback(cb);
  const f = () => cb(LS.get("lg_feedback", [])); f(); return on("lg_feedback", f);
}
export async function setFeedbackDone(id, done) {
  if (API) return api.setFeedbackDone(id, done);
  const all = LS.get("lg_feedback", []); const x = all.find((y) => y.id === id); if (x) x.done = !!done; LS.set("lg_feedback", all);
}
