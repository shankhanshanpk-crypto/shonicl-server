/* Shonicl Private Family Messenger Server — Saudi Arabia (+966) & Pakistan (+92) OTP */
'use strict';

const fs = require('fs');
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const express = require('express');
const cors = require('cors');
const multer = require('multer');
const { Server } = require('socket.io');

const PORT = Number(process.env.PORT || 3000);
const DATA_DIR = path.resolve(process.env.DATA_DIR || path.join(__dirname, 'data'));
const UPLOAD_DIR = path.join(DATA_DIR, 'uploads');
const DB_FILE = path.join(DATA_DIR, 'db.json');
const JWT_SECRET = process.env.JWT_SECRET || crypto.randomBytes(32).toString('hex');
const SMS_PROVIDER_CFG = (process.env.SMS_PROVIDER || 'auto').toLowerCase();
const OTP_TEST_MODE = String(process.env.OTP_TEST_MODE || 'true').toLowerCase() !== 'false';
const ADMIN_PHONES = new Set(
  String(process.env.ADMIN_PHONES || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
);

fs.mkdirSync(UPLOAD_DIR, { recursive: true });

// ---------- Simple Atomic JSON Store ----------
const DEFAULT_SETTINGS = {
  appName: 'Shonicl',
  inviteOnly: false,
  requireApproval: false,
  allowCalls: true,
  allowVideoCalls: true,
  allowVoiceNotes: true,
  allowStatus: true,
  allowGroupCreate: true,
  allowMediaUpload: true,
  maintenanceMode: false,
  familyRulesText: 'Assalam-o-Alaikum! Shonicl hamari private family app hai. Ehtram aur privacy ka khayal rakhein.',
  announcement: '',
  iceServers: [{ urls: 'stun:stun.l.google.com:19302' }]
};

function loadDb() {
  if (fs.existsSync(DB_FILE)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
      return {
        users: parsed.users || [],
        chats: parsed.chats || [],
        messages: parsed.messages || [],
        statuses: parsed.statuses || [],
        calls: parsed.calls || [],
        invites: parsed.invites || [],
        logs: parsed.logs || [],
        settings: { ...DEFAULT_SETTINGS, ...(parsed.settings || {}) }
      };
    } catch (e) {
      console.error('Failed to read db.json, starting fresh:', e.message);
    }
  }
  return {
    users: [],
    chats: [],
    messages: [],
    statuses: [],
    calls: [],
    invites: [],
    logs: [],
    settings: { ...DEFAULT_SETTINGS }
  };
}

const db = loadDb();
let saveTimer = null;
function saveDb() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    const tmp = DB_FILE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(db, null, 2));
    fs.renameSync(tmp, DB_FILE);
  }, 50);
}

const startedAt = Date.now();
const AVATAR_COLORS = ['#D32F2F', '#C2185B', '#E64A19', '#00897B', '#1565C0', '#6A1B9A', '#2E7D32', '#AD1457'];
const uid = (prefix = 'id') => `${prefix}_${crypto.randomBytes(8).toString('hex')}`;

// ---------- Crypto & Token Helpers ----------
function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(String(password), salt, 64).toString('hex');
  return `${salt}:${hash}`;
}

function verifyPassword(password, stored) {
  if (!stored || !stored.includes(':')) return false;
  const [salt, keyHex] = stored.split(':');
  const hash = crypto.scryptSync(String(password), salt, 64);
  const key = Buffer.from(keyHex, 'hex');
  return hash.length === key.length && crypto.timingSafeEqual(hash, key);
}

function signToken(payload) {
  const body = Buffer.from(JSON.stringify({ ...payload, iat: Date.now() })).toString('base64url');
  const sig = crypto.createHmac('sha256', JWT_SECRET).update(body).digest('base64url');
  return `${body}.${sig}`;
}

function verifyToken(token) {
  if (!token || !token.includes('.')) return null;
  const [body, sig] = token.split('.');
  const expected = crypto.createHmac('sha256', JWT_SECRET).update(body).digest('base64url');
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    return JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
  } catch {
    return null;
  }
}

function addLog(actorName, action, detail) {
  db.logs.unshift({ actorName, action, detail, createdAt: new Date().toISOString() });
  if (db.logs.length > 200) db.logs.length = 200;
  saveDb();
}

function sanitizeUser(u, includePrivate = false) {
  if (!u) return null;
  const base = {
    id: u.id,
    username: u.username,
    displayName: u.displayName,
    phone: u.phone || '',
    country: u.country || '',
    role: u.role,
    status: u.status,
    bio: u.bio || '',
    avatarColor: u.avatarColor || '#D32F2F',
    publicKey: u.publicKey || '',
    online: onlineCounts.has(u.id),
    lastSeen: u.lastSeen || new Date().toISOString(),
    messageCount: db.messages.filter((m) => m.senderId === u.id).length
  };
  if (includePrivate) {
    base.privacy = u.privacy || {
      lastSeen: 'family',
      onlineStatus: 'everyone',
      readReceipts: true,
      profilePhoto: 'family',
      allowCalls: true,
      allowGroupAdd: 'admin'
    };
    base.blockedUsers = u.blockedUsers || [];
  }
  return base;
}

function formatChatForUser(chat, userId) {
  const members = chat.memberIds.map((id) => sanitizeUser(db.users.find((u) => u.id === id))).filter(Boolean);
  const msgs = db.messages.filter((m) => m.chatId === chat.id);
  const lastMessage = msgs.length ? msgs[msgs.length - 1] : null;
  const unread = msgs.filter((m) => m.senderId !== userId && !(m.readBy || []).includes(userId)).length;
  const peer = chat.type === 'dm' ? members.find((m) => m.id !== userId) || members[0] : null;
  return {
    id: chat.id,
    type: chat.type,
    name: chat.type === 'dm' ? (peer?.displayName || 'Family Member') : chat.name,
    description: chat.description || '',
    avatarColor: chat.type === 'dm' ? (peer?.avatarColor || '#D32F2F') : (chat.avatarColor || '#D32F2F'),
    peer,
    members,
    admins: chat.admins || [],
    adminOnlySend: Boolean(chat.adminOnlySend),
    unread,
    lastMessage,
    updatedAt: lastMessage?.createdAt || chat.updatedAt || chat.createdAt
  };
}

// ---------- Phone & SMS OTP Engine (Saudi Arabia +966 & Pakistan +92) ----------
const otpStore = new Map(); // e164 -> { code, expiresAt, attempts, lastSentAt, country, provider }

function normalizePhone(rawPhone, countryHint) {
  const s = String(rawPhone || '').trim().replace(/[^\d+]/g, '');
  let digits = s.replace(/\D/g, '');
  if (digits.startsWith('00')) digits = digits.slice(2);

  if (digits.startsWith('966') || countryHint === 'SA') {
    let local = digits.startsWith('966') ? digits.slice(3) : digits;
    if (local.startsWith('0')) local = local.slice(1);
    if (!/^5\d{8}$/.test(local)) return null;
    return {
      country: 'SA',
      countryName: 'Saudi Arabia',
      flag: '🇸🇦',
      local,
      e164: `+966${local}`,
      display: `+966 ${local.slice(0, 2)} ${local.slice(2, 5)} ${local.slice(5, 9)}`
    };
  }

  if (digits.startsWith('92') || countryHint === 'PK') {
    let local = digits.startsWith('92') ? digits.slice(2) : digits;
    if (local.startsWith('0')) local = local.slice(1);
    if (!/^3\d{9}$/.test(local)) return null;
    return {
      country: 'PK',
      countryName: 'Pakistan',
      flag: '🇵🇰',
      local,
      e164: `+92${local}`,
      display: `+92 ${local.slice(0, 3)} ${local.slice(3, 6)} ${local.slice(6, 10)}`
    };
  }

  return null;
}

function activeSmsProvider() {
  if (SMS_PROVIDER_CFG !== 'auto') return SMS_PROVIDER_CFG;
  if (process.env.TWILIO_ACCOUNT_SID && process.env.TWILIO_AUTH_TOKEN && process.env.TWILIO_VERIFY_SERVICE_SID) {
    return 'twilio_verify';
  }
  if (process.env.TWILIO_ACCOUNT_SID && process.env.TWILIO_AUTH_TOKEN && process.env.TWILIO_FROM) {
    return 'twilio';
  }
  if (process.env.UNIFONIC_APP_SID) {
    return 'unifonic';
  }
  return 'test';
}

function generateOtp() {
  return String(crypto.randomInt(100000, 1000000));
}

async function sendSmsOtp(phoneInfo, code) {
  const provider = activeSmsProvider();

  if (provider === 'twilio_verify') {
    const sid = process.env.TWILIO_ACCOUNT_SID;
    const token = process.env.TWILIO_AUTH_TOKEN;
    const svc = process.env.TWILIO_VERIFY_SERVICE_SID;
    const auth = Buffer.from(`${sid}:${token}`).toString('base64');
    const body = new URLSearchParams({ To: phoneInfo.e164, Channel: 'sms' });
    const r = await fetch(`https://verify.twilio.com/v2/Services/${svc}/Verifications`, {
      method: 'POST',
      headers: { Authorization: `Basic ${auth}`, 'Content-Type': 'application/x-www-form-urlencoded' },
      body
    });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(d.message || 'Twilio Verify SMS send failed');
    return { provider, sent: true };
  }

  if (provider === 'twilio') {
    const sid = process.env.TWILIO_ACCOUNT_SID;
    const token = process.env.TWILIO_AUTH_TOKEN;
    const from = process.env.TWILIO_FROM;
    const auth = Buffer.from(`${sid}:${token}`).toString('base64');
    const body = new URLSearchParams({
      To: phoneInfo.e164,
      From: from,
      Body: `Your Shonicl login code is: ${code} (valid for 5 minutes).`
    });
    const r = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${sid}/Messages.json`, {
      method: 'POST',
      headers: { Authorization: `Basic ${auth}`, 'Content-Type': 'application/x-www-form-urlencoded' },
      body
    });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(d.message || 'Twilio SMS send failed');
    return { provider, sent: true };
  }

  if (provider === 'unifonic') {
    const recipient = phoneInfo.e164.replace(/^\+/, '');
    const body = new URLSearchParams({
      AppSid: process.env.UNIFONIC_APP_SID,
      Recipient: recipient,
      Body: `Your Shonicl login code is: ${code}`,
      SenderID: process.env.UNIFONIC_SENDER_ID || 'Shonicl'
    });
    const r = await fetch('https://el.cloud.unifonic.com/rest/SMS/messages', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body
    });
    const d = await r.json().catch(() => ({}));
    if (!r.ok || d.success === false) throw new Error(d.message || 'Unifonic SMS send failed');
    return { provider, sent: true };
  }

  if (!OTP_TEST_MODE) {
    throw new Error('No SMS provider configured. Set TWILIO_* or UNIFONIC_* env variables.');
  }
  return { provider: 'test', sent: false, debugOtp: code };
}

async function verifySmsOtp(phoneInfo, inputCode) {
  const entry = otpStore.get(phoneInfo.e164);
  if (!entry) return { ok: false, error: 'Pehle OTP request karein.' };
  if (Date.now() > entry.expiresAt) {
    otpStore.delete(phoneInfo.e164);
    return { ok: false, error: 'OTP expire ho gaya hai. Dobara bhejein.' };
  }
  if (entry.attempts >= 5) {
    otpStore.delete(phoneInfo.e164);
    return { ok: false, error: 'Zyada ghalat koshishein. Naya OTP bhejein.' };
  }

  if (entry.provider === 'twilio_verify') {
    const sid = process.env.TWILIO_ACCOUNT_SID;
    const token = process.env.TWILIO_AUTH_TOKEN;
    const svc = process.env.TWILIO_VERIFY_SERVICE_SID;
    const auth = Buffer.from(`${sid}:${token}`).toString('base64');
    const body = new URLSearchParams({ To: phoneInfo.e164, Code: inputCode });
    const r = await fetch(`https://verify.twilio.com/v2/Services/${svc}/VerificationCheck`, {
      method: 'POST',
      headers: { Authorization: `Basic ${auth}`, 'Content-Type': 'application/x-www-form-urlencoded' },
      body
    });
    const d = await r.json().catch(() => ({}));
    if (!r.ok || d.status !== 'approved') {
      entry.attempts += 1;
      return { ok: false, error: 'Ghalat OTP code!' };
    }
    otpStore.delete(phoneInfo.e164);
    return { ok: true };
  }

  if (String(inputCode) !== entry.code) {
    entry.attempts += 1;
    return { ok: false, error: 'Ghalat OTP code!' };
  }
  otpStore.delete(phoneInfo.e164);
  return { ok: true };
}

// ---------- Express App & Socket.IO ----------
const app = express();
app.use(cors());
app.use(express.json({ limit: '5mb' }));
app.use('/uploads', express.static(UPLOAD_DIR));

const publicDir = path.join(__dirname, 'public');
if (fs.existsSync(publicDir)) {
  app.use(express.static(publicDir));
}

const server = http.createServer(app);
const io = new Server(server, { cors: { origin: '*' } });
const onlineCounts = new Map(); // userId -> count
const activeCalls = new Map(); // callId -> { id, chatId, type, callerId, targetIds, joinedIds, startedAt }

function authMiddleware(req, res, next) {
  const hdr = req.headers.authorization || '';
  const token = hdr.startsWith('Bearer ') ? hdr.slice(7) : '';
  const payload = verifyToken(token);
  if (!payload) return res.status(401).json({ error: 'Session expired. Dobara login karein.' });
  const user = db.users.find((u) => u.id === payload.userId);
  if (!user || user.status === 'banned') return res.status(401).json({ error: 'Account unavailable.' });
  if (payload.tokenVersion && user.tokenVersion && payload.tokenVersion !== user.tokenVersion) {
    return res.status(401).json({ error: 'Logged out by Admin.' });
  }
  req.user = user;
  next();
}

function adminOnly(req, res, next) {
  if (req.user.role !== 'admin') return res.status(403).json({ error: 'Admin only.' });
  next();
}

function ensureUserHasFamilyGroup(user) {
  let group = db.chats.find((c) => c.type === 'group' && c.isDefaultFamily);
  if (!group) {
    group = {
      id: uid('chat'),
      type: 'group',
      isDefaultFamily: true,
      name: 'Shonicl Family',
      description: db.settings.familyRulesText,
      avatarColor: '#D32F2F',
      memberIds: [user.id],
      admins: user.role === 'admin' ? [user.id] : [],
      adminOnlySend: false,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString()
    };
    db.chats.push(group);
  } else if (!group.memberIds.includes(user.id)) {
    group.memberIds.push(user.id);
    if (user.role === 'admin' && !group.admins.includes(user.id)) group.admins.push(user.id);
  }
  saveDb();
}

// ---------- Health ----------
app.get('/api/health', (req, res) => {
  res.json({
    ok: true,
    app: 'Shonicl',
    version: '1.0.0',
    hasAdmin: db.users.some((u) => u.role === 'admin'),
    inviteOnly: Boolean(db.settings.inviteOnly),
    otpEnabled: true,
    smsProvider: activeSmsProvider(),
    supportedCountries: ['SA', 'PK']
  });
});

// ---------- OTP Auth Endpoints ----------
app.post('/api/auth/otp/send', async (req, res) => {
  try {
    const info = normalizePhone(req.body?.phone, req.body?.country);
    if (!info) {
      return res.status(400).json({ error: 'Sahi Saudi Arabia (+966) ya Pakistan (+92) mobile number darj karein.' });
    }
    const existing = otpStore.get(info.e164);
    if (existing && Date.now() - existing.lastSentAt < 25000) {
      return res.status(429).json({ error: 'Thora intezar karein (25s baad dobara bhejein).' });
    }
    const code = generateOtp();
    const sent = await sendSmsOtp(info, code);
    otpStore.set(info.e164, {
      code,
      country: info.country,
      provider: sent.provider,
      expiresAt: Date.now() + 5 * 60 * 1000,
      attempts: 0,
      lastSentAt: Date.now()
    });
    const resp = {
      ok: true,
      phone: info.e164,
      country: info.country,
      provider: sent.provider,
      expiresIn: 300
    };
    if (sent.debugOtp) resp.debugOtp = sent.debugOtp;
    res.json(resp);
  } catch (err) {
    console.error('OTP send error:', err);
    res.status(500).json({ error: err.message || 'OTP send failed' });
  }
});

app.post('/api/auth/otp/verify', async (req, res) => {
  try {
    const info = normalizePhone(req.body?.phone, req.body?.country);
    const otp = String(req.body?.otp || '').replace(/\D/g, '');
    if (!info || otp.length !== 6) {
      return res.status(400).json({ error: 'Valid phone number aur 6-digit OTP darj karein.' });
    }
    const check = await verifySmsOtp(info, otp);
    if (!check.ok) return res.status(400).json({ error: check.error });

    let user = db.users.find((u) => u.phone === info.e164);
    const isNew = !user;
    if (!user) {
      const hasAdmin = db.users.some((u) => u.role === 'admin');
      const role = (!hasAdmin || ADMIN_PHONES.has(info.e164)) ? 'admin' : 'member';
      user = {
        id: uid('usr'),
        username: info.e164.replace(/\+/g, ''),
        displayName: info.display,
        phone: info.e164,
        country: info.country,
        role,
        status: 'active',
        bio: `${info.flag} ${info.countryName} on Shonicl`,
        avatarColor: AVATAR_COLORS[db.users.length % AVATAR_COLORS.length],
        publicKey: req.body?.publicKey || '',
        passwordHash: '',
        tokenVersion: 1,
        privacy: {
          lastSeen: 'family',
          onlineStatus: 'everyone',
          readReceipts: true,
          profilePhoto: 'family',
          allowCalls: true,
          allowGroupAdd: 'admin'
        },
        blockedUsers: [],
        lastSeen: new Date().toISOString(),
        createdAt: new Date().toISOString()
      };
      db.users.push(user);
      ensureUserHasFamilyGroup(user);
      addLog(user.displayName, 'otp_register', `${info.e164} (${role})`);
    } else {
      if (user.status === 'banned') return res.status(403).json({ error: 'Ye account Admin ne block kiya hai.' });
      if (req.body?.publicKey) user.publicKey = req.body.publicKey;
      user.lastSeen = new Date().toISOString();
      addLog(user.displayName, 'otp_login', info.e164);
    }
    saveDb();

    const token = signToken({ userId: user.id, tokenVersion: user.tokenVersion || 1 });
    io.emit('chat:updated');
    res.json({ ok: true, isNew, token, user: sanitizeUser(user, true), settings: db.settings });
  } catch (err) {
    console.error('OTP verify error:', err);
    res.status(500).json({ error: err.message || 'OTP verify failed' });
  }
});

// ---------- Legacy Password Auth ----------
app.post('/api/auth/register', (req, res) => {
  const displayName = String(req.body?.displayName || '').trim();
  const username = String(req.body?.username || '').trim().toLowerCase().replace(/[^a-z0-9._-]/g, '');
  const password = String(req.body?.password || '');
  const phone = String(req.body?.phone || '').trim();
  const inviteCode = String(req.body?.inviteCode || '').trim().toUpperCase();
  if (!displayName || !username || password.length < 6) {
    return res.status(400).json({ error: 'Name, username, aur min 6 char password zaroori hain.' });
  }
  if (db.users.some((u) => u.username === username)) {
    return res.status(409).json({ error: 'Ye username pehle se mojood hai.' });
  }
  const hasAdmin = db.users.some((u) => u.role === 'admin');
  if (hasAdmin && db.settings.inviteOnly) {
    const inv = db.invites.find((i) => i.code === inviteCode && i.active && i.usedCount < i.maxUses);
    if (!inv) return res.status(403).json({ error: 'Valid Family Invite Code darj karein.' });
    inv.usedCount += 1;
    if (inv.usedCount >= inv.maxUses) inv.active = false;
  }
  const user = {
    id: uid('usr'),
    username,
    displayName,
    phone,
    role: hasAdmin ? 'member' : 'admin',
    status: (!hasAdmin || !db.settings.requireApproval) ? 'active' : 'pending',
    bio: 'Available on Shonicl',
    avatarColor: AVATAR_COLORS[db.users.length % AVATAR_COLORS.length],
    publicKey: req.body?.publicKey || '',
    passwordHash: hashPassword(password),
    tokenVersion: 1,
    privacy: { lastSeen: 'family', onlineStatus: 'everyone', readReceipts: true, profilePhoto: 'family', allowCalls: true, allowGroupAdd: 'admin' },
    blockedUsers: [],
    lastSeen: new Date().toISOString(),
    createdAt: new Date().toISOString()
  };
  db.users.push(user);
  ensureUserHasFamilyGroup(user);
  addLog(user.displayName, 'register', `@${username}`);
  saveDb();

  if (user.status === 'pending') {
    io.emit('admin:pending_user', sanitizeUser(user));
    return res.json({ pending: true, message: 'Account Admin approval ke liye bhej diya gaya hai.' });
  }
  const token = signToken({ userId: user.id, tokenVersion: user.tokenVersion });
  res.json({ token, user: sanitizeUser(user, true), settings: db.settings });
});

app.post('/api/auth/login', (req, res) => {
  const identifier = String(req.body?.username || '').trim().toLowerCase();
  const password = String(req.body?.password || '');
  const user = db.users.find((u) => u.username === identifier || (u.phone && u.phone === identifier));
  if (!user || !verifyPassword(password, user.passwordHash)) {
    return res.status(401).json({ error: 'Ghalat username ya password.' });
  }
  if (user.status === 'banned') return res.status(403).json({ error: 'Account block hai.' });
  if (user.status === 'pending') return res.status(403).json({ error: 'Admin approval pending hai.' });
  if (req.body?.publicKey) user.publicKey = req.body.publicKey;
  user.lastSeen = new Date().toISOString();
  saveDb();
  const token = signToken({ userId: user.id, tokenVersion: user.tokenVersion || 1 });
  res.json({ token, user: sanitizeUser(user, true), settings: db.settings });
});

app.get('/api/auth/me', authMiddleware, (req, res) => {
  res.json({ user: sanitizeUser(req.user, true), settings: db.settings });
});

app.get('/api/config/ice', authMiddleware, (req, res) => {
  res.json({ iceServers: db.settings.iceServers || [{ urls: 'stun:stun.l.google.com:19302' }] });
});

// ---------- Users & Profile ----------
app.get('/api/users', authMiddleware, (req, res) => {
  res.json({ users: db.users.filter((u) => u.status === 'active').map((u) => sanitizeUser(u)) });
});

app.patch('/api/me', authMiddleware, (req, res) => {
  const { displayName, bio, avatarColor, privacy } = req.body || {};
  if (displayName) req.user.displayName = String(displayName).trim().slice(0, 60);
  if (typeof bio === 'string') req.user.bio = bio.trim().slice(0, 140);
  if (avatarColor) req.user.avatarColor = avatarColor;
  if (privacy && typeof privacy === 'object') req.user.privacy = { ...(req.user.privacy || {}), ...privacy };
  saveDb();
  res.json({ user: sanitizeUser(req.user, true) });
});

app.post('/api/me/block/:id', authMiddleware, (req, res) => {
  req.user.blockedUsers = Array.from(new Set([...(req.user.blockedUsers || []), req.params.id]));
  saveDb();
  res.json({ blockedUsers: req.user.blockedUsers });
});

app.delete('/api/me/block/:id', authMiddleware, (req, res) => {
  req.user.blockedUsers = (req.user.blockedUsers || []).filter((id) => id !== req.params.id);
  saveDb();
  res.json({ blockedUsers: req.user.blockedUsers });
});

// ---------- Chats & Messages ----------
app.get('/api/chats', authMiddleware, (req, res) => {
  const chats = db.chats
    .filter((c) => c.memberIds.includes(req.user.id))
    .map((c) => formatChatForUser(c, req.user.id))
    .sort((a, b) => new Date(b.updatedAt) - new Date(a.updatedAt));
  res.json({ chats });
});

app.post('/api/chats/dm', authMiddleware, (req, res) => {
  const targetId = req.body?.targetUserId;
  if (!targetId || targetId === req.user.id) return res.status(400).json({ error: 'Invalid user.' });
  let chat = db.chats.find((c) => c.type === 'dm' && c.memberIds.includes(req.user.id) && c.memberIds.includes(targetId));
  if (!chat) {
    chat = { id: uid('chat'), type: 'dm', memberIds: [req.user.id, targetId], admins: [], createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() };
    db.chats.push(chat);
    saveDb();
    io.to(`user:${targetId}`).emit('chat:updated');
  }
  res.json({ chat: formatChatForUser(chat, req.user.id) });
});

app.post('/api/chats/group', authMiddleware, (req, res) => {
  const name = String(req.body?.name || 'Family Group').trim().slice(0, 60);
  const memberIds = Array.from(new Set([req.user.id, ...(req.body?.memberIds || [])]));
  const chat = {
    id: uid('chat'),
    type: 'group',
    name,
    description: String(req.body?.description || ''),
    avatarColor: AVATAR_COLORS[db.chats.length % AVATAR_COLORS.length],
    memberIds,
    admins: [req.user.id],
    adminOnlySend: false,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString()
  };
  db.chats.push(chat);
  saveDb();
  memberIds.forEach((id) => io.to(`user:${id}`).emit('chat:updated'));
  res.json({ chat: formatChatForUser(chat, req.user.id) });
});

app.patch('/api/chats/:id', authMiddleware, (req, res) => {
  const chat = db.chats.find((c) => c.id === req.params.id);
  if (!chat) return res.status(404).json({ error: 'Chat not found' });
  if (typeof req.body?.adminOnlySend === 'boolean') chat.adminOnlySend = req.body.adminOnlySend;
  if (req.body?.name) chat.name = String(req.body.name).trim();
  saveDb();
  chat.memberIds.forEach((id) => io.to(`user:${id}`).emit('chat:updated'));
  res.json({ chat: formatChatForUser(chat, req.user.id) });
});

app.delete('/api/chats/:id/members/:uid', authMiddleware, (req, res) => {
  const chat = db.chats.find((c) => c.id === req.params.id);
  if (!chat) return res.status(404).json({ error: 'Chat not found' });
  chat.memberIds = chat.memberIds.filter((id) => id !== req.params.uid);
  saveDb();
  io.to(`user:${req.params.uid}`).emit('chat:removed', { chatId: chat.id });
  chat.memberIds.forEach((id) => io.to(`user:${id}`).emit('chat:updated'));
  res.json({ ok: true });
});

app.get('/api/chats/:id/messages', authMiddleware, (req, res) => {
  const chat = db.chats.find((c) => c.id === req.params.id && c.memberIds.includes(req.user.id));
  if (!chat) return res.status(404).json({ error: 'Chat not found' });
  res.json({ messages: db.messages.filter((m) => m.chatId === chat.id) });
});

// ---------- Uploads ----------
const upload = multer({ dest: UPLOAD_DIR, limits: { fileSize: 20 * 1024 * 1024 } });
app.post('/api/upload', authMiddleware, upload.single('file'), (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'No file uploaded' });
  const ext = path.extname(req.file.originalname || '').slice(0, 10) || '.bin';
  const newName = `${req.file.filename}${ext}`;
  fs.renameSync(req.file.path, path.join(UPLOAD_DIR, newName));
  res.json({ url: `/uploads/${newName}` });
});

// ---------- Statuses ----------
app.get('/api/statuses', authMiddleware, (req, res) => {
  const cutoff = Date.now() - 24 * 3600 * 1000;
  const statuses = db.statuses
    .filter((s) => new Date(s.createdAt).getTime() > cutoff)
    .map((s) => ({
      ...s,
      author: sanitizeUser(db.users.find((u) => u.id === s.userId)),
      viewerCount: (s.viewers || []).length,
      seenByMe: (s.viewers || []).includes(req.user.id)
    }))
    .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
  res.json({ statuses });
});

app.post('/api/statuses', authMiddleware, (req, res) => {
  const s = {
    id: uid('st'),
    userId: req.user.id,
    type: req.body?.type || 'text',
    text: String(req.body?.text || ''),
    mediaUrl: req.body?.mediaUrl || '',
    bgColor: req.body?.bgColor || 'linear-gradient(135deg,#d32f2f,#7f1d1d)',
    viewers: [],
    createdAt: new Date().toISOString()
  };
  db.statuses.unshift(s);
  saveDb();
  io.emit('status:new', s);
  res.json({ status: s });
});

app.post('/api/statuses/:id/view', authMiddleware, (req, res) => {
  const s = db.statuses.find((x) => x.id === req.params.id);
  if (s && !(s.viewers || []).includes(req.user.id)) {
    s.viewers = [...(s.viewers || []), req.user.id];
    saveDb();
  }
  res.json({ ok: true });
});

app.delete('/api/statuses/:id', authMiddleware, (req, res) => {
  db.statuses = db.statuses.filter((x) => x.id !== req.params.id || (x.userId !== req.user.id && req.user.role !== 'admin'));
  saveDb();
  io.emit('status:deleted', { id: req.params.id });
  res.json({ ok: true });
});

// ---------- Calls ----------
app.get('/api/calls', authMiddleware, (req, res) => {
  const calls = db.calls
    .filter((c) => c.callerId === req.user.id || (c.targetIds || []).includes(req.user.id))
    .map((c) => ({
      ...c,
      caller: sanitizeUser(db.users.find((u) => u.id === c.callerId)),
      targets: (c.targetIds || []).map((id) => sanitizeUser(db.users.find((u) => u.id === id))).filter(Boolean)
    }))
    .slice(0, 50);
  res.json({ calls });
});

// ---------- Admin Endpoints ----------
app.get('/api/admin/overview', authMiddleware, adminOnly, (req, res) => {
  res.json({
    settings: db.settings,
    stats: {
      totalUsers: db.users.length,
      activeUsers: db.users.filter((u) => u.status === 'active').length,
      pendingUsers: db.users.filter((u) => u.status === 'pending').length,
      bannedUsers: db.users.filter((u) => u.status === 'banned').length,
      onlineNow: onlineCounts.size,
      totalChats: db.chats.length,
      totalMessages: db.messages.length,
      activeStatuses: db.statuses.length,
      totalCalls: db.calls.length,
      activeInvites: db.invites.filter((i) => i.active).length,
      uptimeSec: Math.floor((Date.now() - startedAt) / 1000)
    }
  });
});

app.get('/api/admin/users', authMiddleware, adminOnly, (req, res) => {
  res.json({ users: db.users.map((u) => sanitizeUser(u)) });
});

app.get('/api/admin/invites', authMiddleware, adminOnly, (req, res) => {
  res.json({ invites: db.invites });
});

app.post('/api/admin/invites', authMiddleware, adminOnly, (req, res) => {
  const code = String(req.body?.customCode || `SHONICL-${crypto.randomBytes(2).toString('hex')}`).toUpperCase();
  const inv = { code, label: String(req.body?.label || 'Family'), maxUses: Number(req.body?.maxUses || 1), usedCount: 0, active: true };
  db.invites.unshift(inv);
  addLog(req.user.displayName, 'invite_created', code);
  res.json({ invite: inv });
});

app.delete('/api/admin/invites/:code', authMiddleware, adminOnly, (req, res) => {
  db.invites = db.invites.filter((i) => i.code !== req.params.code);
  saveDb();
  res.json({ ok: true });
});

app.get('/api/admin/logs', authMiddleware, adminOnly, (req, res) => {
  res.json({ logs: db.logs.slice(0, 50) });
});

app.patch('/api/admin/settings', authMiddleware, adminOnly, (req, res) => {
  db.settings = { ...db.settings, ...(req.body || {}) };
  saveDb();
  io.emit('settings:updated', db.settings);
  res.json({ settings: db.settings });
});

app.post('/api/admin/users/:id/approve', authMiddleware, adminOnly, (req, res) => {
  const u = db.users.find((x) => x.id === req.params.id);
  if (u) { u.status = 'active'; saveDb(); }
  res.json({ ok: true });
});

app.post('/api/admin/users/:id/ban', authMiddleware, adminOnly, (req, res) => {
  const u = db.users.find((x) => x.id === req.params.id);
  if (u) { u.status = 'banned'; u.tokenVersion = (u.tokenVersion || 1) + 1; saveDb(); io.to(`user:${u.id}`).emit('admin:force_logout', { reason: 'Blocked by Admin' }); }
  res.json({ ok: true });
});

app.post('/api/admin/users/:id/unban', authMiddleware, adminOnly, (req, res) => {
  const u = db.users.find((x) => x.id === req.params.id);
  if (u) { u.status = 'active'; saveDb(); }
  res.json({ ok: true });
});

app.post('/api/admin/users/:id/force-logout', authMiddleware, adminOnly, (req, res) => {
  const u = db.users.find((x) => x.id === req.params.id);
  if (u) { u.tokenVersion = (u.tokenVersion || 1) + 1; saveDb(); io.to(`user:${u.id}`).emit('admin:force_logout', { reason: 'Logged out by Admin' }); }
  res.json({ ok: true });
});

app.delete('/api/admin/users/:id', authMiddleware, adminOnly, (req, res) => {
  db.users = db.users.filter((x) => x.id !== req.params.id);
  saveDb();
  res.json({ ok: true });
});

app.delete('/api/admin/messages/:id', authMiddleware, adminOnly, (req, res) => {
  const m = db.messages.find((x) => x.id === req.params.id);
  if (m) {
    db.messages = db.messages.filter((x) => x.id !== req.params.id);
    saveDb();
    io.emit('message:deleted', { chatId: m.chatId, messageId: m.id });
  }
  res.json({ ok: true });
});

// ---------- Socket.IO Auth & Real-Time Events ----------
io.use((socket, next) => {
  const payload = verifyToken(socket.handshake.auth?.token);
  if (!payload) return next(new Error('Unauthorized'));
  const user = db.users.find((u) => u.id === payload.userId);
  if (!user || user.status !== 'active') return next(new Error('Account unavailable'));
  socket.user = user;
  next();
});

io.on('connection', (socket) => {
  const user = socket.user;
  socket.join(`user:${user.id}`);
  onlineCounts.set(user.id, (onlineCounts.get(user.id) || 0) + 1);
  io.emit('presence:update', { userId: user.id, online: true, lastSeen: new Date().toISOString() });

  socket.on('message:send', (payload, cb) => {
    const chat = db.chats.find((c) => c.id === payload?.chatId && c.memberIds.includes(user.id));
    if (!chat) return cb && cb({ error: 'Chat not found' });
    const msg = {
      id: uid('msg'),
      chatId: chat.id,
      senderId: user.id,
      senderName: user.displayName,
      type: payload.type || 'text',
      text: payload.text || '',
      cipher: payload.cipher || null,
      e2ee: Boolean(payload.e2ee),
      mediaUrl: payload.mediaUrl || '',
      duration: payload.duration || 0,
      replyTo: payload.replyTo || null,
      deliveredTo: [user.id],
      readBy: [user.id],
      reactions: {},
      createdAt: new Date().toISOString()
    };
    db.messages.push(msg);
    chat.updatedAt = msg.createdAt;
    saveDb();
    chat.memberIds.forEach((mid) => io.to(`user:${mid}`).emit('message:new', msg));
    if (cb) cb({ ok: true, message: msg });
  });

  socket.on('message:read', ({ chatId }) => {
    const chat = db.chats.find((c) => c.id === chatId && c.memberIds.includes(user.id));
    if (!chat) return;
    let changed = false;
    db.messages.filter((m) => m.chatId === chatId).forEach((m) => {
      if (!(m.readBy || []).includes(user.id)) {
        m.readBy = [...(m.readBy || []), user.id];
        if (!(m.deliveredTo || []).includes(user.id)) m.deliveredTo = [...(m.deliveredTo || []), user.id];
        changed = true;
        chat.memberIds.forEach((mid) => io.to(`user:${mid}`).emit('message:status', {
          chatId, messageId: m.id, deliveredTo: m.deliveredTo, readBy: m.readBy
        }));
      }
    });
    if (changed) saveDb();
  });

  socket.on('message:react', ({ chatId, messageId, emoji }) => {
    const msg = db.messages.find((m) => m.id === messageId && m.chatId === chatId);
    if (!msg) return;
    msg.reactions = msg.reactions || {};
    if (emoji) msg.reactions[user.id] = emoji;
    else delete msg.reactions[user.id];
    saveDb();
    const chat = db.chats.find((c) => c.id === chatId);
    (chat?.memberIds || []).forEach((mid) => io.to(`user:${mid}`).emit('message:reacted', { chatId, messageId, reactions: msg.reactions }));
  });

  socket.on('message:delete', ({ chatId, messageId }) => {
    const msg = db.messages.find((m) => m.id === messageId && m.chatId === chatId);
    if (!msg || (msg.senderId !== user.id && user.role !== 'admin')) return;
    db.messages = db.messages.filter((m) => m.id !== messageId);
    saveDb();
    const chat = db.chats.find((c) => c.id === chatId);
    (chat?.memberIds || []).forEach((mid) => io.to(`user:${mid}`).emit('message:deleted', { chatId, messageId }));
  });

  socket.on('typing:start', ({ chatId }) => {
    const chat = db.chats.find((c) => c.id === chatId);
    (chat?.memberIds || []).filter((id) => id !== user.id).forEach((mid) => io.to(`user:${mid}`).emit('typing:update', { chatId, name: user.displayName, typing: true }));
  });

  socket.on('typing:stop', ({ chatId }) => {
    const chat = db.chats.find((c) => c.id === chatId);
    (chat?.memberIds || []).filter((id) => id !== user.id).forEach((mid) => io.to(`user:${mid}`).emit('typing:update', { chatId, name: user.displayName, typing: false }));
  });

  // WebRTC Call Signaling
  socket.on('call:initiate', ({ chatId, type, targetIds }, cb) => {
    const callId = uid('call');
    const rec = { id: callId, chatId, type: type || 'audio', status: 'missed', callerId: user.id, targetIds: targetIds || [], durationSec: 0, startedAt: new Date().toISOString() };
    db.calls.unshift(rec);
    saveDb();
    activeCalls.set(callId, { ...rec, joinedIds: [user.id] });
    (targetIds || []).forEach((tid) => io.to(`user:${tid}`).emit('call:incoming', { callId, chatId, type, caller: sanitizeUser(user) }));
    if (cb) cb({ ok: true, callId });
  });

  socket.on('call:accept', ({ callId }) => {
    const call = activeCalls.get(callId);
    if (!call) return;
    const dbCall = db.calls.find((c) => c.id === callId);
    if (dbCall) { dbCall.status = 'answered'; saveDb(); }
    const existing = call.joinedIds.filter((id) => id !== user.id).map((id) => ({ userId: id, user: sanitizeUser(db.users.find((u) => u.id === id)) }));
    call.joinedIds = Array.from(new Set([...call.joinedIds, user.id]));
    socket.emit('call:peers', { callId, peers: existing });
  });

  socket.on('call:offer', ({ callId, targetUserId, sdp }) => {
    io.to(`user:${targetUserId}`).emit('call:offer', { callId, fromUserId: user.id, sdp });
  });
  socket.on('call:answer', ({ callId, targetUserId, sdp }) => {
    io.to(`user:${targetUserId}`).emit('call:answer', { callId, fromUserId: user.id, sdp });
  });
  socket.on('call:ice', ({ callId, targetUserId, candidate }) => {
    io.to(`user:${targetUserId}`).emit('call:ice', { callId, fromUserId: user.id, candidate });
  });
  socket.on('call:reject', ({ callId, reason }) => {
    const call = activeCalls.get(callId);
    if (call) io.to(`user:${call.callerId}`).emit('call:rejected', { callId, reason });
  });
  socket.on('call:end', ({ callId }) => {
    const call = activeCalls.get(callId);
    if (!call) return;
    [...call.joinedIds, ...(call.targetIds || [])].forEach((id) => io.to(`user:${id}`).emit('call:ended', { callId }));
    activeCalls.delete(callId);
  });

  socket.on('disconnect', () => {
    const count = (onlineCounts.get(user.id) || 1) - 1;
    if (count <= 0) {
      onlineCounts.delete(user.id);
      user.lastSeen = new Date().toISOString();
      saveDb();
      io.emit('presence:update', { userId: user.id, online: false, lastSeen: user.lastSeen });
    } else {
      onlineCounts.set(user.id, count);
    }
  });
});

server.listen(PORT, () => {
  console.log(`Shonicl server listening on http://localhost:${PORT} (SMS provider: ${activeSmsProvider()})`);
});
