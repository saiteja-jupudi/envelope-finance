import { firebaseConfig } from './config.js';
import { initializeApp } from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js';
import {
  getAuth, onAuthStateChanged, signInWithEmailAndPassword, createUserWithEmailAndPassword,
  sendPasswordResetEmail, signOut, updateProfile
} from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js';
import {
  initializeFirestore, getFirestore, persistentLocalCache, persistentMultipleTabManager,
  doc, collection, getDoc, setDoc, updateDoc, deleteDoc, onSnapshot, writeBatch, arrayUnion, serverTimestamp
} from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js';

/* ---------- helpers ---------- */
const $ = s => document.querySelector(s);
const INR = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 0 });
const fmt = n => INR.format(Math.round(n || 0));
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const pad = n => String(n).padStart(2, '0');
const mkey = d => d.getFullYear() + '-' + pad(d.getMonth() + 1);
const shiftKey = (k, n) => { const [y, m] = k.split('-').map(Number); return mkey(new Date(y, m - 1 + n, 1)); };
const label = (k, short) => { const [y, m] = k.split('-').map(Number); return new Date(y, m - 1, 1).toLocaleDateString('en-IN', { month: short ? 'short' : 'long', year: 'numeric' }); };
const monShort = k => { const [y, m] = k.split('-').map(Number); return new Date(y, m - 1, 1).toLocaleDateString('en-IN', { month: 'short' }); };
const daysIn = k => { const [y, m] = k.split('-').map(Number); return new Date(y, m, 0).getDate(); };
const todayISO = () => { const d = new Date(); return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); };
const short = v => v >= 1e5 ? '₹' + (v / 1e5).toFixed(v % 1e5 ? 1 : 0) + 'L' : v >= 1e3 ? '₹' + Math.round(v / 1e3) + 'k' : '₹' + Math.round(v);
const uid = () => 'e' + Math.random().toString(36).slice(2, 9);
const DEFAULTS = ['Rent / EMI', 'Groceries', 'Bills & utilities', 'Fuel & transport', 'Eating out', 'Household', 'Health', 'Shopping', 'Miscellaneous'];
const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const newCode = () => Array.from(crypto.getRandomValues(new Uint32Array(6)), n => CODE_CHARS[n % CODE_CHARS.length]).join('');

function show(id) { for (const v of ['authView', 'onboardView', 'setupView', 'appView']) $('#' + v).hidden = v !== id; $('#fabs').hidden = true; }
function toast(msg) { const t = $('#toast'); t.textContent = msg; t.hidden = false; clearTimeout(toast.t); toast.t = setTimeout(() => t.hidden = true, 2600); }
function status(msg) { const s = $('#status'); s.textContent = msg || ''; s.hidden = !msg; }
function msg(el, text, ok) { el.textContent = text || ''; el.hidden = !text; el.className = ok ? 'ok' : 'err'; }

/* ---------- Firebase ---------- */
if (!firebaseConfig || !firebaseConfig.apiKey) { show('setupView'); throw new Error('Missing firebaseConfig in config.js'); }
const fbApp = initializeApp(firebaseConfig);
const auth = getAuth(fbApp);
let fs;
try { fs = initializeFirestore(fbApp, { localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() }) }); }
catch { fs = getFirestore(fbApp); }

const AUTH_ERR = {
  'auth/invalid-credential': 'Email or password is wrong.',
  'auth/wrong-password': 'Email or password is wrong.',
  'auth/user-not-found': 'Email or password is wrong.',
  'auth/invalid-email': 'That email address doesn\'t look right.',
  'auth/missing-email': 'Enter your email address.',
  'auth/email-already-in-use': 'An account with this email already exists. Sign in instead.',
  'auth/weak-password': 'Use a password of at least 6 characters.',
  'auth/missing-password': 'Enter your password.',
  'auth/too-many-requests': 'Too many attempts. Wait a few minutes and try again.',
  'auth/network-request-failed': 'No internet connection. Check it and try again.',
};
const authErr = e => AUTH_ERR[e && e.code] || 'Something went wrong. Try again.';

/* ---------- state ---------- */
let me = null, hid = null, household = null;
let months = {}, txns = [], moves = [], loadedM = false, loadedT = false, unsubs = [];
let requests = [], seenReq = new Map(), payees = {};
const members = () => (household && household.members) || [];
const partnerIds = () => members().filter(u => me && u !== me.uid);
const partnerLabel = () => { const p = partnerIds(); return p.length ? p.map(u => whoName(u)).join(' or ') : 'your partner'; };
let THIS = mkey(new Date());
let cur = THIS, view = 'month', filterEnv = 'all', addEnv = null, planDraft = null, armed = null, armTimer = null;
const hhRef = () => doc(fs, 'households', hid);
const myName = () => (me && (me.displayName || (household && household.memberNames && household.memberNames[me.uid]))) || 'You';

/* ---------- auth screens ---------- */
let authMode = 'signin';
function setAuthMode(m) {
  authMode = m;
  $('#f-name').hidden = m !== 'signup';
  $('#f-pass').hidden = m === 'forgot';
  $('#a-pass').autocomplete = m === 'signup' ? 'new-password' : 'current-password';
  $('#authLead').textContent = { signin: 'Sign in to your shared budget.', signup: 'Create your account. Use at least 6 characters for the password.', forgot: 'Enter your email and we\'ll send a link to set a new password.' }[m];
  $('#authSubmit').textContent = { signin: 'Sign in', signup: 'Create account', forgot: 'Send reset link' }[m];
  $('#toForgot').hidden = m !== 'signin';
  $('#toSwitch').textContent = m === 'signin' ? 'New here? Create an account' : 'Back to sign in';
  msg($('#authMsg'), '');
}
$('#toForgot').addEventListener('click', () => setAuthMode('forgot'));
$('#toSwitch').addEventListener('click', () => setAuthMode(authMode === 'signin' ? 'signup' : 'signin'));
$('#authForm').addEventListener('submit', async e => {
  e.preventDefault();
  const email = $('#a-email').value.trim(), pass = $('#a-pass').value, name = $('#a-name').value.trim(), m = $('#authMsg'), b = $('#authSubmit');
  b.disabled = true;
  try {
    if (authMode === 'signin') await signInWithEmailAndPassword(auth, email, pass);
    else if (authMode === 'signup') {
      if (!name) { msg(m, 'Enter your name. It’s shown on the spends you log.'); return; }
      const cred = await createUserWithEmailAndPassword(auth, email, pass);
      await updateProfile(cred.user, { displayName: name });
      await setDoc(doc(fs, 'users', cred.user.uid), { name, email }, { merge: true });
      enterApp(cred.user);
    } else {
      if (!email) { msg(m, 'Enter your email address.'); return; }
      await sendPasswordResetEmail(auth, email);
      msg(m, 'If an account exists for that email, a reset link is on its way. Check spam too.', true);
    }
  } catch (err) { msg(m, authErr(err)); }
  finally { b.disabled = false; }
});

/* ---------- onboarding ---------- */
$('#createHH').addEventListener('click', async () => {
  const b = $('#createHH'), m = $('#onboardMsg'); b.disabled = true; msg(m, '');
  try {
    const ref = doc(collection(fs, 'households')), code = newCode(), name = myName();
    const batch = writeBatch(fs);
    batch.set(ref, { name: 'My budget', inviteCode: code, createdBy: me.uid, members: [me.uid], memberNames: { [me.uid]: name }, createdAt: serverTimestamp() });
    batch.set(doc(fs, 'invites', code), { householdId: ref.id, createdBy: me.uid });
    batch.set(doc(fs, 'users', me.uid), { householdId: ref.id, name }, { merge: true });
    await batch.commit();
    openHousehold(ref.id);
    setTimeout(() => toast('Household created. Share code ' + code + ' from the account menu.'), 400);
  } catch (err) { msg(m, 'Could not create the household. Check your connection and try again.'); console.error(err); }
  finally { b.disabled = false; }
});
$('#joinHH').addEventListener('click', async () => {
  const code = $('#joinCode').value.trim().toUpperCase(), b = $('#joinHH'), m = $('#onboardMsg');
  if (code.length !== 6) return msg(m, 'The code has 6 letters and numbers.');
  b.disabled = true; msg(m, '');
  try {
    const inv = await getDoc(doc(fs, 'invites', code));
    if (!inv.exists()) { msg(m, 'No budget has that code. Check the code and try again.'); return; }
    const id = inv.data().householdId, name = myName();
    await updateDoc(doc(fs, 'households', id), { members: arrayUnion(me.uid), ['memberNames.' + me.uid]: name, joinCode: code });
    await setDoc(doc(fs, 'users', me.uid), { householdId: id, name }, { merge: true });
    openHousehold(id);
    setTimeout(() => toast('You joined the household.'), 400);
  } catch (err) { msg(m, 'Could not join. The budget may already have 4 members, or the connection dropped.'); console.error(err); }
  finally { b.disabled = false; }
});
$('#onboardOut').addEventListener('click', () => signOut(auth));

/* ---------- session ---------- */
async function enterApp(user) {
  me = user;
  let snap;
  try { snap = await getDoc(doc(fs, 'users', user.uid)); } catch { snap = null; }
  const h = snap && snap.exists() && snap.data().householdId;
  if (h) openHousehold(h);
  else { $('#hello').textContent = 'Welcome, ' + (user.displayName || 'there'); show('onboardView'); }
}
function stopSubs() { unsubs.forEach(u => u()); unsubs = []; }
function openHousehold(id) {
  stopSubs(); hid = id; months = {}; txns = []; moves = []; requests = []; seenReq = new Map(); loadedM = loadedT = false; household = null;
  show('appView'); render();
  const onErr = e => { console.error(e); status(e.code === 'permission-denied' ? 'You no longer have access to this household.' : 'Lost the connection to your data. Reopen the app to reconnect.'); };
  unsubs.push(onSnapshot(hhRef(), s => { household = s.exists() ? s.data() : null; render(); }, onErr));
  unsubs.push(onSnapshot(collection(fs, 'households', id, 'months'), s => {
    months = {}; s.forEach(d => months[d.id] = d.data()); loadedM = true; render(); setTimeout(checkDecisions, 300);
  }, onErr));
  unsubs.push(onSnapshot(collection(fs, 'households', id, 'txns'), s => {
    // Envelope spends and savings go in txns. Money in, bank matches and loan prepayments (kind set) go in moves.
    txns = []; moves = [];
    s.forEach(d => { const x = d.data(); if (!x.month || typeof x.amount !== 'number') return; (x.kind ? moves : txns).push({ id: d.id, ...x }); });
    loadedT = true; render();
  }, onErr));
  unsubs.push(onSnapshot(collection(fs, 'households', id, 'requests'), s => {
    const next = []; s.forEach(d => { const r = d.data(); if (Array.isArray(r.changes)) next.push({ id: d.id, ...r }); });
    for (const r of next) {
      const prev = seenReq.get(r.id);
      if (prev === 'pending' && r.status === 'approved' && r.requestedBy === me.uid)
        toast(`${cap(whoName(r.decidedBy))} approved your request`);
      seenReq.set(r.id, r.status);
    }
    requests = next; render(); setTimeout(checkDecisions, 300);
  }, onErr));
  unsubs.push(onSnapshot(collection(fs, 'households', id, 'payees'), s => {
    payees = {}; s.forEach(d => payees[d.id] = d.data());
  }, onErr));
  setTimeout(checkPending, 600);
}
const cap = s => s ? s[0].toUpperCase() + s.slice(1) : s;
onAuthStateChanged(auth, user => {
  stopSubs(); closeSheets();
  if (!user) { me = null; hid = null; setAuthMode('signin'); show('authView'); return; }
  if (me && me.uid === user.uid && hid) return;
  enterApp(user);
});
function updateOnline() { if (!navigator.onLine) status('You\'re offline. Spends you add are kept on this phone and sync when you\'re back online.'); else status(''); }
addEventListener('online', updateOnline); addEventListener('offline', updateOnline);
document.addEventListener('visibilitychange', () => { if (!document.hidden) { const t = mkey(new Date()); if (t !== THIS) { if (cur === THIS) cur = t; THIS = t; } render(); } });

/* ---------- calculations ---------- */
// Envelopes are either for spending or for saving/investing. An envelope without an explicit
// type is treated as savings when its name says so (chit fund, SIP, RD, FD, PPF, gold...).
const SAVE_RE = /chit|\bsips?\b|saving|invest|mutual|\bmf\b|\brd\b|\bfd\b|ppf|nps|gold|emergency fund|stock|equity/i;
const MARKET_RE = /\bsips?\b|mutual|\bmf\b|stock|share|equity|nps|gold/i;
const isSave = e => !!e && (e.type ? e.type === 'save' : SAVE_RE.test(e.name || ''));

function stats(k) {
  const plan = months[k] || null, env = (plan && plan.envelopes) || [];
  const t = txns.filter(x => x.month === k);
  const byId = Object.fromEntries(env.map(e => [e.id, e]));
  const byEnv = {}; let unplanned = 0, saved = 0, spent = 0, fromReserve = 0;
  for (const x of t) {
    // Paid from Reserve: shown in the envelope's list but kept out of this month's limit and budget.
    if (x.fromReserve) { fromReserve += x.amount; continue; }
    const e = byId[x.envelopeId];
    if (e) byEnv[e.id] = (byEnv[e.id] || 0) + x.amount; else unplanned += x.amount;
    if (e && isSave(e)) saved += x.amount; else spent += x.amount;
  }
  const spendEnv = env.filter(e => !isSave(e)), saveEnv = env.filter(isSave);
  const sumLimits = list => list.reduce((a, e) => a + (+e.limit || 0), 0);
  return {
    plan, env, spendEnv, saveEnv, t, tb: t.filter(x => !x.fromReserve), byEnv, unplanned, fromReserve,
    budget: sumLimits(spendEnv), spent, saveTarget: sumLimits(saveEnv), saved, total: spent + saved,
    salary: plan ? +plan.salary || 0 : 0,
  };
}
// Running total for a savings envelope: one-time opening balance + every payment into it, all months.
function fundTotal(e) {
  const f = household && household.funds && household.funds[e.id];
  const opening = f ? +f.opening || 0 : 0, n = e.name.trim().toLowerCase();
  const contributed = txns.filter(x => x.envelopeId === e.id || (x.envelopeName || '').trim().toLowerCase() === n).reduce((a, x) => a + x.amount, 0);
  return { opening, contributed, total: opening + contributed };
}
const dayFrac = k => k < THIS ? 1 : k > THIS ? 0 : new Date().getDate() / daysIn(k);
const prevPlanKey = k => Object.keys(months).filter(x => x < k).sort().pop() || null;
const allKeys = () => [...new Set([...Object.keys(months), ...txns.map(x => x.month), ...moves.map(x => x.month)])].sort();
const whoName = u => !u ? '' : u === (me && me.uid) ? 'you' : ((household && household.memberNames && household.memberNames[u]) || 'partner');

/* ---------- render ---------- */
function render() {
  if ($('#appView').hidden) return;
  $('#mlabel').textContent = label(cur);
  $('#acctBtn').textContent = (myName()[0] || '?').toUpperCase();
  for (const [id, v] of [['tab-month', 'month'], ['tab-trends', 'trends']]) { const b = $('#' + id); b.classList.toggle('on', view === v); b.setAttribute('aria-selected', view === v); }
  if (view === 'month') renderMonth(); else renderTrends();
  $('#fabs').hidden = !(view === 'month' && months[cur]);
  $('#fabPay').hidden = cur !== THIS;
}

function envStatus(e, spent, frac) {
  const lim = +e.limit || 0, pct = lim ? spent / lim : (spent > 0 ? 2 : 0);
  if (spent > lim) return { cls: 'over', pill: 'Over by ' + fmt(spent - lim) };
  if (pct >= .85) return { cls: 'warn', pill: 'Almost empty' };
  if (frac > 0 && frac < 1 && pct > frac + .15 && pct > .3) return { cls: 'warn', pill: 'Ahead of pace' };
  return { cls: '', pill: '' };
}

function renderMonth() {
  const main = $('#main');
  if (!(loadedM && loadedT)) { main.innerHTML = `<div class="empty"><h2>Opening your envelopes</h2><p>This month's salary, envelope limits and every logged spend will appear here.</p></div>`; return; }
  const s = stats(cur);
  if (!s.plan) {
    const prev = prevPlanKey(cur);
    main.innerHTML = approvalsHTML() + `<div class="empty"><h2>No envelopes for ${label(cur)} yet</h2>
      <p>When salary comes in, enter it and set a limit for each envelope. Then log each spend against an envelope and the balances update straight away${partnerIds().length ? ' on every phone sharing this budget' : ''}.</p>
      ${prev ? `<button class="btn primary wide" data-act="review">Create envelopes based on past transactions</button>` : ''}
      <div class="row">${prev ? `<button class="btn" data-act="copy" data-k="${prev}">Copy ${label(prev, true)} envelopes</button>` : ''}<button class="btn ${prev ? '' : 'primary'}" data-act="fresh">${prev ? 'Start from scratch' : 'Set up envelopes'}</button></div>
      <button class="link" data-act="stmt">Not sure how much to put in each? Get suggestions from a bank statement</button>
    </div>${s.t.length ? ledgerHTML(s) : ''}`;
    return;
  }
  const frac = dayFrac(cur), left = s.budget - s.spent, pct = s.budget ? Math.min(100, s.spent / s.budget * 100) : 0;
  const overN = s.spendEnv.filter(e => (s.byEnv[e.id] || 0) > (+e.limit || 0)).length;
  const unalloc = s.salary - s.budget - s.saveTarget;
  const paceTxt = cur === THIS ? `Day ${new Date().getDate()} of ${daysIn(cur)} · ${Math.round(frac * 100)}% of the month gone, ${Math.round(s.budget ? s.spent / s.budget * 100 : 0)}% of the budget spent` : cur < THIS ? 'Month closed' : 'Upcoming month';
  // Four plain tiles: salary → budgeted / unbudgeted → how much of the budget is used.
  const budgeted = s.budget + s.saveTarget, used = s.total, usedPct = budgeted ? Math.round(used / budgeted * 100) : 0;
  const sal = Math.max(s.salary, budgeted, used, 1);
  const seg = v => Math.max(0, v) / sal * 100;
  const usedW = seg(Math.min(used, budgeted)), restW = seg(budgeted - Math.min(used, budgeted)), freeW = seg(s.salary - Math.max(budgeted, used)), overW = seg(used - budgeted);
  // Money spent beyond the budget comes out of the unbudgeted part of the salary, so show what is really left.
  const spendOver = Math.max(0, s.spent - s.budget), extraSaved = Math.max(0, s.saved - s.saveTarget), beyond = Math.max(0, used - budgeted);
  const freeLeft = s.salary - Math.max(budgeted, used);
  const unbudgetedTile = unalloc < 0
    ? `<div class="stile bad"><span class="label">Over-budgeted</span><b>${fmt(-unalloc)}</b><small>Budget is more than the salary${beyond ? ` · ${fmt(beyond)} more used on top` : ''}</small></div>`
    : beyond === 0
      ? `<div class="stile"><span class="label">Unbudgeted</span><b>${fmt(unalloc)}</b><small>${s.salary ? Math.round(unalloc / s.salary * 100) + '% of salary, not in any envelope' : 'Not in any envelope'}</small></div>`
      : freeLeft >= 0
        ? `<div class="stile warn"><span class="label">Unbudgeted left</span><b>${fmt(freeLeft)}</b><small>Was ${fmt(unalloc)} · ${fmt(beyond)} used by spends over the budget</small></div>`
        : `<div class="stile bad"><span class="label">Over the salary</span><b>${fmt(-freeLeft)}</b><small>All ${fmt(unalloc)} unbudgeted is used, and ${fmt(-freeLeft)} more</small></div>`;
  let html = approvalsHTML() + `<section class="summary">
    <div class="stiles">
      <div class="stile"><span class="label">Total salary</span><b>${fmt(s.salary)}</b><small>${label(cur, true)}</small></div>
      <div class="stile"><span class="label">Budgeted</span><b>${fmt(budgeted)}</b><small>Spending ${fmt(s.budget)} · Saving ${fmt(s.saveTarget)}</small></div>
      ${unbudgetedTile}
      <div class="stile ${spendOver > 0 ? 'bad' : ''}"><span class="label">Used from budget</span><b>${fmt(used)}</b><small>${usedPct}% used · ${used <= budgeted ? `${fmt(budgeted - used)} left` : [spendOver > 0 ? `${fmt(spendOver)} over the spending budget` : '', extraSaved > 0 ? `${fmt(extraSaved)} extra saved` : ''].filter(Boolean).join(' · ')}</small></div>
    </div>
    ${incomeTilesHTML(s, cur)}
    <div>
      <span class="splitbar" role="img" aria-label="Salary split: used ${fmt(used)}, still in envelopes ${fmt(Math.max(0, budgeted - used))}, over budget ${fmt(beyond)}, unbudgeted left ${fmt(Math.max(0, freeLeft))}">
        <i class="u" style="width:${usedW}%"></i><i class="o" style="width:${overW}%"></i><i class="r" style="width:${restW}%"></i><i class="f" style="width:${freeW}%"></i>
      </span>
      <p class="legend2"><span><i class="u"></i>Used within budget ${fmt(Math.min(used, budgeted))}</span>${beyond ? `<span><i class="o"></i>Over budget ${fmt(beyond)}</span>` : `<span><i class="r"></i>Still in envelopes ${fmt(budgeted - used)}</span>`}<span><i class="f"></i>Unbudgeted left ${fmt(Math.max(0, freeLeft))}</span></p>
      <p class="pacenote">Spending: ${fmt(s.spent)} of ${fmt(s.budget)} · Saved &amp; invested: ${fmt(s.saved)} of ${fmt(s.saveTarget)}</p>
      <p class="pacenote">${paceTxt}</p>
    </div>
    <dl class="facts">
      <div><dt>Envelopes over limit</dt><dd class="${overN ? 'neg' : ''}">${overN} of ${s.spendEnv.length}</dd></div>
      <div><dt>Emergency overrides</dt><dd>${overridesUsed(cur)} of ${rules().overridesPerMonth}</dd></div>
    </dl>
    <div class="row"><button class="btn" data-act="edit">Edit salary & envelopes</button><button class="btn" data-act="review">${cur < THIS ? 'Month review' : 'Plan next month'}</button><button class="btn" data-act="export-month">Download ${label(cur, true)}</button></div>
  </section>
  ${streakChips()}
  ${reserveHTML(cur)}
  <section><div class="sechead"><h2>Spending</h2><span class="label">Tap one to log a spend</span></div><div class="envs">`;
  for (const e of s.spendEnv) {
    const sp = s.byEnv[e.id] || 0, lim = +e.limit || 0, st = envStatus(e, sp, frac), w = lim ? Math.min(100, sp / lim * 100) : (sp ? 100 : 0);
    html += `<button class="env ${st.cls}" style="--c:${envColor(s, e)}" data-act="addto" data-env="${esc(e.id)}">
      <span class="name">${esc(e.name)} <span class="cap">(${fmt(lim)})</span></span>
      <span class="of">${fmt(sp)} spent out of ${fmt(lim)}</span>
      <span class="bal"><small>Balance:</small> ${sp > lim ? '−' + fmt(sp - lim) : fmt(lim - sp)}</span>
      <span class="meter ${st.cls === 'over' ? 'over' : ''}"><i style="width:${w}%"></i></span>
      ${st.pill ? `<span class="pill ${st.cls}">${st.pill}</span>` : ''}
    </button>`;
  }
  if (s.unplanned > 0) html += `<div class="env over"><span class="name">Removed envelopes</span><span class="rest">${fmt(s.unplanned)}</span><span class="of">spent from envelopes no longer in this month's plan</span></div>`;
  html += `</div></section>`;

  if (s.saveEnv.length) {
    html += `<section><div class="sechead"><h2>Savings &amp; investments</h2><button class="link" data-act="funds">Plans &amp; balances</button></div><div class="envs">`;
    for (const e of s.saveEnv) {
      const sv = s.byEnv[e.id] || 0, tgt = +e.limit || 0;
      const ft = fundTotal(e), mkt = MARKET_RE.test(e.name), done = tgt > 0 && sv >= tgt;
      // Top block = this month only. A fixed-term plan adds a separate "Whole plan" block below.
      // Home shows only the running total; this month's progress and the whole plan open on tap.
      html += `<button class="env save compact${done ? ' done' : ''}" style="--c:${envColor(s, e)}" data-act="addto" data-env="${esc(e.id)}">
        <span class="name">${esc(e.name)}</span>
        <span class="todate"><small>${mkt ? 'Invested to date' : 'Saved to date'}</small><b>${fmt(ft.total)}</b></span>
        ${done ? '<span class="pill ok">Paid this month</span>' : ''}
      </button>`;
    }
    html += `</div></section>`;
  } else {
    html += `<p class="quiet">Tip: mark chit funds, SIPs or RDs as <b>Save</b> in “Edit salary &amp; envelopes” to track them as savings, with a running total.</p>`;
  }
  html += ledgerHTML(s);
  main.innerHTML = html;
}

function approvalsHTML() {
  const pend = requests.filter(r => r.status === 'pending').sort((a, b) => (a.requestedAt || 0) - (b.requestedAt || 0));
  if (!pend.length) return '';
  let h = `<section class="approvals"><div class="sechead"><h2>Waiting for approval</h2><span class="label">${pend.length}</span></div>`;
  for (const r of pend) {
    const mine = r.requestedBy === me.uid, isTxn = r.changes.some(c => c.kind === 'txn'), isRes = r.changes.some(c => c.kind === 'reserve');
    const lines = r.changes.map(describeChange).join('');
    h += `<div class="appr ${mine ? 'mine' : ''}">
      <p class="who">${mine ? 'You asked ' + esc(partnerLabel()) : esc(cap(whoName(r.requestedBy))) + (isRes ? ' asks to use Reserve' : isTxn ? ' asks to change a logged entry' : r.changes.every(c => c.isNew) ? ' asks to add' : r.changes.every(c => c.kind === 'rule') ? ' asks to change a rule' : ' asks to raise')} · ${label(r.month, true)}</p>
      <ul>${lines}</ul>${r.reason ? `<p class="reason">“${esc(r.reason)}”</p>` : ''}
      <div class="row">${mine
        ? `<button class="btn small" data-act="rq-cancel" data-id="${esc(r.id)}">Withdraw request</button>`
        : `<button class="btn primary small" data-act="rq-approve" data-id="${esc(r.id)}">Approve</button><button class="btn small" data-act="rq-decline" data-id="${esc(r.id)}">Decline</button>`}</div>
    </div>`;
  }
  return h + '</section>';
}

// One line per requested change: a limit increase, a rule change, or an edit to a logged entry.
function describeChange(c) {
  if (c.kind === 'reserve') return `<li><b>${esc(reserveUseText(c))}</b></li>`;
  if (c.kind === 'txn') {
    const b = c.before || {}, a = c.after || {}, when = b.date ? new Date(b.date + 'T00:00:00').toLocaleDateString('en-IN', { day: 'numeric', month: 'short' }) : '';
    if (c.action === 'delete') return `<li><b>Delete</b> ${fmt(b.amount)} from ${esc(b.envelopeName || 'an envelope')} <span class="quiet">(${when}${b.note ? ', ' + esc(b.note) : ''})</span></li>`;
    if (c.action === 'toOpening') return `<li><b>Move to saved before this month:</b> ${fmt(a.amount)} in ${esc(a.envelopeName || '')} <span class="quiet">(logged ${when})</span></li>`;
    const bits = [];
    if (a.amount !== b.amount) bits.push(`<span class="mono">${fmt(b.amount)} → ${fmt(a.amount)}</span>`);
    if (a.envelopeId !== b.envelopeId) bits.push(`envelope ${esc(b.envelopeName || '')} → ${esc(a.envelopeName || '')}`);
    if (a.date !== b.date) bits.push(`date ${esc(b.date)} → ${esc(a.date)}`);
    if ((a.note || '') !== (b.note || '')) bits.push('note changed');
    return `<li><b>Edit</b> ${esc(b.envelopeName || 'entry')} <span class="quiet">(${when})</span>: ${bits.join(' · ') || 'no change'}</li>`;
  }
  if (c.isNew) return `<li><b>New envelope: ${esc(c.name)}</b> <span class="mono">${fmt(c.to)}</span></li>`;
  return `<li><b>${esc(c.name)}</b> <span class="mono">${fmtRule(c, c.from)} → ${fmtRule(c, c.to)}</span> ${c.to >= c.from ? `<span class="up">+${fmtRule(c, c.to - c.from)}</span>` : `<span class="quiet">−${fmtRule(c, c.from - c.to)}</span>`}</li>`;
}

// Applies an entry edit inside a batch: edit in place, delete, or move into the savings opening balance.
function applyTxnChange(batch, txId, action, after) {
  const ref = doc(fs, 'households', hid, 'txns', txId);
  if (!txns.some(t => t.id === txId)) return false; // already gone
  if (action === 'delete') batch.delete(ref);
  else if (action === 'toOpening') {
    const ft = fundTotal({ id: after.envelopeId, name: after.envelopeName || '' });
    batch.delete(ref);
    const k = 'funds.' + after.envelopeId + '.';
    batch.update(hhRef(), { [k + 'opening']: Math.round(ft.opening + after.amount), [k + 'name']: after.envelopeName || '', [k + 'updatedAt']: Date.now(), [k + 'by']: me.uid });
  } else batch.update(ref, { ...after, editedAt: Date.now(), editedBy: me.uid });
  return true;
}

function decideRequest(id, approve) {
  const r = requests.find(x => x.id === id);
  if (!r || r.status !== 'pending' || r.requestedBy === me.uid) return;
  const batch = writeBatch(fs);
  if (approve) {
    for (const c of r.changes.filter(c => c.kind === 'txn')) applyTxnChange(batch, c.txnId, c.action, c.after);
    for (const c of r.changes.filter(c => c.kind === 'reserve')) applyReserveUse(batch, c, r.reason || '', r.requestedBy);
    const envChanges = r.changes.filter(c => !c.kind), ruleChanges = r.changes.filter(c => c.kind === 'rule');
    if (envChanges.length) {
      const plan = months[r.month];
      const envs = plan ? plan.envelopes.map(e => ({ ...e })) : [];
      for (const c of envChanges) {
        const e = envs.find(x => x.id === c.envelopeId);
        if (e) e.limit = Math.max(+e.limit || 0, c.to); else envs.push({ id: c.envelopeId, name: c.name, limit: c.to, type: c.type || 'spend' });
      }
      batch.set(doc(fs, 'households', hid, 'months', r.month), { ...(plan || {}), salary: plan ? plan.salary || 0 : 0, envelopes: envs, updatedAt: Date.now(), by: me.uid });
    }
    if (ruleChanges.length) {
      const upd = {}; for (const c of ruleChanges) upd['rules.' + c.key] = c.to;
      batch.update(hhRef(), upd);
    }
  } else {
    removeDeclinedEnvelopes(batch, r);
  }
  batch.update(doc(fs, 'households', hid, 'requests', id), { status: approve ? 'approved' : 'declined', decidedBy: me.uid, decidedAt: Date.now() });
  batch.commit().catch(x => { console.error(x); toast('Could not save your answer. Try again.'); });
  const isTxn = r.changes.some(c => c.kind === 'txn');
  if (r.changes.some(c => c.kind === 'reserve')) { toast(approve ? 'Approved. Reserve is updated.' : 'Declined. Reserve stays as it was.'); return; }
  toast(approve ? (isTxn ? 'Approved. The entry is updated.' : 'Approved. The new limits apply now.') : (isTxn ? 'Declined. The entry stays as it was.' : 'Declined. The limits stay as they were.'));
}

// A declined new envelope must not stay behind with a ₹0 limit (older versions added it before approval).
function removeDeclinedEnvelopes(batch, r) {
  const plan = months[r.month]; if (!plan) return false;
  const gone = new Set(r.changes.filter(c => !c.kind && (c.isNew || c.from === 0)).map(c => c.envelopeId)
    .filter(id => { const e = plan.envelopes.find(x => x.id === id); return e && !(+e.limit) && !txns.some(t => t.month === r.month && t.envelopeId === id); }));
  if (!gone.size) return false;
  batch.set(doc(fs, 'households', hid, 'months', r.month), { ...plan, envelopes: plan.envelopes.filter(e => !gone.has(e.id)), updatedAt: Date.now(), by: me.uid });
  return true;
}

// Tell the person who asked when their request is declined, once per phone, even if the app was closed at the time.
const SEEN_KEY = 'sw.seenDecisions';
const seenDecisions = () => { try { return JSON.parse(localStorage.getItem(SEEN_KEY)) || []; } catch { return []; } };
let noticeOpen = null;
function checkDecisions() {
  if (noticeOpen || !me || !loadedM) return;
  const seen = seenDecisions(), weekAgo = Date.now() - 7 * 864e5;
  const r = requests.filter(x => x.requestedBy === me.uid && x.status === 'declined' && (x.decidedAt || 0) > weekAgo && !seen.includes(x.id))
    .sort((a, b) => (a.decidedAt || 0) - (b.decidedAt || 0))[0];
  if (!r || anySheetOpen()) return;
  noticeOpen = r.id;
  const who = cap(whoName(r.decidedBy));
  $('#noticeTitle').textContent = `${who} declined your request`;
  $('#noticeList').innerHTML = r.changes.map(c => {
    if (c.kind === 'reserve') return `<li>${esc(reserveUseText(c))}: not approved.</li>`;
    if (c.kind === 'txn') return `<li>Your change to a logged ${fmt((c.before || {}).amount || 0)} entry was not made.</li>`;
    if (c.kind === 'rule') return `<li>${esc(c.name)} stays at ${fmtRule(c, c.from)} (you asked for ${fmtRule(c, c.to)}).</li>`;
    if (c.isNew || c.from === 0) return `<li>New envelope <b>${esc(c.name)}</b> (${fmt(c.to)}) was not added.</li>`;
    return `<li><b>${esc(c.name)}</b> stays at ${fmt(c.from)} (you asked for ${fmt(c.to)}).</li>`;
  }).join('');
  $('#noticeSub').textContent = `${label(r.month)}${r.reason ? ' · Your reason: “' + r.reason + '”' : ''}`;
  // Clean up any ₹0 envelope an older version left behind.
  const batch = writeBatch(fs); if (removeDeclinedEnvelopes(batch, r)) batch.commit().catch(console.error);
  openSheet('noticeSheet');
}
// "Show less" at the foot of an opened envelope list on the income tiles.
document.addEventListener('click', ev => { const b = ev.target.closest('.inless'); if (!b) return; const d = b.closest('details'); if (d) { d.open = false; d.closest('.itile')?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); } });
$('#noticeOk').addEventListener('click', () => {
  try { localStorage.setItem(SEEN_KEY, JSON.stringify([...seenDecisions(), noticeOpen].slice(-50))); } catch { /* shows again next time */ }
  noticeOpen = null; closeSheets(); setTimeout(checkDecisions, 400);
});

function ledgerHTML(s) {
  const names = Object.fromEntries(s.env.map(e => [e.id, e.name]));
  const used = [...new Set(s.t.map(x => x.envelopeId))];
  if (filterEnv !== 'all' && !used.includes(filterEnv)) filterEnv = 'all';
  const list = s.t.filter(x => filterEnv === 'all' || x.envelopeId === filterEnv).sort((a, b) => b.date.localeCompare(a.date) || (b.at || 0) - (a.at || 0));
  let h = `<section><div class="sechead"><h2>Spends</h2><span class="label">${s.t.length} logged</span></div>`;
  if (!s.t.length) return h + `<p class="quiet">Nothing logged for ${label(cur)} yet. Use “+ Add spend” after each purchase.</p></section>`;
  if (used.length > 1) {
    h += `<div class="chips"><button class="chip ${filterEnv === 'all' ? 'on' : ''}" data-act="filter" data-env="all">All</button>`;
    for (const id of used) h += `<button class="chip ${filterEnv === id ? 'on' : ''}" data-act="filter" data-env="${esc(id)}">${esc(names[id] || (s.t.find(x => x.envelopeId === id) || {}).envelopeName || 'Removed')}</button>`;
    h += '</div>';
  }
  const groups = {}; for (const x of list) (groups[x.date] = groups[x.date] || []).push(x);
  h += '<div class="ledger">';
  for (const d of Object.keys(groups)) {
    const dt = new Date(d + 'T00:00:00'), tot = groups[d].reduce((a, x) => a + x.amount, 0);
    h += `<div class="day"><div class="label dayhead"><span>${dt.toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' })}</span><span class="mono">${fmt(tot)}</span></div>`;
    for (const x of groups[d]) {
      const en = names[x.envelopeId] || x.envelopeName || 'Removed envelope', who = whoName(x.by);
      const title = x.note || x.payeeName || en;
      const meta = [title !== en ? en : '', x.payeeName && title !== x.payeeName ? x.payeeName : '', x.via === 'upi' ? 'UPI' : '', who ? 'by ' + who : ''].filter(Boolean).map(esc).join(' · ');
      const savingTx = isSave(s.env.find(v => v.id === x.envelopeId));
      const pendingEdit = requests.some(r => r.status === 'pending' && r.changes.some(c => c.kind === 'txn' && c.txnId === x.id));
      h += `<div class="tx"><div class="what"><div class="note">${esc(title)}${savingTx ? ' <span class="pill done">Saving</span>' : ''}${x.override ? ' <span class="pill warn">Override</span>' : ''}${x.breach ? ' <span class="pill over">Limit broken</span>' : ''}${x.fromReserve ? ' <span class="pill done">From Reserve</span>' : ''}${pendingEdit ? ' <span class="pill warn">Change pending</span>' : ''}</div><div class="meta">${meta}${x.editedAt ? ' · edited' : ''}${(x.override || x.breach) && x.overrideReason ? '<br>Reason: ' + esc(x.overrideReason) : x.fromReserve && x.reason ? '<br>Reason: ' + esc(x.reason) : ''}</div></div>
        <span class="amt">${fmt(x.amount)}</span><button class="del" data-act="edit-tx" data-id="${esc(x.id)}">Edit</button></div>`;
    }
    h += '</div>';
  }
  return h + '</div></section>';
}

/* ---------- trends ---------- */
function nice(max, n) { const raw = max / n, mag = Math.pow(10, Math.floor(Math.log10(raw))); const step = [1, 2, 2.5, 5, 10].map(x => x * mag).find(x => x >= raw); return { step, top: step * Math.ceil(max / step) }; }

function renderTrends() {
  const main = $('#main');
  if (!(loadedM && loadedT)) { renderMonth(); return; }
  const keys = allKeys().filter(k => k <= cur).slice(-12);
  if (!keys.length) { main.innerHTML = `<div class="empty"><h2>No months to compare yet</h2><p>Trends fill in once you've set up a month and logged some spends. Each month becomes a bar here.</p></div>`; return; }
  const data = keys.map(k => ({ k, ...stats(k) }));
  const planned = data.filter(d => d.plan);
  const avgSpent = data.reduce((a, d) => a + d.spent, 0) / data.length;
  const avgSaved = data.reduce((a, d) => a + d.saved, 0) / data.length;
  const overMonths = planned.filter(d => d.spent > d.budget).length;
  const overBy = {};
  for (const d of planned) for (const e of d.spendEnv) { const o = (d.byEnv[e.id] || 0) - (+e.limit || 0); if (o > 0) { const n = e.name.trim(); overBy[n] = (overBy[n] || 0) + o; } }
  const worst = Object.entries(overBy).sort((a, b) => b[1] - a[1])[0];
  let h = `<div class="tiles">
    <div class="tile"><div class="label">Avg spent / month</div><div class="v">${fmt(avgSpent)}</div></div>
    <div class="tile"><div class="label">Avg saved &amp; invested</div><div class="v pos">${fmt(avgSaved)}</div></div>
    <div class="tile"><div class="label">Months over budget</div><div class="v ${overMonths ? 'neg' : ''}">${overMonths} of ${planned.length}</div></div>
    <div class="tile"><div class="label">Most overspent</div><div class="v ${worst ? 'neg' : ''}" style="font-size:1rem">${worst ? esc(worst[0]) + '<br>' + fmt(worst[1]) : 'None yet'}</div></div>
  </div>
  <section class="panel"><div class="sechead"><h2>Budget vs spent by month</h2></div><div id="barChart" class="chart"></div>
    <div class="legend"><span><i style="background:var(--accent-soft)"></i>Budgeted</span><span><i style="background:var(--accent)"></i>Spent</span><span><i style="background:var(--over)"></i>Spent, over budget</span></div></section>
  <section class="panel"><div class="sechead"><h2>${label(cur)}: running total</h2></div><div id="cumChart" class="chart"></div>
    <div class="legend"><span><i style="background:var(--accent)"></i>Spent so far</span><span><i style="border-top:2px dashed var(--ink);height:0"></i>Budget</span><span><i style="border-top:2px dotted var(--muted);height:0"></i>Even pace</span></div></section>`;
  const tk = planned.slice(-6);
  if (tk.length) {
    const names = []; for (const d of [...tk].reverse()) for (const e of d.env) { const n = e.name.trim(); if (!names.some(x => x.toLowerCase() === n.toLowerCase())) names.push(n); }
    h += `<section class="panel"><div class="sechead"><h2>Envelopes month by month</h2><span class="label">spent / limit</span></div><div class="tablewrap"><table><thead><tr><th>Envelope</th>${tk.map(d => `<th>${label(d.k, true)}</th>`).join('')}<th>Avg</th></tr></thead><tbody>`;
    for (const n of names) {
      let sum = 0, c = 0; h += `<tr><td>${esc(n)}</td>`;
      for (const d of tk) {
        const e = d.env.find(x => x.name.trim().toLowerCase() === n.toLowerCase());
        if (!e) { h += '<td><small>—</small></td>'; continue; }
        const sp = d.byEnv[e.id] || 0; sum += sp; c++;
        h += `<td class="${!isSave(e) && sp > (+e.limit || 0) ? 'o' : ''}">${fmt(sp)}<small>${fmt(e.limit)}</small></td>`;
      }
      h += `<td>${fmt(c ? sum / c : 0)}</td></tr>`;
    }
    h += '</tbody></table></div></section>';
  }
  h = netWorthHTML() + h + taxHTML(cur > THIS ? THIS : cur) + badgesHTML();
  main.innerHTML = h;
  barChart($('#barChart'), data); cumChart($('#cumChart'), cur); nwChart($('#nwChart'));
}

function barChart(el, data) {
  const W = Math.max(260, el.clientWidth), H = 210, pL = 48, pR = 6, pT = 12, pB = 26, iw = W - pL - pR, ih = H - pT - pB;
  const max = Math.max(1, ...data.map(d => Math.max(d.budget, d.spent))); const { step, top } = nice(max, 4);
  const y = v => pT + ih - (v / top) * ih, bw = iw / data.length, every = bw < 26 ? 2 : 1;
  let s = `<svg viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-label="Monthly budget compared with spending">`;
  for (let v = 0; v <= top + 1e-6; v += step) s += `<line class="grid" x1="${pL}" x2="${W - pR}" y1="${y(v)}" y2="${y(v)}"/><text class="ax" x="${pL - 6}" y="${y(v) + 4}" text-anchor="end">${short(v)}</text>`;
  data.forEach((d, i) => {
    const cx = pL + i * bw + bw / 2, bW = Math.min(30, bw * .72), sw = bW * .55;
    if (d.budget > 0) s += `<rect class="bud" x="${cx - bW / 2}" y="${y(d.budget)}" width="${bW}" height="${pT + ih - y(d.budget)}" rx="3"/>`;
    if (d.spent > 0) s += `<rect class="${d.budget > 0 && d.spent > d.budget ? 'spo' : 'sp'}" x="${cx - sw / 2}" y="${y(d.spent)}" width="${sw}" height="${pT + ih - y(d.spent)}" rx="2"><title>${label(d.k, true)}: ${fmt(d.spent)} of ${fmt(d.budget)}</title></rect>`;
    if ((data.length - 1 - i) % every === 0) s += `<text class="ax${d.k === cur ? ' cur' : ''}" x="${cx}" y="${H - 8}" text-anchor="middle">${monShort(d.k)}</text>`;
  });
  el.innerHTML = s + '</svg>';
}

function cumChart(el, k) {
  const st = stats(k), N = daysIn(k), last = k < THIS ? N : k > THIS ? 0 : new Date().getDate();
  if (!st.budget && !st.spent) { el.innerHTML = '<p class="quiet">No budget or spends for this month yet.</p>'; el.style.minHeight = '0'; return; }
  el.style.minHeight = '';
  const daily = Array(N + 1).fill(0); for (const x of st.tb) { const d = +x.date.slice(8, 10); if (d >= 1 && d <= N) daily[d] += x.amount; }
  const cum = [0]; for (let d = 1; d <= N; d++) cum[d] = cum[d - 1] + daily[d];
  const W = Math.max(260, el.clientWidth), H = 210, pL = 48, pR = 14, pT = 16, pB = 26, iw = W - pL - pR, ih = H - pT - pB;
  const max = Math.max(1, st.budget, cum[Math.max(last, 0)] || 0); const { step, top } = nice(max * 1.05, 4);
  const x = d => pL + (d / N) * iw, y = v => pT + ih - (v / top) * ih;
  let s = `<svg viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-label="Running total of spending this month">`;
  for (let v = 0; v <= top + 1e-6; v += step) s += `<line class="grid" x1="${pL}" x2="${W - pR}" y1="${y(v)}" y2="${y(v)}"/><text class="ax" x="${pL - 6}" y="${y(v) + 4}" text-anchor="end">${short(v)}</text>`;
  for (const d of [1, 10, 20, N]) s += `<text class="ax" x="${x(d)}" y="${H - 8}" text-anchor="middle">${d}</text>`;
  if (st.budget) s += `<line class="budl" x1="${pL}" x2="${W - pR}" y1="${y(st.budget)}" y2="${y(st.budget)}"/><line class="pacel" x1="${x(0)}" y1="${y(0)}" x2="${x(N)}" y2="${y(st.budget)}"/>`;
  if (last > 0) {
    let p = `M${x(0)},${y(0)}`; for (let d = 1; d <= last; d++) p += ` L${x(d)},${y(cum[d])}`;
    s += `<path class="area" d="${p} L${x(last)},${y(0)} Z"/><path class="line" d="${p}"/>`;
    const v = cum[last], ex = x(last), ey = y(v), o = st.budget && v > st.budget, flip = ex > W - 90;
    s += `<circle class="dot ${o ? 'o' : ''}" cx="${ex}" cy="${ey}" r="5"/><text class="vl" x="${flip ? ex - 8 : ex + 8}" y="${Math.max(pT + 10, ey - 8)}" text-anchor="${flip ? 'end' : 'start'}">${fmt(v)}</text>`;
  }
  el.innerHTML = s + '</svg>';
}

/* ---------- sheets ---------- */
// The phone's back button closes an open sheet instead of leaving the app:
// opening a sheet adds one history entry; going back (button or gesture) closes it.
const SHEETS = ['addSheet', 'planSheet', 'acctSheet', 'paySheet', 'confirmSheet', 'fundsSheet', 'editSheet', 'stmtSheet', 'noticeSheet', 'inSheet', 'bankSheet', 'useSheet', 'reviewSheet', 'exportSheet'];
let sheetEntry = false;
const anySheetOpen = () => SHEETS.some(id => !$('#' + id).hidden);
function pushSheetEntry() { if (!sheetEntry) { history.pushState({ sheet: true }, ''); sheetEntry = true; } }
function openSheet(id) { pushSheetEntry(); $('#backdrop').hidden = false; $('#' + id).hidden = false; }
function closeSheets(fromBack) {
  stopScan(); $('#backdrop').hidden = true; for (const id of SHEETS) $('#' + id).hidden = true;
  // Closed with Cancel/Save: drop our history entry, unless another sheet opens straight after (switching sheets).
  if (!fromBack) setTimeout(() => { if (sheetEntry && !anySheetOpen()) { sheetEntry = false; history.back(); } }, 0);
}
window.addEventListener('popstate', () => { sheetEntry = false; if (anySheetOpen()) closeSheets(true); });

function openAdd(envId) {
  const s = stats(cur); if (!s.plan) return;
  addEnv = envId || (s.env.some(e => e.id === addEnv) ? addEnv : s.env[0] && s.env[0].id);
  const N = daysIn(cur), t = todayISO(), d = $('#add-date');
  d.min = cur + '-01'; d.max = cur + '-' + pad(N);
  d.value = t.startsWith(cur) ? t : (cur < THIS ? cur + '-' + pad(N) : cur + '-01');
  $('#add-amount').value = ''; $('#add-note').value = ''; $('#add-err').hidden = true; $('#add-past').checked = false; $('#add-reason').value = '';
  // Opened from an envelope tile: show just that envelope. From "+ Log spend": show the list.
  $('#f-add-envs').hidden = !!envId;
  renderPick(s); openSheet('addSheet'); setTimeout(() => $('#add-amount').focus(), 60);
}
// Each envelope gets one of the logo's colours, by its position in the month's plan.
const ENV_COLORS = ['var(--teal)', 'var(--yellow)', 'var(--green)', 'var(--purple)', 'var(--orange)', 'var(--blue)'];
function envColor(s, e) { const i = s.env.indexOf(e); return ENV_COLORS[(i < 0 ? 0 : i) % ENV_COLORS.length]; }
// One even-sized tile per envelope: name on top, balance below. Tap again to deselect.
function envTiles(s, selected) {
  return s.env.map(e => {
    const left = (+e.limit || 0) - (s.byEnv[e.id] || 0), on = e.id === selected;
    const save = isSave(e);
    const bal = save ? (left > 0 ? fmt(left) + ' to save' : 'Target reached') : (left < 0 ? '−' + fmt(-left) + ' over' : fmt(left) + ' left');
    return `<button type="button" class="envtile${on ? ' on' : ''}${!save && left < 0 ? ' neg' : ''}${save ? ' save' : ''}" style="--c:${envColor(s, e)}" data-pick="${esc(e.id)}" aria-pressed="${on}"><span class="n">${esc(e.name)}</span><span class="b">${bal}</span></button>`;
  }).join('');
}
function renderPick(s) {
  $('#add-envs').innerHTML = envTiles(s, addEnv);
  renderAddSummary();
}
// The chosen envelope's spends this month, newest first (shown under the add and pay forms).
function envTxnsHTML(s, e) {
  const list = s.t.filter(x => x.envelopeId === e.id).sort((a, b) => b.date.localeCompare(a.date) || (b.at || 0) - (a.at || 0));
  const total = list.reduce((a, x) => a + x.amount, 0);
  const head = `<div class="head"><h2>${esc(e.name)} in ${label(cur, true)}</h2><span class="label">${list.length ? `${list.length} · ${fmt(total)}` : ''}</span></div>`;
  if (!list.length) return head + `<p class="none">Nothing logged in this envelope yet this month.</p>`;
  return head + '<ul>' + list.map(x => {
    const d = new Date(x.date + 'T00:00:00').toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });
    const who = partnerIds().length ? ' · ' + whoName(x.by) : '';
    const tag = x.fromReserve ? ' · from Reserve' : x.override ? ' · override' : x.breach ? ' · limit broken' : '';
    return `<li><span class="w"><b>${esc(x.note || x.payeeName || e.name)}</b><small>${d}${esc(who)}${tag}</small></span><span class="a">${fmt(x.amount)}</span><button class="del" data-edit-tx="${esc(x.id)}">Edit</button></li>`;
  }).join('') + '</ul>';
}
function showEnvTxns(box, s, e) { box.hidden = !e; if (e) box.innerHTML = envTxnsHTML(s, e); }
for (const id of ['#add-txns', '#pay-txns']) $(id).addEventListener('click', ev => { const b = ev.target.closest('[data-edit-tx]'); if (b) { closeSheets(); openEdit(b.dataset.editTx); } });

// How a spend that goes over an envelope's limit is treated: an emergency override if one is left and it's within the cap.
function overInfo(e, amt, s) {
  const over = amt - Math.max((+e.limit || 0) - (s.byEnv[e.id] || 0), 0), left = overridesLeft(cur);
  return { over, left, canOverride: over > 0 && left > 0 && over <= rules().overrideCap };
}
function renderAddSummary() {
  const s = stats(cur), e = s.env.find(x => x.id === addEnv);
  $('#f-add-reason').hidden = true;
  showEnvTxns($('#add-txns'), s, e);
  if (e) $('.picked').style.setProperty('--c', envColor(s, e));
  if (!e) { $('#add-env-name').textContent = 'Pick an envelope'; $('#add-spent').textContent = '—'; $('#add-left').textContent = '—'; $('#add-after').hidden = true; $('#f-add-past').hidden = true; $('#add-pay').hidden = cur !== THIS; $('#add-save').textContent = 'Already paid, just log it'; $('#add-date-more').hidden = false; return; }
  const lim = +e.limit || 0, sp = s.byEnv[e.id] || 0, left = lim - sp, amt = parseFloat($('#add-amount').value) || 0, save = isSave(e);
  // Savings envelopes can record money saved before this month; that never touches this month's salary.
  $('#f-add-past').hidden = !save;
  const sd = $('#add-savedetail'); sd.hidden = !save;
  if (save) {
    const ft = fundTotal(e), mkt = MARKET_RE.test(e.name), w = lim ? Math.min(100, sp / lim * 100) : (sp ? 100 : 0);
    sd.innerHTML = `<span class="meter"><i style="width:${w}%"></i></span>
      <span class="total"><small>${mkt ? 'Invested to date (not market value)' : 'Saved to date'}</small><b>${fmt(ft.total)}</b></span>${planHTML(e)}`;
  }
  const past = save && $('#add-past').checked;
  $('#add-pay').hidden = past || cur !== THIS;
  $('#add-save').textContent = past ? 'Add to saved to date' : 'Already paid, just log it';
  $('#add-date-more').hidden = past;
  if (past) {
    $('#add-amount-l').textContent = 'Amount saved before this month (₹)';
    const a = $('#add-after'); a.hidden = !(amt > 0); a.className = 'after';
    a.textContent = `Saved to date becomes ${fmt(fundTotal(e).total + amt)}. This month’s salary isn’t affected.`;
  }
  $('#add-env-name').textContent = `${e.name} (${fmt(lim)})`;
  $('#add-spent-l').textContent = save ? 'Saved this month' : 'Already spent';
  $('#add-left-l').textContent = save ? 'Still to save' : 'Left';
  if (!past) $('#add-amount-l').textContent = save ? 'Amount to save / invest now (₹)' : 'Amount to spend now (₹)';
  $('#add-spent').textContent = fmt(sp);
  const l = $('#add-left'); l.textContent = save ? fmt(Math.max(0, left)) : (left < 0 ? '−' + fmt(-left) : fmt(left)); l.classList.toggle('neg', !save && left < 0);
  if (past) return;
  const after = left - amt, a = $('#add-after');
  a.hidden = !(amt > 0);
  if (save) {
    a.className = 'after';
    a.textContent = after <= 0 ? `After this: target reached${after < 0 ? ', ' + fmt(-after) + ' extra saved' : ''}` : `After this: ${fmt(after)} still to save`;
  } else {
    a.className = 'after' + (after < 0 ? ' neg' : '');
    const ov = overInfo(e, amt, s);
    a.textContent = after < 0 ? `After this: ${fmt(-after)} over the limit. ${ov.canOverride ? `This uses an emergency override (${ov.left} left this month).` : ov.left ? `That’s more than the ${fmt(rules().overrideCap)} override limit, so it will be logged as a broken limit.` : 'No emergency overrides are left this month, so it will be logged as a broken limit.'}` : `After this: ${fmt(after)} left`;
  }
  $('#f-add-reason').hidden = save || past || !(amt > 0) || after >= 0;
}
$('#add-envs').addEventListener('click', ev => {
  const b = ev.target.closest('[data-pick]'); if (!b) return;
  const deselect = addEnv === b.dataset.pick;
  addEnv = deselect ? null : b.dataset.pick;
  renderPick(stats(cur));
  if (!deselect) { $('#f-add-envs').hidden = true; setTimeout(() => $('#add-amount').focus(), 60); }
});
$('#add-amount').addEventListener('input', renderAddSummary);
$('#add-past').addEventListener('change', renderAddSummary);
$('#add-change').addEventListener('click', () => { $('#f-add-envs').hidden = !$('#f-add-envs').hidden; });
$('#add-pay').addEventListener('click', () => {
  const amt = parseFloat($('#add-amount').value), err = $('#add-err');
  const e = stats(cur).env.find(x => x.id === addEnv);
  if (!(amt > 0)) { err.textContent = 'Enter the amount to pay.'; err.hidden = false; return; }
  if (!e) { err.textContent = 'Pick an envelope.'; err.hidden = false; return; }
  const preset = { envId: e.id, amount: amt, note: $('#add-note').value.trim() };
  closeSheets(); openPay(preset);
});
$('#add-save').addEventListener('click', () => {
  const amt = parseFloat($('#add-amount').value), date = $('#add-date').value, err = $('#add-err');
  const s = stats(cur), e = s.env.find(x => x.id === addEnv);
  const fail = m => { err.textContent = m; err.hidden = false; };
  if (!(amt > 0)) return fail('Enter an amount above zero.');
  if (!e) return fail('Pick an envelope.');
  if (isSave(e) && $('#add-past').checked) {
    // Past savings go into the envelope's opening balance, not into this month.
    const ft = fundTotal(e);
    const k = 'funds.' + e.id + '.';
    updateDoc(hhRef(), { [k + 'opening']: Math.round(ft.opening + amt), [k + 'name']: e.name, [k + 'updatedAt']: Date.now(), [k + 'by']: me.uid })
      .catch(x => { console.error(x); toast('That could not be saved. Try again.'); });
    closeSheets(); toast(`${fmt(amt)} added to ${e.name}’s saved-to-date total. This month is unchanged.`); return;
  }
  if (!date || !date.startsWith(cur)) return fail('Pick a date in ' + label(cur) + '.');
  const ov = !isSave(e) ? overInfo(e, amt, s) : { over: 0 }, reason = $('#add-reason').value.trim();
  if (ov.over > 0 && !reason) return fail('Add a reason for going over the limit.');
  const extra = ov.over > 0 ? (ov.canOverride ? { override: true, overrideReason: reason } : { breach: true, overrideReason: reason }) : {};
  // Not awaited: Firestore applies the write locally at once and syncs when online.
  setDoc(doc(collection(fs, 'households', hid, 'txns')), { month: cur, envelopeId: e.id, envelopeName: e.name, amount: Math.round(amt * 100) / 100, note: $('#add-note').value.trim(), date, by: me.uid, at: Date.now(), ...extra })
    .catch(x => { console.error(x); toast('That spend could not be saved. Add it again.'); });
  closeSheets();
  const left = (+e.limit || 0) - ((s.byEnv[e.id] || 0) + amt);
  if (isSave(e)) { toast(`${fmt(amt)} added to ${e.name}. ${left > 0 ? fmt(left) + ' still to save this month.' : 'Monthly target reached.'}`); return; }
  toast(left >= 0 ? `Saved. ${fmt(left)} left in ${e.name}`
    : extra.override ? `Logged with an emergency override. ${e.name} is over by ${fmt(-left)}.`
    : `Logged as a broken limit. ${e.name} is over by ${fmt(-left)}.`);
});

function openPlan(mode, fromKey) {
  const base = mode === 'copy' ? months[fromKey] : mode === 'edit' ? months[cur] : null;
  planDraft = { salary: base ? base.salary : '', envelopes: base ? base.envelopes.map(e => ({ ...e })) : DEFAULTS.map(n => ({ id: uid(), name: n, limit: '' })) };
  $('#planTitle').textContent = (mode === 'edit' ? 'Edit ' : 'Set up ') + label(cur) + ' envelopes';
  $('#plan-salary').value = planDraft.salary; $('#plan-err').hidden = true;
  const needsOk = !!months[cur] && partnerIds().length > 0, soloGuard = !!months[cur] && !partnerIds().length && cur <= THIS;
  $('#plan-note').hidden = !(needsOk || soloGuard); $('#f-reason').hidden = !(needsOk || soloGuard); $('#plan-reason').value = '';
  $('#plan-reason-l').textContent = needsOk ? `Reason for the increase (${partnerLabel()} sees this)` : 'Reason, if this raises your total spending budget';
  if (needsOk) $('#plan-note').textContent = `Raising a spending limit or adding a spending envelope needs ${partnerLabel()}’s approval. Savings targets, lower limits and the salary apply straight away.`;
  if (soloGuard) $('#plan-note').textContent = `Moving money between envelopes is always allowed. Raising your total spending budget mid-month uses one emergency override (${overridesLeft(cur)} left this month, up to ${fmt(rules().overrideCap)}). Savings targets and the salary apply straight away.`;
  renderPlanRows(); openSheet('planSheet');
}
function renderPlanRows() {
  $('#plan-rows').innerHTML = planDraft.envelopes.map((e, i) => {
    const save = isSave(e);
    return `<div class="prow"><input id="pn-${e.id}" data-i="${i}" data-f="name" type="text" maxlength="40" value="${esc(e.name)}" placeholder="Envelope name" aria-label="Envelope name">
      <input id="pl-${e.id}" data-i="${i}" data-f="limit" type="number" inputmode="decimal" min="0" step="1" value="${esc(e.limit)}" placeholder="${save ? 'Monthly target' : 'Limit'}" aria-label="${save ? 'Monthly target' : 'Limit'}">
      <button type="button" class="typebtn${save ? ' save' : ''}" data-type="${i}" aria-pressed="${save}" title="Switch between spending and saving">${save ? 'Save' : 'Spend'}</button>
      <button type="button" class="rm" data-rm="${i}" aria-label="Remove envelope">×</button></div>`;
  }).join('');
  updateAlloc();
}
function updateAlloc() {
  const sal = +$('#plan-salary').value || 0, sum = list => list.reduce((a, e) => a + (+e.limit || 0), 0);
  const spend = sum(planDraft.envelopes.filter(e => !isSave(e))), save = sum(planDraft.envelopes.filter(isSave)), rem = sal - spend - save;
  const goal = rules().savingsGoal, gs = sum(planDraft.envelopes.filter(countsForGoal)), gp = sal ? Math.round(gs / sal * 1000) / 10 : 0;
  $('#plan-alloc').innerHTML = `Spending <b>${fmt(spend)}</b> · Saving <b class="pos">${fmt(save)}</b> of <b>${fmt(sal)}</b> · ${rem >= 0 ? 'Unallocated' : 'Over-allocated by'} <b class="${rem < 0 ? 'neg' : ''}">${fmt(Math.abs(rem))}</b>`
    + (goal > 0 && sal ? `<span class="goalline ${gp < goal ? 'low' : 'ok'}">${gp < goal ? `Savings goal: ${gp}% of ${goal}%. ${fmt(Math.round(sal * goal / 100 - gs))} more into chits, RDs, gold, MFs or NPS would reach it.` : `Savings goal met: ${gp}% (goal ${goal}%).`}</span>` : '');
}
$('#plan-rows').addEventListener('input', ev => { const t = ev.target; if (t.dataset.i == null) return; planDraft.envelopes[+t.dataset.i][t.dataset.f] = t.value; updateAlloc(); });
$('#plan-rows').addEventListener('click', ev => {
  const rm = ev.target.closest('[data-rm]');
  if (rm) { planDraft.envelopes.splice(+rm.dataset.rm, 1); renderPlanRows(); return; }
  const tb = ev.target.closest('[data-type]');
  if (tb) { const e = planDraft.envelopes[+tb.dataset.type]; e.type = isSave(e) ? 'spend' : 'save'; renderPlanRows(); }
});
$('#plan-salary').addEventListener('input', updateAlloc);
$('#plan-addrow').addEventListener('click', () => { const e = { id: uid(), name: '', limit: '' }; planDraft.envelopes.push(e); renderPlanRows(); $('#pn-' + e.id).focus(); });
$('#plan-save').addEventListener('click', () => {
  const fail = m => { const err = $('#plan-err'); err.textContent = m; err.hidden = false; };
  const envs = planDraft.envelopes.map(e => ({ id: e.id, name: String(e.name).trim(), limit: Math.round(+e.limit || 0), type: isSave(e) ? 'save' : 'spend' })).filter(e => e.name || e.limit);
  if (!envs.length) return fail('Add at least one envelope.');
  if (envs.some(e => !e.name)) return fail('Give every envelope a name.');
  const seen = new Set(); for (const e of envs) { const n = e.name.toLowerCase(); if (seen.has(n)) return fail(`“${e.name}” appears twice. Use different names.`); seen.add(n); }
  const salary = Math.round(+$('#plan-salary').value || 0), prev = months[cur];
  const monthRef = doc(fs, 'households', hid, 'months', cur);
  const saveFail = x => { console.error(x); toast('Envelopes could not be saved. Try again.'); };

  const lo = (prev && prev.limitOverrides) || [];
  // First plan of the month, or a future month: applies at once.
  if (!prev || (!partnerIds().length && cur > THIS)) {
    setDoc(monthRef, { salary, envelopes: envs, limitOverrides: lo, updatedAt: Date.now(), by: me.uid }).catch(saveFail);
    closeSheets(); toast('Envelopes saved for ' + label(cur, true)); return;
  }
  // Solo budget, current or past month: moving money between envelopes is free; raising the total spending budget uses one override.
  if (!partnerIds().length) {
    const spendSum = list => list.filter(e => e.type !== 'save' && !isSave(e)).reduce((a, e) => a + (+e.limit || 0), 0);
    const before = spendSum(prev.envelopes), after = spendSum(envs), rise = after - before;
    let newLo = lo;
    if (rise > 0) {
      const r = rules(), left = overridesLeft(cur), reason = $('#plan-reason').value.trim();
      if (!left) return fail(`This raises your spending budget by ${fmt(rise)}, and no emergency overrides are left this month. Lower another envelope by the same amount instead.`);
      if (rise > r.overrideCap) return fail(`This raises your spending budget by ${fmt(rise)}, more than the ${fmt(r.overrideCap)} an override allows. Lower another envelope to make up the difference.`);
      if (!reason) return fail('Add a reason for raising your spending budget.');
      newLo = [...lo, { from: before, to: after, reason, by: me.uid, at: Date.now() }];
    }
    setDoc(monthRef, { salary, envelopes: envs, limitOverrides: newLo, updatedAt: Date.now(), by: me.uid }).catch(saveFail);
    closeSheets(); toast(rise > 0 ? `Saved. Spending budget raised by ${fmt(rise)} using an emergency override.` : 'Envelopes saved for ' + label(cur, true)); return;
  }
  // Increases become a request; everything else applies now.
  const prevById = Object.fromEntries(prev.envelopes.map(e => [e.id, e]));
  const changes = [];
  const applied = envs.flatMap(e => {
    const isNew = !prevById[e.id], from = isNew ? 0 : (+prevById[e.id].limit || 0);
    // Only spending increases need approval; raising a savings target applies at once.
    // A new spending envelope stays out of the list until it is approved.
    if (e.limit > from && e.type !== 'save') { changes.push({ envelopeId: e.id, name: e.name, from, to: e.limit, ...(isNew ? { isNew: true, type: 'spend' } : {}) }); return isNew ? [] : [{ ...e, limit: from }]; }
    return [e];
  });
  const batch = writeBatch(fs);
  batch.set(monthRef, { salary, envelopes: applied, limitOverrides: lo, updatedAt: Date.now(), by: me.uid });
  // One request per envelope, so the partner can approve or decline each separately.
  const reason = $('#plan-reason').value.trim(), now = Date.now();
  changes.forEach((c, i) => batch.set(doc(collection(fs, 'households', hid, 'requests')), {
    month: cur, changes: [c], reason, status: 'pending', requestedBy: me.uid, requestedAt: now + i
  }));
  batch.commit().catch(saveFail);
  closeSheets();
  toast(changes.length
    ? `Saved. ${changes.length === 1 ? 'The increase is' : changes.length + ' increases are'} waiting for ${partnerLabel()} to approve.`
    : 'Envelopes saved for ' + label(cur, true));
});

/* ---------- household rules ---------- */
const DEFAULT_RULES = { miscThreshold: 500, overridesPerMonth: 2, overrideCap: 5000, fdRate: 6.25, reserveGoal: 6, savingsGoal: 40 };
// A solo user's increase to the override rules waits until next month (rulesNext), so it can't be used to escape this month's limits.
const rules = () => {
  const base = { ...DEFAULT_RULES, ...((household && household.rules) || {}) }, nx = household && household.rulesNext;
  if (nx && nx.from && THIS >= nx.from) { for (const k of ['overridesPerMonth', 'overrideCap', 'savingsGoal']) if (nx[k] != null) base[k] = nx[k]; }
  return base;
};
const RULE_NAMES = { overridesPerMonth: 'Emergency overrides per month', overrideCap: 'Largest single override', savingsGoal: 'Savings goal' };
function fmtRule(c, v) { return c.kind === 'rule' && c.key === 'overridesPerMonth' ? String(v) : c.kind === 'rule' && c.key === 'savingsGoal' ? v + '% of income' : fmt(v); }
// Overrides used in a month: over-limit spends plus mid-month limit raises (solo budgets).
const overridesUsed = k => txns.filter(x => x.month === k && x.override).length + ((months[k] && months[k].limitOverrides) || []).length;
const overridesLeft = k => Math.max(0, rules().overridesPerMonth - overridesUsed(k));

function fillRules() {
  const r = rules();
  $('#r-misc').value = r.miscThreshold; $('#r-ovr').value = r.overridesPerMonth; $('#r-cap').value = r.overrideCap; $('#r-fd').value = r.fdRate; $('#r-goal').value = r.reserveGoal; $('#r-save').value = r.savingsGoal;
  $('#rulesNote').textContent = partnerIds().length
    ? `Raising the number or size of overrides, or changing the savings goal, needs ${partnerLabel()}’s approval. Lowering the overrides applies at once.`
    : 'An emergency override lets one spend go over an envelope’s limit, or raises a limit mid-month, with a reason. When none are left, limits stay as they are until next month. Raising these two numbers, or lowering the savings goal, takes effect from next month; the other way applies at once.';
  const nx = household && household.rulesNext;
  if (!partnerIds().length && nx && nx.from > THIS) $('#rulesNote').textContent += ` Changes waiting for ${label(nx.from)}: ${nx.overridesPerMonth} overrides a month, up to ${fmt(nx.overrideCap)} each${nx.savingsGoal != null ? `, savings goal ${nx.savingsGoal}%` : ''}.`;
  msg($('#rulesMsg'), '');
}
$('#saveRules').addEventListener('click', () => {
  const cur0 = rules(), m = $('#rulesMsg');
  const next = { miscThreshold: Math.round(+$('#r-misc').value), overridesPerMonth: Math.round(+$('#r-ovr').value), overrideCap: Math.round(+$('#r-cap').value), fdRate: Math.round(+$('#r-fd').value * 100) / 100, reserveGoal: Math.round(+$('#r-goal').value), savingsGoal: Math.round(+$('#r-save').value) };
  if (!(next.savingsGoal >= 0 && next.savingsGoal <= 90)) return msg(m, 'Set the savings goal between 0 and 90% of income.');
  if (!(next.reserveGoal >= 1 && next.reserveGoal <= 24)) return msg(m, 'Set the Reserve goal between 1 and 24 months.');
  if (!(next.fdRate > 0 && next.fdRate < 20)) return msg(m, 'Enter an FD rate between 0 and 20%.');
  if (!(next.miscThreshold >= 0) || !(next.overridesPerMonth >= 0 && next.overridesPerMonth <= 10) || !(next.overrideCap >= 0)) return msg(m, 'Use whole numbers. Overrides can be 0 to 10 a month.');
  const direct = { 'rules.miscThreshold': next.miscThreshold, 'rules.fdRate': next.fdRate, 'rules.reserveGoal': next.reserveGoal, 'rules.overridesPerMonth': cur0.overridesPerMonth, 'rules.overrideCap': cur0.overrideCap, 'rules.savingsGoal': cur0.savingsGoal, rulesNext: null }, changes = [];
  let later = false;
  for (const k of ['overridesPerMonth', 'overrideCap']) {
    if (next[k] > cur0[k] && partnerIds().length) changes.push({ kind: 'rule', key: k, name: RULE_NAMES[k], from: cur0[k], to: next[k] });
    else if (next[k] > cur0[k]) later = true; // solo: increases wait until next month
    else direct['rules.' + k] = next[k];
  }
  // The savings goal is agreed together: any change needs the partner. Solo, lowering it waits until next month.
  if (next.savingsGoal !== cur0.savingsGoal) {
    if (partnerIds().length) changes.push({ kind: 'rule', key: 'savingsGoal', name: RULE_NAMES.savingsGoal, from: cur0.savingsGoal, to: next.savingsGoal });
    else if (next.savingsGoal < cur0.savingsGoal) later = true;
    else direct['rules.savingsGoal'] = next.savingsGoal;
  }
  if (later) direct.rulesNext = { overridesPerMonth: Math.max(next.overridesPerMonth, 0), overrideCap: Math.max(next.overrideCap, 0), savingsGoal: next.savingsGoal, from: shiftKey(THIS, 1) };
  const batch = writeBatch(fs);
  batch.update(hhRef(), direct);
  const now = Date.now();
  changes.forEach((c, i) => batch.set(doc(collection(fs, 'households', hid, 'requests')), { month: THIS, changes: [c], reason: '', status: 'pending', requestedBy: me.uid, requestedAt: now + i }));
  batch.commit().catch(x => { console.error(x); msg(m, 'Could not save the rules. Try again.'); });
  msg(m, changes.length ? `Saved. ${changes.length > 1 ? 'The changes are' : changes[0].key === 'savingsGoal' ? 'The new savings goal is' : 'The override increase is'} waiting for ${partnerLabel()} to approve.` : later ? `Saved. The change starts from ${label(shiftKey(THIS, 1))}.` : 'Rules saved.', true);
});

/* ---------- Scan & Pay ---------- */
const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const isAndroid = /Android/i.test(navigator.userAgent);
const IOS_APPS = [
  { name: 'Google Pay', prefix: 'tez://upi/pay?' },
  { name: 'PhonePe', prefix: 'phonepe://pay?' },
  { name: 'Paytm', prefix: 'paytmmp://upi/pay?' },
];
const PENDING_KEY = 'envelopes.pendingPayment';
let pay = null, scanStream = null, scanTimer = null;

function parseUPI(text) {
  text = String(text || '').trim();
  if (!/^upi:\/\/pay\?/i.test(text)) return null;
  const q = new URLSearchParams(text.slice(text.indexOf('?') + 1));
  const pa = (q.get('pa') || '').trim();
  if (!/^[\w.\-]{2,256}@[\w.\-]{2,64}$/.test(pa)) return null;
  const am = parseFloat(q.get('am') || '');
  return { pa, pn: (q.get('pn') || '').trim(), am: am > 0 ? am : 0, params: q };
}
const payeeKey = pa => pa.toLowerCase().replace(/[^a-z0-9._@-]/g, '_');

let payPreset = null;
function openPay(preset) {
  if (!months[THIS]) { cur = THIS; render(); toast('Set up this month’s envelopes first.'); return; }
  cur = THIS; render();
  payPreset = preset && preset.envId ? preset : null;
  pay = null; $('#pay-vpa').value = ''; $('#pay-pn').value = ''; msg($('#scanMsg'), '');
  const e = payPreset && stats(cur).env.find(x => x.id === payPreset.envId);
  $('#scanTitle').textContent = e ? `Pay ${fmt(payPreset.amount)} from ${e.name}` : 'Scan & Pay';
  showPayStep('scan'); openSheet('paySheet'); startScan();
}
function showPayStep(step) { $('#pay-scan').hidden = step !== 'scan'; $('#pay-details').hidden = step !== 'details'; }

async function startScan() {
  const v = $('#scanVideo'), m = $('#scanMsg');
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) { $('#scanBox').hidden = true; return msg(m, 'The camera isn’t available here. Upload a photo of the QR, or enter the UPI ID.'); }
  $('#scanBox').hidden = false;
  try {
    scanStream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' }, audio: false });
    if ($('#paySheet').hidden) { stopScan(); return; }
    v.srcObject = scanStream; await v.play();
    const det = 'BarcodeDetector' in window ? new BarcodeDetector({ formats: ['qr_code'] }) : null;
    const c = document.createElement('canvas'), ctx = c.getContext('2d', { willReadFrequently: true });
    const tick = async () => {
      if (!scanStream) return;
      if (v.readyState >= 2 && v.videoWidth) {
        let text = null;
        try {
          if (det) { const r = await det.detect(v); if (r[0]) text = r[0].rawValue; }
          else if (window.jsQR) {
            const s = Math.min(1, 640 / v.videoWidth); c.width = v.videoWidth * s; c.height = v.videoHeight * s;
            ctx.drawImage(v, 0, 0, c.width, c.height);
            const r = jsQR(ctx.getImageData(0, 0, c.width, c.height).data, c.width, c.height, { inversionAttempts: 'dontInvert' });
            if (r) text = r.data;
          }
        } catch { /* keep scanning */ }
        if (text) { const p = parseUPI(text); if (p) { stopScan(); gotPayee(p); return; } msg(m, 'That QR isn’t a UPI payment code.'); }
      }
      scanTimer = setTimeout(tick, 250);
    };
    tick();
  } catch { $('#scanBox').hidden = true; msg(m, 'Camera access was refused. Upload a photo of the QR, or enter the UPI ID.'); }
}
function stopScan() { clearTimeout(scanTimer); if (scanStream) { scanStream.getTracks().forEach(t => t.stop()); scanStream = null; } }

$('#qrFile').addEventListener('change', async ev => {
  const f = ev.target.files && ev.target.files[0]; ev.target.value = ''; if (!f) return;
  const m = $('#scanMsg');
  try {
    const bmp = await createImageBitmap(f);
    const s = Math.min(1, 1200 / Math.max(bmp.width, bmp.height));
    const c = document.createElement('canvas'); c.width = bmp.width * s; c.height = bmp.height * s;
    const ctx = c.getContext('2d'); ctx.drawImage(bmp, 0, 0, c.width, c.height);
    let text = null;
    if ('BarcodeDetector' in window) { const r = await new BarcodeDetector({ formats: ['qr_code'] }).detect(c); if (r[0]) text = r[0].rawValue; }
    if (!text && window.jsQR) { const r = jsQR(ctx.getImageData(0, 0, c.width, c.height).data, c.width, c.height); if (r) text = r.data; }
    const p = text && parseUPI(text);
    if (p) { stopScan(); gotPayee(p); } else msg(m, text ? 'That QR isn’t a UPI payment code.' : 'No QR code found in that photo. Try a closer, sharper photo.');
  } catch { msg(m, 'Couldn’t read that photo. Try another one.'); }
});
$('#pay-manual').addEventListener('click', () => {
  const pa = $('#pay-vpa').value.trim(), pn = $('#pay-pn').value.trim();
  const p = parseUPI('upi://pay?pa=' + encodeURIComponent(pa) + (pn ? '&pn=' + encodeURIComponent(pn) : ''));
  if (!p) return msg($('#scanMsg'), 'Enter a UPI ID like name@okhdfcbank.');
  stopScan(); gotPayee(p);
});

function gotPayee(p) {
  pay = { ...p, fixedAmount: p.am > 0, envId: null, picked: false, showList: false };
  $('#payTo').textContent = p.pn || p.pa;
  $('#payVpa').textContent = p.pn ? p.pa : '';
  const a = $('#pay-amount'); a.value = p.am || ''; a.readOnly = pay.fixedAmount;
  $('#pay-note').value = ''; $('#pay-reason').value = '';
  if (payPreset) {
    // Came from an envelope: keep that envelope, and the amount unless the QR fixes its own.
    pay.envId = payPreset.envId; pay.picked = true;
    if (!pay.fixedAmount) a.value = payPreset.amount;
    $('#pay-note').value = payPreset.note || '';
    if (pay.fixedAmount && Math.abs(p.am - payPreset.amount) > 0.009) toast(`This QR asks for ${fmt(p.am)}, not ${fmt(payPreset.amount)}.`);
  }
  showPayStep('details'); renderPay();
  if (!pay.fixedAmount) setTimeout(() => a.focus(), 60);
}

function autoEnvelope(amt) {
  const s = stats(cur), r = rules();
  const misc = s.env.find(e => /^misc/i.test(e.name.trim()));
  if (amt > 0 && amt < r.miscThreshold && misc) return { id: misc.id, why: `Under ${fmt(r.miscThreshold)}, so it goes to ${misc.name}.` };
  const mem = payees[payeeKey(pay.pa)];
  if (mem && s.env.some(e => e.id === mem.envelopeId)) return { id: mem.envelopeId, why: `Used for ${pay.pn || pay.pa} last time.` };
  return null;
}

function renderPay() {
  if (!pay) return;
  const s = stats(cur), r = rules(), amt = parseFloat($('#pay-amount').value) || 0;
  let why = '';
  if (!pay.picked) { const a = autoEnvelope(amt); pay.envId = a ? a.id : null; why = a ? a.why : ''; }
  // With an envelope chosen, collapse the list to one line; "Change" (or no choice) shows the tiles.
  const chosen = s.env.find(x => x.id === pay.envId), showList = !chosen || pay.showList;
  $('#pay-chosen').hidden = !chosen || pay.showList;
  $('#pay-pickhint').hidden = !!chosen;
  $('#pay-envs').hidden = !showList;
  if (chosen) {
    const left = (+chosen.limit || 0) - (s.byEnv[chosen.id] || 0);
    $('#pay-chosen-name').textContent = chosen.name;
    $('#pay-chosen').style.setProperty('--c', envColor(s, chosen));
    const l = $('#pay-chosen-left');
    if (isSave(chosen)) { l.textContent = left > 0 ? `${fmt(left)} still to save` : 'Monthly target reached'; l.classList.remove('neg'); }
    else { l.textContent = left < 0 ? `${fmt(-left)} over` : `${fmt(left)} left`; l.classList.toggle('neg', left < 0); }
    $('#pay-why').textContent = pay.picked ? '' : why;
  }
  if (showList) $('#pay-envs').innerHTML = envTiles(s, pay.envId);
  showEnvTxns($('#pay-txns'), s, chosen && !pay.showList ? chosen : null);

  const e = s.env.find(x => x.id === pay.envId), warn = $('#pay-warn');
  pay.needOverride = false; pay.blocked = false; warn.hidden = true; $('#f-pay-reason').hidden = true; $('#pay-raise').hidden = true;
  if (e && amt > 0 && !isSave(e)) { // paying more into savings is never "overspending"
    const left = (+e.limit || 0) - (s.byEnv[e.id] || 0), over = amt - Math.max(left, 0);
    if (over > 0) {
      const remain = overridesLeft(cur);
      warn.hidden = false;
      if (remain > 0 && over <= r.overrideCap) {
        pay.needOverride = true;
        warn.innerHTML = `This takes <b>${esc(e.name)}</b> over its limit by <b>${fmt(over)}</b>. You can use an emergency override: ${remain} of ${r.overridesPerMonth} left this month${partnerIds().length ? ', and ' + esc(partnerLabel()) + ' will see the reason' : ''}.`;
        $('#f-pay-reason').hidden = false;
      } else {
        pay.blocked = true;
        warn.innerHTML = `This takes <b>${esc(e.name)}</b> over its limit by <b>${fmt(over)}</b>. ${remain ? `That’s more than the ${fmt(r.overrideCap)} override limit.` : 'No emergency overrides are left this month.'} ${partnerIds().length ? 'Pick another envelope, or ask ' + esc(partnerLabel()) + ' to raise the limit first.' : 'Pick another envelope, or move money into this one from another envelope.'}`;
        $('#pay-raise').hidden = false;
      }
    }
  }
  const reasonOk = !pay.needOverride || $('#pay-reason').value.trim().length > 0;
  const ready = amt > 0 && !!e && !pay.blocked && reasonOk;
  renderPayApps(ready, amt);
}

function upiQuery(amt) {
  const q = new URLSearchParams(pay.params.toString());
  q.set('pa', pay.pa); if (pay.pn) q.set('pn', pay.pn);
  if (!pay.fixedAmount) q.set('am', amt.toFixed(2));
  q.set('cu', 'INR');
  // Privacy: the user's own note stays in SpendWise. Only what the payee's QR already carried
  // (payee, amount, the merchant's own reference) is passed to the UPI app.
  return [...q].map(([k, v]) => k + '=' + encodeURIComponent(v).replace(/%40/g, '@')).join('&');
}

function renderPayApps(ready, amt) {
  const box = $('#pay-apps'); let h = '';
  if (isAndroid) h = `<button class="btn primary" data-app="upi" ${ready ? '' : 'disabled'}>Pay ${amt > 0 ? fmt(amt) : ''} with a UPI app</button><p class="quiet">Your phone will list the UPI apps you have installed.</p>`;
  else if (isIOS) h = `<p class="quiet">Pay ${amt > 0 ? fmt(amt) : ''} with:</p><div class="row">${IOS_APPS.map((a, i) => `<button class="btn ${i ? '' : 'primary'}" data-app="ios-${i}" ${ready ? '' : 'disabled'}>${a.name}</button>`).join('')}</div><p class="quiet">If nothing opens, that app isn’t installed. Try another.</p>`;
  else h = `<p class="quiet">Open this app on your phone to pay through a UPI app. On a computer you can still log the payment after paying another way.</p>`;
  h += `<button class="link" data-app="other" ${ready ? '' : 'disabled'}>I paid another way, just log it</button>`;
  box.innerHTML = h;
}

$('#pay-envs').addEventListener('click', ev => {
  const b = ev.target.closest('[data-pick]'); if (!b) return;
  const deselect = pay.envId === b.dataset.pick; // tap the selected one again to deselect
  pay.envId = deselect ? null : b.dataset.pick;
  pay.picked = true; pay.showList = deselect; renderPay();
  if (!deselect) revealActions('#pay-actions');
});
$('#pay-change').addEventListener('click', () => { pay.showList = true; renderPay(); });
// Bring the pay buttons into view after choosing, without the user hunting for them.
function revealActions(sel) { setTimeout(() => { const el = $(sel); if (el) el.scrollIntoView({ behavior: 'smooth', block: 'end' }); }, 50); }
$('#pay-amount').addEventListener('input', renderPay);
$('#pay-reason').addEventListener('input', renderPay);
$('#pay-back').addEventListener('click', () => { pay = null; showPayStep('scan'); startScan(); });
$('#pay-raise').addEventListener('click', () => { closeSheets(); openPlan('edit'); });
$('#pay-apps').addEventListener('click', ev => {
  const b = ev.target.closest('[data-app]'); if (!b || b.disabled) return;
  const s = stats(cur), e = s.env.find(x => x.id === pay.envId), amt = parseFloat($('#pay-amount').value) || 0;
  if (!e || !(amt > 0)) return;
  const pending = {
    hid, month: cur, date: todayISO(), amount: Math.round(amt * 100) / 100, envelopeId: e.id, envelopeName: e.name,
    note: $('#pay-note').value.trim(), payeeVpa: pay.pa, payeeName: pay.pn || pay.pa,
    override: !!pay.needOverride, overrideReason: pay.needOverride ? $('#pay-reason').value.trim() : '', at: Date.now(),
  };
  if (b.dataset.app === 'other') { logPayment(pending); closeSheets(); return; }
  try { localStorage.setItem(PENDING_KEY, JSON.stringify(pending)); } catch { /* confirm sheet still shows below */ }
  const qs = upiQuery(amt);
  const url = b.dataset.app === 'upi' ? 'upi://pay?' + qs : IOS_APPS[+b.dataset.app.split('-')[1]].prefix + qs;
  showConfirm(pending);
  window.location.href = url;
});

function readPending() { try { return JSON.parse(localStorage.getItem(PENDING_KEY) || 'null'); } catch { return null; } }
function clearPending() { try { localStorage.removeItem(PENDING_KEY); } catch { /* ignore */ } }
function checkPending() {
  const p = readPending();
  if (!p || !hid || p.hid !== hid || !$('#confirmSheet').hidden) return;
  if (Date.now() - p.at > 6 * 3600e3) { clearPending(); return; }
  showConfirm(p);
}
function showConfirm(p) {
  stopScan(); for (const id of ['addSheet', 'planSheet', 'acctSheet', 'paySheet']) $('#' + id).hidden = true;
  $('#confirmText').textContent = `Did your ${fmt(p.amount)} payment to ${p.payeeName} go through?`;
  $('#confirmSub').textContent = `It will be logged under ${p.envelopeName}${p.override ? ' as an emergency override' : ''}.`;
  $('#confirmSheet').dataset.p = JSON.stringify(p);
  pushSheetEntry(); $('#backdrop').hidden = false; $('#confirmSheet').hidden = false;
}
$('#confirmYes').addEventListener('click', () => { const p = JSON.parse($('#confirmSheet').dataset.p || 'null'); clearPending(); closeSheets(); if (p) logPayment(p); });
$('#confirmNo').addEventListener('click', () => { clearPending(); closeSheets(); toast('Nothing logged.'); });

function logPayment(p) {
  setDoc(doc(collection(fs, 'households', hid, 'txns')), {
    month: p.month, envelopeId: p.envelopeId, envelopeName: p.envelopeName, amount: p.amount, note: p.note, date: p.date,
    payeeName: p.payeeName, payeeVpa: p.payeeVpa, via: 'upi', override: p.override, overrideReason: p.overrideReason, by: me.uid, at: Date.now(),
  }).catch(x => { console.error(x); toast('That payment could not be logged. Add it with “Log spend”.'); });
  if (p.payeeVpa) setDoc(doc(fs, 'households', hid, 'payees', payeeKey(p.payeeVpa)), { vpa: p.payeeVpa, name: p.payeeName, envelopeId: p.envelopeId, at: Date.now() }).catch(() => {});
  const s = stats(p.month), e = s.env.find(x => x.id === p.envelopeId);
  const left = e ? (+e.limit || 0) - ((s.byEnv[e.id] || 0) + p.amount) : 0;
  toast(p.override ? `Logged as an emergency override on ${p.envelopeName}.` : `Logged. ${fmt(left)} left in ${p.envelopeName}.`);
}
document.addEventListener('visibilitychange', () => { if (!document.hidden) setTimeout(checkPending, 300); });

/* ---------- edit a logged entry ---------- */
// Own entries from the last 24 hours can be fixed directly. Older ones, or a partner's, need their approval.
const editNeedsOk = x => partnerIds().length > 0 && (x.by !== me.uid || !x.at || Date.now() - x.at > 24 * 3600e3);
let editTx = null, delArmed = false;
function openEdit(id) {
  const x = txns.find(t => t.id === id); if (!x) return;
  editTx = x; delArmed = false;
  const s = stats(x.month), known = s.env.some(e => e.id === x.envelopeId);
  $('#ed-env').innerHTML = s.env.map(e => `<option value="${esc(e.id)}"${e.id === x.envelopeId ? ' selected' : ''}>${esc(e.name)}${isSave(e) ? ' (saving)' : ''}</option>`).join('')
    + (known ? '' : `<option value="${esc(x.envelopeId)}" selected>${esc(x.envelopeName || 'Removed envelope')}</option>`);
  $('#ed-amount').value = x.amount; $('#ed-note').value = x.note || ''; $('#ed-reason').value = ''; $('#ed-past').checked = false;
  const d = $('#ed-date'); d.min = x.month + '-01'; d.max = x.month + '-' + pad(daysIn(x.month)); d.value = x.date;
  $('#ed-meta').textContent = [label(x.month, true), 'added by ' + whoName(x.by), x.via === 'upi' ? 'paid by UPI' : '', x.payeeName || ''].filter(Boolean).join(' · ');
  const need = editNeedsOk(x);
  $('#ed-ok').hidden = !need; $('#f-ed-reason').hidden = !need;
  if (need) $('#ed-ok').textContent = `Changes to this entry need ${partnerLabel()}’s approval, because ${x.by !== me.uid ? 'they added it' : 'it’s more than a day old'}.`;
  $('#ed-save').textContent = need ? 'Send for approval' : 'Save changes';
  $('#ed-del').textContent = 'Delete entry'; $('#ed-del').classList.remove('arm');
  msg($('#ed-err'), ''); renderEdit(); openSheet('editSheet');
}
function renderEdit() {
  const e = stats(editTx.month).env.find(v => v.id === $('#ed-env').value);
  $('#f-ed-past').hidden = !isSave(e);
}
$('#ed-env').addEventListener('change', renderEdit);
function sendTxnRequest(x, action, before, after) {
  setDoc(doc(collection(fs, 'households', hid, 'requests')), {
    month: x.month, reason: $('#ed-reason').value.trim(), status: 'pending', requestedBy: me.uid, requestedAt: Date.now(),
    changes: [{ kind: 'txn', action, txnId: x.id, name: before.envelopeName || 'Entry', from: before.amount, to: after ? after.amount : 0, before, after: after || null }],
  }).catch(err => { console.error(err); toast('The request could not be sent. Try again.'); });
}
$('#ed-save').addEventListener('click', () => {
  const x = editTx, err = $('#ed-err'), s = stats(x.month);
  const amt = Math.round((parseFloat($('#ed-amount').value) || 0) * 100) / 100, envId = $('#ed-env').value, date = $('#ed-date').value;
  const e = s.env.find(v => v.id === envId);
  if (!(amt > 0)) return msg(err, 'Enter an amount above zero.');
  if (!date || !date.startsWith(x.month)) return msg(err, 'Pick a date in ' + label(x.month) + '.');
  const toPast = isSave(e) && $('#ed-past').checked;
  const before = { amount: x.amount, envelopeId: x.envelopeId, envelopeName: x.envelopeName || '', note: x.note || '', date: x.date };
  const after = { amount: amt, envelopeId: envId, envelopeName: e ? e.name : (x.envelopeName || ''), note: $('#ed-note').value.trim(), date };
  const action = toPast ? 'toOpening' : 'edit';
  if (!toPast && JSON.stringify(before) === JSON.stringify(after)) { closeSheets(); return; }
  if (editNeedsOk(x)) { sendTxnRequest(x, action, before, after); closeSheets(); toast(`Sent to ${partnerLabel()} for approval.`); return; }
  const batch = writeBatch(fs); applyTxnChange(batch, x.id, action, after);
  batch.commit().catch(e2 => { console.error(e2); toast('The change could not be saved. Try again.'); });
  closeSheets(); toast(toPast ? `Moved to ${after.envelopeName}’s saved-to-date total. This month is unchanged.` : 'Entry updated');
});
$('#ed-del').addEventListener('click', () => {
  const x = editTx, btn = $('#ed-del');
  if (!delArmed) { delArmed = true; btn.textContent = 'Tap again to delete'; btn.classList.add('arm'); return; }
  const before = { amount: x.amount, envelopeId: x.envelopeId, envelopeName: x.envelopeName || '', note: x.note || '', date: x.date };
  if (editNeedsOk(x)) { sendTxnRequest(x, 'delete', before, null); closeSheets(); toast(`Delete request sent to ${partnerLabel()}.`); return; }
  deleteDoc(doc(fs, 'households', hid, 'txns', x.id)).catch(() => toast('Could not delete. Try again.'));
  closeSheets(); toast('Entry deleted');
});

/* ---------- fixed-term plans (chit funds, RDs) ---------- */
// x per month for n months, then a payout M on the due date.
// Return is the annual rate at which those instalments grow to M (XIRR for evenly spaced flows):
// solve  Σ_{m=1..n} x·(1+r)^m = M  for the monthly r, then annualise.
function planIrr(x, n, M) {
  const fv = r => { let s = 0; for (let m = 1; m <= n; m++) s += x * Math.pow(1 + r, m); return s; };
  let lo = -0.5, hi = 1;
  for (let i = 0; i < 200; i++) { const mid = (lo + hi) / 2; if (fv(mid) > M) hi = mid; else lo = mid; }
  return Math.pow(1 + (lo + hi) / 2, 12) - 1;
}
// What the same instalments would grow to in a bank deposit quoting `pct` % a year, compounded quarterly.
function depositValue(x, n, pct) {
  const i = Math.pow(1 + pct / 400, 4 / 12) - 1;
  let s = 0; for (let m = 1; m <= n; m++) s += x * Math.pow(1 + i, m); return s;
}
const fdEffective = pct => Math.pow(1 + pct / 400, 4) - 1;
function planInfo(e) {
  const f = household && household.funds && household.funds[e.id], p = f && f.plan;
  if (!p || !(+p.inst > 0) || !(+p.n > 0)) return null;
  const n = Math.round(+p.n), x = +p.inst, M = +p.maturity || 0, name = e.name.trim().toLowerCase();
  // Instalments paid = those paid before the app + each month a payment was logged into this envelope.
  const monthsInApp = new Set(txns.filter(t => t.amount > 0 && (t.envelopeId === e.id || (t.envelopeName || '').trim().toLowerCase() === name)).map(t => t.month)).size;
  const paid = Math.min(n, Math.round(+p.paidBefore || 0) + monthsInApp), left = n - paid;
  const fd = rules().fdRate;
  return { n, x, M, paid, left, toInvest: left * x, due: p.due || '', irr: M > 0 ? planIrr(x, n, M) : null, fd, fdEff: fdEffective(fd), fdValue: depositValue(x, n, fd) };
}
const pct1 = v => (v * 100).toFixed(1) + '%';
const fmtDate = d => d ? new Date(d + 'T00:00:00').toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }) : '';
function planHTML(e) {
  const p = planInfo(e); if (!p) return '';
  let h = `<span class="plan">
    <span class="sublabel">Whole plan</span>
    <span>Instalments <b>${p.paid} of ${p.n}</b> paid · ${p.left} left</span>
    <span>Still to invest until the end <b>${fmt(p.toInvest)}</b></span>`;
  if (p.M > 0) h += `<span>You get <b>${fmt(p.M)}</b>${p.due ? ' on ' + fmtDate(p.due) : ''}</span>`;
  if (p.irr != null) {
    const better = p.irr >= p.fdEff;
    h += `<span class="ret ${better ? 'good' : 'bad'}">Return ≈ <b>${pct1(p.irr)}</b> a year (XIRR) vs FD ${p.fd}%<br><small>Same instalments in an FD/RD: ≈ ${fmt(p.fdValue)} · ${better ? 'this plan gives ' + fmt(p.M - p.fdValue) + ' more' : 'an FD gives ' + fmt(p.fdValue - p.M) + ' more'}</small></span>`;
  }
  return h + '</span>';
}

/* ---------- loans, net worth, tax tracker, streaks ---------- */
const LOAN_RE = /loan|\bemi\b/i;
// What's still owed on a loan at the end of month k: starts from the amount entered, then each logged EMI
// pays the month's interest first and the rest reduces the loan; a prepayment from Reserve reduces it fully.
function loanOutstanding(id, k) {
  const L = household && household.loans && household.loans[id]; if (!L || !(+L.outstanding > 0)) return 0;
  const name = (L.name || '').trim().toLowerCase(), r = (+L.rate || 0) / 1200, setAt = +L.setAt || 0;
  const pays = [
    ...txns.filter(t => !t.fromReserve && (t.envelopeId === id || (t.envelopeName || '').trim().toLowerCase() === name) && (t.at || 0) > setAt && t.month <= k).map(t => ({ at: t.at, amt: t.amount, emi: true })),
    ...moves.filter(m => m.kind === 'prepay' && m.loanId === id && (m.at || 0) > setAt && m.month <= k).map(m => ({ at: m.at, amt: m.amount, emi: false })),
  ].sort((a, b) => a.at - b.at);
  let o = +L.outstanding;
  for (const p of pays) o = Math.max(0, p.emi ? o - (p.amt - o * r) : o - p.amt);
  return o;
}
const loansTotal = k => Object.keys((household && household.loans) || {}).reduce((a, id) => a + loanOutstanding(id, k), 0);
// Savings and investments at amount put in (not market value), at the end of month k.
function fundsAt(k) {
  const seen = new Map();
  for (const key of Object.keys(months)) for (const e of months[key].envelopes || []) if (isSave(e)) { const n = e.name.trim().toLowerCase(); if (!seen.has(n)) seen.set(n, new Set()); seen.get(n).add(e.id); }
  let total = 0;
  for (const [n, ids] of seen) {
    for (const id of ids) { const f = household && household.funds && household.funds[id]; if (f) { total += +f.opening || 0; break; } }
    total += sumAmt(txns.filter(t => t.month <= k && (ids.has(t.envelopeId) || (t.envelopeName || '').trim().toLowerCase() === n)));
  }
  return total;
}
function netWorthAt(k) { const res = bankEstimate(k), fu = fundsAt(k), lo = loansTotal(k); return { res, fu, lo, nw: res + fu - lo }; }

function netWorthHTML() {
  const n = netWorthAt(THIS);
  return `<section class="panel"><div class="sechead"><h2>Net worth</h2><button class="link" data-act="funds">Savings &amp; loans</button></div>
    <div class="nwbig ${n.nw < 0 ? 'neg' : ''}">${n.nw < 0 ? '−' : ''}${fmt(Math.abs(n.nw))}</div>
    <div class="passbook">
      <div class="pb"><span>Reserve (bank estimate)</span><b>${fmt(n.res)}</b></div>
      <div class="pb"><span>Savings &amp; investments (amount put in)</span><b class="pos">+ ${fmt(n.fu)}</b></div>
      <div class="pb"><span>Loans still owed</span><b class="neg">− ${fmt(n.lo)}</b></div>
    </div>
    <div id="nwChart" class="chart"></div>
    <p class="quiet small">${hasBankMatch() ? '' : 'Set your bank balance under Reserve for an accurate figure. '}Investments are counted at the amount you put in, not today’s market value. Add what you owe on each loan in “Savings &amp; loans”.</p></section>`;
}
function nwChart(el) {
  const keys = allKeys().filter(k => k <= THIS).slice(-12); if (keys.length < 2) { el.innerHTML = '<p class="quiet">The trend appears after two months.</p>'; el.style.minHeight = '0'; return; }
  const vals = keys.map(k => netWorthAt(k).nw);
  const W = Math.max(260, el.clientWidth), H = 170, pL = 52, pR = 14, pT = 14, pB = 24, iw = W - pL - pR, ih = H - pT - pB;
  const lo = Math.min(0, ...vals), hi = Math.max(1, ...vals), { step } = nice(hi - lo || 1, 4);
  const bot = Math.floor(lo / step) * step, top = Math.ceil(hi / step) * step;
  const x = i => pL + (keys.length === 1 ? iw / 2 : i / (keys.length - 1) * iw), y = v => pT + ih - (v - bot) / (top - bot || 1) * ih;
  let svg = `<svg viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-label="Net worth by month">`;
  for (let v = bot; v <= top + 1e-6; v += step) svg += `<line class="grid" x1="${pL}" x2="${W - pR}" y1="${y(v)}" y2="${y(v)}"/><text class="ax" x="${pL - 6}" y="${y(v) + 4}" text-anchor="end">${v < 0 ? '−' : ''}${short(Math.abs(v))}</text>`;
  let path = ''; vals.forEach((v, i) => { path += (i ? ' L' : 'M') + x(i) + ',' + y(v); });
  svg += `<path class="line" d="${path}"/>`;
  vals.forEach((v, i) => { svg += `<circle class="dot" cx="${x(i)}" cy="${y(v)}" r="3.5"><title>${label(keys[i], true)}: ${fmt(v)}</title></circle>`; if (i === 0 || i === keys.length - 1 || keys.length <= 6) svg += `<text class="ax" x="${x(i)}" y="${H - 6}" text-anchor="middle">${monShort(keys[i])}</text>`; });
  el.innerHTML = svg + '</svg>';
}

// Tax-saving tracker under the Income-tax Act, 2025 (old tax regime only). Limits per tax year (April–March).
const TAX_SECTIONS = [
  { key: '123', name: 'Section 123 (old 80C): PPF, ELSS, life insurance, tax-saver FD, Sukanya, NSC', limit: 150000, re: /ppf|elss|tax ?saver|\bnsc\b|sukanya|\bssy\b|\blic\b|life ?ins|term ?(plan|ins)|\bvpf\b|\bulip\b/i },
  { key: '124', name: 'Section 124(3) (old 80CCD(1B)): your own NPS, extra', limit: 50000, re: /\bnps\b/i },
  { key: '126', name: 'Section 126 (old 80D): health insurance for you and family', limit: 25000, re: /health ?ins|mediclaim|medical ?ins|star ?health|care ?health|niva|health ?policy/i },
];
const taxYearOf = k => { const [y, m] = k.split('-').map(Number); const start = m >= 4 ? y : y - 1; return { start, from: `${start}-04`, to: `${start + 1}-03`, label: `${start}-${String(start + 1).slice(2)}` }; };
const taxTagOf = name => { const n = name.trim().toLowerCase(), t = household && household.taxTags && household.taxTags[n.replace(/[.#$/[\]~*]/g, '_')]; if (t) return t; const s = TAX_SECTIONS.find(x => x.re.test(name)); return s ? s.key : 'none'; };
function taxHTML(k) {
  const ty = taxYearOf(k), names = new Map();
  for (const key of Object.keys(months)) for (const e of months[key].envelopes || []) { const n = e.name.trim().toLowerCase(); if (!names.has(n)) names.set(n, e.name.trim()); }
  const paid = n => sumAmt(txns.filter(t => t.month >= ty.from && t.month <= ty.to && (t.envelopeName || '').trim().toLowerCase() === n));
  const by = { '123': 0, '124': 0, '126': 0 }, rows = [];
  for (const [n, name] of names) { const tag = taxTagOf(name); const amt = paid(n); if (tag !== 'none' || TAX_SECTIONS.some(x => x.re.test(name))) rows.push({ n, name, tag, amt }); if (by[tag] != null) by[tag] += amt; }
  // NPS beyond the extra ₹50,000 can count under Section 123.
  if (by['124'] > 50000) { by['123'] += by['124'] - 50000; by['124'] = 50000; }
  let h = `<section class="panel"><div class="sechead"><h2>Tax saving · tax year ${ty.label}</h2><span class="label">old regime</span></div>`;
  for (const sct of TAX_SECTIONS) {
    const v = by[sct.key], w = Math.min(100, v / sct.limit * 100);
    h += `<div class="taxrow"><div class="label">${esc(sct.name)}</div><span class="meter"><i style="width:${w}%"></i></span><small>${fmt(Math.min(v, sct.limit))} of ${fmt(sct.limit)}${v < sct.limit ? ` · ${fmt(sct.limit - v)} more can be saved` : ' · full'}</small></div>`;
  }
  h += `<details class="more"><summary>Which envelopes count (${rows.length})</summary><ul class="mvlist">${rows.map(r => `<li><span class="w"><b>${esc(r.name)}</b><small>${fmt(r.amt)} this tax year</small></span><select data-taxtag="${esc(r.n)}" aria-label="Tax section for ${esc(r.name)}">${[['123', 'Section 123'], ['124', 'Section 124(3) NPS'], ['126', 'Section 126 health'], ['none', 'Not for tax']].map(([v, l]) => `<option value="${v}" ${r.tag === v ? 'selected' : ''}>${l}</option>`).join('')}</select></li>`).join('') || '<li class="quiet">No tax-saving envelopes found. Name them clearly, e.g. “PPF”, “NPS”, “Health insurance”.</li>'}</ul></details>
    <p class="quiet small">Only payments logged in SpendWise are counted. EPF from salary, home-loan principal and children’s tuition fees also count under Section 123 if you claim them. These deductions apply only if you file under the old tax regime; check with your CA.</p></section>`;
  return h;
}

// Streaks and badges, worked out from the logged months.
function closedMonths() { return Object.keys(months).filter(k => k < THIS).sort(); }
const withinLimits = k => { const st = stats(k); return st.spendEnv.length > 0 && st.spendEnv.every(e => (st.byEnv[e.id] || 0) <= (+e.limit || 0)); };
function cleanStreak() { let n = 0; for (const k of closedMonths().reverse()) { if (withinLimits(k)) n++; else break; } return n; }
const DISCRETIONARY_RE = /eat|food|dining|swiggy|zomato|shop|entertain|movie|party|outing|cafe/i;
function noSpendStreak() {
  if (!months[THIS]) return null;
  const st = stats(THIS), today = new Date().getDate(); let best = null;
  for (const e of st.spendEnv.filter(e => DISCRETIONARY_RE.test(e.name))) {
    const last = st.tb.filter(x => x.envelopeId === e.id).map(x => +x.date.slice(8, 10)).sort((a, b) => b - a)[0] || 0;
    const days = today - last; if (days >= 3 && (!best || days > best.days)) best = { days, name: e.name };
  }
  return best;
}
/* ---------- where the income goes: commitments vs savings vs everyday ---------- */
// Commitments are payments that can't be cut this month: loan EMIs, and rent, maintenance, insurance, school fees.
const sumLim = list => list.reduce((a, e) => a + (+e.limit || 0), 0);
// What counts towards the savings goal: only chits, RDs, gold, mutual funds and NPS (agreed 1 Dec 2026).
// Other savings envelopes (trips fund, yearly payments) are set-aside money, not savings. Loans never count.
const GOAL_SAVE_RE = /chit|\brd\b|recurring|gold|jewel|\bmfs?\b|mutual|\bsips?\b|\bnps\b/i;
// RDs and funds kept for known bills (trips, insurance, car AMC, yearly costs) are money put aside, not savings (1 Dec 2026).
const SET_ASIDE_RE = /travel|trip|tour|holiday|vacation|\bother\b|insurance|premium|\bamc\b|service|maintenance|yearly|annual|festival|gift|emergency|repair|bills?\b/i;
const countsForGoal = e => !!e && GOAL_SAVE_RE.test(e.name || '') && !/loan|\bemi\b/i.test(e.name || '') && !SET_ASIDE_RE.test(e.name || '');
const isSetAside = e => !!e && !countsForGoal(e) && (isSave(e) || (GOAL_SAVE_RE.test(e.name || '') && SET_ASIDE_RE.test(e.name || '') && !/loan|\bemi\b/i.test(e.name || '')));
const OTHER_FIXED_RE = /rent|maintenance|insurance|premium|fees|school|tuition|society|\bmaid\b|\bcook\b|\bdriver\b|nanny/i;
function incomeSplit(s, k) {
  const loans = (household && household.loans) || {}, income = s.salary + sumAmt(moves.filter(m => m.kind === 'in' && m.month === k));
  const isLoan = e => LOAN_RE.test(e.name) || !!loans[e.id], isFixed = e => !isLoan(e) && OTHER_FIXED_RE.test(e.name);
  const grp = list => ({ plan: sumLim(list), done: list.reduce((a, e) => a + (s.byEnv[e.id] || 0), 0), n: list.length, names: list.map(e => e.name), items: list.map(e => ({ name: e.name, plan: +e.limit || 0, done: s.byEnv[e.id] || 0 })) });
  const sp = s.spendEnv.filter(e => !countsForGoal(e) && !isSetAside(e));
  const loan = grp(sp.filter(isLoan)), fixed = grp(sp.filter(isFixed)), daily = grp(sp.filter(e => !isLoan(e) && !isFixed(e)));
  // Spends logged without an envelope are everyday spending too.
  if (s.unplanned) { daily.done += s.unplanned; daily.items.push({ name: 'Not in any envelope', plan: 0, done: s.unplanned }); daily.n++; }
  const save = grp(s.env.filter(countsForGoal)), aside = grp(s.env.filter(isSetAside));
  // A closed month counts what was really saved; the current and later months count the plan.
  const closed = k < THIS, saveAmt = closed ? save.done : save.plan, goal = rules().savingsGoal;
  // On track: overspending (projected from the pace so far) eats unallocated money first, then savings.
  const frac = dayFrac(k), unalloc = Math.max(0, income - loan.plan - fixed.plan - daily.plan - save.plan - aside.plan);
  const projDaily = k < THIS ? daily.done : frac >= 0.2 ? Math.max(daily.done, daily.done / frac) : Math.max(daily.done, daily.plan);
  const over = Math.max(0, projDaily - daily.plan) + Math.max(0, loan.done - loan.plan) + Math.max(0, fixed.done - fixed.plan);
  const projSave = closed ? save.done : Math.max(0, save.plan - Math.max(0, over - unalloc));
  const daysLeft = k === THIS ? daysIn(k) - new Date().getDate() + 1 : 0;
  const safeToday = daysLeft ? Math.max(0, daily.plan - daily.done) / daysLeft : 0;
  const overrides = s.t.filter(x => x.override || x.breach).length;
  return { income, loan, fixed, daily, save, aside, closed, saveAmt, goal, projSave, projPct: income ? Math.round(projSave / income * 1000) / 10 : 0, over, unalloc, safeToday, daysLeft, overrides };
}
const pctOf = (v, inc) => inc > 0 ? Math.round(v / inc * 100) : 0;
// A small ring: share of income, with an optional goal tick.
function ring(p, cls, goal) {
  const C = 2 * Math.PI * 15, f = Math.max(0, Math.min(100, p)) / 100;
  const tick = goal ? (() => { const a = (goal / 100) * 2 * Math.PI - Math.PI / 2; return `<line class="goal" x1="${(18 + 11 * Math.cos(a)).toFixed(1)}" y1="${(18 + 11 * Math.sin(a)).toFixed(1)}" x2="${(18 + 19 * Math.cos(a)).toFixed(1)}" y2="${(18 + 19 * Math.sin(a)).toFixed(1)}"/>`; })() : '';
  return `<svg class="ring ${cls}" viewBox="0 0 36 36" aria-hidden="true"><circle class="trk" cx="18" cy="18" r="15"/><circle class="val" cx="18" cy="18" r="15" stroke-dasharray="${(C * f).toFixed(2)} ${C.toFixed(2)}" transform="rotate(-90 18 18)"/>${tick}<text x="18" y="21.5">${p}%</text></svg>`;
}
function incomeTilesHTML(s, k) {
  const x = incomeSplit(s, k), inc = x.income;
  if (!inc) return '';
  const amt = g => x.closed ? g.done : g.plan;
  const pl = pctOf(amt(x.loan), inc), pf = pctOf(amt(x.fixed), inc), pd = pctOf(amt(x.daily), inc), ps = pctOf(x.saveAmt, inc), pc = pl + pf;
  // Names on a tile: the first two, and a tap on "+N more" opens the full list with amounts.
  const names = (g, empty) => {
    if (!g.n) return `<small>${empty}</small>`;
    const first = esc(g.names.slice(0, 2).join(', '));
    const list = `<ul>${g.items.map(i => `<li><span>${esc(i.name)}</span><b>${fmt(x.closed ? i.done : i.plan)}</b></li>`).join('')}<li class="tot"><span>Total${x.closed ? ' paid' : ' planned'}</span><b>${fmt(amt(g))}</b></li></ul><button type="button" class="inless">Show less ▴</button>`;
    return `<details class="inames"><summary>${first}${g.n > 2 ? ` <u>+${g.n - 2} more</u>` : ' <u>· amounts</u>'}<u class="less">Show less ▴</u></summary>${list}</details>`;
  };
  const low = x.goal > 0 && ps < x.goal, gap = Math.max(0, Math.round(inc * x.goal / 100 - x.saveAmt));
  const free = x.closed ? 0 : Math.max(0, 100 - pl - pf - pd - pctOf(x.save.plan, inc) - pctOf(x.aside.plan, inc));
  const track = !x.closed && cur === THIS && x.goal > 0 ? `<div class="goalstrip ${x.projPct < x.goal ? 'low' : 'ok'}">
      <div><span class="label">On track for</span><b>${x.projPct}%</b><small>goal ${x.goal}%${x.over > 0 ? ` · spending pace is ${fmt(x.over)} over plan` : ''}</small></div>
      <div><span class="label">Safe to spend today</span><b>${fmt(Math.floor(x.safeToday))}</b><small>everyday envelopes, ${x.daysLeft} day${x.daysLeft > 1 ? 's' : ''} left</small></div>
    </div>` : '';
  const redMonth = x.goal > 0 && x.overrides > 0 && (x.closed ? ps < x.goal : x.projPct < x.goal);
  const tile = (cls, lbl, p, v, sub, goal, list) => `<div class="itile ${cls}"><div class="it-top">${ring(p, cls, goal)}<div class="it-tx"><span class="label">${lbl}</span><b>${fmt(v)}</b></div></div>${sub ? `<small>${sub}</small>` : ''}${list || ''}</div>`;
  return `<div class="incsplit" aria-label="Where the income goes">
    <div class="ihead"><span class="label">Where the income goes</span><small>${fmt(inc)} income · ${pc}% committed before any spend · savings = chits, RDs, gold, MFs, NPS (not funds for trips or bills)</small></div>
    <span class="isbar" role="img" aria-label="Loans ${pl}%, other fixed ${pf}%, savings ${ps}%, everyday ${pd}%"><i class="loan" style="width:${pl}%"></i><i class="fixed" style="width:${pf}%"></i><i class="save${low ? ' low' : ''}" style="width:${ps}%"></i><i class="daily" style="width:${pd}%"></i></span>
    <div class="itiles">
      ${tile('loan', x.closed ? 'Loans &amp; EMIs paid' : 'Loans &amp; EMIs', pl, amt(x.loan), '', 0, names(x.loan, 'No loan envelopes'))}
      ${tile('fixed', 'Rent &amp; other fixed', pf, amt(x.fixed), '', 0, names(x.fixed, 'Rent, maintenance, insurance, fees'))}
      ${tile('save' + (low ? ' low' : ''), x.closed ? 'Saved &amp; invested' : 'Savings &amp; investments', ps, x.saveAmt, (x.goal > 0 ? (low ? `Below the ${x.goal}% goal · ${fmt(gap)} short` : `Meets the ${x.goal}% goal`) : `${ps}% of income`) + (amt(x.aside) ? ` · ${fmt(amt(x.aside))} ${x.closed ? 'paid from' : 'into'} funds for trips &amp; bills, not counted` : ''), x.goal, names(x.save, 'No chit, RD, gold, MF or NPS envelope'))}
      ${tile('daily', x.closed ? 'Everyday spent' : 'Everyday spending', pd, amt(x.daily), free ? `${free}% of income not in any envelope` : (x.closed && x.daily.done > x.daily.plan ? `${fmt(x.daily.done - x.daily.plan)} over the ${fmt(x.daily.plan)} planned` : ''), 0, names(x.daily, 'Groceries, eating out and the rest'))}
    </div>
    ${track}
    ${redMonth ? `<p class="ilow" role="status"><b>Overrides broke the goal this month.</b> ${x.overrides} override${x.overrides > 1 ? 's or broken limits' : ' or broken limit'} logged; ${x.closed ? 'savings ended' : 'savings are heading'} below ${x.goal}%.</p>` : ''}
    ${low ? `<p class="ilow" role="status"><b>Savings are low.</b> ${ps}% of income ${x.closed ? 'was saved' : 'is planned for savings'}, below the ${x.goal}% goal you agreed${partnerIds().length ? ' together' : ''}. Saving ${fmt(gap)} more a month would reach it.</p>` : ''}
  </div>`;
}
function streakChips() {
  if (cur !== THIS) return '';
  const c = cleanStreak(), ns = noSpendStreak(), bits = [];
  if (c > 0) bits.push(`<span class="chip on">${c} month${c > 1 ? 's' : ''} in a row within every limit</span>`);
  if (ns) bits.push(`<span class="chip">${ns.days} days without ${esc(ns.name)}</span>`);
  return bits.length ? `<div class="chips streaks">${bits.join('')}</div>` : '';
}
function badges() {
  // Reserve badges count only once Reserve is anchored to the real bank balance.
  const closed = closedMonths(), cover = hasBankMatch() && spendBudgetRef() > 0 ? Math.max(0, reserveNow()) / spendBudgetRef() : 0;
  const longest = (() => { let best = 0, run = 0; for (const k of closed) { run = withinLimits(k) ? run + 1 : 0; best = Math.max(best, run); } return best; })();
  return [
    { name: 'First budget', got: Object.keys(months).length > 0, how: 'Set up a month’s envelopes' },
    { name: 'Clean month', got: closed.some(withinLimits), how: 'Finish a month within every limit' },
    { name: 'Three in a row', got: longest >= 3, how: 'Three months in a row within every limit' },
    { name: 'No overrides', got: closed.some(k => stats(k).plan && overridesUsed(k) === 0), how: 'Finish a month without an emergency override' },
    { name: 'Saver', got: closed.some(k => { const st = stats(k); return st.saveTarget > 0 && st.saved >= st.saveTarget; }), how: 'Meet every savings target in a month' },
    { name: 'Bank matched', got: hasBankMatch(), how: 'Match SpendWise with your bank balance' },
    { name: 'Reserve: 1 month', got: cover >= 1, how: 'Reserve covers a month of spending' },
    { name: 'Reserve: 3 months', got: cover >= 3, how: 'Reserve covers three months of spending' },
    { name: 'Reserve: 6 months', got: cover >= 6, how: 'Reserve covers six months of spending' },
  ];
}
function badgesHTML() {
  const b = badges(), got = b.filter(x => x.got).length;
  return `<section class="panel"><div class="sechead"><h2>Badges</h2><span class="label">${got} of ${b.length}</span></div><div class="badges">${b.map(x => `<div class="badge ${x.got ? 'got' : ''}"><b>${esc(x.name)}</b><small>${esc(x.how)}</small></div>`).join('')}</div></section>`;
}

/* ---------- savings details: opening balances and fixed-term plans ---------- */
function openFunds() {
  const s = stats(cur);
  $('#funds-rows').innerHTML = s.saveEnv.map(e => {
    const ft = fundTotal(e), f = (household && household.funds && household.funds[e.id]) || {}, p = f.plan || {}, id = esc(e.id);
    const v = k => (p[k] != null && p[k] !== '' ? esc(p[k]) : '');
    return `<fieldset class="fund" data-fund="${id}" data-name="${esc(e.name)}">
      <legend>${esc(e.name)}</legend>
      <div class="field"><label for="fo-${id}">Saved before using SpendWise (₹)</label>
        <input id="fo-${id}" data-k="opening" type="number" inputmode="decimal" min="0" step="1" value="${ft.opening || ''}" placeholder="0">
        <small class="quiet">Paid through the app so far: ${fmt(ft.contributed)}</small></div>
      <details class="more"${p.inst ? ' open' : ''}><summary>Fixed-term plan (chit fund, RD)</summary>
        <div class="grid2">
          <div class="field"><label for="fi-${id}">Monthly instalment (₹)</label><input id="fi-${id}" data-k="inst" type="number" inputmode="decimal" min="0" step="1" value="${v('inst')}" placeholder="e.g. 10000"></div>
          <div class="field"><label for="fn-${id}">Total instalments (months)</label><input id="fn-${id}" data-k="n" type="number" inputmode="numeric" min="1" step="1" value="${v('n')}" placeholder="e.g. 25"></div>
          <div class="field"><label for="fp-${id}">Instalments paid before SpendWise</label><input id="fp-${id}" data-k="paidBefore" type="number" inputmode="numeric" min="0" step="1" value="${v('paidBefore')}" placeholder="e.g. 12"></div>
          <div class="field"><label for="fm-${id}">Amount you get at the end (₹)</label><input id="fm-${id}" data-k="maturity" type="number" inputmode="decimal" min="0" step="1" value="${v('maturity')}" placeholder="e.g. 300000"></div>
          <div class="field"><label for="fd-${id}">Due date</label><input id="fd-${id}" data-k="due" type="date" value="${v('due')}"></div>
        </div>
        <p class="quiet planprev" id="pv-${id}"></p>
      </details>
    </fieldset>`;
  }).join('') || '<p class="quiet">No savings envelopes this month. Mark one as Save in “Edit salary &amp; envelopes” first.</p>';
  for (const fsEl of document.querySelectorAll('#funds-rows .fund')) previewPlan(fsEl);
  // Loans: EMI envelopes this month, plus any loan already set up.
  const loans = (household && household.loans) || {};
  const loanEnvs = s.spendEnv.filter(e => LOAN_RE.test(e.name) || loans[e.id]);
  for (const [id, L] of Object.entries(loans)) if (L && !loanEnvs.some(e => e.id === id)) loanEnvs.push({ id, name: L.name });
  $('#loan-rows').innerHTML = loanEnvs.map(e => {
    const L = loans[e.id] || {}, id = esc(e.id), now = L.outstanding ? Math.round(loanOutstanding(e.id, THIS)) : '';
    return `<fieldset class="fund loan" data-loan="${id}" data-name="${esc(e.name)}">
      <legend>${esc(e.name)}</legend>
      <div class="grid2">
        <div class="field"><label for="lo-${id}">Still owed today (₹)</label><input id="lo-${id}" data-k="outstanding" type="number" inputmode="decimal" min="0" step="1" value="${now}" placeholder="e.g. 450000"></div>
        <div class="field"><label for="lr-${id}">Interest (% a year)</label><input id="lr-${id}" data-k="rate" type="number" inputmode="decimal" min="0" max="40" step="0.05" value="${L.rate != null ? esc(L.rate) : ''}" placeholder="e.g. 9.5"></div>
        <div class="field"><label for="le-${id}">Last EMI (month)</label><input id="le-${id}" data-k="endMonth" type="month" value="${esc(L.endMonth || '')}"></div>
      </div>
      ${L.outstanding ? `<small class="quiet">Set to ${fmt(L.outstanding)} on ${fmtDate(new Date(L.setAt || Date.now()).toISOString().slice(0, 10))}; lowered since by EMIs and prepayments logged.</small>` : ''}
    </fieldset>`;
  }).join('') || '<p class="quiet">No loan envelopes this month. An envelope with “loan” or “EMI” in its name shows up here.</p>';
  msg($('#funds-msg'), ''); openSheet('fundsSheet');
}
function readFund(fsEl) {
  const val = k => { const i = fsEl.querySelector(`[data-k="${k}"]`); return i ? i.value.trim() : ''; };
  return { opening: Math.round(+val('opening') || 0), inst: +val('inst') || 0, n: Math.round(+val('n') || 0), paidBefore: Math.round(+val('paidBefore') || 0), maturity: Math.round(+val('maturity') || 0), due: val('due') };
}
// Live preview of the return while typing.
function previewPlan(fsEl) {
  const f = readFund(fsEl), out = fsEl.querySelector('.planprev'); if (!out) return;
  if (!(f.inst > 0 && f.n > 0)) { out.textContent = 'Enter the instalment and number of months to see progress and the expected return.'; out.className = 'quiet planprev'; return; }
  const total = f.inst * f.n;
  if (!(f.maturity > 0)) { out.textContent = `You’ll pay ${fmt(total)} in total over ${f.n} months.`; out.className = 'quiet planprev'; return; }
  const irr = planIrr(f.inst, f.n, f.maturity), fd = rules().fdRate, better = irr >= fdEffective(fd);
  out.textContent = `You pay ${fmt(total)} and get ${fmt(f.maturity)}: return ≈ ${pct1(irr)} a year (XIRR), against an FD at ${fd}%. ${better ? 'Better than the FD.' : 'An FD would do better.'}`;
  out.className = 'planprev ' + (better ? 'good' : 'bad');
}
$('#funds-rows').addEventListener('input', ev => { const fsEl = ev.target.closest('.fund'); if (fsEl) previewPlan(fsEl); });
$('#funds-save').addEventListener('click', () => {
  const upd = {}, err = $('#funds-msg');
  for (const fsEl of document.querySelectorAll('#funds-rows .fund')) {
    const f = readFund(fsEl), k = 'funds.' + fsEl.dataset.fund + '.';
    if ([f.opening, f.inst, f.n, f.paidBefore, f.maturity].some(v => v < 0)) return msg(err, 'Amounts can’t be negative.');
    if (f.inst > 0 && !(f.n > 0)) return msg(err, `Enter the total number of instalments for ${fsEl.dataset.name}.`);
    if (f.n > 0 && f.paidBefore > f.n) return msg(err, `Instalments paid can’t be more than the total for ${fsEl.dataset.name}.`);
    upd[k + 'opening'] = f.opening; upd[k + 'name'] = fsEl.dataset.name; upd[k + 'updatedAt'] = Date.now(); upd[k + 'by'] = me.uid;
    upd[k + 'plan'] = f.inst > 0 ? { inst: f.inst, n: f.n, paidBefore: f.paidBefore, maturity: f.maturity, due: f.due } : null;
  }
  for (const el of document.querySelectorAll('#loan-rows .loan')) {
    const v = k => { const i = el.querySelector(`[data-k="${k}"]`); return i ? i.value.trim() : ''; };
    const id = el.dataset.loan, L = (household && household.loans && household.loans[id]) || null;
    const out = v('outstanding') === '' ? null : Math.round(+v('outstanding')), rate = v('rate') === '' ? 0 : +v('rate');
    if (out != null && out < 0) return msg(err, 'Loan amounts can’t be negative.');
    if (out == null && !L) continue;
    const k = 'loans.' + id + '.';
    const changed = !L || out !== Math.round(loanOutstanding(id, THIS)) || rate !== (+L.rate || 0);
    // Re-anchor the loan only when the owed amount or rate was changed by hand.
    if (changed) { upd[k + 'outstanding'] = out || 0; upd[k + 'rate'] = rate; upd[k + 'setAt'] = Date.now(); }
    upd[k + 'name'] = el.dataset.name; upd[k + 'endMonth'] = v('endMonth');
  }
  if (!Object.keys(upd).length) { closeSheets(); return; }
  updateDoc(hhRef(), upd).catch(x => { console.error(x); toast('Savings details could not be saved. Try again.'); });
  closeSheets(); toast('Saved');
});

/* ---------- suggestions from bank statements (read on this phone only) ---------- */
let stmt = { mod: null, files: [], result: null, sel: {}, salary: 0 };
const LEARN_KEY = 'sw.learned';
const loadLearned = () => { try { return JSON.parse(localStorage.getItem(LEARN_KEY)) || {}; } catch { return {}; } };
const saveLearned = l => { try { localStorage.setItem(LEARN_KEY, JSON.stringify(l)); } catch { /* fine without it */ } };
const CAT_COLOR = { rent: 'var(--blue)', emi: 'var(--purple)', card: 'var(--purple)', groceries: 'var(--green)', eating: 'var(--orange)', transport: 'var(--yellow)', bills: 'var(--teal)', health: 'var(--teal)', shopping: 'var(--orange)', household: 'var(--yellow)', savings: 'var(--green)', self: 'var(--green)', oneoff: 'var(--green)' };
const monthsLabel = (a, b) => a === b ? label(a) : label(a, true) + ' – ' + label(b, true);

async function stmtMod() { if (!stmt.mod) stmt.mod = await import('./statement.js'); return stmt.mod; }
function openStmt() {
  closeSheets();
  $('#st-pick').hidden = !!stmt.result; $('#st-result').hidden = !stmt.result;
  if (stmt.result) renderStmtResult(); else renderStmtFiles();
  openSheet('stmtSheet'); $('#stmtSheet').scrollTop = 0;
}
function renderStmtFiles() {
  $('#st-files').innerHTML = stmt.files.map(f => `<li class="${f.status === 'bad' ? 'bad' : f.status === 'ok' ? '' : 'wait'}"><span>${esc(f.name)}</span><small>${
    f.status === 'ok' ? `${f.txns.length} entries · ${monthsLabel(f.txns[0].date.slice(0, 7), f.txns[f.txns.length - 1].date.slice(0, 7))}`
    : f.status === 'reading' ? 'Reading…' : f.status === 'password' ? 'Needs password' : esc(f.err)}</small></li>`).join('');
  const pw = stmt.files.find(f => f.status === 'password');
  $('#st-pw').hidden = !pw;
  if (pw) $('#st-pass-l').textContent = `Password for ${pw.name}${pw.wrong ? ' (that one didn’t work)' : ''}`;
  $('#st-go').disabled = !stmt.files.some(f => f.status === 'ok') || stmt.files.some(f => f.status === 'reading');
}
async function readOne(f, password) {
  f.status = 'reading'; renderStmtFiles();
  try {
    const { readStatement } = await stmtMod();
    const res = await readStatement(f.file, password); f.txns = res.txns; f.holder = res.holder; f.status = 'ok'; f.file = null;
  } catch (e) {
    if (e.code === 'password' || e.code === 'wrong-password') { f.status = 'password'; f.wrong = e.code === 'wrong-password'; }
    else { f.status = 'bad'; f.err = e.message || 'Could not read this file.'; console.error(e); }
  }
  renderStmtFiles();
}
$('#st-file').addEventListener('change', async ev => {
  const picked = [...ev.target.files]; ev.target.value = '';
  $('#st-err').hidden = true;
  const added = picked.map(file => ({ name: file.name, file, status: 'reading' }));
  stmt.files.push(...added); renderStmtFiles();
  for (const f of added) await readOne(f);
});
$('#st-pass-go').addEventListener('click', () => {
  const f = stmt.files.find(x => x.status === 'password'); const pw = $('#st-pass').value;
  if (!f || !pw) return; $('#st-pass').value = ''; readOne(f, pw);
});
$('#st-pass').addEventListener('keydown', e => { if (e.key === 'Enter') $('#st-pass-go').click(); });

async function runAnalysis(keepSel) {
  const { mergeTxns, analyse } = await stmtMod();
  const txns = mergeTxns(stmt.files.filter(f => f.status === 'ok').map(f => f.txns.map(t => ({ ...t }))));
  const holders = [...new Set(stmt.files.map(f => f.holder).filter(Boolean))];
  const partners = household && household.memberNames ? Object.entries(household.memberNames).filter(([u]) => !me || u !== me.uid).map(([, n]) => n) : [];
  const r = analyse(txns, loadLearned(), holders, partners);
  if (!r) { msg($('#st-err'), 'No spending was found in these files.'); return false; }
  const old = stmt.sel; stmt.sel = {};
  for (const g of r.suggestions) {
    const o = keepSel && old[g.key];
    stmt.sel[g.key] = { on: o ? o.on : !g.off, name: o ? o.name : g.name, limit: o && o.edited ? o.limit : g.limit, edited: !!(o && o.edited), type: o ? o.type : g.type };
  }
  if (!keepSel || !stmt.salary) stmt.salary = r.salary;
  stmt.result = r; return true;
}
$('#st-go').addEventListener('click', async () => {
  $('#st-go').disabled = true;
  try { if (await runAnalysis(false)) { $('#st-pick').hidden = true; $('#st-result').hidden = false; renderStmtResult(); $('#stmtSheet').scrollTop = 0; } }
  catch (e) { console.error(e); msg($('#st-err'), 'Something went wrong while reading the statements.'); }
  finally { renderStmtFiles(); }
});

function stmtTotals() {
  let spend = 0, save = 0;
  for (const v of Object.values(stmt.sel)) if (v.on) { if (v.type === 'save') save += +v.limit || 0; else spend += +v.limit || 0; }
  return { spend, save, left: (+stmt.salary || 0) - spend - save };
}
function renderStmtTotal() {
  const t = stmtTotals();
  $('#st-total').innerHTML = `Spending <b>${fmt(t.spend)}</b> · Saving <b class="pos">${fmt(t.save)}</b> of salary <b>${fmt(stmt.salary)}</b> · ${t.left >= 0 ? 'Unbudgeted' : 'Over by'} <b class="${t.left < 0 ? 'neg' : ''}">${fmt(Math.abs(t.left))}</b>`;
  $('#st-use').disabled = !Object.values(stmt.sel).some(v => v.on && +v.limit > 0);
}
function renderStmtResult() {
  const r = stmt.result, { ALL_CATS, FIXED_KINDS } = stmt.mod;
  const days = Math.round((new Date(r.lastDate) - new Date(r.firstDate)) / 864e5) + 1;
  const short = r.months < 3;
  const otherIn = Math.max(0, r.incomeMonthly - r.salary);
  const sugHTML = r.suggestions.map(g => {
    const v = stmt.sel[g.key];
    const f = g.commitment, ord = n => n + (n % 10 === 1 && n !== 11 ? 'st' : n % 10 === 2 && n !== 12 ? 'nd' : n % 10 === 3 && n !== 13 ? 'rd' : 'th');
    const meta = f ? `${fmt(f.amount)} around the ${ord(f.day)} · ${f.months} months since ${label(f.since, true)}${f.otherAccounts ? ` · paid to ${f.paidTo} different accounts` : ''}${f.ended ? ` · <b>stopped after ${label(f.last, true)}</b>` : ''}${f.guessed ? ' · <i>our guess, pick what it is</i>' : ''}`
      : g.key === 'oneoff' ? `${r.big.length} large payment${r.big.length === 1 ? '' : 's'} averaged over the year. Turn on to save for the next one.`
      : g.key === 'self' ? 'Money moved to your other accounts. Not spending. Turn on if it’s regular saving.'
      : g.regular ? `Usually ${fmt(g.typical)} a month · highest ${fmt(g.highest)}${g.key === 'card' ? ' · card spends are inside this bill' : ''}`
      : `Only in ${g.activeMonths} of ${r.months} months · averages ${fmt(g.average)} a month, so set aside each month`;
    return `<div class="sug${v.on ? '' : ' off'}" style="--c:${CAT_COLOR[g.key] || 'var(--accent)'}">
      <input type="checkbox" data-sk="${g.key}" data-sf="on" ${v.on ? 'checked' : ''} aria-label="Use ${esc(v.name)}">
      <div style="min-width:0"><input class="nm" data-sk="${g.key}" data-sf="name" value="${esc(v.name)}" maxlength="40" aria-label="Envelope name">${f ? `<select class="kind" data-kind="${esc(f.cp)}" aria-label="What is this payment">${FIXED_KINDS.map(k => `<option ${k.kind === f.kind ? 'selected' : ''}>${esc(k.kind)}</option>`).join('')}<option value="__not">Not a fixed payment</option></select><span class="tag${v.type === 'save' ? ' save' : ''}">${v.type === 'save' ? 'Save' : 'Spend'}</span>`
        : `<button type="button" class="tag${v.type === 'save' ? ' save' : ''}" data-st="type" data-k="${esc(g.key)}" title="Switch between spending and saving">${v.type === 'save' ? 'Save' : 'Spend'}</button>${g.fixed ? '<span class="tag">Fixed</span>' : ''}`}</div>
      <input class="lim" type="number" inputmode="numeric" min="0" step="100" data-sk="${g.key}" data-sf="limit" value="${v.limit}" aria-label="Monthly limit for ${esc(v.name)}">
      <div class="meta">${meta}</div></div>`;
  }).join('');
  const opts = sel => ALL_CATS.map(c => `<option value="${c.key}" ${c.key === sel ? 'selected' : ''}>${esc(c.name)}</option>`).join('');
  const reviewHTML = r.review.map(x => `<li><span>${esc(x.name)}<small>${x.count} payment${x.count === 1 ? '' : 's'} · ${fmt(x.total)} in all</small></span><select data-learn="${esc(x.name)}" aria-label="Category for ${esc(x.name)}">${opts(x.cat)}</select></li>`).join('');
  const recHTML = r.recurring.map(x => `<li><span>${esc(x.name)}<small>${x.months} months · ${esc((ALL_CATS.find(c => c.key === x.cat) || {}).name || '')}</small></span><span class="amt">${fmt(x.monthly)}/mo</span></li>`).join('');
  const bigHTML = r.big.map(x => `<li><span>${esc(x.name)}<small>${fmtDate(x.date)}</small></span><span class="amt">${fmt(x.amount)}</span></li>`).join('');
  $('#st-result').innerHTML = `
    <h2>Suggested envelopes</h2>
    <p class="quiet" style="margin:0">From ${r.txnCount} entries, ${monthsLabel(r.from, r.to)}. Change any name or amount, untick what you don’t want.</p>
    ${short ? `<p class="stwarn">This covers only ${days} days. Add 12 months or more so festivals, school fees and yearly bills are counted. <button class="link" data-st="more">Add more statements</button></p>` : ''}
    <div class="stfacts">
      <div><span class="label">Salary a month</span><input id="st-salary" type="number" inputmode="numeric" min="0" step="500" value="${stmt.salary || ''}" placeholder="Enter salary" aria-label="Salary a month"><small>${r.salary ? 'Found in the statement · change if wrong' : 'Not found · enter it'}</small></div>
      <div><span class="label">Spent a month</span><b>${fmt(r.outMonthly)}</b><small>Average, not counting moves to your own accounts</small></div>
      ${otherIn > 1000 ? `<div><span class="label">Other money in</span><b>${fmt(otherIn)}</b><small>A month, besides salary</small></div>` : ''}
      ${r.partner.sent || r.partner.got ? `<div><span class="label">With your partner</span><b>${fmt(r.partner.sent - r.partner.got)}</b><small>Net a month: sent ${fmt(r.partner.sent)}, got back ${fmt(r.partner.got)}. Kept out of limits.</small></div>` : ''}
      ${r.selfMonthly > 0 ? `<div><span class="label">To own accounts</span><b>${fmt(r.selfMonthly)}</b><small>A month, on average</small></div>` : ''}
    </div>
    <div class="row"><button class="btn small" data-st="trim">Trim spending limits by 10%</button></div>
    <p class="quiet" style="margin:0;font-size:.85rem">Fixed payments come first: the same amount around the same date each month, such as rent, EMIs and chits. A chit paid to a different account in some months still counts. Pick what each one is if the guess is wrong.</p>
    <div class="sugs" id="st-sugs">${sugHTML}</div>
    <p class="sttotal alloc" id="st-total"></p>
    ${r.review.length ? `<details class="stsec"><summary>Sort out unclear payments (${r.review.length})</summary><p class="quiet" style="margin:0 0 8px;font-size:.85rem">Transfers to people and unknown shops. Pick what each one is for and the limits update. Your choices stay on this phone.</p><ul class="stlist">${reviewHTML}</ul></details>` : ''}
    ${r.recurring.length ? `<details class="stsec"><summary>Regular payments (${r.recurring.length})</summary><ul class="stlist">${recHTML}</ul></details>` : ''}
    ${r.big.length ? `<details class="stsec"><summary>Big one-off payments (${r.big.length})</summary><p class="quiet" style="margin:0 0 8px;font-size:.85rem">Over ${fmt(r.bigLine)} each. Left out of monthly limits.</p><ul class="stlist">${bigHTML}</ul></details>` : ''}
    <div class="disclaimer" role="note"><b>Your statements stay on your phone</b><p>This analysis was done only on this phone. Your statements were not uploaded and SpendWise does not store them. Only the envelopes you save are stored and shared with your household.</p><p>Payee labels you picked stay on this phone. <button class="link" data-st="forget-labels">Forget my payee labels</button></p></div>
    <div class="sheet-actions"><div class="row"><button id="st-use" class="btn primary">Use these for ${label(cur, true)}</button><button class="btn ghost" data-st="more">Add statements</button></div>
    <div class="row"><button class="btn ghost small" data-st="forget">Clear statements</button><button class="btn ghost small" data-close-st>Close</button></div></div>`;
  renderStmtTotal();
}
$('#st-result').addEventListener('input', ev => {
  const t = ev.target;
  if (t.id === 'st-salary') { stmt.salary = Math.round(+t.value || 0); renderStmtTotal(); return; }
  const k = t.dataset.sk; if (!k) return;
  const v = stmt.sel[k];
  if (t.dataset.sf === 'on') { v.on = t.checked; t.closest('.sug').classList.toggle('off', !v.on); }
  else if (t.dataset.sf === 'limit') { v.limit = Math.round(+t.value || 0); v.edited = true; }
  else v.name = t.value;
  renderStmtTotal();
});
$('#st-result').addEventListener('change', async ev => {
  const t = ev.target;
  if (t.dataset.kind) {
    // A fixed payment's kind sets its name and whether it is spending or saving; remembered on this phone.
    const cp = t.dataset.kind, l = loadLearned();
    l[cp] = t.value === '__not' ? 'skipfixed' : 'fixed:' + t.value; saveLearned(l);
    delete stmt.sel['fixed:' + cp];
    await runAnalysis(true); renderStmtResult(); return;
  }
  if (!t.dataset.learn) return;
  const l = loadLearned(); l[t.dataset.learn] = t.value; saveLearned(l);
  await runAnalysis(true); renderStmtResult();
  const d = $('#st-result details.stsec'); if (d) d.open = true;
});
$('#st-result').addEventListener('click', ev => {
  if (ev.target.closest('[data-close-st]')) { closeSheets(); return; }
  if (ev.target.id === 'st-use') { useSuggestions(); return; }
  const b = ev.target.closest('[data-st]'); if (!b) return;
  const a = b.dataset.st;
  if (a === 'type') { const v = stmt.sel[b.dataset.k]; v.type = v.type === 'save' ? 'spend' : 'save'; renderStmtResult(); return; }
  if (a === 'more') { $('#st-result').hidden = true; $('#st-pick').hidden = false; renderStmtFiles(); $('#stmtSheet').scrollTop = 0; }
  else if (a === 'trim') {
    for (const g of stmt.result.suggestions) { const v = stmt.sel[g.key]; if (g.type === 'spend' && !g.fixed && v.on) { v.limit = Math.round(v.limit * 0.9 / 100) * 100; v.edited = true; } }
    renderStmtResult(); toast('Flexible spending limits trimmed by 10%');
  } else if (a === 'forget-labels') { try { localStorage.removeItem(LEARN_KEY); } catch { /* nothing stored */ } runAnalysis(false).then(() => renderStmtResult()); toast('Payee labels removed from this phone');
  } else if (a === 'forget') { stmt = { mod: stmt.mod, files: [], result: null, sel: {}, salary: 0 }; closeSheets(); toast('Statements cleared from this phone'); }
});
function useSuggestions() {
  const chosen = stmt.result.suggestions.map(g => ({ g, v: stmt.sel[g.key] })).filter(({ v }) => v.on && +v.limit > 0 && v.name.trim())
    .map(({ g, v }) => ({ name: v.name.trim(), limit: Math.round(+v.limit), type: g.type }));
  closeSheets();
  if (months[cur]) {
    // Keep existing envelopes (and their spends); update limits of ones with the same name, add the rest.
    openPlan('edit');
    for (const c of chosen) {
      const ex = planDraft.envelopes.find(e => String(e.name).trim().toLowerCase() === c.name.toLowerCase());
      if (ex) { ex.limit = c.limit; ex.type = c.type; } else planDraft.envelopes.push({ id: uid(), ...c });
    }
  } else {
    openPlan('fresh');
    planDraft.envelopes = chosen.map(c => ({ id: uid(), ...c }));
  }
  if (stmt.salary && !+$('#plan-salary').value) $('#plan-salary').value = stmt.salary;
  renderPlanRows();
  toast('Check the amounts and tap Save envelopes');
}
$('#acctStmt').addEventListener('click', openStmt);
$('#plan-stmt').addEventListener('click', openStmt);

/* ---------- account ---------- */
$('#acctBtn').addEventListener('click', () => {
  $('#acctWho').textContent = myName() + ' · ' + (me.email || '');
  const names = household && household.memberNames ? Object.entries(household.memberNames).map(([u, n]) => n + (u === me.uid ? ' (you)' : '')) : [];
  const shared = names.length > 1;
  $('#acctMembers').textContent = shared ? names.join(', ') : 'Just you';
  $('#acctCodeL').textContent = shared ? 'Budget code' : 'Invite code';
  $('#acctShareNote').textContent = shared
    ? 'This budget is shared. Raising limits, raising override rules and changing older entries need the other member’s approval.'
    : 'To share this budget with a partner, they sign up, choose “Join a shared budget” and enter this code. Until then, the budget is only yours.';
  $('#acctCode').textContent = (household && household.inviteCode) || '—';
  msg($('#acctMsg'), ''); fillRules(); openSheet('acctSheet');
});
$('#copyCode').addEventListener('click', async () => {
  const c = $('#acctCode').textContent;
  try { await navigator.clipboard.writeText(c); toast('Code copied'); }
  catch { const r = document.createRange(); r.selectNodeContents($('#acctCode')); getSelection().removeAllRanges(); getSelection().addRange(r); }
});
$('#acctReset').addEventListener('click', async () => {
  try { await sendPasswordResetEmail(auth, me.email); msg($('#acctMsg'), 'Reset link sent to ' + me.email + '. Check spam too.', true); }
  catch (e) { msg($('#acctMsg'), authErr(e)); }
});
const clearStatements = () => { stmt = { mod: stmt.mod, files: [], result: null, sel: {}, salary: 0 }; };
$('#acctOut').addEventListener('click', () => { closeSheets(); clearStatements(); signOut(auth); });

/* ---------- Reserve: money left over, carried forward month after month ---------- */
// Every month: salary + money in − everything paid (spends, savings, Reserve uses, loan prepayments) ± bank matches.
// Whatever is left at month-end joins Reserve. Reserve is only touched by an approved "Use Reserve".
const sumAmt = list => list.reduce((a, x) => a + x.amount, 0);
function flow(k) {
  const st = stats(k), all = st.t;
  const moneyIn = sumAmt(moves.filter(m => m.kind === 'in' && m.month === k));
  const adj = moves.filter(m => m.kind === 'adjust' && !m.start && m.month === k).reduce((a, m) => a + (m.dir === 'in' ? m.amount : -m.amount), 0);
  const prepay = sumAmt(moves.filter(m => m.kind === 'prepay' && m.month === k));
  const used = st.fromReserve + prepay; // drawn from Reserve this month
  const net = st.salary + moneyIn - sumAmt(all) - prepay + adj;
  return { k, salary: st.salary, moneyIn, spent: st.spent, saved: st.saved, used, adj, net, toReserve: net + used };
}
// Reserve at the start of month k = everything left over in all earlier months (and bank matches).
// The first "Set bank balance" is money that was already there, so it counts from the very first month.
const startBalance = () => moves.filter(m => m.kind === 'adjust' && m.start).reduce((a, m) => a + (m.dir === 'in' ? m.amount : -m.amount), 0);
function reserveOpening(k) { return startBalance() + allKeys().filter(x => x < k).reduce((a, x) => a + flow(x).net, 0); }
// Reserve available to use now: opening, minus what was already drawn from it this month.
function reserveNow() { const f = flow(THIS); return reserveOpening(THIS) - f.used; }
// Estimated bank balance at the end of month k (or now, for the current month).
function bankEstimate(k) { return reserveOpening(k) + flow(k).net; }
const spendBudgetRef = () => { const k = months[THIS] ? THIS : prevPlanKey(THIS); return k ? stats(k).budget : 0; };
const hasBankMatch = () => moves.some(m => m.kind === 'adjust');

function reserveHTML(k) {
  const f = flow(k), open = reserveOpening(k), closed = k < THIS, future = k > THIS;
  const row = (l, v, cls = '', sign = '') => `<div class="pb"><span>${l}</span><b class="${cls}">${sign}${fmt(Math.abs(v))}</b></div>`;
  let h = `<section class="panel reserve"><div class="sechead"><h2>Reserve &amp; bank</h2>${hasBankMatch() ? '' : '<span class="label">Not matched with bank yet</span>'}</div><div class="passbook">`;
  h += row(`Reserve at the start of ${label(k, true)}`, open, open < 0 ? 'neg' : '', open < 0 ? '−' : '');
  if (f.used) h += row('Used from Reserve', f.used, 'neg', '− ');
  h += row('Salary credited', f.salary, 'pos', '+ ');
  if (f.moneyIn) h += row('Other money in', f.moneyIn, 'pos', '+ ');
  h += row('Spent', f.spent, '', '− ');
  if (f.saved) h += row('Saved &amp; invested', f.saved, '', '− ');
  if (f.adj) h += row('Bank match', f.adj, f.adj < 0 ? 'neg' : 'pos', f.adj < 0 ? '− ' : '+ ');
  const end = open + f.net;
  h += `<div class="pb total"><span>${closed ? 'Reserve at month-end' : future ? 'Reserve if the month ends like this' : 'Bank balance estimate now'}</span><b class="${end < 0 ? 'neg' : ''}">${end < 0 ? '−' : ''}${fmt(Math.abs(end))}</b></div></div>`;
  if (!closed && !future) {
    const left = f.toReserve;
    h += `<p class="quiet small">${left >= 0 ? `${fmt(left)} of this month’s money is still unspent. Whatever is left on the last day moves to Reserve.` : `This month has used ${fmt(-left)} more than came in, so Reserve will shrink unless spending stops.`}</p>`;
    const avail = reserveNow(), ref = spendBudgetRef(), goal = rules().reserveGoal;
    if (ref > 0) {
      const cover = Math.max(0, avail) / ref, w = Math.min(100, cover / goal * 100);
      h += `<div class="cover"><div class="label">Reserve covers <b>${cover.toFixed(1)} months</b> of spending · goal ${goal} months</div><span class="meter"><i style="width:${w}%"></i></span></div>`;
    }
  }
  const list = [...moves.filter(m => m.month === k), ...txns.filter(x => x.month === k && x.fromReserve)].sort((a, b) => (b.date || '').localeCompare(a.date || '') || (b.at || 0) - (a.at || 0));
  if (list.length) {
    h += '<ul class="mvlist">' + list.map(m => {
      const d = m.date ? new Date(m.date + 'T00:00:00').toLocaleDateString('en-IN', { day: 'numeric', month: 'short' }) : '';
      const what = m.kind === 'in' ? `${esc(m.source || 'Money in')}${m.note ? ' · ' + esc(m.note) : ''}`
        : m.kind === 'adjust' ? `Bank match: ${m.dir === 'in' ? 'other money in' : 'unlogged spends'}${m.note ? ' · ' + esc(m.note) : ''}`
        : m.kind === 'prepay' ? `Loan prepaid from Reserve: ${esc(m.loanName || '')}${m.reason ? ' · ' + esc(m.reason) : ''}`
        : `From Reserve → ${esc(m.envelopeName || '')}${m.note ? ' · ' + esc(m.note) : ''}`;
      const plus = m.kind === 'in' || (m.kind === 'adjust' && m.dir === 'in');
      const canDel = m.kind && m.by === me.uid;
      return `<li><span class="w"><b>${what}</b><small>${d}${partnerIds().length ? ' · ' + esc(whoName(m.by)) : ''}</small></span><span class="a ${plus ? 'pos' : ''}">${plus ? '+' : '−'}${fmt(m.amount)}</span>${canDel ? `<button class="del" data-act="mv-del" data-id="${esc(m.id)}">${armed === m.id ? 'Sure?' : 'Delete'}</button>` : ''}</li>`;
    }).join('') + '</ul>';
  }
  if (!future) h += `<div class="row"><button class="btn small" data-act="money-in">+ Money in</button><button class="btn small" data-act="bank">${hasBankMatch() ? 'Match with bank' : 'Set bank balance'}</button>${k === THIS ? '<button class="btn small" data-act="use-reserve">Use Reserve</button>' : ''}</div>`;
  return h + '</section>';
}

/* money in */
function openMoneyIn() {
  const k = cur > THIS ? THIS : cur, N = daysIn(k), t = todayISO(), d = $('#in-date');
  d.min = k + '-01'; d.max = k + '-' + pad(N); d.value = t.startsWith(k) ? t : k + '-' + pad(N);
  $('#in-amount').value = ''; $('#in-note').value = ''; msg($('#in-err'), '');
  openSheet('inSheet'); setTimeout(() => $('#in-amount').focus(), 60);
}
$('#in-save').addEventListener('click', () => {
  const amt = Math.round((+$('#in-amount').value || 0) * 100) / 100, date = $('#in-date').value;
  if (!(amt > 0)) return msg($('#in-err'), 'Enter the amount.');
  if (!date) return msg($('#in-err'), 'Pick the date.');
  setDoc(doc(collection(fs, 'households', hid, 'txns')), { kind: 'in', month: date.slice(0, 7), date, amount: amt, source: $('#in-source').value, note: $('#in-note').value.trim(), by: me.uid, at: Date.now() })
    .catch(x => { console.error(x); toast('Could not save. Try again.'); });
  closeSheets(); toast(`${fmt(amt)} added as money in`);
});

/* bank match */
function openBank() {
  const first = !hasBankMatch();
  $('#bank-title').textContent = first ? 'Set your bank balance' : 'Match with bank';
  $('#bank-lead').textContent = first
    ? 'Enter today’s balance across the account(s) your salary comes into and you spend from. SpendWise starts Reserve from this, then keeps it up to date from your logged spends.'
    : `SpendWise estimates your balance at ${fmt(bankEstimate(THIS))} from what’s logged. Enter the real balance and the difference is recorded, so Reserve matches your bank.`;
  $('#bank-bal').value = ''; $('#bank-note').value = ''; $('#bank-prev').hidden = true; msg($('#bank-err'), '');
  openSheet('bankSheet'); setTimeout(() => $('#bank-bal').focus(), 60);
}
function bankDiff() { const v = $('#bank-bal').value; return v === '' ? null : Math.round(+v - bankEstimate(THIS)); }
$('#bank-bal').addEventListener('input', () => {
  const d = bankDiff(), p = $('#bank-prev'), first = !hasBankMatch();
  if (d == null) { p.hidden = true; return; }
  p.hidden = false;
  p.textContent = d === 0 ? 'That matches SpendWise exactly.'
    : first ? `Reserve will start from ${fmt(+$('#bank-bal').value)}.`
    : d < 0 ? `${fmt(-d)} less than logged. It will be recorded as unlogged spends this month.`
    : `${fmt(d)} more than logged. It will be recorded as other money in this month.`;
});
$('#bank-save').addEventListener('click', () => {
  const d = bankDiff();
  if (d == null || isNaN(d)) return msg($('#bank-err'), 'Enter your bank balance.');
  if (d === 0) { closeSheets(); toast('Your bank balance matches SpendWise'); return; }
  const first = !hasBankMatch();
  setDoc(doc(collection(fs, 'households', hid, 'txns')), {
    kind: 'adjust', month: THIS, date: todayISO(), amount: Math.abs(d), dir: d > 0 ? 'in' : 'out', balance: Math.round(+$('#bank-bal').value),
    estimate: Math.round(bankEstimate(THIS)), start: first, note: $('#bank-note').value.trim() || (first ? 'Starting balance' : ''), by: me.uid, at: Date.now(),
  }).catch(x => { console.error(x); toast('Could not save. Try again.'); });
  closeSheets(); toast(first ? 'Bank balance set. Reserve now follows it.' : 'Matched with your bank');
});

/* use Reserve: invest, spend, or prepay a loan; needs the partner's approval in a shared budget */
let useMode = 'invest';
const loanList = () => Object.entries((household && household.loans) || {}).filter(([, L]) => L && +L.outstanding > 0).map(([id, L]) => ({ id, ...L }));
function openUse() {
  if (!months[THIS]) { toast('Set up this month’s envelopes first.'); return; }
  const s = stats(THIS);
  $('#use-fund').innerHTML = s.saveEnv.map(e => `<option value="${esc(e.id)}">${esc(e.name)}</option>`).join('') + '<option value="__new">New investment…</option>';
  $('#use-env').innerHTML = s.spendEnv.map(e => `<option value="${esc(e.id)}">${esc(e.name)}</option>`).join('');
  const loans = loanList();
  $('#use-loan').innerHTML = loans.map(L => `<option value="${esc(L.id)}">${esc(L.name)} · ${fmt(loanOutstanding(L.id, THIS))} left</option>`).join('');
  $('#use-amount').value = ''; $('#use-note').value = ''; $('#use-reason').value = ''; $('#use-fund-new').value = '';
  msg($('#use-err'), ''); setUseMode('invest'); openSheet('useSheet');
}
function setUseMode(m) {
  useMode = m;
  document.querySelectorAll('[data-use]').forEach(b => b.classList.toggle('on', b.dataset.use === m));
  const shared = partnerIds().length > 0, avail = reserveNow();
  $('#use-avail').textContent = `Reserve available: ${fmt(Math.max(0, avail))}${avail < 0 ? ' (Reserve is below zero)' : ''}`;
  $('#f-use-fund').hidden = m !== 'invest'; $('#f-use-env').hidden = m !== 'spend'; $('#f-use-loan').hidden = m !== 'prepay';
  $('#f-use-note').hidden = m === 'prepay';
  $('#use-fund-new').hidden = !(m === 'invest' && $('#use-fund').value === '__new');
  const who = shared ? `${partnerLabel()} approves it first.` : '';
  $('#use-lead').textContent = m === 'invest' ? `Moves money from Reserve into a savings or investment envelope, such as gold, an FD or a mutual fund. It isn’t counted as spending. ${who}`
    : m === 'spend' ? `For a big one-off cost. It’s logged in the envelope you pick, marked “From Reserve”, and doesn’t use the envelope’s monthly limit. ${shared ? who : 'It uses one emergency override.'}`
    : `Pays down a loan early. The loan’s outstanding amount drops by the same amount. ${who}`;
  if (m === 'prepay' && !loanList().length) $('#use-lead').textContent = 'No loans set up yet. Add the amount you still owe in “Savings, investments & loans” first.';
  $('#use-reason-l').textContent = shared ? `Reason (${partnerLabel()} sees this)` : 'Reason';
}
document.querySelectorAll('[data-use]').forEach(b => b.addEventListener('click', () => setUseMode(b.dataset.use)));
$('#use-fund').addEventListener('change', () => setUseMode('invest'));
// Turns an approved (or solo) Reserve use into entries.
function applyReserveUse(batch, c, reason, by) {
  const now = Date.now(), date = todayISO(), month = THIS;
  if (c.use === 'prepay') {
    batch.set(doc(collection(fs, 'households', hid, 'txns')), { kind: 'prepay', month, date, amount: c.amount, loanId: c.loanId, loanName: c.loanName, reason, by, at: now });
    return;
  }
  if (c.use === 'invest') {
    const plan = months[month];
    if (plan && !plan.envelopes.some(e => e.id === c.envId)) // a new investment becomes a savings envelope with no monthly target
      batch.set(doc(fs, 'households', hid, 'months', month), { ...plan, envelopes: [...plan.envelopes, { id: c.envId, name: c.envName, limit: 0, type: 'save' }], updatedAt: now, by: me.uid });
  }
  batch.set(doc(collection(fs, 'households', hid, 'txns')), {
    month, date, amount: c.amount, envelopeId: c.envId, envelopeName: c.envName, note: c.note || (c.use === 'invest' ? 'Invested from Reserve' : 'Paid from Reserve'),
    fromReserve: true, reserveUse: c.use, reason, by, at: now, ...(c.solo && c.use === 'spend' ? { override: true, overrideReason: reason } : {}),
  });
}
$('#use-save').addEventListener('click', () => {
  const fail = t => msg($('#use-err'), t);
  const amt = Math.round(+$('#use-amount').value || 0), reason = $('#use-reason').value.trim(), avail = reserveNow(), shared = partnerIds().length > 0;
  if (!(amt > 0)) return fail('Enter the amount.');
  if (amt > avail) return fail(`Reserve has only ${fmt(Math.max(0, avail))} available.`);
  if (!reason) return fail('Add a reason.');
  const c = { kind: 'reserve', use: useMode, amount: amt, note: $('#use-note').value.trim() };
  if (useMode === 'invest') {
    const v = $('#use-fund').value;
    if (v === '__new') { const n = $('#use-fund-new').value.trim(); if (!n) return fail('Name the new investment.'); const ex = stats(THIS).env.find(e => e.name.trim().toLowerCase() === n.toLowerCase()); c.envId = ex ? ex.id : uid(); c.envName = ex ? ex.name : n; c.isNew = !ex; }
    else { const e = stats(THIS).env.find(x => x.id === v); if (!e) return fail('Pick where to invest.'); c.envId = e.id; c.envName = e.name; }
  } else if (useMode === 'spend') {
    const e = stats(THIS).env.find(x => x.id === $('#use-env').value); if (!e) return fail('Pick the envelope.');
    c.envId = e.id; c.envName = e.name;
    if (!shared && !overridesLeft(THIS)) return fail('No emergency overrides are left this month, so Reserve can’t be spent until next month.');
  } else {
    const L = loanList().find(x => x.id === $('#use-loan').value); if (!L) return fail('Set up the loan first.');
    c.loanId = L.id; c.loanName = L.name;
  }
  const batch = writeBatch(fs);
  if (shared) batch.set(doc(collection(fs, 'households', hid, 'requests')), { month: THIS, changes: [c], reason, status: 'pending', requestedBy: me.uid, requestedAt: Date.now() });
  else applyReserveUse(batch, { ...c, solo: true }, reason, me.uid);
  batch.commit().catch(x => { console.error(x); toast('Could not save. Try again.'); });
  closeSheets();
  toast(shared ? `Waiting for ${partnerLabel()} to approve using ${fmt(amt)} from Reserve` : `${fmt(amt)} used from Reserve`);
});
const reserveUseText = c => c.use === 'invest' ? `Invest ${fmt(c.amount)} from Reserve in ${c.envName}${c.isNew ? ' (new)' : ''}`
  : c.use === 'spend' ? `Spend ${fmt(c.amount)} from Reserve on ${c.envName}${c.note ? ' (' + c.note + ')' : ''}`
  : `Prepay ${fmt(c.amount)} of ${c.loanName} from Reserve`;

/* ---------- month-end review: plan next month from what was really spent ---------- */
// Each spend is judged by what it was for: its description, payee and override reason, not just the envelope
// it was logged in. Spends are sorted into three kinds before any limit is suggested:
//   regular  — happens every month (groceries, fuel, bills): sets next month's limits
//   event    — a trip or an occasion (anniversary, wedding, Diwali, gifts, guests): not carried forward
//   yearly   — yearly premiums and one-time buys (LIC, insurance, passport, a drill machine): not carried forward
// Events and yearly/one-time spends become two savings suggestions, so the next one is paid for in advance.
const NAME_HINTS = [
  ['groceries', /grocer|vegetable|veggies|\bveg\b|milk|curd|\beggs?\b|bread|kirana|provision|supermarket|hypermarket|fruit|\brice\b|\bdal\b|\batta\b|\boils?\b|batter|instamart|blinkit|zepto|big ?basket|amazon now|dmart/i],
  ['eating', /eating|restaurant|dining|swiggy|zomato|snack|cafe|tiffin|\bdosa\b|pizza|biryani|ice ?cream|\bkfc\b|domino|mcdonald|bakery/i],
  ['health', /medic|doctor|hospital|pharma|health|clinic|vaccin|tablet|syrup|apollo|medplus|\blab\b|diagnos/i],
  ['transport', /fuel|petrol|diesel|transport|commute|\bcab\b|\bauto\b|vehicle|metro|\bbus\b|charging|parking|toll|fastag|uber|ola|rapido|service centre/i],
  ['bills', /\bbill|utilit|electric|current bill|internet|broadband|mobile|recharge|water|\bgas\b|cylinder/i], ['subs', /subscri|\bott\b|netflix|hotstar|prime video|spotify|youtube|entertain|movie/i],
  ['baby', /\bbab(y|u)\b|diaper|mamy ?poko|pampers|huggies|infant|toddler|\bkids?\b|child|\btoys?\b|firstcry|wipes/i],
  ['shopping', /shop|cloth|dress|meesho|myntra|ajio|flipkart|amazon order/i],
  ['household', /household|\bhome\b|house|\bmaid\b|cleaning|repair|porter|plumb|electrician|carpent|laundry|iron(ing)?\b|hardware/i],
  ['personal', /salon|personal|groom|beauty|\bgym\b|trimm|haircut|barber|parlou?r/i], ['education', /school|fees|tuition|education|course|stationer|books?\b/i],
  ['rent', /\brent\b|maintenance|society/i], ['emi', /loan|\bemi\b/i], ['insurance', /insur|premium|\blic\b/i], ['jewellery', /jewel|gold/i],
  ['travel', /\btrip|travel|holiday|vacation|flight|train|irctc|redbus|bus ticket/i], ['taxes', /\btax\b|gst|challan/i], ['cash', /cash|atm/i],
  ['misc', /misc|other|sundry/i],
];
const FIXED_NAME_RE = /rent|\bemi\b|loan|chit|maintenance|insurance|\bsip\b|fees|school|\bmaid\b/i;
// Envelopes that are really savings even when set up as spends (an RD, a gold scheme at a jeweller, a chit).
const SAVINGS_NAME_RE = /\brd\b|\bfd\b|chit|\bsips?\b|jewel|gold|\bnps\b|ppf|mutual|\bmfs?\b|recurring|deposit|invest/i;
const roundUp = (v, step = 500) => Math.ceil(v / step) * step;
const roundDown = (v, step = 500) => Math.floor(v / step) * step;
// Needs are trimmed only down to what was really spent; wants (eating out, shopping, misc, subscriptions) are cut first.
const ESSENTIAL_CATS = ['groceries', 'health', 'bills', 'baby', 'transport', 'household', 'education', 'rent', 'emi', 'insurance'];
const TRIP_RE = /\btrip|\btour\b|travel|holiday|vacation|getaway|outing|pilgrim|yatra|flight|hotel|resort|homestay|\btrek|irctc|redbus|bus ticket|train ticket|\bonward\b|return journey/i;
const OCCASION_RE = /wedding|marriage|reception|engagement|anniversary|birthday|\bparty\b|\bgifts?\b|festival|diwali|deepavali|dussehra|dasara|sankranti|pongal|ugadi|christmas|rakhi|naming|house ?warming|gruhapravesam|griha ?pravesh|send ?off|farewell|\bguests?\b|aunt(ie|y)\b|\buncle\b|relatives|in-?laws|function|ceremony|\bpooja\b|\bpuja\b/i;
const YEARLY_RE = /\blic\b|premium|insurance|renewal|annual|yearly|passport|\bvisa\b|licen[cs]e|registration|vaccin/i;
const BIGBUY_RE = /drill|machine|appliance|furniture|mattress|fridge|refrigerator|washing|microwave|mixer|grinder|cooler|\bac\b|laptop|television|\btv\b|bed ?rail|cupboard|almirah|sofa|\bcot\b|stroller|pram|car ?seat/i;
const eventKind = t => !t ? null : TRIP_RE.test(t) ? 'trip' : OCCASION_RE.test(t) ? 'occasion' : null;
const daySpan = list => { const d = list.map(x => x.date).filter(Boolean).sort(); return d.length ? Math.round((new Date(d[d.length - 1]) - new Date(d[0])) / 864e5) + 1 : 0; };
// Everything a person wrote about a spend: description, payee, and the reason given for an override.
const descOf = x => [x.note, x.payeeName, x.overrideReason, x.reason].filter(Boolean).join(' ').replace(/\s+/g, ' ').trim();
const shortDesc = x => (x.note || x.overrideReason || x.payeeName || x.reason || '').trim();
// Small typo-tolerant word match, so "Hoyasala" still links to the "Hoysala Village trip" envelope.
function nearWord(a, b) {
  if (a === b) return true; if (Math.min(a.length, b.length) < 5 || Math.abs(a.length - b.length) > 2) return false;
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i]); for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  return d[a.length][b.length] <= 2;
}
const GENERIC_WORDS = new Set(['trip', 'tour', 'travel', 'village', 'holiday', 'vacation', 'visit', 'family', 'with', 'the', 'and', 'for', 'friends', 'weekend', 'party', 'function', 'outing', 'stay']);
const words = t => String(t || '').toLowerCase().split(/[^a-z]+/).filter(w => w.length >= 4);
function catsOf(mod, name) {
  if (/loan|\bemi\b/i.test(name)) return new Set(['emi']); // "Home Loan" is a loan, not household
  const s = new Set(NAME_HINTS.filter(([, re]) => re.test(name)).map(([k]) => k));
  if (!s.size) { const c = mod.categorise({ desc: name.toUpperCase() }); s.add(c === 'people' ? 'misc' : c); }
  return s;
}
function realCat(mod, x, learned) {
  const desc = descOf(x); if (!desc) return null;
  const pk = (x.payeeName || '').trim().toUpperCase(); if (pk && learned[pk] && learned[pk] !== 'misc') return learned[pk];
  const h = NAME_HINTS.find(([k, re]) => k !== 'misc' && re.test(desc)); if (h) return h[0];
  const c = mod.categorise({ desc: desc.toUpperCase() }, learned);
  return c !== 'misc' && c !== 'people' ? c : null;
}
// Reads one month. Every spend gets a kind (regular / event / yearly) and, if regular, the envelope it really belongs to.
function readMonth(mod, k, learned) {
  const st = stats(k), env = st.spendEnv, cats = new Map(env.map(e => [e.id, catsOf(mod, e.name)]));
  const isCatchAll = e => cats.get(e.id).has('misc') && cats.get(e.id).size === 1;
  const asSaving = e => SAVINGS_NAME_RE.test(e.name) && !/loan|\bemi\b/i.test(e.name);
  // Envelopes made for one event (a trip, an occasion), and the distinctive words in their names.
  const eventEnvs = env.filter(e => !FIXED_NAME_RE.test(e.name) && !asSaving(e) && eventKind(e.name));
  const eventTokens = eventEnvs.map(e => ({ e, toks: words(e.name).filter(w => !GENERIC_WORDS.has(w)) }));
  const linkedEvent = x => { const ws = words(descOf(x)); return eventTokens.find(t => t.toks.some(tk => ws.some(w => nearWord(w, tk)))); };
  // Variable spends never move into a fixed envelope (a repair doesn't belong in Maid or Rent).
  const FIXED_CATS = ['rent', 'emi', 'insurance', 'education'];
  const homeOf = cat => env.find(e => !eventEnvs.includes(e) && !asSaving(e) && cats.get(e.id).has(cat) && (!FIXED_NAME_RE.test(e.name) || FIXED_CATS.includes(cat)));
  const real = {}, misfiled = [], unhomed = {}, unclear = [], events = [], yearly = [];
  const add = (e, amt) => { const n = e.name.trim().toLowerCase(); real[n] = (real[n] || 0) + amt; };
  for (const x of st.tb) {
    const logged = env.find(e => e.id === x.envelopeId); if (!logged) continue; // savings, removed envelopes
    const d = descOf(x);
    // 1. Trips and occasions: the event's own envelope, anything naming the event, or trip/occasion words.
    if (eventEnvs.includes(logged)) { events.push({ x, group: logged.name, kind: eventKind(logged.name), own: true }); continue; }
    const link = linkedEvent(x);
    if (link) { events.push({ x, group: link.e.name, kind: eventKind(link.e.name), from: logged }); continue; }
    const ek = eventKind(d);
    if (ek && !FIXED_NAME_RE.test(logged.name)) { events.push({ x, group: ek === 'trip' ? 'Other travel' : 'Occasions & gifts', kind: ek, from: logged }); continue; }
    // 2. Yearly payments and one-time buys (not a loan's own EMI).
    // (A premium paid from the insurance envelope itself is that envelope's regular payment.)
    if ((YEARLY_RE.test(d) || BIGBUY_RE.test(d)) && !(cats.get(logged.id).has('insurance') && !/vaccin|passport/i.test(d))) {
      yearly.push({ x, kind: BIGBUY_RE.test(d) ? 'buy' : 'yearly', from: logged }); continue;
    }
    // 3. Regular: counted in the envelope it really belongs to.
    const rc = realCat(mod, x, learned), here = cats.get(logged.id), home = rc ? homeOf(rc) : null;
    let target = logged;
    if (asSaving(logged)) { // the saving itself stays; a spend parked here moves to where it belongs
      if (rc && home && !['savings', 'jewellery'].includes(rc)) { target = home; misfiled.push({ x, from: logged, to: home }); }
    }
    else if (rc && here.has(rc)) { /* right envelope */ }
    else if (rc && home) { target = home; misfiled.push({ x, from: logged, to: home }); }
    else if (rc && !home && !['misc', 'people', 'cash'].includes(rc)) (unhomed[rc] = unhomed[rc] || []).push(x);
    else if (!rc && isCatchAll(logged)) unclear.push(x);
    add(target, x.amount);
  }
  return { st, real, misfiled, unhomed, unclear, events, yearly, cats, eventEnvs, asSaving, isCatchAll };
}
// When an envelope's (logged) spending first went past its limit, as a day of the month.
function ranOutDay(st, e) { let c = 0; for (const x of [...st.tb].filter(x => x.envelopeId === e.id).sort((a, b) => a.date.localeCompare(b.date))) { c += x.amount; if (c > (+e.limit || 0)) return +x.date.slice(8, 10); } return null; }
const ordinal = n => n + ([, 'st', 'nd', 'rd'][n % 10 > 3 || (n > 10 && n < 14) ? 0 : n % 10] || 'th');

let review = null;
async function openReview(k) {
  const R = months[k] ? k : prevPlanKey(k);
  if (!R) { toast('Set up a month first.'); return; }
  closeSheets(); $('#rv-body').innerHTML = '<p class="quiet">Reading your spends…</p>'; openSheet('reviewSheet');
  const mod = await stmtMod(), learned = loadLearned(), next = shiftKey(R, 1);
  // Every month logged so far (December reads November; January reads November and December; and so on).
  const hist = Object.keys(months).filter(x => x <= R).sort().map(x => ({ k: x, ...readMonth(mod, x, learned) }));
  const main = hist[hist.length - 1], st = main.st, f = flow(R);
  // Descriptions repeated 3+ times in the catch-all envelope (e.g. "Diapers") that have no envelope of their own.
  const wordKey = x => shortDesc(x).toLowerCase().split(/\s+/).slice(0, 2).join(' ');
  const byWord = {}; for (const x of main.unclear) { const w = wordKey(x); if (w.length > 2) (byWord[w] = byWord[w] || []).push(x); }
  const earlier = hist.slice(0, -1), seenBefore = w => earlier.some(h => h.st.t.some(x => wordKey(x) === w));
  // A burst of one description within a few days (e.g. "Coorg stay" 4 times over a weekend) is an outing, not a habit.
  const isBurst = list => daySpan(list) <= 4 || (earlier.length > 0 && !seenBefore(wordKey(list[0])) && daySpan(list) <= 10);
  const cands = Object.entries(byWord).filter(([w, list]) => list.length >= 3 && !st.env.some(e => e.name.trim().toLowerCase() === w));
  const repeated = cands.filter(([, list]) => !isBurst(list));
  for (const [w, list] of cands.filter(([, list]) => isBurst(list))) for (const x of list) {
    main.events.push({ x, group: cap(w), kind: 'trip', from: st.spendEnv.find(e => e.id === x.envelopeId) });
    const e = st.spendEnv.find(v => v.id === x.envelopeId); if (e) { const n = e.name.trim().toLowerCase(); main.real[n] = (main.real[n] || 0) - x.amount; }
  }
  for (const h of hist) for (const [w] of repeated) for (const x of h.unclear.filter(x => wordKey(x) === w)) {
    const e = h.st.spendEnv.find(v => v.id === x.envelopeId); if (!e) continue; const n = e.name.trim().toLowerCase(); h.real[n] = (h.real[n] || 0) - x.amount;
  }
  // Categories with no envelope of their own: a new envelope if big enough, otherwise kept in the catch-all.
  const catchAll = st.spendEnv.find(main.isCatchAll);
  const newEnv = [];
  for (const [cat, list] of Object.entries(main.unhomed)) {
    const total = sumAmt(list);
    if (cat === 'misc' || (total < 1000 && list.length < 3)) continue;
    for (const h of hist) for (const x of (h.unhomed[cat] || [])) { const e = h.st.spendEnv.find(v => v.id === x.envelopeId); if (e) { const n = e.name.trim().toLowerCase(); h.real[n] = (h.real[n] || 0) - x.amount; } }
    const c = mod.ALL_CATS.find(x => x.key === cat), nm = cat === 'baby' ? 'Baby' : c ? c.name : cap(cat);
    newEnv.push({ name: nm, limit: roundUp(total * 1.05), why: `${list.length} spend${list.length > 1 ? 's' : ''}, ${fmt(total)}: ${esc(list.slice(0, 3).map(shortDesc).filter(Boolean).join(', '))}`, on: true });
  }
  for (const [w, list] of repeated) if (!newEnv.some(n => n.name.toLowerCase() === w)) newEnv.push({ name: cap(w), limit: roundUp(sumAmt(list) * 1.05), why: `${list.length} spends in ${label(R, true)}, ${fmt(sumAmt(list))}`, on: true });

  const rows = st.spendEnv.map(e => {
    const n = e.name.trim().toLowerCase(), lim = +e.limit || 0, realNow = main.real[n] || 0, logged = st.byEnv[e.id] || 0;
    const vals = hist.filter(h => h.st.spendEnv.some(x => x.name.trim().toLowerCase() === n)).map(h => h.real[n] || 0);
    const typical = vals.length >= 2 ? [...vals].sort((a, b) => a - b)[Math.floor(vals.length / 2)] : realNow;
    const base = vals.length >= 2 ? Math.max(typical, vals.reduce((a, v) => a + Math.min(v, typical * 2), 0) / vals.length) : realNow;
    const inMis = sumAmt(main.misfiled.filter(m => m.to.id === e.id).map(m => m.x)), outMis = sumAmt(main.misfiled.filter(m => m.from.id === e.id).map(m => m.x));
    const evOut = sumAmt(main.events.filter(v => v.from && v.from.id === e.id).map(v => v.x)), yrOut = sumAmt(main.yearly.filter(v => v.from.id === e.id).map(v => v.x));
    const fixed = FIXED_NAME_RE.test(e.name) && !main.asSaving(e), isCA = main.isCatchAll(e);
    const base0 = { id: e.id, name: e.name, lim, logged, realNow };
    // A trip or occasion's own envelope: shown, but not carried into next month.
    if (main.eventEnvs.includes(e)) {
      const linked = main.events.filter(v => v.group === e.name), days = daySpan(linked.filter(v => v.own).map(v => v.x));
      return { ...base0, kind: 'event', parts: { total: sumAmt(linked.map(v => v.x)), elsewhere: sumAmt(linked.filter(v => !v.own).map(v => v.x)), days }, sug: roundUp(Math.max(logged, lim), 100), keep: false, oneOff: eventKind(e.name), changed: false,
        why: `One-off ${eventKind(e.name)} in ${label(R, true)}: ${fmt(sumAmt(linked.map(v => v.x)))} in all${linked.some(v => !v.own) ? ', counting spends for it logged in other envelopes' : ''}. Not carried into ${label(next, true)}; tick it if another is planned.` };
    }
    // A savings envelope set up as a spend (an RD, a gold scheme): suggest counting it as savings.
    if (main.asSaving(e)) {
      const why = [`Looks like savings, not spending. It will count towards the savings goal`];
      if (outMis + yrOut + evOut > 0) why.push(`${fmt(outMis + yrOut + evOut)} of spends logged here are counted where they belong`);
      return { ...base0, kind: 'save', parts: { aside: outMis + yrOut + evOut }, sug: lim, keep: true, toSave: true, why: why.join(' · '), changed: false };
    }
    let sug = lim; const why = [];
    if (fixed) { sug = Math.max(lim, Math.round(realNow)); why.push(realNow > lim ? `Paid ${fmt(realNow)} against ${fmt(lim)}` : 'Fixed payment, kept the same'); }
    else if (!vals.some(v => v > 0) && !isCA && vals.length < 2) { sug = lim; why.push(`No regular spends in ${label(R, true)}, once trips, occasions and one-time buys are set aside. Kept for now; untick if not needed`); }
    else if (!vals.some(v => v > 0) && !isCA) { sug = 0; why.push(`Nothing spent in ${vals.length > 1 ? 'the last ' + vals.length + ' months' : label(R, true)}, once trips, occasions and one-time buys are set aside`); }
    else {
      const target = isCA ? Math.max(1000, roundUp(base * 1.1)) : roundUp(base * 1.05);
      if (Math.abs(target - lim) < Math.max(500, lim * 0.05)) { sug = lim; why.push(`Regular spends ${fmt(realNow)} of ${fmt(lim)}: about right`); }
      else { sug = target; why.push(realNow > lim ? `Regular spends ${fmt(realNow)}, ${fmt(realNow - lim)} over` : `Regular spends only ${fmt(realNow)} of ${fmt(lim)}`); }
      if (vals.length >= 2) why.push(`usual month ${fmt(typical)}`);
    }
    if (inMis > 0) why.push(`includes ${fmt(inMis)} logged in other envelopes`);
    if (outMis > 0) why.push(`${fmt(outMis)} logged here belonged elsewhere`);
    if (evOut + yrOut > 0) why.push(`${fmt(evOut + yrOut)} for trips, occasions or one-time buys left out`);
    const moved = repeated.reduce((a, [, list]) => a + sumAmt(list.filter(x => x.envelopeId === e.id)), 0);
    if (moved > 0) why.push(`${fmt(moved)} moves to a new envelope below`);
    const ec = main.cats.get(e.id) || new Set(), disc = !fixed && ![...ec].some(c => ESSENTIAL_CATS.includes(c));
    return { ...base0, disc, kind: fixed ? 'fixed' : 'regular', parts: { inMis, outMis, aside: evOut + yrOut, moved }, sug, keep: sug > 0 || fixed, why: why.join(' · '), changed: sug !== lim };
  });
  // Spends parked in the wrong envelope, grouped "from → to".
  const groups = {};
  for (const m of main.misfiled) { const key = m.from.id + '>' + m.to.id; (groups[key] = groups[key] || { from: m.from, to: m.to, list: [] }).list.push(m.x); }
  const misfiled = Object.values(groups).map(g => ({ ...g, total: sumAmt(g.list), ranOut: ranOutDay(st, g.to) })).sort((a, b) => b.total - a.total);
  // Trips & occasions, grouped; yearly payments and one-time buys.
  const evGroups = {};
  for (const v of main.events) (evGroups[v.group] = evGroups[v.group] || { name: v.group, kind: v.kind, list: [], elsewhere: 0 }).list.push(v.x);
  for (const v of main.events) if (!v.own && v.from) evGroups[v.group].elsewhere += v.x.amount;
  const events = Object.values(evGroups).map(g => ({ ...g, total: sumAmt(g.list), eg: g.list.map(shortDesc).filter(Boolean).slice(0, 4) })).sort((a, b) => b.total - a.total);
  const yearly = main.yearly.map(v => ({ x: v.x, kind: v.kind, from: v.from.name })).sort((a, b) => b.x.amount - a.x.amount);
  const evTotal = events.reduce((a, g) => a + g.total, 0), yrTotal = sumAmt(yearly.map(v => v.x));
  // Savings suggestions so these are paid for ahead next time, unless a savings envelope already does it.
  const has = re => st.saveEnv.find(e => re.test(e.name)) || st.spendEnv.find(e => main.asSaving(e) && re.test(e.name));
  const tripFund = has(/trip|travel|holiday|vacation|occasion|festival|event/i), yearFund = has(/yearly|annual|premium|big ?buy|sinking/i);
  if (evTotal >= 2000 && !tripFund) newEnv.push({ name: 'Trips & occasions', type: 'save', limit: roundUp(evTotal / 12, 100),
    why: `${label(R, true)} had ${fmt(evTotal)} of trips and occasions. Putting this aside each month pays for a year like it, without overrides.`, on: true });
  if (yrTotal >= 2000 && !yearFund) newEnv.push({ name: 'Yearly payments & big buys', type: 'save', limit: roundUp(yrTotal / 12, 100),
    why: `${label(R, true)} had ${fmt(yrTotal)} of yearly payments and one-time buys (${esc(yearly.slice(0, 3).map(v => shortDesc(v.x)).join(', '))}). Spread over 12 months.`, on: true });
  review = { R, next, rows, from: hist[0].k, nMonths: hist.length, misfiled, newEnv, events, yearly, evTotal, yrTotal, tripFund: tripFund ? tripFund.name : '', yearFund: yearFund ? yearFund.name : '',
    salary: st.salary + sumAmt(moves.filter(m => m.kind === 'in' && m.month === R)), plainSalary: st.salary, saves: st.saveEnv.map(e => ({ id: e.id, name: e.name, limit: +e.limit || 0 })), f, add: {}, addTo: '' };
  renderReview();
}
// Savings envelopes in the new plan (existing ones, envelopes becoming savings, new ones), with any amount added from the goal step.
function reviewSaves(r) {
  const list = [...r.saves.map(x => ({ id: x.id, name: x.name, amt: x.limit })), ...r.rows.filter(x => x.keep && x.toSave).map(x => ({ id: x.id, name: x.name, amt: +x.sug || 0 })),
    ...r.newEnv.map((x, i) => ({ id: 'new' + i, name: x.name, amt: x.on && x.type === 'save' ? +x.limit || 0 : -1 })).filter(x => x.amt >= 0)];
  return list.map(x => ({ ...x, amt: x.amt + (r.add[x.id] || 0), counts: countsForGoal(x) }));
}
function reviewTotals(r) {
  const spend = r.rows.filter(x => x.keep && !x.toSave).reduce((a, x) => a + (+x.sug || 0), 0) + r.newEnv.filter(x => x.on && x.type !== 'save').reduce((a, x) => a + (+x.limit || 0), 0);
  const sv = reviewSaves(r), save = sv.reduce((a, x) => a + x.amt, 0), goalSave = sv.filter(x => x.counts).reduce((a, x) => a + x.amt, 0);
  const goal = rules().savingsGoal, target = Math.round(r.salary * goal / 100), unalloc = r.salary - spend - save;
  return { spend, save, goalSave, aside: save - goalSave, goal, target, gap: Math.max(0, target - goalSave), unalloc,
    pct: r.salary ? Math.round(save / r.salary * 100) : 0, gpct: r.salary ? Math.round(goalSave / r.salary * 1000) / 10 : 0 };
}
// Where to cut, cheapest pain first: wants down to ~75% of what was really spent, then needs down to what was really spent.
function cutOptions(r) {
  const out = [];
  for (const x of r.rows) {
    if (!x.keep || x.kind !== 'regular') continue;
    const base = x.cutFrom != null ? x.cutFrom : +x.sug || 0;
    const to = x.disc ? Math.max(500, roundDown(Math.max(x.realNow * 0.75, 500))) : roundUp(x.realNow, 500);
    if (base - to >= 500) out.push({ id: x.id, name: x.name, from: base, to, save: base - to, disc: x.disc, real: x.realNow, on: x.cutFrom != null });
  }
  return out.sort((a, b) => (b.disc - a.disc) || (b.save - a.save));
}
function reviewTotalsHTML(r) {
  const t = reviewTotals(r);
  return `<p class="rvleft ${t.unalloc < 0 ? 'neg' : ''}">${t.unalloc >= 0 ? `${fmt(t.unalloc)} of the ${fmt(r.salary)} income is not in any envelope` : `The plan is ${fmt(-t.unalloc)} more than the ${fmt(r.salary)} income`}</p>`;
}
// The savings goal, first: where the plan stands and the steps that reach it.
function goalCardHTML(r) {
  const t = reviewTotals(r); if (!(t.goal > 0) || !r.salary) return '';
  const ok = t.gap <= 0, sv = reviewSaves(r).filter(x => x.counts);
  const meter = `<div class="gmeter" role="img" aria-label="Planned savings ${t.gpct}% of income, goal ${t.goal}%"><i style="width:${Math.min(100, t.gpct)}%"></i><b style="left:${Math.min(100, t.goal)}%"></b></div>`;
  let h = `<div class="goalcard ${ok ? 'ok' : 'low'}"><div class="ghead"><div><span class="label">Savings goal</span><b>${t.goal}% · ${fmt(t.target)}</b></div><div class="gnow"><span class="label">Planned</span><b>${t.gpct}%</b><small>${fmt(t.goalSave)}</small></div></div>${meter}
    <p class="gnote">Counts chits, RDs, gold, MFs and NPS only, not funds for trips or bills${t.aside ? `. ${fmt(t.aside)} of set-aside funds is not counted` : ''}.${partnerIds().length ? ' The goal is agreed with your partner.' : ''}</p>`;
  if (ok) { h += `<p class="gok">✓ The plan meets the goal${t.unalloc > 0 ? ` with ${fmt(t.unalloc)} not in any envelope` : ''}.</p>`; }
  else {
    // Step 1: money not in any envelope goes to savings.
    // Cuts already ticked are in the plan, so they show up as unallocated money here. A plan over the income needs that much cut too.
    const step1 = Math.max(0, Math.min(t.gap, t.unalloc)), need = Math.max(0, t.gap - Math.max(t.unalloc, 0) + Math.max(0, -t.unalloc));
    const pick = r.addTo && sv.some(x => x.id === r.addTo) ? r.addTo : (sv.slice().sort((a, b) => /mf|mutual|sip/i.test(b.name) - /mf|mutual|sip/i.test(a.name) || b.amt - a.amt)[0] || {}).id;
    h += `<p class="gshort"><b>${fmt(t.gap)} short</b> of the goal.${t.unalloc < 0 ? ` The plan is also ${fmt(-t.unalloc)} more than the income.` : ''}</p><ol class="gsteps">`;
    if (step1 > 0) h += `<li><b>Put ${fmt(step1)} of unallocated money into savings</b><span>${sv.length ? `<select data-rv="addto" aria-label="Savings envelope">${sv.map(x => `<option value="${esc(x.id)}" ${x.id === pick ? 'selected' : ''}>${esc(x.name)} (${fmt(x.amt)})</option>`).join('')}</select><button class="btn primary small" data-rv="goal-add" data-amt="${step1}">Add ${fmt(step1)}</button>` : 'Add a chit, RD, gold, MF or NPS envelope first.'}</span></li>`;
    // Step 2: cuts, wants first.
    const cuts = cutOptions(r);
    if (need > 0 || cuts.some(c => c.on)) {
      let acc = 0; const marked = cuts.map(c => { const needed = !c.on && acc < need; if (needed) acc += c.save; return { ...c, needed }; });
      const applied = marked.filter(c => c.on).reduce((a, c) => a + c.save, 0);
      h += `<li><b>${need > 0 ? `Cut ${fmt(need)} more from spending` : 'Cuts applied'}</b>${applied ? `<span class="gok small">✓ ${fmt(applied)} cut so far</span>` : ''}<span class="quiet small">${need > 0 ? 'Wants first, then needs down to what was really spent. Tick to apply.' : ''}</span>
        <ul class="cuts">${marked.map(c => `<li class="${c.on ? 'on' : c.needed ? 'need' : ''}"><label><input type="checkbox" data-rv="cut" data-id="${esc(c.id)}" ${c.on ? 'checked' : ''}><span><b>${esc(c.name)}</b> <s>${fmt(c.from)}</s> → ${fmt(c.to)}<small>${c.disc ? 'Want' : 'Need'} · ${label(r.R, true)} regular spends ${fmt(c.real)}${c.needed ? ' · suggested' : ''}</small></span><em>+${fmt(c.save)}</em></label></li>`).join('') || '<li class="quiet small">No everyday envelope has room to cut.</li>'}</ul></li>`;
      const left = need - marked.filter(c => !c.on).reduce((a, c) => a + c.save, 0);
      if (need === 0 && step1 === 0 && t.gap > 0) {} // unreachable: a gap with no need means unallocated money covers it
      if (left > 0) h += `<li><b>Still ${fmt(left)} short after every cut</b><span class="quiet small">Loans, rent and other fixed payments aren't cut here. Options: prepay a loan from Reserve to lower future EMIs, or agree a lower goal (Account → Rules${partnerIds().length ? ', needs your partner’s approval' : ''}).</span></li>`;
    }
    h += '</ol>';
  }
  return h + '</div>';
}
function renderReview() {
  const r = review, st = stats(r.R), closed = r.R < THIS, t = reviewTotals(r);
  const oldSave = sumLim(st.env.filter(countsForGoal)), oldSpend = sumLim(st.env) - oldSave, oldPct = r.salary ? Math.round(oldSave / r.salary * 1000) / 10 : 0;
  const delta = (a, b) => { const d = b - a; return d === 0 ? '<span class="dpill same">Same</span>' : `<span class="dpill ${d > 0 ? 'up' : 'down'}">${d > 0 ? '▲' : '▼'} ${fmt(Math.abs(d))}</span>`; };
  const chip = (txt, cls = '') => `<span class="rchip ${cls}">${txt}</span>`;
  // Top: last month's plan next to the new one.
  let h = `<div class="rvhead"><h2>${label(r.next)} plan</h2><p class="quiet small">Based on ${r.nMonths > 1 ? `${r.nMonths} months of transactions, ${label(r.from, true)} to ${label(r.R, true)}` : `${closed ? 'transactions in' : 'transactions so far in'} ${label(r.R)}`}. Every amount can be changed.</p></div>
    <div class="cmp">
      <div class="cmpcol"><span class="label">${label(r.R, true)} plan</span><b>${fmt(oldSpend)}</b><small>spending</small><b class="sv">${fmt(oldSave)}</b><small>savings · ${oldPct}% of income</small></div>
      <div class="cmparrow" aria-hidden="true">→</div>
      <div class="cmpcol new"><span class="label">${label(r.next, true)} plan</span><b id="cmp-spend">${fmt(t.spend + t.aside)}</b><small>spending</small><b class="sv" id="cmp-save">${fmt(t.goalSave)}</b><small id="cmp-pct">savings · ${t.gpct}% of income</small></div>
    </div>
    <div id="rv-totals">${reviewTotalsHTML(r)}</div>
    <div id="rv-goal">${goalCardHTML(r)}</div>`;
  // What was set aside (not carried into next month), as tiles.
  const asideTiles = [
    ...r.events.map(g => ({ icon: g.kind === 'trip' ? '🧳' : '🎉', name: g.name, amt: g.total, sub: `${g.list.length} spend${g.list.length > 1 ? 's' : ''}${g.elsewhere ? ` · ${fmt(g.elsewhere)} logged in other envelopes` : ''}`, eg: g.eg })),
    ...(r.yearly.length ? [{ icon: '📅', name: 'Yearly & one-time', amt: r.yrTotal, sub: `${r.yearly.length} payment${r.yearly.length > 1 ? 's' : ''}`, eg: r.yearly.slice(0, 4).map(v => `${shortDesc(v.x)} ${fmt(v.x.amount)}`) }] : []),
  ];
  if (asideTiles.length) h += `<h3 class="rvh">Set aside — not carried into ${label(r.next, true)} <span>${fmt(r.evTotal + r.yrTotal)}</span></h3>
    <div class="aside">${asideTiles.map(a => `<details class="atile"><summary><span class="aic" aria-hidden="true">${a.icon}</span><span class="atx"><b>${esc(a.name)}</b><small>${a.sub}</small></span><span class="aamt">${fmt(a.amt)}</span></summary><p>${esc(a.eg.join(' · '))}</p></details>`).join('')}</div>`;
  if (r.misfiled.length) h += `<details class="atile mis"><summary><span class="aic" aria-hidden="true">↪</span><span class="atx"><b>Logged in a different envelope</b><small>${r.misfiled.length} kind${r.misfiled.length > 1 ? 's' : ''} of spend, counted where they belong</small></span><span class="aamt">${fmt(r.misfiled.reduce((a, g) => a + g.total, 0))}</span></summary>
    <ul class="mvl">${r.misfiled.map(g => `<li><span>${esc(g.from.name)} <i>→</i> <b>${esc(g.to.name)}</b><small>${esc(g.list.slice(0, 3).map(shortDesc).join(', '))}</small></span><span class="aamt">${fmt(g.total)}</span></li>`).join('')}</ul></details>`;
  // Envelope cards: was → new.
  const card = x => {
    const p = x.parts || {}, chips = [];
    if (x.kind === 'regular' || x.kind === 'fixed') {
      chips.push(chip(`Spent ${fmt(x.realNow)}`, x.realNow > x.lim ? 'bad' : 'ok'));
      if (p.inMis > 0) chips.push(chip(`+${fmt(p.inMis)} from other envelopes`));
      if (p.outMis > 0) chips.push(chip(`−${fmt(p.outMis)} moved out`));
      if (p.aside > 0) chips.push(chip(`−${fmt(p.aside)} set aside`, 'aside'));
      if (p.moved > 0) chips.push(chip(`−${fmt(p.moved)} to a new envelope`));
    } else if (x.kind === 'save') { chips.push(countsForGoal(x) ? chip('Counts as saving', 'save') : chip('Fund for trips & bills · not counted')); if (p.aside > 0) chips.push(chip(`−${fmt(p.aside)} of spends moved out`)); }
    else if (x.kind === 'event') chips.push(chip(`${fmt(p.total)} in all${p.days ? ` · ${p.days} days` : ''}`, 'aside'));
    const tag = x.oneOff ? '<span class="rtag ev">One-off</span>' : x.toSave ? '<span class="rtag sv">→ Saving</span>' : '';
    return `<div class="rvc${x.keep ? '' : ' off'} k-${x.kind}">
      <div class="rvtop"><input type="checkbox" data-rv="row" data-id="${esc(x.id)}" ${x.keep ? 'checked' : ''} aria-label="Keep ${esc(x.name)}"><b class="rvn">${esc(x.name)}</b>${tag}</div>
      <div class="rvnums"><span class="was"><small>Was</small><s>${fmt(x.lim)}</s></span><span class="arr" aria-hidden="true">→</span>
        <label class="now"><small>New</small><span class="rs">₹</span><input class="lim" type="number" inputmode="numeric" min="0" step="100" data-rv="lim" data-id="${esc(x.id)}" value="${x.keep ? x.sug : 0}" aria-label="New limit for ${esc(x.name)}"></label>
        <span data-delta="${esc(x.id)}">${x.keep ? delta(x.lim, x.sug) : '<span class="dpill drop">Not in plan</span>'}</span></div>
      ${x.kind === 'regular' && x.keep ? `<div class="rbar" data-bar="${esc(x.id)}" role="img" aria-label="${label(r.R, true)} regular spends ${fmt(x.realNow)} against the new limit ${fmt(x.sug)}"><i class="spent${x.realNow > x.sug ? ' over' : ''}" style="width:${Math.min(100, Math.round(x.realNow / Math.max(x.sug, 1) * 100))}%"></i></div><small class="rbcap" data-cap="${esc(x.id)}">${label(r.R, true)} spends fill ${Math.round(x.realNow / Math.max(x.sug, 1) * 100)}% of the new limit</small>` : ''}
      <div class="rchips">${chips.join('')}</div>
      <details class="why"><summary>Why</summary><p>${esc(x.why)}</p></details>
    </div>`;
  };
  const groups = [
    ['Changing', r.rows.filter(x => x.kind === 'regular' && x.changed)],
    ['Becoming savings', r.rows.filter(x => x.kind === 'save')],
    ['Not carried over', r.rows.filter(x => x.kind === 'event')],
  ];
  for (const [name, list] of groups) if (list.length) h += `<h3 class="rvh">${name} <span>${list.length}</span></h3><div class="rvcards">${list.map(card).join('')}</div>`;
  if (r.newEnv.length) h += `<h3 class="rvh">New envelopes <span>${r.newEnv.length}</span></h3><div class="rvcards">${r.newEnv.map((x, i) => `<div class="rvc new${x.on ? '' : ' off'}">
      <div class="rvtop"><input type="checkbox" data-rv="new" data-i="${i}" ${x.on ? 'checked' : ''} aria-label="Add ${esc(x.name)}"><input class="nm" data-rv="newname" data-i="${i}" value="${esc(x.name)}" maxlength="40" aria-label="Envelope name"><span class="rtag ${x.type === 'save' ? 'sv' : 'nw'}">${x.type === 'save' ? 'New saving' : 'New'}</span></div>
      <div class="rvnums"><span class="was"><small>Was</small>—</span><span class="arr" aria-hidden="true">→</span>
        <label class="now"><small>New</small><span class="rs">₹</span><input class="lim" type="number" inputmode="numeric" min="0" step="100" data-rv="newlim" data-i="${i}" value="${x.limit}" aria-label="Amount"></label></div>
      <details class="why"><summary>Why</summary><p>${x.why}</p></details></div>`).join('')}</div>`;
  const same = r.rows.filter(x => (x.kind === 'fixed' || (x.kind === 'regular' && !x.changed)));
  if (same.length) h += `<details class="samebox"><summary><h3 class="rvh">Staying the same <span>${same.length}</span></h3><small>${esc(same.slice(0, 4).map(x => x.name).join(', '))}${same.length > 4 ? '…' : ''}</small></summary><div class="rvcards">${same.map(card).join('')}</div></details>`;
  if (r.saves.length) h += `<p class="quiet small">Savings envelopes stay as they are: ${r.saves.map(x => `${esc(x.name)} ${fmt(x.limit)}`).join(', ')}.</p>`;
  h += `<div class="sheet-actions"><div class="row"><button class="btn primary" data-rv="use">Use for ${label(r.next, true)}</button><button class="btn ghost" data-close-rv>Close</button></div></div>`;
  $('#rv-body').innerHTML = h;
}
$('#rv-body').addEventListener('input', ev => {
  const t = ev.target, r = review; if (!r) return;
  const row = t.dataset.id ? r.rows.find(x => x.id === t.dataset.id) : null, ne = t.dataset.i != null ? r.newEnv[+t.dataset.i] : null;
  const pill = x => { const d = x.sug - x.lim; return !x.keep ? '<span class="dpill drop">Not in plan</span>' : d === 0 ? '<span class="dpill same">Same</span>' : `<span class="dpill ${d > 0 ? 'up' : 'down'}">${d > 0 ? '▲' : '▼'} ${fmt(Math.abs(d))}</span>`; };
  if (t.dataset.rv === 'addto') { r.addTo = t.value; return; }
  if (t.dataset.rv === 'cut' && row) { // apply or undo a suggested cut, then redraw
    if (t.checked) { const c = cutOptions(r).find(c => c.id === row.id); if (c) { row.cutFrom = row.sug; row.sug = c.to; row.changed = row.sug !== row.lim; } }
    else if (row.cutFrom != null) { row.sug = row.cutFrom; delete row.cutFrom; row.changed = row.sug !== row.lim; }
    rerenderReview(); return;
  }
  if (t.dataset.rv === 'lim' && row) { if (row.cutFrom != null) delete row.cutFrom; row.sug = Math.round(+t.value || 0); if (row.sug > 0 && !row.keep) { row.keep = true; const cb = t.closest('.rvc').querySelector('[data-rv="row"]'); cb.checked = true; t.closest('.rvc').classList.remove('off'); } }
  else if (t.dataset.rv === 'row' && row) { row.keep = t.checked; t.closest('.rvc').classList.toggle('off', !t.checked); const li = t.closest('.rvc').querySelector('[data-rv="lim"]'); li.value = t.checked ? row.sug : 0; }
  else if (t.dataset.rv === 'newlim' && ne) ne.limit = Math.round(+t.value || 0);
  else if (t.dataset.rv === 'newname' && ne) ne.name = t.value;
  else if (t.dataset.rv === 'new' && ne) { ne.on = t.checked; t.closest('.rvc').classList.toggle('off', !t.checked); }
  else return;
  if (row) {
    const id = CSS.escape(row.id), d = $(`[data-delta="${id}"]`), bar = $(`[data-bar="${id}"]`), capEl = $(`[data-cap="${id}"]`); if (d) d.innerHTML = pill(row);
    const pc = Math.round(row.realNow / Math.max(row.sug, 1) * 100);
    if (bar) { const i = bar.querySelector('.spent'); i.style.width = Math.min(100, pc) + '%'; i.classList.toggle('over', row.realNow > row.sug); bar.hidden = !row.keep; }
    if (capEl) { capEl.textContent = `${label(r.R, true)} spends fill ${pc}% of the new limit`; capEl.hidden = !row.keep; }
  }
  const tt = reviewTotals(r); $('#cmp-spend').textContent = fmt(tt.spend + tt.aside); $('#cmp-save').textContent = fmt(tt.goalSave); $('#cmp-pct').textContent = `savings · ${tt.gpct}% of income`;
  $('#rv-totals').innerHTML = reviewTotalsHTML(r); $('#rv-goal').innerHTML = goalCardHTML(r);
});
// Redraw the review without losing the scroll position.
function rerenderReview() { const sc = $('#rv-body').closest('.sheet-in') || $('#rv-body').parentElement, top = sc.scrollTop; renderReview(); sc.scrollTop = top; }
$('#rv-body').addEventListener('click', ev => {
  if (ev.target.closest('[data-close-rv]')) { closeSheets(); return; }
  const ga = ev.target.closest('[data-rv="goal-add"]');
  if (ga) { const r = review, id = $('#rv-body [data-rv="addto"]').value; r.addTo = id; r.add[id] = (r.add[id] || 0) + (+ga.dataset.amt || 0); rerenderReview(); toast(`${fmt(+ga.dataset.amt)} added to savings`); return; }
  if (!ev.target.closest('[data-rv="use"]')) return;
  const r = review; closeSheets(); cur = r.next; render();
  // Same envelope ids as before, so savings totals and history carry on.
  openPlan(months[r.next] ? 'edit' : 'copy', r.R);
  const byId = new Map(r.rows.map(x => [x.id, x]));
  planDraft.envelopes = planDraft.envelopes.flatMap(e => {
    const x = byId.get(e.id) || r.rows.find(y => y.name.trim().toLowerCase() === String(e.name).trim().toLowerCase());
    if (!x) return [e];
    return x.keep ? [{ ...e, limit: x.sug + (r.add[x.id] || 0), ...(x.toSave ? { type: 'save' } : {}) }] : [];
  }).map(e => r.saves.some(v => v.id === e.id) && r.add[e.id] ? { ...e, limit: (+e.limit || 0) + r.add[e.id] } : e);
  r.newEnv.forEach((x, i) => { if (!x.on || !x.name.trim() || planDraft.envelopes.some(e => String(e.name).trim().toLowerCase() === x.name.trim().toLowerCase())) return; planDraft.envelopes.push({ id: uid(), name: x.name.trim(), limit: x.limit + (x.type === 'save' ? r.add['new' + i] || 0 : 0), type: x.type || 'spend' }); });
  if (!+$('#plan-salary').value && r.plainSalary) $('#plan-salary').value = r.plainSalary;
  renderPlanRows(); toast('Check the amounts and tap Save');
});

/* ---------- download transactions (Excel / PDF), made on this phone ---------- */
const loadScript = src => new Promise((ok, bad) => { if (document.querySelector(`script[src="${src}"]`)) return ok(); const t = document.createElement('script'); t.src = src; t.onload = ok; t.onerror = () => bad(new Error('Could not load ' + src)); document.head.appendChild(t); });
// k given: that one month is picked (the month screen's Download button); otherwise everything.
function openExport(k) {
  const keys = allKeys(); if (!keys.length) { toast('Nothing logged yet.'); return; }
  const opts = keys.map(k => `<option value="${k}">${label(k, true)}</option>`).join('');
  $('#ex-from').innerHTML = opts; $('#ex-to').innerHTML = opts;
  const one = k && keys.includes(k);
  $('#ex-from').value = one ? k : keys[0]; $('#ex-to').value = one ? k : keys[keys.length - 1];
  msg($('#ex-err'), ''); exReady = null; $('#ex-ready').hidden = true; exportCount(); openSheet('exportSheet');
}
function exportRange() { let a = $('#ex-from').value, b = $('#ex-to').value; if (a > b) [a, b] = [b, a]; return [a, b]; }
function exportCount() { const [a, b] = exportRange(); const n = txns.filter(x => x.month >= a && x.month <= b).length + moves.filter(x => x.month >= a && x.month <= b).length; $('#ex-count').textContent = `${n} entr${n === 1 ? 'y' : 'ies'} from ${label(a)} to ${label(b)}.`; }
const exChanged = () => { exReady = null; $('#ex-ready').hidden = true; exportCount(); };
$('#ex-from').addEventListener('change', exChanged); $('#ex-to').addEventListener('change', exChanged);
// Real names in files that may be shared (not "you").
const who = u => (u && household && household.memberNames && household.memberNames[u]) || (u === (me && me.uid) ? myName() : '') || '';
const envNameOf = x => { const pl = months[x.month]; const e = pl && pl.envelopes.find(v => v.id === x.envelopeId); return (e && e.name) || x.envelopeName || ''; };
function exportData(a, b) {
  const inRange = x => x.month >= a && x.month <= b;
  const keys = allKeys().filter(k => k >= a && k <= b);
  const summary = keys.map(k => { const st = stats(k), f = flow(k); return {
    'Month': label(k, true), 'Salary': st.salary, 'Other money in': f.moneyIn, 'Spending budget': st.budget, 'Spent': st.spent,
    'Savings target': st.saveTarget, 'Saved & invested': st.saved, 'Used from Reserve': f.used, 'Bank match': f.adj,
    'Left over (to Reserve)': f.toReserve, 'Reserve at month-end': Math.round(reserveOpening(k) + f.net), 'Emergency overrides': overridesUsed(k) }; });
  const tx = txns.filter(inRange).sort((p, q) => p.date.localeCompare(q.date) || (p.at || 0) - (q.at || 0)).map(x => {
    const pl = months[x.month], e = pl && pl.envelopes.find(v => v.id === x.envelopeId);
    return { 'Date': x.date, 'Month': label(x.month, true), 'Type': x.fromReserve ? (x.reserveUse === 'invest' ? 'Invested from Reserve' : 'Spent from Reserve') : isSave(e || { name: x.envelopeName || '' }) ? 'Saving' : 'Spend',
      'Envelope': envNameOf(x), 'Amount': x.amount, 'Description': x.note || '', 'Payee': x.payeeName || '', 'Logged by': who(x.by), 'Paid via': x.via === 'upi' ? 'UPI' : '',
      'Emergency override': x.override ? 'Yes' : '', 'Limit broken': x.breach ? 'Yes' : '', 'Reason': x.overrideReason || x.reason || '', 'Edited': x.editedAt ? 'Yes' : '' };
  });
  const mv = moves.filter(inRange).sort((p, q) => (p.date || '').localeCompare(q.date || '')).map(m => ({
    'Date': m.date, 'Month': label(m.month, true), 'Type': m.kind === 'in' ? 'Money in' : m.kind === 'adjust' ? (m.start ? 'Starting bank balance' : 'Bank match') : 'Loan prepaid from Reserve',
    'Amount': m.kind === 'adjust' && m.dir !== 'in' ? -m.amount : m.amount, 'Details': m.kind === 'in' ? [m.source, m.note].filter(Boolean).join(' · ') : m.kind === 'adjust' ? `${m.dir === 'in' ? 'Other money in' : 'Unlogged spends'}; bank showed ${fmt(m.balance)}, SpendWise estimated ${fmt(m.estimate)}${m.note ? ' · ' + m.note : ''}` : `${m.loanName || ''}${m.reason ? ' · ' + m.reason : ''}`,
    'By': who(m.by) }));
  const lim = []; for (const k of keys) for (const o of (months[k] && months[k].limitOverrides) || []) lim.push({ 'Month': label(k, true), 'Spending budget from': o.from, 'To': o.to, 'Reason': o.reason || '', 'By': who(o.by) });
  const appr = requests.filter(r => r.month >= a && r.month <= b).sort((p, q) => (p.requestedAt || 0) - (q.requestedAt || 0)).map(r => ({
    'Asked on': r.requestedAt ? new Date(r.requestedAt).toISOString().slice(0, 10) : '', 'Month': label(r.month, true), 'Asked by': who(r.requestedBy),
    'Change': r.changes.map(c => c.kind === 'reserve' ? reserveUseText(c) : c.kind === 'txn' ? `${c.action === 'delete' ? 'Delete' : 'Edit'} a ${fmt((c.before || {}).amount || 0)} entry in ${(c.before || {}).envelopeName || ''}` : c.kind === 'rule' ? `${c.name}: ${fmtRule(c, c.from)} → ${fmtRule(c, c.to)}` : c.isNew ? `New envelope ${c.name}: ${fmt(c.to)}` : `${c.name}: ${fmt(c.from)} → ${fmt(c.to)}`).join('; '),
    'Reason': r.reason || '', 'Status': cap(r.status), 'Decided by': who(r.decidedBy), 'Decided on': r.decidedAt ? new Date(r.decidedAt).toISOString().slice(0, 10) : '' }));
  return { summary, tx, mv, lim, appr };
}
// Phones only open the share sheet straight after a tap, and making the file takes longer than that.
// So on phones the file is made first and a second tap ("Save or share the file") hands it over.
let exReady = null;
const isPhone = /Android|iPhone|iPad/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
function downloadBlob(name, blob) { const url = URL.createObjectURL(blob), aEl = document.createElement('a'); aEl.href = url; aEl.download = name; document.body.appendChild(aEl); aEl.click(); aEl.remove(); setTimeout(() => URL.revokeObjectURL(url), 60000); }
async function saveFile(name, blob) {
  if (!isPhone) { downloadBlob(name, blob); return; }
  exReady = { name, blob }; $('#ex-name').textContent = name; $('#ex-ready').hidden = false; $('#ex-save').focus();
}
$('#ex-save').addEventListener('click', async () => {
  if (!exReady) return; const { name, blob } = exReady;
  try {
    const file = new File([blob], name, { type: blob.type });
    if (navigator.canShare && navigator.canShare({ files: [file] })) { await navigator.share({ files: [file], title: name }); return; }
  } catch (e) { if (e && e.name === 'AbortError') return; console.warn(e); }
  downloadBlob(name, blob); // no file sharing here: a normal download (Android saves it to Downloads)
});
const fileBase = (a, b) => `SpendWise ${a === b ? label(a, true) : label(a, true) + ' to ' + label(b, true)}`.replace(/[^\w &.-]/g, '');
$('#ex-xlsx').addEventListener('click', async () => {
  const [a, b] = exportRange(), btn = $('#ex-xlsx'); btn.disabled = true;
  try {
    await loadScript('vendor/xlsx.full.min.js'); const X = window.XLSX, d = exportData(a, b), wb = X.utils.book_new();
    const add = (rows, name, empty) => X.utils.book_append_sheet(wb, X.utils.json_to_sheet(rows.length ? rows : [{ '': empty }]), name);
    add(d.summary, 'Monthly summary', 'No months'); add(d.tx, 'Spends & savings', 'Nothing logged'); add(d.mv, 'Money in & bank', 'None');
    add(d.lim, 'Limit raises (overrides)', 'None'); add(d.appr, 'Approvals', 'None');
    const out = X.write(wb, { bookType: 'xlsx', type: 'array' });
    await saveFile(fileBase(a, b) + '.xlsx', new Blob([out], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }));
  } catch (e) { console.error(e); msg($('#ex-err'), 'Could not make the Excel file. Try again.'); }
  finally { btn.disabled = false; }
});
$('#ex-pdf').addEventListener('click', async () => {
  const [a, b] = exportRange(), btn = $('#ex-pdf'); btn.disabled = true;
  try {
    await loadScript('vendor/jspdf.umd.min.js'); await loadScript('vendor/jspdf.plugin.autotable.min.js');
    const { jsPDF } = window.jspdf, d = exportData(a, b), pdf = new jsPDF({ orientation: 'landscape', unit: 'pt', format: 'a4' });
    // The PDF's built-in font has no ₹ sign, so amounts are written as "Rs".
    const rs = v => (v < 0 ? '-' : '') + 'Rs ' + Math.round(Math.abs(+v || 0)).toLocaleString('en-IN');
    // Same for text cells (approvals say "₹2,000 → ₹4,000"): the built-in font has neither ₹ nor →.
    const pdfText = v => String(v ?? '').replace(/₹\s?/g, 'Rs ').replace(/→/g, '->').replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/[–—]/g, '-').replace(/…/g, '...');
    const table = (title, rows, money) => {
      if (!rows.length) return;
      let y = (pdf.lastAutoTable ? pdf.lastAutoTable.finalY : 70) + 28; if (y > 520) { pdf.addPage(); y = 50; }
      pdf.setFontSize(12); pdf.setTextColor(29, 35, 64); pdf.text(title, 40, y);
      const head = Object.keys(rows[0]);
      pdf.autoTable({ startY: y + 8, head: [head], body: rows.map(r => head.map(k => money.includes(k) ? rs(r[k]) : pdfText(r[k]))), styles: { fontSize: 7.5, cellPadding: 3, overflow: 'linebreak' }, headStyles: { fillColor: [31, 111, 224] }, margin: { left: 40, right: 40 } });
    };
    pdf.setFontSize(18); pdf.setTextColor(29, 35, 64); pdf.text('SpendWise India: transactions', 40, 46);
    pdf.setFontSize(9); pdf.setTextColor(107, 111, 134);
    pdf.text(`${label(a)}${a === b ? '' : ' to ' + label(b)} · ${Object.values((household && household.memberNames) || {}).join(', ')} · made ${new Date().toLocaleDateString('en-IN')}`, 40, 62);
    table('Monthly summary', d.summary, ['Salary', 'Other money in', 'Spending budget', 'Spent', 'Savings target', 'Saved & invested', 'Used from Reserve', 'Bank match', 'Left over (to Reserve)', 'Reserve at month-end']);
    table('Spends & savings', d.tx.map(({ Month, Edited, ...r }) => r), ['Amount']);
    table('Money in & bank', d.mv.map(({ Month, ...r }) => r), ['Amount']);
    table('Limit raises (emergency overrides)', d.lim, ['Spending budget from', 'To']);
    table('Approvals', d.appr, []);
    const n = pdf.getNumberOfPages(); for (let i = 1; i <= n; i++) { pdf.setPage(i); pdf.setFontSize(8); pdf.setTextColor(150); pdf.text(`Page ${i} of ${n}`, pdf.internal.pageSize.getWidth() - 90, pdf.internal.pageSize.getHeight() - 20); }
    await saveFile(fileBase(a, b) + '.pdf', pdf.output('blob'));
  } catch (e) { console.error(e); msg($('#ex-err'), 'Could not make the PDF. Try again.'); }
  finally { btn.disabled = false; }
});
$('#acctExport').addEventListener('click', () => { closeSheets(); openExport(); });


/* ---------- events ---------- */
$('#main').addEventListener('change', ev => {
  const t = ev.target.closest('[data-taxtag]'); if (!t) return;
  updateDoc(hhRef(), { ['taxTags.' + t.dataset.taxtag.replace(/[.#$/[\]~*]/g, '_')]: t.value }).catch(() => toast('Could not save. Try again.'));
});
$('#main').addEventListener('click', ev => {
  const b = ev.target.closest('[data-act]'); if (!b) return; const a = b.dataset.act;
  if (a === 'addto') openAdd(b.dataset.env);
  else if (a === 'copy') openPlan('copy', b.dataset.k);
  else if (a === 'fresh') openPlan('fresh');
  else if (a === 'edit') openPlan('edit');
  else if (a === 'funds') openFunds();
  else if (a === 'stmt') openStmt();
  else if (a === 'money-in') openMoneyIn();
  else if (a === 'review') openReview(months[cur] ? cur : shiftKey(cur, -1));
  else if (a === 'export-month') openExport(cur);
  else if (a === 'bank') openBank();
  else if (a === 'use-reserve') openUse();
  else if (a === 'mv-del') {
    const id = b.dataset.id;
    if (armed !== id) { armed = id; clearTimeout(armTimer); armTimer = setTimeout(() => { armed = null; render(); }, 3500); render(); return; }
    armed = null; clearTimeout(armTimer);
    deleteDoc(doc(fs, 'households', hid, 'txns', id)).catch(() => toast('Could not delete. Try again.'));
    toast('Deleted');
  }
  else if (a === 'edit-tx') openEdit(b.dataset.id);
  else if (a === 'filter') { filterEnv = b.dataset.env; render(); }
  else if (a === 'rq-approve') decideRequest(b.dataset.id, true);
  else if (a === 'rq-decline') decideRequest(b.dataset.id, false);
  else if (a === 'rq-cancel') { deleteDoc(doc(fs, 'households', hid, 'requests', b.dataset.id)).catch(() => toast('Could not withdraw. Try again.')); toast('Request withdrawn'); }
  else if (a === 'del') {
    const id = b.dataset.id;
    if (armed !== id) { armed = id; clearTimeout(armTimer); armTimer = setTimeout(() => { armed = null; render(); }, 3500); render(); return; }
    armed = null; clearTimeout(armTimer);
    deleteDoc(doc(fs, 'households', hid, 'txns', id)).catch(() => toast('Could not delete. Try again.'));
    toast('Spend deleted');
  }
});
$('#fab').addEventListener('click', () => openAdd());
$('#fabPay').addEventListener('click', () => openPay());
$('#backdrop').addEventListener('click', () => closeSheets());
document.querySelectorAll('[data-close]').forEach(b => b.addEventListener('click', () => closeSheets()));
document.addEventListener('keydown', e => { if (e.key === 'Escape') closeSheets(); });
$('#prev').addEventListener('click', () => { cur = shiftKey(cur, -1); filterEnv = 'all'; render(); });
$('#next').addEventListener('click', () => { cur = shiftKey(cur, 1); filterEnv = 'all'; render(); });
$('#mlabel').addEventListener('click', () => { cur = THIS; filterEnv = 'all'; render(); });
$('#tab-month').addEventListener('click', () => { view = 'month'; render(); });
$('#tab-trends').addEventListener('click', () => { view = 'trends'; render(); });
let rz; addEventListener('resize', () => { clearTimeout(rz); rz = setTimeout(() => { if (view === 'trends') render(); }, 150); });

/* ---------- install prompt ---------- */
(() => {
  const KEY = 'envelopes.installDismissed';
  const standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
  let dismissed = false; try { dismissed = localStorage.getItem(KEY) === '1'; } catch { /* ignore */ }
  if (standalone || dismissed) return;
  const bar = $('#installBar'), btn = $('#installBtn'), text = $('#installText');
  let deferred = null;
  addEventListener('beforeinstallprompt', e => {
    e.preventDefault(); deferred = e;
    text.textContent = 'Install SpendWise on your home screen to use it like an app.';
    btn.hidden = false; bar.hidden = false;
  });
  if (isIOS) {
    text.textContent = 'To use SpendWise like an app: in Safari, tap the Share button, then “Add to Home Screen”.';
    bar.hidden = false;
  }
  btn.addEventListener('click', async () => {
    if (!deferred) return;
    deferred.prompt();
    try { await deferred.userChoice; } catch { /* ignore */ }
    deferred = null; bar.hidden = true;
  });
  addEventListener('appinstalled', () => { bar.hidden = true; });
  $('#installClose').addEventListener('click', () => { bar.hidden = true; try { localStorage.setItem(KEY, '1'); } catch { /* ignore */ } });
})();

updateOnline();
if ('serviceWorker' in navigator) {
  // Reload once when a new version takes over, so updates appear without reopening twice.
  const hadController = !!navigator.serviceWorker.controller;
  let reloaded = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!hadController || reloaded) return;
    const busy = ['addSheet', 'planSheet', 'paySheet', 'confirmSheet'].some(id => !$('#' + id).hidden);
    if (busy) return;
    reloaded = true; location.reload();
  });
  navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' })
    .then(reg => { document.addEventListener('visibilitychange', () => { if (!document.hidden) reg.update().catch(() => {}); }); })
    .catch(() => {});
}
