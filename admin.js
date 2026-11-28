/* =========================================================
   BarqChat Admin — محرك الإدارة والسيطرة المركزية (admin.js)
   ========================================================= */

import { initializeApp } from 'https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js';
import { getAuth, signInAnonymously } from 'https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js';
import {
  getDatabase, ref, set, get, push, update, remove, onValue
} from 'https://www.gstatic.com/firebasejs/10.14.1/firebase-database.js';

/* ---------------------------------------------------------
   1. إعدادات الربط بمشروع Firebase (barqchat)
   --------------------------------------------------------- */
const firebaseConfig = {
  apiKey: "AIzaSyClGImVQjvVegjuno0RLVMlqO5OOIhVUCI",
  authDomain: "barqchat.firebaseapp.com",
  databaseURL: "https://barqchat-default-rtdb.firebaseio.com",
  projectId: "barqchat",
  storageBucket: "barqchat.firebasestorage.app",
  messagingSenderId: "987977036638",
  appId: "1:987977036638:web:5e875aabb86363227a15cf",
  measurementId: "G-5JYDRZYFHZ"
};

const fbApp = initializeApp(firebaseConfig);
const auth = getAuth(fbApp);
const db = getDatabase(fbApp);

/* ---------------------------------------------------------
   2. الحالة العامة وأدوات التشفير المحلية
   --------------------------------------------------------- */
const ADMIN_SESSION_KEY = 'barq_admin_unlocked_v1';
const ADMIN_THEME_KEY = 'barq_admin_theme_v1';

const state = {
  isFirstSetup: false,
  isUnlocked: false,
  users: {},
  presence: {},
  activity: {},
  squads: {},
  invites: {},
  reports: {},
  config: {
    inviteOnly: false,
    authorizedDomains: [],
    awarenessText: '',
    appPublicUrl: '',
    broadcast: { active: false, text: '' }
  },
  unsubscribers: []
};

const $ = (id) => document.getElementById(id);

async function hashAdminPassword(password) {
  const enc = new TextEncoder();
  const keyMaterial = await crypto.subtle.importKey(
    'raw',
    enc.encode(password),
    { name: 'PBKDF2' },
    false,
    ['deriveBits']
  );
  const bits = await crypto.subtle.deriveBits(
    {
      name: 'PBKDF2',
      salt: enc.encode('barqchat-admin-master-salt-v1'),
      iterations: 120000,
      hash: 'SHA-256'
    },
    keyMaterial,
    256
  );
  return Array.from(new Uint8Array(bits))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function generateInviteCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const rand = new Uint8Array(8);
  crypto.getRandomValues(rand);
  let part1 = '';
  let part2 = '';
  for (let i = 0; i < 4; i++) part1 += chars[rand[i] % chars.length];
  for (let i = 4; i < 8; i++) part2 += chars[rand[i] % chars.length];
  return `BRQ-${part1}-${part2}`;
}

function formatDateTime(ts) {
  if (!ts) return '—';
  return new Date(ts).toLocaleString('ar-SA', {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit'
  });
}

function formatNumber(n) {
  return Number(n || 0).toLocaleString('ar-SA');
}

/* ---------------------------------------------------------
   3. الإشعارات والنوافذ المنبثقة والتأكيد
   --------------------------------------------------------- */
function toast(message, type = 'info', duration = 3800) {
  const box = $('toast-container');
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.textContent = message;
  box.appendChild(el);
  setTimeout(() => {
    el.style.opacity = '0';
    setTimeout(() => el.remove(), 250);
  }, duration);
}

function openModal(id) {
  const el = $(id);
  if (el) el.classList.remove('hidden');
}

function closeModal(id) {
  const el = $(id);
  if (el) el.classList.add('hidden');
}

function confirmAdminAction(title, body, confirmLabel = 'نعم، تأكيد') {
  return new Promise((resolve) => {
    $('admin-confirm-title').textContent = title;
    $('admin-confirm-body').textContent = body;
    $('btn-admin-confirm-yes').textContent = confirmLabel;
    openModal('admin-confirm-modal');

    const done = (val) => {
      closeModal('admin-confirm-modal');
      $('btn-admin-confirm-yes').onclick = null;
      $('btn-admin-confirm-no').onclick = null;
      $('btn-admin-confirm-close').onclick = null;
      resolve(val);
    };

    $('btn-admin-confirm-yes').onclick = () => done(true);
    $('btn-admin-confirm-no').onclick = () => done(false);
    $('btn-admin-confirm-close').onclick = () => done(false);
  });
}

/* ---------------------------------------------------------
   4. بوابة دخول المدير (إعداد أول مرة + تسجيل دخول مشفر)
   --------------------------------------------------------- */
async function checkAdminSetup() {
  const snap = await get(ref(db, 'adminMeta/passHash'));
  const savedHash = snap.val();

  if (!savedHash) {
    state.isFirstSetup = true;
    $('admin-auth-subtitle').textContent = 'تأسيس كلمة مرور الإدارة لأول مرة';
    $('admin-setup-hint').classList.remove('hidden');
    $('admin-pass-confirm-wrap').classList.remove('hidden');
    $('btn-admin-login').textContent = 'حفظ كلمة المرور وفتح اللوحة';
  } else {
    state.isFirstSetup = false;
    $('admin-auth-subtitle').textContent = 'أدخل كلمة المرور الرئيسية لفتح مركز السيطرة';
    $('admin-setup-hint').classList.add('hidden');
    $('admin-pass-confirm-wrap').classList.add('hidden');
    $('btn-admin-login').textContent = 'دخول لوحة التحكم';

    // استعادة الجلسة داخل نفس التبويب فقط (sessionStorage)
    if (sessionStorage.getItem(ADMIN_SESSION_KEY) === savedHash) {
      unlockDashboard();
    }
  }
}

async function handleAdminAuthSubmit(e) {
  e.preventDefault();
  const pass = $('admin-pass-input').value.trim();
  if (pass.length < 6) {
    return toast('يجب أن تتكون كلمة مرور الإدارة من 6 أحرف أو أرقام على الأقل.', 'error');
  }

  $('btn-admin-login').disabled = true;
  try {
    const hashed = await hashAdminPassword(pass);

    if (state.isFirstSetup) {
      const confirmPass = $('admin-pass-confirm').value.trim();
      if (pass !== confirmPass) {
        throw new Error('كلمتا المرور غير متطابقتين.');
      }
      await set(ref(db, 'adminMeta'), {
        passHash: hashed,
        setupAt: Date.now()
      });
      sessionStorage.setItem(ADMIN_SESSION_KEY, hashed);
      toast('تم تأمين لوحة التحكم بكلمة مرورك الرئيسية بنجاح.', 'success');
      unlockDashboard();
    } else {
      const snap = await get(ref(db, 'adminMeta/passHash'));
      if (snap.val() !== hashed) {
        throw new Error('كلمة مرور الإدارة غير صحيحة.');
      }
      sessionStorage.setItem(ADMIN_SESSION_KEY, hashed);
      toast('أهلاً بك في مركز السيطرة — BarqChat Admin', 'success');
      unlockDashboard();
    }
  } catch (err) {
    toast(err.message || 'تعذر التحقق من كلمة المرور. تأكد من نشر قواعد Firebase.', 'error', 5000);
  } finally {
    $('btn-admin-login').disabled = false;
  }
}

function unlockDashboard() {
  state.isUnlocked = true;
  $('admin-auth-screen').classList.add('hidden');
  $('admin-shell').classList.remove('hidden');
  $('admin-pass-input').value = '';
  $('admin-pass-confirm').value = '';
  startRealtimeSubscriptions();
}

function lockAndLogout() {
  state.unsubscribers.forEach((u) => { try { u(); } catch (_) {} });
  state.unsubscribers = [];
  sessionStorage.removeItem(ADMIN_SESSION_KEY);
  state.isUnlocked = false;
  $('admin-shell').classList.add('hidden');
  $('admin-auth-screen').classList.remove('hidden');
  toast('تم قفل لوحة التحكم بنجاح.', 'info');
}

/* ---------------------------------------------------------
   5. الاشتراكات اللحظية مع Firebase (تحديث فوري بدون إعادة تحميل)
   --------------------------------------------------------- */
function startRealtimeSubscriptions() {
  state.unsubscribers.forEach((u) => { try { u(); } catch (_) {} });
  state.unsubscribers = [];

  const u1 = onValue(ref(db, 'users'), (snap) => {
    state.users = snap.val() || {};
    renderOverviewStats();
    renderUsersList();
  });

  const u2 = onValue(ref(db, 'presence'), (snap) => {
    state.presence = snap.val() || {};
    renderOverviewStats();
    renderUsersList();
  });

  const u3 = onValue(ref(db, 'activity'), (snap) => {
    state.activity = snap.val() || {};
    renderOverviewStats();
    renderRecentActivity();
  });

  const u4 = onValue(ref(db, 'activeSquads'), (snap) => {
    state.squads = snap.val() || {};
    renderOverviewStats();
  });

  const u5 = onValue(ref(db, 'invites'), (snap) => {
    state.invites = snap.val() || {};
    renderInvitesList();
  });

  const u6 = onValue(ref(db, 'reports'), (snap) => {
    state.reports = snap.val() || {};
    renderOverviewStats();
    renderReportsList();
  });

  const u7 = onValue(ref(db, 'config'), (snap) => {
    const cfg = snap.val() || {};
    state.config = {
      inviteOnly: Boolean(cfg.inviteOnly),
      authorizedDomains: Array.isArray(cfg.authorizedDomains)
        ? cfg.authorizedDomains
        : Object.values(cfg.authorizedDomains || {}),
      awarenessText: cfg.awarenessText || '',
      appPublicUrl: cfg.appPublicUrl || '',
      broadcast: cfg.broadcast || { active: false, text: '' }
    };
    renderSecurityAndConfig();
  });

  state.unsubscribers.push(u1, u2, u3, u4, u5, u6, u7);
}

/* ---------------------------------------------------------
   6. عرض النبض والإحصائيات الحية (الآن / يومي / أسبوعي / شهري)
   --------------------------------------------------------- */
function renderOverviewStats() {
  const now = Date.now();
  const DAY = 24 * 60 * 60 * 1000;
  const WEEK = 7 * DAY;
  const MONTH = 30 * DAY;

  // عدد الهويات المتصلة حالياً
  const onlineCount = Object.values(state.presence).filter((devs) => devs && Object.keys(devs).length > 0).length;

  // النشطون اليوم / الأسبوع / الشهر
  const activities = Object.values(state.activity);
  let dau = 0, wau = 0, mau = 0;
  for (const a of activities) {
    const diff = now - (a.lastActive || a.createdAt || 0);
    if (diff <= DAY) dau++;
    if (diff <= WEEK) wau++;
    if (diff <= MONTH) mau++;
  }

  const totalUsers = Object.keys(state.users).length;
  const activeSquadsCount = Object.values(state.squads).filter((s) => s && s.active).length;
  const openReportsCount = Object.values(state.reports).filter((r) => r && r.status === 'open').length;

  $('stat-online').textContent = formatNumber(onlineCount);
  $('stat-dau').textContent = formatNumber(dau);
  $('stat-wau').textContent = formatNumber(wau);
  $('stat-mau').textContent = formatNumber(mau);
  $('stat-total-users').textContent = formatNumber(totalUsers);
  $('stat-squads').textContent = formatNumber(activeSquadsCount);
  $('stat-open-reports').textContent = formatNumber(openReportsCount);

  const badge = $('nav-reports-badge');
  badge.textContent = String(openReportsCount);
  badge.classList.toggle('hidden', openReportsCount === 0);
}

function renderRecentActivity() {
  const box = $('overview-activity-list');
  box.innerHTML = '';

  const rows = Object.entries(state.activity)
    .map(([id, info]) => ({ id, ...info }))
    .sort((a, b) => (b.lastActive || 0) - (a.lastActive || 0))
    .slice(0, 12);

  if (rows.length === 0) {
    const p = document.createElement('p');
    p.className = 'empty-msg';
    p.textContent = 'لا توجد نشاطات مسجلة بعد.';
    box.appendChild(p);
    return;
  }

  for (const item of rows) {
    const isOnline = Boolean(state.presence[item.id] && Object.keys(state.presence[item.id]).length > 0);
    const card = document.createElement('div');
    card.className = 'row-card';

    const info = document.createElement('div');
    info.className = 'row-info';

    const title = document.createElement('div');
    title.className = 'row-title';

    const nameSpan = document.createElement('span');
    nameSpan.textContent = item.name || 'مستخدم';

    const code = document.createElement('code');
    code.textContent = item.id;

    const pill = document.createElement('span');
    pill.className = `pill ${isOnline ? 'green' : 'amber'}`;
    pill.textContent = isOnline ? 'متصل الآن' : 'غير متصل';

    title.append(nameSpan, code, pill);

    const meta = document.createElement('div');
    meta.className = 'row-meta';
    meta.textContent = `آخر نشاط: ${formatDateTime(item.lastActive)} • تاريخ التسجيل: ${formatDateTime(item.createdAt)}`;

    info.append(title, meta);
    card.appendChild(info);
    box.appendChild(card);
  }
}

/* ---------------------------------------------------------
   7. نظام الدعوات الهجين (رموز مشفرة + روابط ذكية مرنة)
   --------------------------------------------------------- */
async function handleCreateInvite(e) {
  e.preventDefault();
  const label = $('inv-label').value.trim();
  const maxUses = Math.min(1000000, Math.max(1, parseInt($('inv-max-uses').value, 10) || 1));
  const expiryHours = parseInt($('inv-expiry').value, 10) || 0;
  let code = $('inv-custom-code').value.trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '');

  if (!label) return toast('اكتب وصفاً للدعوة لتتذكرها بسهولة.', 'error');
  if (!code) code = generateInviteCode();

  const existing = await get(ref(db, `invites/${code}`));
  if (existing.exists()) {
    return toast('هذا الرمز مستخدم مسبقاً، اختر رمزاً آخر أو اتركه فارغاً للتوليد العشوائي.', 'error');
  }

  const now = Date.now();
  const expiresAt = expiryHours > 0 ? now + expiryHours * 3600 * 1000 : null;

  await set(ref(db, `invites/${code}`), {
    label,
    maxUses,
    usedCount: 0,
    active: true,
    expiresAt,
    createdAt: now
  });

  $('invite-form').reset();
  $('inv-max-uses').value = '10';
  toast(`تم إصدار رمز الدعوة بنجاح: ${code}`, 'success', 5000);
}

function buildInviteLink(code) {
  let base = (state.config.appPublicUrl || '').trim();
  if (!base) return `?invite=${encodeURIComponent(code)}`;
  if (!/^https?:\/\//i.test(base)) base = `https://${base}`;
  const sep = base.includes('?') ? '&' : '?';
  return `${base.replace(/\/+$/, '')}${sep}invite=${encodeURIComponent(code)}`;
}

function renderInvitesList() {
  const box = $('invites-list');
  box.innerHTML = '';

  const entries = Object.entries(state.invites)
    .map(([code, data]) => ({ code, ...data }))
    .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));

  if (entries.length === 0) {
    const p = document.createElement('p');
    p.className = 'empty-msg';
    p.textContent = 'لم يتم إصدار أي دعوات بعد.';
    box.appendChild(p);
    return;
  }

  for (const inv of entries) {
    const expired = Boolean(inv.expiresAt && Date.now() > inv.expiresAt);
    const full = (inv.usedCount || 0) >= (inv.maxUses || 1);
    const isUsable = inv.active && !expired && !full;

    const card = document.createElement('div');
    card.className = 'row-card';

    const info = document.createElement('div');
    info.className = 'row-info';

    const title = document.createElement('div');
    title.className = 'row-title';

    const codeEl = document.createElement('code');
    codeEl.textContent = inv.code;

    const lbl = document.createElement('span');
    lbl.textContent = inv.label || 'دعوة';

    const statusPill = document.createElement('span');
    statusPill.className = `pill ${isUsable ? 'green' : 'red'}`;
    statusPill.textContent = !inv.active ? 'موقوفة'
      : expired ? 'منتهية الصلاحية'
      : full ? 'مكتملة المقاعد'
      : 'نشطة';

    title.append(codeEl, lbl, statusPill);

    const meta = document.createElement('div');
    meta.className = 'row-meta';
    const expiryText = inv.expiresAt ? `تنتهي: ${formatDateTime(inv.expiresAt)}` : 'صلاحية مفتوحة';
    meta.textContent = `المستخدمون: ${formatNumber(inv.usedCount || 0)} من ${formatNumber(inv.maxUses)} • ${expiryText}`;

    info.append(title, meta);

    const actions = document.createElement('div');
    actions.className = 'row-actions';

    const btnCopyCode = document.createElement('button');
    btnCopyCode.className = 'btn-soft';
    btnCopyCode.textContent = 'نسخ الرمز';
    btnCopyCode.onclick = () => {
      navigator.clipboard.writeText(inv.code);
      toast(`تم نسخ الرمز: ${inv.code}`, 'success');
    };

    const btnCopyLink = document.createElement('button');
    btnCopyLink.className = 'btn-soft';
    btnCopyLink.textContent = 'نسخ الرابط الذكي';
    btnCopyLink.onclick = () => {
      const link = buildInviteLink(inv.code);
      navigator.clipboard.writeText(link);
      toast(
        state.config.appPublicUrl
          ? 'تم نسخ رابط الدعوة الذكي جاهزاً للإرسال.'
          : 'تم النسخ. نصيحة: احفظ رابط التطبيق العام أعلاه ليظهر الرابط الكامل.',
        'success',
        4500
      );
    };

    const btnToggle = document.createElement('button');
    btnToggle.className = inv.active ? 'btn-danger-sm' : 'btn-success-sm';
    btnToggle.textContent = inv.active ? 'إيقاف فوري' : 'إعادة تفعيل';
    btnToggle.onclick = async () => {
      await update(ref(db, `invites/${inv.code}`), { active: !inv.active });
      toast(inv.active ? 'تم إيقاف رمز الدعوة فوراً.' : 'تمت إعادة تفعيل الرمز.', 'info');
    };

    const btnDelete = document.createElement('button');
    btnDelete.className = 'btn-danger-sm';
    btnDelete.textContent = 'حذف';
    btnDelete.onclick = async () => {
      const ok = await confirmAdminAction('حذف سجل الدعوة', `هل تريد حذف الرمز ${inv.code} نهائياً؟`, 'حذف نهائي');
      if (!ok) return;
      await remove(ref(db, `invites/${inv.code}`));
      toast('تم حذف الدعوة.', 'info');
    };

    actions.append(btnCopyCode, btnCopyLink, btnToggle, btnDelete);
    card.append(info, actions);
    box.appendChild(card);
  }
}

/* ---------------------------------------------------------
   8. الدرع الأمني، اعتماد النطاقات، التوعية، والتنبيه العام
   --------------------------------------------------------- */
function renderSecurityAndConfig() {
  $('toggle-invite-only').checked = state.config.inviteOnly;

  if (document.activeElement !== $('invite-app-url')) {
    $('invite-app-url').value = state.config.appPublicUrl || '';
  }
  if (document.activeElement !== $('awareness-input')) {
    $('awareness-input').value = state.config.awarenessText || '';
  }

  const bc = state.config.broadcast || {};
  $('broadcast-status').textContent = bc.active ? 'نشط ويظهر للجميع' : 'غير نشط';
  $('broadcast-status').className = bc.active ? 'pill green' : 'pill-muted';
  if (document.activeElement !== $('broadcast-input') && bc.text) {
    $('broadcast-input').value = bc.text;
  }

  // رسم شرائح النطاقات المعتمدة
  const wrap = $('domains-list');
  wrap.innerHTML = '';
  const domains = state.config.authorizedDomains || [];

  if (domains.length === 0) {
    const note = document.createElement('span');
    note.className = 'row-meta';
    note.textContent = 'لا توجد نطاقات مقيدة حالياً — التطبيق متاح للتجربة على أي رابط حتى تعتمد نطاقك الرسمي.';
    wrap.appendChild(note);
    return;
  }

  for (const domain of domains) {
    const chip = document.createElement('div');
    chip.className = 'domain-chip';

    const span = document.createElement('span');
    span.textContent = domain;

    const del = document.createElement('button');
    del.textContent = '✕';
    del.title = 'إزالة النطاق';
    del.onclick = async () => {
      const updated = domains.filter((d) => d !== domain);
      await update(ref(db, 'config'), { authorizedDomains: updated });
      toast(`تمت إزالة النطاق: ${domain}`, 'info');
    };

    chip.append(span, del);
    wrap.appendChild(chip);
  }
}

/* ---------------------------------------------------------
   9. إدارة الحسابات (حظر، تصفير الأجهزة عن بُعد، إشعار خاص)
   --------------------------------------------------------- */
function renderUsersList() {
  const box = $('users-list');
  box.innerHTML = '';
  const query = ($('user-search-input').value || '').trim().toLowerCase();

  const list = Object.entries(state.users)
    .map(([barqId, u]) => ({ barqId, ...u }))
    .filter((u) => !query || u.barqId.toLowerCase().includes(query) || (u.name || '').toLowerCase().includes(query))
    .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));

  if (list.length === 0) {
    const p = document.createElement('p');
    p.className = 'empty-msg';
    p.textContent = query ? 'لا توجد نتائج مطابقة للبحث.' : 'لا توجد حسابات مسجلة بعد.';
    box.appendChild(p);
    return;
  }

  for (const u of list) {
    const isOnline = Boolean(state.presence[u.barqId] && Object.keys(state.presence[u.barqId]).length > 0);
    const activeDevicesCount = Object.values(u.devices || {}).filter((d) => d && !d.killCommand).length;

    const card = document.createElement('div');
    card.className = 'row-card';

    const info = document.createElement('div');
    info.className = 'row-info';

    const title = document.createElement('div');
    title.className = 'row-title';

    const nameEl = document.createElement('span');
    nameEl.textContent = u.name || 'بدون اسم';

    const idEl = document.createElement('code');
    idEl.textContent = u.barqId;

    title.append(nameEl, idEl);

    if (u.burned) {
      const p = document.createElement('span');
      p.className = 'pill amber';
      p.textContent = 'محروقة بالتدوير';
      title.appendChild(p);
    } else if (u.banned) {
      const p = document.createElement('span');
      p.className = 'pill red';
      p.textContent = 'مجمد / محظور';
      title.appendChild(p);
    } else if (isOnline) {
      const p = document.createElement('span');
      p.className = 'pill green';
      p.textContent = 'متصل الآن';
      title.appendChild(p);
    }

    const meta = document.createElement('div');
    meta.className = 'row-meta';
    meta.textContent = `الأجهزة النشطة: ${activeDevicesCount} • التسجيل: ${formatDateTime(u.createdAt)}${u.invitedBy ? ` • عبر دعوة: ${u.invitedBy}` : ''}`;

    info.append(title, meta);

    const actions = document.createElement('div');
    actions.className = 'row-actions';

    // زر إرسال إشعار إداري خاص لهذا المستخدم
    const btnNotice = document.createElement('button');
    btnNotice.className = 'btn-soft';
    btnNotice.textContent = 'إشعار خاص';
    btnNotice.onclick = () => {
      $('notice-target-id').value = u.barqId;
      $('notice-text-input').value = '';
      openModal('notice-modal');
    };

    // زر تجميد / فك تجميد الحساب
    const btnBan = document.createElement('button');
    btnBan.className = u.banned ? 'btn-success-sm' : 'btn-danger-sm';
    btnBan.textContent = u.banned ? 'فك الحظر' : 'حظر وتجميد';
    btnBan.onclick = async () => {
      const actionName = u.banned ? 'فك الحظر عن الحساب' : 'حظر وتجميد الحساب';
      const ok = await confirmAdminAction(
        actionName,
        u.banned
          ? `هل تريد السماح للهوية ${u.barqId} بالعودة للعمل؟`
          : `سيتم طرد المستخدم (${u.barqId}) وتصفير جلسته فوراً. هل تؤكد؟`,
        actionName
      );
      if (!ok) return;
      await update(ref(db, `users/${u.barqId}`), { banned: !u.banned });
      if (!u.banned) await remove(ref(db, `presence/${u.barqId}`));
      toast(u.banned ? 'تم فك الحظر عن الهوية.' : 'تم حظر الهوية وطرد جلساتها فوراً.', 'success');
    };

    // زر تصفير كافة أجهزة الحساب عن بُعد
    const btnWipe = document.createElement('button');
    btnWipe.className = 'btn-danger-sm';
    btnWipe.textContent = 'تصفير الأجهزة';
    btnWipe.onclick = async () => {
      const ok = await confirmAdminAction(
        'تصفير كافة أجهزة المستخدم عن بُعد',
        `سيصدر أمر إعدام فوري لجميع الأجهزة المرتبطة بالهوية ${u.barqId} لمسح بياناتها المحلية فوراً.`,
        'إصدار أمر التصفير'
      );
      if (!ok) return;
      const updates = {};
      for (const devId of Object.keys(u.devices || {})) {
        updates[`users/${u.barqId}/devices/${devId}/killCommand`] = true;
      }
      await update(ref(db), updates);
      await remove(ref(db, `presence/${u.barqId}`));
      toast('تم إصدار أمر تصفير الأجهزة بنجاح.', 'success');
    };

    actions.append(btnNotice, btnBan, btnWipe);
    card.append(info, actions);
    box.appendChild(card);
  }
}

/* ---------------------------------------------------------
   10. مركز البلاغات والطوارئ
   --------------------------------------------------------- */
function renderReportsList() {
  const box = $('reports-list');
  box.innerHTML = '';

  const list = Object.entries(state.reports)
    .map(([id, r]) => ({ id, ...r }))
    .sort((a, b) => (b.ts || 0) - (a.ts || 0));

  if (list.length === 0) {
    const p = document.createElement('p');
    p.className = 'empty-msg';
    p.textContent = 'لا توجد بلاغات واردة حالياً.';
    box.appendChild(p);
    return;
  }

  for (const rep of list) {
    const card = document.createElement('div');
    card.className = 'row-card';

    const info = document.createElement('div');
    info.className = 'row-info';

    const title = document.createElement('div');
    title.className = 'row-title';

    const label = document.createElement('span');
    label.textContent = 'بلاغ ضد:';

    const targetCode = document.createElement('code');
    targetCode.textContent = rep.targetId || 'غير محدد';

    const pill = document.createElement('span');
    pill.className = `pill ${rep.status === 'open' ? 'red' : 'green'}`;
    pill.textContent = rep.status === 'open' ? 'مفتوح' : 'تمت المعالجة';

    title.append(label, targetCode, pill);

    const meta = document.createElement('div');
    meta.className = 'row-meta';
    meta.textContent = `السبب: ${rep.reason} • المُبلّغ: ${rep.reporterId || 'مجهول'} • الوقت: ${formatDateTime(rep.ts)}`;

    info.append(title, meta);

    const actions = document.createElement('div');
    actions.className = 'row-actions';

    if (rep.status === 'open') {
      const btnBanTarget = document.createElement('button');
      btnBanTarget.className = 'btn-danger-sm';
      btnBanTarget.textContent = 'حظر المبلّغ عنه';
      btnBanTarget.onclick = async () => {
        const ok = await confirmAdminAction('حظر الحساب المبلّغ عنه', `هل تؤكد حظر الهوية ${rep.targetId} وإغلاق البلاغ؟`, 'حظر وإغلاق');
        if (!ok) return;
        await update(ref(db, `users/${rep.targetId}`), { banned: true });
        await remove(ref(db, `presence/${rep.targetId}`));
        await update(ref(db, `reports/${rep.id}`), { status: 'resolved' });
        toast('تم حظر الحساب المشتبه به وإغلاق البلاغ.', 'success');
      };

      const btnResolve = document.createElement('button');
      btnResolve.className = 'btn-success-sm';
      btnResolve.textContent = 'إغلاق البلاغ';
      btnResolve.onclick = async () => {
        await update(ref(db, `reports/${rep.id}`), { status: 'resolved' });
        toast('تم إغلاق البلاغ.', 'info');
      };

      actions.append(btnBanTarget, btnResolve);
    }

    const btnDel = document.createElement('button');
    btnDel.className = 'btn-soft';
    btnDel.textContent = 'حذف';
    btnDel.onclick = async () => {
      await remove(ref(db, `reports/${rep.id}`));
      toast('تم حذف البلاغ من السجل.', 'info');
    };
    actions.appendChild(btnDel);

    card.append(info, actions);
    box.appendChild(card);
  }
}

/* ---------------------------------------------------------
   11. ربط الأحداث ونقطة الانطلاق
   --------------------------------------------------------- */
function bindEvents() {
  $('admin-auth-form').onsubmit = handleAdminAuthSubmit;
  $('btn-admin-logout').onclick = lockAndLogout;

  // تبديل الوضع الليلي والنهاري
  $('btn-admin-theme').onclick = () => {
    const next = document.documentElement.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
    document.documentElement.setAttribute('data-theme', next);
    localStorage.setItem(ADMIN_THEME_KEY, next);
  };

  // التنقل بين تبويبات اللوحة
  document.querySelectorAll('.nav-btn').forEach((btn) => {
    btn.onclick = () => {
      const tab = btn.dataset.tab;
      document.querySelectorAll('.nav-btn').forEach((b) => b.classList.toggle('active', b === btn));
      document.querySelectorAll('.tab-panel').forEach((p) => {
        const match = p.id === `tab-${tab}`;
        p.classList.toggle('active', match);
        p.classList.toggle('hidden', !match);
      });
    };
  });

  // إغلاق النوافذ المنبثقة
  document.querySelectorAll('.modal-close').forEach((btn) => {
    btn.onclick = () => closeModal(btn.dataset.close);
  });

  // حفظ رابط التطبيق العام لتوليد روابط الدعوة الذكية
  $('btn-save-app-url').onclick = async () => {
    const url = $('invite-app-url').value.trim();
    await update(ref(db, 'config'), { appPublicUrl: url });
    toast('تم حفظ رابط التطبيق العام لروابط الدعوات الذكية.', 'success');
  };

  // إنشاء دعوة جديدة
  $('invite-form').onsubmit = handleCreateInvite;

  // تبديل وضع "الدعوات فقط"
  $('toggle-invite-only').onchange = async (e) => {
    const val = e.target.checked;
    await update(ref(db, 'config'), { inviteOnly: val });
    toast(val ? '🛡️ تم تفعيل وضع الطوارئ: التسجيل بالدعوة فقط.' : 'تم فتح التسجيل للجميع مع استمرار عمل الدعوات.', 'info', 4500);
  };

  // إضافة نطاق معتمد (Authorized Domain)
  $('btn-add-domain').onclick = async () => {
    const raw = $('domain-input').value.trim().toLowerCase()
      .replace(/^https?:\/\//, '')
      .replace(/\/.*$/, '');
    if (!raw || !raw.includes('.')) {
      return toast('أدخل اسم نطاق صحيح مثل: chat.rawi-ye.com', 'error');
    }
    const current = state.config.authorizedDomains || [];
    if (current.includes(raw)) return toast('هذا النطاق معتمد مسبقاً.', 'info');
    await update(ref(db, 'config'), { authorizedDomains: [...current, raw] });
    $('domain-input').value = '';
    toast(`تم اعتماد النطاق الرسمي: ${raw}`, 'success');
  };

  // تحديث شريط التوعية الصامت
  $('btn-save-awareness').onclick = async () => {
    const text = $('awareness-input').value.trim();
    await update(ref(db, 'config'), { awarenessText: text });
    toast('تم تحديث نص التوعية لجميع المستخدمين فوراً.', 'success');
  };

  // إرسال / إيقاف التنبيه الإداري العام
  $('btn-send-broadcast').onclick = async () => {
    const text = $('broadcast-input').value.trim();
    if (!text) return toast('اكتب نص التنبيه العام أولاً.', 'error');
    await update(ref(db, 'config'), {
      broadcast: { active: true, text, updatedAt: Date.now() }
    });
    toast('تم نشر التنبيه الإداري العام لجميع المتصلين.', 'success');
  };

  $('btn-clear-broadcast').onclick = async () => {
    await update(ref(db, 'config'), {
      broadcast: { active: false, text: '', updatedAt: Date.now() }
    });
    $('broadcast-input').value = '';
    toast('تم إيقاف وإخفاء التنبيه العام.', 'info');
  };

  // البحث في الحسابات
  $('user-search-input').addEventListener('input', renderUsersList);

  // إرسال إشعار إداري خاص لهوية محددة
  $('btn-send-private-notice').onclick = async () => {
    const targetId = $('notice-target-id').value.trim();
    const text = $('notice-text-input').value.trim();
    if (!targetId || !text) return toast('اكتب نص الإشعار الخاص أولاً.', 'error');
    await push(ref(db, `userNotices/${targetId}`), { text, ts: Date.now() });
    closeModal('notice-modal');
    toast(`تم إرسال الإشعار الخاص إلى ${targetId}`, 'success');
  };
}

async function initAdmin() {
  const savedTheme = localStorage.getItem(ADMIN_THEME_KEY) || 'dark';
  document.documentElement.setAttribute('data-theme', savedTheme);
  bindEvents();

  try {
    await signInAnonymously(auth);
    await checkAdminSetup();
  } catch (err) {
    console.error('[Admin Init Error]', err);
    toast('تعذر الاتصال بقاعدة البيانات. الخطوة الأخيرة (قواعد Firebase) ستحل هذا فوراً.', 'error', 7000);
  }
}

initAdmin();
