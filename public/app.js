/* Shonicl — Private Encrypted Family Messenger Client */
(() => {
  'use strict';

  const DEFAULT_SERVER = (() => {
    const saved = localStorage.getItem('shonicl_server_url');
    if (saved) return saved.replace(/\/+$/, '');
    if (window.ShoniclNative?.getServerUrl) {
      const nat = window.ShoniclNative.getServerUrl();
      if (nat) return nat.replace(/\/+$/, '');
    }
    if (
      (location.protocol === 'http:' || location.protocol === 'https:') &&
      location.hostname !== 'appassets.androidplatform.net'
    ) {
      return location.origin;
    }
    return '';
  })();

  const state = {
    serverUrl: DEFAULT_SERVER,
    token: localStorage.getItem('shonicl_token') || '',
    user: null,
    settings: {},
    socket: null,
    demoMode: false,
    activeTab: 'chats',
    searchQuery: '',
    users: [],
    chats: [],
    activeChatId: null,
    messages: [], // current chat decrypted messages
    decryptedCache: new Map(), // messageId -> plaintext
    statuses: [],
    calls: [],
    replyTo: null,
    typingTimers: new Map(),
    typingLabel: '',
    mediaRecorder: null,
    recChunks: [],
    recTimer: null,
    recStart: 0,
    recCancelled: false,
    storyQueue: [],
    storyIndex: 0,
    storyTimer: null,
    adminData: { overview: null, users: [], invites: [], logs: [], settings: null },
    pinBuffer: '',
    pinExpected: localStorage.getItem('shonicl_app_pin') || '',
    unlocked: false
  };

  const EMOJIS = ['❤️','😂','😍','👍','🙏','😭','🔥','🥰','😊','🤣','👏','🎉','😘','🤔','😎','💯','✅','🌹','📞','🛡️','👨‍👩‍👧‍👦','🌙','⭐'];
  const STATUS_GRADIENTS = [
    'linear-gradient(135deg,#d32f2f,#7f1d1d)',
    'linear-gradient(135deg,#b71c1c,#111827)',
    'linear-gradient(135deg,#c2185b,#880e4f)',
    'linear-gradient(135deg,#00695c,#004d40)',
    'linear-gradient(135deg,#1565c0,#0d47a1)',
    'linear-gradient(135deg,#6a1b9a,#311b92)',
    'linear-gradient(135deg,#e65100,#bf360c)'
  ];
  const AVATAR_COLORS = ['#D32F2F','#C2185B','#E64A19','#00897B','#1565C0','#6A1B9A','#2E7D32','#AD1457'];

  const $ = (id) => document.getElementById(id);

  function esc(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function toast(msg) {
    if (window.ShoniclNative?.toast) {
      try { window.ShoniclNative.toast(msg); } catch {}
    }
    const el = $('toast');
    el.textContent = msg;
    el.classList.remove('hidden');
    clearTimeout(toast._t);
    toast._t = setTimeout(() => el.classList.add('hidden'), 2800);
  }

  function apiBase() {
    return state.serverUrl ? state.serverUrl.replace(/\/+$/, '') : '';
  }

  function resolveMediaUrl(url) {
    if (!url) return '';
    if (url.startsWith('http://') || url.startsWith('https://') || url.startsWith('data:') || url.startsWith('blob:')) return url;
    return apiBase() + url;
  }

  async function api(path, opts = {}) {
    if (!state.serverUrl && (location.protocol === 'file:')) {
      throw new Error('Pehle "Change Server" daba kar apna Shonicl Server URL set karein (ya Demo Mode try karein).');
    }
    const headers = { ...(opts.headers || {}) };
    if (state.token) headers.Authorization = `Bearer ${state.token}`;
    if (opts.body && !(opts.body instanceof FormData)) {
      headers['Content-Type'] = 'application/json';
      opts.body = JSON.stringify(opts.body);
    }
    const res = await fetch(apiBase() + path, { ...opts, headers });
    let data = {};
    try { data = await res.json(); } catch {}
    if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
    return data;
  }

  function fmtTime(iso) {
    if (!iso) return '';
    const d = new Date(iso);
    return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  }

  function fmtRelative(iso) {
    if (!iso) return '';
    const diff = Date.now() - new Date(iso).getTime();
    const min = Math.floor(diff / 60000);
    if (min < 1) return 'just now';
    if (min < 60) return `${min}m ago`;
    const hr = Math.floor(min / 60);
    if (hr < 24) return `${hr}h ago`;
    return new Date(iso).toLocaleDateString([], { month: 'short', day: 'numeric' });
  }

  function fmtDur(sec) {
    const s = Math.max(0, Math.round(Number(sec || 0)));
    return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
  }

  function initials(name) {
    const clean = String(name || 'S').replace(/[^a-zA-Z0-9\s]/g, ' ').trim();
    const parts = clean.split(/\s+/).filter(Boolean);
    if (!parts.length) return 'S';
    if (parts.length === 1) return parts[0][0].toUpperCase();
    return (parts[0][0] + parts[1][0]).toUpperCase();
  }

  // ---------- Theme ----------
  function applyTheme(dark) {
    document.body.classList.toggle('dark', Boolean(dark));
    localStorage.setItem('shonicl_dark', dark ? '1' : '0');
    if (window.ShoniclNative?.setStatusBarColor) {
      try { window.ShoniclNative.setStatusBarColor(dark ? '#6b1111' : '#b71c1c'); } catch {}
    }
  }
  applyTheme(localStorage.getItem('shonicl_dark') === '1');

  // ---------- Modal Helpers ----------
  function openModal(html) {
    $('modal-body').innerHTML = html;
    $('modal-backdrop').classList.remove('hidden');
  }
  function closeModal() {
    $('modal-backdrop').classList.add('hidden');
    $('modal-body').innerHTML = '';
  }
  $('modal-backdrop').addEventListener('click', (e) => {
    if (e.target === $('modal-backdrop')) closeModal();
  });

  // Expose Android Back button handler
  window.ShoniclHandleBack = () => {
    if (!$('modal-backdrop').classList.contains('hidden')) { closeModal(); return true; }
    if (!$('story-viewer').classList.contains('hidden')) { closeStory(); return true; }
    if (!$('call-screen').classList.contains('hidden')) { window.ShoniclCall.endCall(); return true; }
    if (!$('chat-room').classList.contains('hidden')) { closeChatRoom(); return true; }
    if (state.activeTab !== 'chats') { switchTab('chats'); return true; }
    return false;
  };

  // ---------- PIN Lock ----------
  function buildPinPad() {
    const pad = $('pin-pad');
    const keys = ['1','2','3','4','5','6','7','8','9','','0','⌫'];
    pad.innerHTML = keys.map((k) =>
      k ? `<button class="pin-key" data-k="${k}" type="button">${k}</button>` : `<div></div>`
    ).join('');
    pad.querySelectorAll('.pin-key').forEach((btn) => {
      btn.addEventListener('click', () => {
        const k = btn.dataset.k;
        if (k === '⌫') state.pinBuffer = state.pinBuffer.slice(0, -1);
        else if (state.pinBuffer.length < 4) state.pinBuffer += k;
        updatePinDots();
        if (state.pinBuffer.length === 4) {
          if (state.pinBuffer === state.pinExpected) {
            state.unlocked = true;
            $('pin-screen').classList.add('hidden');
            state.pinBuffer = '';
            updatePinDots();
          } else {
            toast('Ghalat PIN! Dobara koshish karein.');
            state.pinBuffer = '';
            updatePinDots();
          }
        }
      });
    });
  }
  function updatePinDots() {
    document.querySelectorAll('#pin-dots .pin-dot').forEach((d, i) => {
      d.classList.toggle('filled', i < state.pinBuffer.length);
    });
  }
  buildPinPad();

  function maybeShowPinLock() {
    if (state.pinExpected && !state.unlocked) {
      $('pin-screen').classList.remove('hidden');
    }
  }

  // ---------- Server URL Config ----------
  function updateServerLabel() {
    $('server-label').textContent = state.serverUrl
      ? `Server: ${state.serverUrl.replace(/^https?:\/\//, '')}`
      : 'Server: Not configured (Demo available)';
  }

  function openServerConfigModal() {
    openModal(`
      <h3 class="modal-title">Shonicl Server Settings</h3>
      <p style="font-size:13px;color:var(--text-muted);margin-top:-6px;">
        Apna hosted Shonicl Server URL darj karein (e.g. <code>https://shonicl-family.onrender.com</code> ya local IP <code>http://192.168.1.5:3000</code>). Yeh cross-country calling & messaging ke liye zaroori hai.
      </p>
      <div class="field">
        <label>Server URL</label>
        <input id="inp-server-url" type="url" placeholder="https://your-shonicl-server.onrender.com" value="${esc(state.serverUrl)}" />
      </div>
      <div style="display:flex;gap:8px;">
        <button id="btn-test-server" class="btn btn-outline" style="flex:1;" type="button">Test</button>
        <button id="btn-save-server" class="btn btn-primary" style="flex:1;" type="button">Save</button>
      </div>
    `);
    $('btn-test-server').onclick = async () => {
      const val = $('inp-server-url').value.trim().replace(/\/+$/, '');
      if (!val) return toast('URL darj karein');
      try {
        const r = await fetch(val + '/api/health');
        const d = await r.json();
        toast(d.ok ? `Connected! (${d.app} v${d.version})` : 'Invalid server');
      } catch {
        toast('Server se rabta nahi ho saka.');
      }
    };
    $('btn-save-server').onclick = () => {
      const val = $('inp-server-url').value.trim().replace(/\/+$/, '');
      state.serverUrl = val;
      localStorage.setItem('shonicl_server_url', val);
      if (window.ShoniclNative?.setServerUrl) {
        try { window.ShoniclNative.setServerUrl(val); } catch {}
      }
      updateServerLabel();
      closeModal();
      checkServerStatus();
      toast('Server URL save ho gaya!');
    };
  }

  async function checkServerStatus() {
    updateServerLabel();
    const noteEl = $('otp-mode-note');
    if (!state.serverUrl) {
      if (noteEl) {
        noteEl.textContent = 'Preview Mode: Server connect na hone par test OTP app mein hi show hoga. Real SIM SMS ke liye backend/SMS server connect karein.';
        noteEl.classList.remove('hidden');
      }
      return;
    }
    try {
      const info = await api('/api/health');
      $('auth-first-hint').classList.toggle('hidden', Boolean(info.hasAdmin));
      $('reg-invite-wrap').classList.toggle('hidden', !info.hasAdmin || !info.inviteOnly);
      if (noteEl) {
        if (info.otpEnabled) {
          noteEl.classList.add('hidden');
        } else {
          noteEl.textContent = 'Server connected hai, lekin SMS OTP endpoint (/api/auth/otp/send) abhi enabled nahi. Preview OTP ya password login use karein.';
          noteEl.classList.remove('hidden');
        }
      }
    } catch {
      $('server-label').textContent = `Offline: ${state.serverUrl.replace(/^https?:\/\//, '')}`;
      if (noteEl) {
        noteEl.textContent = 'Server offline hai — abhi Preview OTP se login test kar sakte hain.';
        noteEl.classList.remove('hidden');
      }
    }
  }

  // ---------- Easy Phone + OTP Login (Saudi Arabia & Pakistan) ----------
  const OTP_COUNTRIES = {
    SA: {
      code: 'SA',
      name: 'Saudi Arabia',
      dial: '+966',
      flag: '🇸🇦',
      label: 'Saudi Arabia Mobile Number',
      placeholder: '5X XXX XXXX',
      hint: 'Example: 50 123 4567 (ya 050 123 4567)',
      regex: /^5\d{8}$/,
      maxDigits: 9,
      format: (d) => [d.slice(0, 2), d.slice(2, 5), d.slice(5, 9)].filter(Boolean).join(' ')
    },
    PK: {
      code: 'PK',
      name: 'Pakistan',
      dial: '+92',
      flag: '🇵🇰',
      label: 'Pakistan Mobile Number',
      placeholder: '3XX XXX XXXX',
      hint: 'Example: 300 123 4567 (ya 0300 123 4567)',
      regex: /^3\d{9}$/,
      maxDigits: 10,
      format: (d) => [d.slice(0, 3), d.slice(3, 6), d.slice(6, 10)].filter(Boolean).join(' ')
    }
  };

  const otpState = {
    country: localStorage.getItem('shonicl_otp_country') === 'PK' ? 'PK' : 'SA',
    e164: '',
    formatted: '',
    localDigits: '',
    mode: 'preview', // 'server' | 'preview'
    expectedOtp: '',
    resendTimer: null,
    resendLeft: 0
  };

  function normalizeLocalDigits(raw, countryCode) {
    const cfg = OTP_COUNTRIES[countryCode] || OTP_COUNTRIES.SA;
    let d = String(raw || '').replace(/\D/g, '');
    if (countryCode === 'SA') {
      if (d.startsWith('00966')) d = d.slice(5);
      else if (d.startsWith('966')) d = d.slice(3);
    } else if (countryCode === 'PK') {
      if (d.startsWith('0092')) d = d.slice(4);
      else if (d.startsWith('92')) d = d.slice(2);
    }
    if (d.startsWith('0')) d = d.slice(1);
    return d.slice(0, cfg.maxDigits);
  }

  function applyOtpCountry(countryCode, clearInput = false) {
    otpState.country = OTP_COUNTRIES[countryCode] ? countryCode : 'SA';
    localStorage.setItem('shonicl_otp_country', otpState.country);
    const cfg = OTP_COUNTRIES[otpState.country];
    $('btn-country-sa').classList.toggle('active', otpState.country === 'SA');
    $('btn-country-pk').classList.toggle('active', otpState.country === 'PK');
    $('otp-phone-label').textContent = cfg.label;
    $('otp-phone-prefix').textContent = `${cfg.flag} ${cfg.dial}`;
    $('otp-phone-input').placeholder = cfg.placeholder;
    $('otp-phone-hint').textContent = cfg.hint;
    if (clearInput) {
      $('otp-phone-input').value = '';
    } else {
      const digits = normalizeLocalDigits($('otp-phone-input').value, otpState.country);
      $('otp-phone-input').value = cfg.format(digits);
    }
  }

  function generatePreviewOtp() {
    if (window.crypto && window.crypto.getRandomValues) {
      const arr = new Uint32Array(1);
      window.crypto.getRandomValues(arr);
      return String(100000 + (arr[0] % 900000));
    }
    return String(Math.floor(100000 + Math.random() * 900000));
  }

  function getOtpInputs() {
    return Array.from(document.querySelectorAll('#otp-boxes .otp-digit'));
  }

  function clearOtpBoxes() {
    getOtpInputs().forEach((inp) => {
      inp.value = '';
      inp.classList.remove('filled');
    });
  }

  function fillOtpBoxes(code) {
    const digits = String(code || '').replace(/\D/g, '').slice(0, 6);
    const inputs = getOtpInputs();
    inputs.forEach((inp, i) => {
      inp.value = digits[i] || '';
      inp.classList.toggle('filled', Boolean(digits[i]));
    });
  }

  function readOtpValue() {
    return getOtpInputs().map((inp) => inp.value.trim()).join('');
  }

  function startResendCountdown(seconds = 30) {
    clearInterval(otpState.resendTimer);
    otpState.resendLeft = seconds;
    const btn = $('btn-otp-resend');
    const tick = () => {
      if (otpState.resendLeft <= 0) {
        clearInterval(otpState.resendTimer);
        btn.disabled = false;
        btn.textContent = 'Resend OTP';
        return;
      }
      btn.disabled = true;
      btn.textContent = `Resend in ${otpState.resendLeft}s`;
      otpState.resendLeft -= 1;
    };
    tick();
    otpState.resendTimer = setInterval(tick, 1000);
  }

  function resetOtpToStep1() {
    clearInterval(otpState.resendTimer);
    otpState.expectedOtp = '';
    $('otp-verify-form').classList.add('hidden');
    $('otp-phone-form').classList.remove('hidden');
    $('otp-demo-box').classList.add('hidden');
    clearOtpBoxes();
  }

  async function requestOtpForCurrentPhone() {
    const cfg = OTP_COUNTRIES[otpState.country];
    const digits = normalizeLocalDigits($('otp-phone-input').value, otpState.country);
    $('otp-phone-input').value = cfg.format(digits);
    if (!cfg.regex.test(digits)) {
      toast(
        otpState.country === 'SA'
          ? 'Sahi Saudi number darj karein (e.g. 50 123 4567)'
          : 'Sahi Pakistan number darj karein (e.g. 300 123 4567)'
      );
      $('otp-phone-input').focus();
      return;
    }

    otpState.localDigits = digits;
    otpState.e164 = `${cfg.dial}${digits}`;
    otpState.formatted = `${cfg.flag} ${cfg.dial} ${cfg.format(digits)}`;

    const btn = $('btn-send-otp');
    const origText = btn.textContent;
    btn.disabled = true;
    btn.textContent = 'OTP bhej rahe hain...';

    let usedServer = false;
    let previewCode = '';
    let demoNotice = 'Real SMS ke liye server + SMS gateway connect karein';

    if (state.serverUrl) {
      try {
        const res = await api('/api/auth/otp/send', {
          method: 'POST',
          body: { phone: otpState.e164, country: otpState.country, localNumber: digits }
        });
        usedServer = true;
        otpState.mode = 'server';
        if (res && res.debugOtp) {
          previewCode = String(res.debugOtp);
          demoNotice = 'Server Test OTP (SMS abhi configure nahi)';
        }
      } catch (err) {
        otpState.mode = 'preview';
        previewCode = generatePreviewOtp();
        demoNotice = 'Server par OTP API abhi nahi hai — Preview OTP se test karein';
        toast('Server OTP unavailable — Preview OTP show ho raha hai');
      }
    } else {
      otpState.mode = 'preview';
      previewCode = generatePreviewOtp();
    }

    btn.disabled = false;
    btn.textContent = origText;

    $('otp-sent-number').textContent = otpState.formatted;
    $('otp-phone-form').classList.add('hidden');
    $('otp-verify-form').classList.remove('hidden');
    clearOtpBoxes();

    if (previewCode) {
      otpState.expectedOtp = previewCode;
      $('otp-demo-code').textContent = previewCode;
      $('otp-demo-msg').textContent = demoNotice;
      $('otp-demo-box').classList.remove('hidden');
    } else {
      otpState.expectedOtp = '';
      $('otp-demo-box').classList.add('hidden');
    }

    startResendCountdown(30);
    setTimeout(() => getOtpInputs()[0]?.focus(), 80);

    if (usedServer && !previewCode) {
      toast(`OTP SMS bhej diya gaya: ${otpState.e164}`);
    } else if (previewCode) {
      toast(`Preview OTP: ${previewCode}`);
    }
  }

  async function verifyCurrentOtp() {
    const code = readOtpValue();
    if (!/^\d{6}$/.test(code)) {
      toast('Poora 6-digit OTP code darj karein');
      return;
    }

    const btn = $('btn-verify-otp');
    btn.disabled = true;
    btn.textContent = 'Verify ho raha hai...';

    try {
      if (otpState.mode === 'server') {
        const publicKey = await window.ShoniclCrypto.getPublicKey();
        const data = await api('/api/auth/otp/verify', {
          method: 'POST',
          body: { phone: otpState.e164, country: otpState.country, otp: code, publicKey }
        });
        state.demoMode = false;
        state.token = data.token;
        state.user = data.user;
        state.settings = data.settings || {};
        localStorage.setItem('shonicl_token', data.token);
        localStorage.removeItem('shonicl_otp_session');
        clearInterval(otpState.resendTimer);
        toast('Login kamyab! Welcome to Shonicl.');
        await enterMainApp();
      } else {
        if (code !== otpState.expectedOtp) {
          toast('Ghalat OTP code! Dobara check karein.');
          clearOtpBoxes();
          getOtpInputs()[0]?.focus();
          return;
        }
        const cfg = OTP_COUNTRIES[otpState.country];
        const session = {
          phone: otpState.e164,
          formattedPhone: `${cfg.dial} ${cfg.format(otpState.localDigits)}`,
          country: otpState.country,
          countryName: cfg.name,
          flag: cfg.flag,
          displayName: localStorage.getItem('shonicl_otp_name') || `${cfg.dial} ${cfg.format(otpState.localDigits)}`,
          verifiedAt: new Date().toISOString()
        };
        localStorage.setItem('shonicl_otp_session', JSON.stringify(session));
        clearInterval(otpState.resendTimer);
        toast(`Verified! ${session.flag} ${session.formattedPhone}`);
        startDemoMode(session);
      }
    } catch (err) {
      toast(err.message);
    } finally {
      btn.disabled = false;
      btn.textContent = 'Verify & Login';
    }
  }

  // Bind Country Switcher & OTP Input Formatting
  applyOtpCountry(otpState.country, true);
  $('btn-country-sa').onclick = () => { applyOtpCountry('SA'); $('otp-phone-input').focus(); };
  $('btn-country-pk').onclick = () => { applyOtpCountry('PK'); $('otp-phone-input').focus(); };
  $('otp-phone-input').addEventListener('input', (e) => {
    const cfg = OTP_COUNTRIES[otpState.country];
    const digits = normalizeLocalDigits(e.target.value, otpState.country);
    e.target.value = cfg.format(digits);
  });
  $('otp-phone-form').onsubmit = (e) => { e.preventDefault(); requestOtpForCurrentPhone(); };
  $('otp-verify-form').onsubmit = (e) => { e.preventDefault(); verifyCurrentOtp(); };
  $('btn-otp-change-num').onclick = () => { resetOtpToStep1(); $('otp-phone-input').focus(); };
  $('btn-otp-resend').onclick = () => { if (!otpState.resendLeft) requestOtpForCurrentPhone(); };
  $('btn-otp-autofill').onclick = () => {
    if (!otpState.expectedOtp) return;
    fillOtpBoxes(otpState.expectedOtp);
    verifyCurrentOtp();
  };

  // Bind 6 OTP Digit Boxes (auto-advance, backspace, paste, auto-verify)
  getOtpInputs().forEach((inp, idx, all) => {
    inp.addEventListener('input', () => {
      const clean = inp.value.replace(/\D/g, '');
      if (clean.length > 1) {
        fillOtpBoxes(clean);
        all[Math.min(clean.length - 1, all.length - 1)].focus();
        if (clean.length >= 6) verifyCurrentOtp();
        return;
      }
      inp.value = clean;
      inp.classList.toggle('filled', Boolean(clean));
      if (clean && idx < all.length - 1) all[idx + 1].focus();
      if (readOtpValue().length === 6) verifyCurrentOtp();
    });
    inp.addEventListener('keydown', (e) => {
      if (e.key === 'Backspace' && !inp.value && idx > 0) {
        all[idx - 1].value = '';
        all[idx - 1].classList.remove('filled');
        all[idx - 1].focus();
      }
    });
    inp.addEventListener('paste', (e) => {
      e.preventDefault();
      const pasted = (e.clipboardData || window.clipboardData).getData('text').replace(/\D/g, '').slice(0, 6);
      if (!pasted) return;
      fillOtpBoxes(pasted);
      all[Math.min(pasted.length - 1, all.length - 1)].focus();
      if (pasted.length === 6) verifyCurrentOtp();
    });
  });

  // Toggle Legacy Username/Password Login
  $('btn-toggle-legacy-auth').onclick = () => {
    const sec = $('legacy-auth-section');
    const isHidden = sec.classList.toggle('hidden');
    $('btn-toggle-legacy-auth').innerHTML = isHidden
      ? 'Username / Password se login karein &#9662;'
      : 'Username / Password chhupayein &#9652;';
  };

  // ---------- Legacy Auth Handlers ----------
  $('tab-btn-login').onclick = () => {
    $('tab-btn-login').classList.add('active');
    $('tab-btn-register').classList.remove('active');
    $('login-form').classList.remove('hidden');
    $('register-form').classList.add('hidden');
  };
  $('tab-btn-register').onclick = () => {
    $('tab-btn-register').classList.add('active');
    $('tab-btn-login').classList.remove('active');
    $('register-form').classList.remove('hidden');
    $('login-form').classList.add('hidden');
  };
  $('btn-server-config').onclick = openServerConfigModal;

  $('login-form').onsubmit = async (e) => {
    e.preventDefault();
    try {
      const publicKey = await window.ShoniclCrypto.getPublicKey();
      const data = await api('/api/auth/login', {
        method: 'POST',
        body: {
          username: $('login-user').value.trim(),
          password: $('login-pass').value,
          publicKey
        }
      });
      state.demoMode = false;
      state.token = data.token;
      state.user = data.user;
      state.settings = data.settings || {};
      localStorage.setItem('shonicl_token', data.token);
      localStorage.removeItem('shonicl_otp_session');
      await enterMainApp();
    } catch (err) {
      toast(err.message);
    }
  };

  $('register-form').onsubmit = async (e) => {
    e.preventDefault();
    try {
      const publicKey = await window.ShoniclCrypto.getPublicKey();
      const data = await api('/api/auth/register', {
        method: 'POST',
        body: {
          displayName: $('reg-name').value.trim(),
          username: $('reg-user').value.trim(),
          phone: $('reg-phone').value.trim(),
          password: $('reg-pass').value,
          inviteCode: $('reg-invite').value.trim(),
          publicKey
        }
      });
      if (data.pending) {
        toast(data.message || 'Admin approval pending!');
        $('tab-btn-login').click();
        return;
      }
      state.demoMode = false;
      state.token = data.token;
      state.user = data.user;
      state.settings = data.settings || {};
      localStorage.setItem('shonicl_token', data.token);
      localStorage.removeItem('shonicl_otp_session');
      toast(state.user.role === 'admin' ? 'Mubarak! Aap Shonicl ke Owner (Admin) hain.' : 'Account ban gaya!');
      await enterMainApp();
    } catch (err) {
      toast(err.message);
    }
  };

  // ---------- Demo Mode (Instant Full Preview Inside APK) ----------
  $('btn-demo-mode').onclick = () => startDemoMode();
  $('btn-exit-demo').onclick = () => {
    state.demoMode = false;
    $('auth-screen').classList.remove('hidden');
    $('main-screen').classList.add('hidden');
  };

  function startDemoMode(otpProfile = null) {
    state.demoMode = true;
    const now = Date.now();
    state.user = {
      id: 'demo-owner',
      username: otpProfile?.phone ? otpProfile.phone.replace(/\+/g, '') : 'owner',
      displayName: otpProfile?.displayName || 'You (Owner)',
      phone: otpProfile?.phone || '',
      role: 'admin',
      status: 'active',
      bio: otpProfile ? `${otpProfile.flag} ${otpProfile.countryName} Verified (Preview)` : 'Shonicl Family Admin — full control',
      avatarColor: '#D32F2F',
      online: true,
      privacy: {
        lastSeen: 'family',
        onlineStatus: 'everyone',
        readReceipts: true,
        profilePhoto: 'family',
        allowCalls: true,
        allowGroupAdd: 'admin'
      },
      blockedUsers: []
    };
    state.settings = {
      appName: 'Shonicl',
      inviteOnly: true,
      requireApproval: true,
      allowCalls: true,
      allowVideoCalls: true,
      allowVoiceNotes: true,
      allowStatus: true,
      allowGroupCreate: true,
      allowMediaUpload: true,
      maintenanceMode: false,
      familyRulesText: 'Assalam-o-Alaikum! Shonicl hamari private family app hai. Ehtram, privacy aur security ka khayal rakhein.',
      announcement: 'Welcome to Shonicl! Encrypted family messaging & calling.'
    };
    state.users = [
      state.user,
      { id: 'demo-wife', username: 'ayesha', displayName: 'Wife (UK)', role: 'member', status: 'active', avatarColor: '#C2185B', online: true, lastSeen: new Date(now).toISOString(), bio: 'London, UK' },
      { id: 'demo-mom', username: 'ammi', displayName: 'Ammi Jan', role: 'member', status: 'active', avatarColor: '#2E7D32', online: false, lastSeen: new Date(now - 900000).toISOString(), bio: 'Home Sweet Home' },
      { id: 'demo-bro', username: 'usman', displayName: 'Usman (Brother)', role: 'member', status: 'active', avatarColor: '#1565C0', online: true, lastSeen: new Date(now).toISOString(), bio: 'Available on Shonicl' }
    ];
    state.chats = [
      {
        id: 'demo-chat-wife',
        type: 'dm',
        name: 'Wife (UK)',
        avatarColor: '#C2185B',
        peer: state.users[1],
        members: [state.user, state.users[1]],
        admins: ['demo-owner'],
        unread: 1,
        lastMessage: { id: 'm3', chatId: 'demo-chat-wife', senderId: 'demo-wife', type: 'text', text: 'Assalam-o-Alaikum! Video call karein? ❤️', createdAt: new Date(now - 120000).toISOString() },
        updatedAt: new Date(now - 120000).toISOString()
      },
      {
        id: 'demo-chat-family',
        type: 'group',
        name: 'Shonicl Family',
        description: state.settings.familyRulesText,
        avatarColor: '#D32F2F',
        members: state.users,
        admins: ['demo-owner'],
        adminOnlySend: false,
        unread: 0,
        lastMessage: { id: 'g1', chatId: 'demo-chat-family', senderId: 'demo-mom', senderName: 'Ammi Jan', type: 'voice', duration: 14, createdAt: new Date(now - 3600000).toISOString() },
        updatedAt: new Date(now - 3600000).toISOString()
      }
    ];
    state._demoMsgs = {
      'demo-chat-wife': [
        { id: 'm1', chatId: 'demo-chat-wife', senderId: 'demo-owner', type: 'text', text: 'Salam jaan! Ab hum sirf apni private Shonicl app par baat karenge.', e2ee: true, deliveredTo: ['demo-owner','demo-wife'], readBy: ['demo-owner','demo-wife'], createdAt: new Date(now - 900000).toISOString(), reactions: { 'demo-wife': '❤️' } },
        { id: 'm2', chatId: 'demo-chat-wife', senderId: 'demo-wife', type: 'voice', duration: 9, mediaUrl: '', deliveredTo: ['demo-owner','demo-wife'], readBy: ['demo-owner','demo-wife'], createdAt: new Date(now - 420000).toISOString(), reactions: {} },
        { id: 'm3', chatId: 'demo-chat-wife', senderId: 'demo-wife', type: 'text', text: 'Assalam-o-Alaikum! Video call karein? ❤️', e2ee: true, deliveredTo: ['demo-owner','demo-wife'], readBy: ['demo-wife'], createdAt: new Date(now - 120000).toISOString(), reactions: {} }
      ],
      'demo-chat-family': [
        { id: 'g0', chatId: 'demo-chat-family', senderId: 'demo-owner', senderName: 'You (Owner)', type: 'text', text: 'Welcome everyone to Shonicl Family! Sara control Admin ke paas hai.', deliveredTo: ['demo-owner','demo-wife','demo-mom','demo-bro'], readBy: ['demo-owner','demo-wife'], createdAt: new Date(now - 7200000).toISOString(), reactions: { 'demo-mom': '🙏', 'demo-bro': '👍' } },
        { id: 'g1', chatId: 'demo-chat-family', senderId: 'demo-mom', senderName: 'Ammi Jan', type: 'voice', duration: 14, mediaUrl: '', deliveredTo: ['demo-owner','demo-mom'], readBy: ['demo-owner','demo-mom'], createdAt: new Date(now - 3600000).toISOString(), reactions: {} }
      ]
    };
    state.statuses = [
      { id: 'st1', userId: 'demo-wife', type: 'text', text: 'Jummah Mubarak from London! 🌙❤️', bgColor: 'linear-gradient(135deg,#c2185b,#7f1d1d)', author: state.users[1], viewerCount: 2, viewers: [], seenByMe: false, createdAt: new Date(now - 7200000).toISOString() },
      { id: 'st2', userId: 'demo-bro', type: 'text', text: 'Shonicl Red theme bohot fast aur clean hai! 🔥', bgColor: 'linear-gradient(135deg,#d32f2f,#111827)', author: state.users[3], viewerCount: 1, viewers: [], seenByMe: true, createdAt: new Date(now - 14400000).toISOString() }
    ];
    state.calls = [
      { id: 'c1', chatId: 'demo-chat-wife', type: 'video', status: 'answered', callerId: 'demo-wife', caller: state.users[1], targets: [state.user], durationSec: 492, startedAt: new Date(now - 10800000).toISOString() },
      { id: 'c2', chatId: 'demo-chat-family', type: 'audio', status: 'missed', callerId: 'demo-mom', caller: state.users[2], targets: [state.user], durationSec: 0, startedAt: new Date(now - 86400000).toISOString() }
    ];
    state.adminData = {
      overview: {
        stats: { totalUsers: 4, activeUsers: 4, pendingUsers: 1, bannedUsers: 0, onlineNow: 3, totalChats: 2, totalMessages: 128, activeStatuses: 2, totalCalls: 14, activeInvites: 2, uptimeSec: 36000 }
      },
      users: [
        ...state.users,
        { id: 'demo-pending', username: 'zara', displayName: 'Zara (Sister)', role: 'member', status: 'pending', avatarColor: '#6A1B9A', messageCount: 0 }
      ],
      invites: [
        { code: 'SHONICL-F82A', label: 'Family Invite', maxUses: 10, usedCount: 3, active: true },
        { code: 'WIFE-2026', label: 'UK Private Code', maxUses: 1, usedCount: 1, active: false }
      ],
      logs: [
        { actorName: 'You (Owner)', action: 'invite_created', detail: 'SHONICL-F82A (max 10)', createdAt: new Date(now - 5000000).toISOString() },
        { actorName: 'Wife (UK)', action: 'login', detail: 'Signed in from London', createdAt: new Date(now - 1800000).toISOString() }
      ],
      settings: state.settings
    };
    enterMainApp();
  }

  // ---------- Enter Main App ----------
  async function enterMainApp() {
    $('auth-screen').classList.add('hidden');
    $('main-screen').classList.remove('hidden');
    $('banner-demo').classList.toggle('hidden', !state.demoMode);
    $('nav-admin-tab').classList.toggle('hidden', state.user?.role !== 'admin');
    updateAnnouncement();
    maybeShowPinLock();

    if (!state.demoMode) {
      connectSocket();
      await Promise.all([loadUsers(), loadChats(), loadStatuses(), loadCalls(), loadIceConfig()]);
      if (state.user?.role === 'admin') await loadAdminData();
    }
    renderAll();
    switchTab('chats');
  }

  function updateAnnouncement() {
    const txt = state.settings?.announcement || '';
    $('announcement-text').textContent = txt ? `📢 ${txt}` : '';
    $('banner-announcement').classList.toggle('hidden', !txt);
  }

  async function loadIceConfig() {
    try {
      const { iceServers } = await api('/api/config/ice');
      window.ShoniclCall.setIceServers(iceServers);
    } catch {}
  }

  async function loadUsers() {
    try {
      const { users } = await api('/api/users');
      state.users = users || [];
    } catch {}
  }

  async function loadChats() {
    try {
      const { chats } = await api('/api/chats');
      state.chats = chats || [];
      renderChats();
      updateUnreadBadge();
    } catch {}
  }

  async function loadStatuses() {
    try {
      const { statuses } = await api('/api/statuses');
      state.statuses = statuses || [];
      renderStatuses();
    } catch {}
  }

  async function loadCalls() {
    try {
      const { calls } = await api('/api/calls');
      state.calls = calls || [];
      renderCalls();
    } catch {}
  }

  async function loadAdminData() {
    if (state.demoMode || state.user?.role !== 'admin') return;
    try {
      const [ov, us, inv, lg] = await Promise.all([
        api('/api/admin/overview'),
        api('/api/admin/users'),
        api('/api/admin/invites'),
        api('/api/admin/logs')
      ]);
      state.adminData = {
        overview: ov,
        settings: ov.settings,
        users: us.users || [],
        invites: inv.invites || [],
        logs: lg.logs || []
      };
      const pendingCount = state.adminData.users.filter((u) => u.status === 'pending').length;
      $('nav-admin-badge').textContent = pendingCount;
      $('nav-admin-badge').classList.toggle('hidden', pendingCount === 0);
      if (state.activeTab === 'admin') renderAdmin();
    } catch {}
  }

  // ---------- Socket.IO ----------
  function connectSocket() {
    if (state.socket) {
      try { state.socket.disconnect(); } catch {}
    }
    if (typeof window.io === 'undefined') {
      toast('Socket.IO load nahi ho saka.');
      return;
    }
    const sock = window.io(apiBase(), {
      auth: { token: state.token },
      transports: ['websocket', 'polling']
    });
    state.socket = sock;

    window.ShoniclCall.configure(sock, {
      onShowCall: (info) => showCallScreen(info),
      onAccepted: () => {
        $('call-incoming-controls').classList.add('hidden');
        $('call-active-controls').classList.remove('hidden');
      },
      onState: (s) => { $('call-state').textContent = s; },
      onTimer: (t) => { $('call-timer').textContent = t; },
      onLocalStream: (stream) => {
        $('call-local-video').srcObject = stream;
        if (stream.getVideoTracks().length > 0) $('call-local-pip').classList.remove('hidden');
      },
      onRemoteStream: (uid, stream) => {
        $('call-videos').classList.remove('hidden');
        let v = document.getElementById(`remote-vid-${uid}`);
        if (!v) {
          v = document.createElement('video');
          v.id = `remote-vid-${uid}`;
          v.autoplay = true;
          v.playsInline = true;
          $('call-videos').appendChild(v);
        }
        v.srcObject = stream;
        const count = $('call-videos').querySelectorAll('video').length;
        $('call-videos').classList.toggle('multi', count > 1);
        if (stream.getVideoTracks().length > 0) {
          $('call-center-info').style.opacity = '0.25';
        }
      },
      onRemoveRemote: (uid) => {
        const v = document.getElementById(`remote-vid-${uid}`);
        if (v) v.remove();
      },
      onCallClosed: () => {
        $('call-screen').classList.add('hidden');
        $('call-videos').innerHTML = '';
        $('call-videos').classList.add('hidden');
        $('call-local-pip').classList.add('hidden');
        $('call-center-info').style.opacity = '1';
        $('call-timer').textContent = '';
        loadCalls();
      },
      onToast: toast
    });

    sock.on('connect', () => {
      $('topbar-sub').innerHTML = '<span>&#128274; Connected &bull; E2EE Active</span>';
    });
    sock.on('disconnect', () => {
      $('topbar-sub').innerHTML = '<span>Reconnecting...</span>';
    });
    sock.on('connect_error', (err) => {
      $('topbar-sub').innerHTML = '<span>Offline</span>';
      if (err.message === 'Unauthorized') toast('Session expire ho gaya, dobara login karein.');
    });

    sock.on('presence:update', ({ userId, online, lastSeen }) => {
      const u = state.users.find((x) => x.id === userId);
      if (u) { u.online = online; u.lastSeen = lastSeen; }
      for (const c of state.chats) {
        if (c.peer && c.peer.id === userId) { c.peer.online = online; c.peer.lastSeen = lastSeen; }
      }
      renderChats();
      if (state.activeChatId) updateChatHeader();
    });

    sock.on('message:new', async (msg) => {
      const chat = state.chats.find((c) => c.id === msg.chatId);
      if (!chat) { await loadChats(); }
      await decryptMessage(msg);
      if (state.activeChatId === msg.chatId) {
        if (!state.messages.some((m) => m.id === msg.id)) {
          state.messages.push(msg);
          renderMessages();
          scrollBottom();
        }
        if (msg.senderId !== state.user.id) {
          sock.emit('message:read', { chatId: msg.chatId });
        }
      } else if (msg.senderId !== state.user.id && window.ShoniclNative?.notify) {
        try { window.ShoniclNative.notify(msg.senderName || 'Shonicl', msg.type === 'voice' ? '🎤 Voice message' : (state.decryptedCache.get(msg.id) || 'New encrypted message')); } catch {}
      }
      await loadChats();
    });

    sock.on('message:status', ({ chatId, messageId, deliveredTo, readBy }) => {
      if (state.activeChatId === chatId) {
        const m = state.messages.find((x) => x.id === messageId);
        if (m) { m.deliveredTo = deliveredTo; m.readBy = readBy; renderMessages(); }
      }
    });

    sock.on('message:reacted', ({ chatId, messageId, reactions }) => {
      if (state.activeChatId === chatId) {
        const m = state.messages.find((x) => x.id === messageId);
        if (m) { m.reactions = reactions; renderMessages(); }
      }
    });

    sock.on('message:deleted', ({ chatId, messageId }) => {
      if (state.activeChatId === chatId) {
        const m = state.messages.find((x) => x.id === messageId);
        if (m) { m.deleted = true; m.text = ''; m.mediaUrl = ''; renderMessages(); }
      }
      loadChats();
    });

    sock.on('typing:update', ({ chatId, name, typing }) => {
      if (state.activeChatId === chatId) {
        state.typingLabel = typing ? `${name} typing...` : '';
        updateChatHeader();
      }
    });

    sock.on('chat:updated', () => loadChats());
    sock.on('chat:removed', ({ chatId }) => {
      if (state.activeChatId === chatId) closeChatRoom();
      loadChats();
    });

    sock.on('status:new', () => loadStatuses());
    sock.on('status:deleted', () => loadStatuses());

    // Calls
    sock.on('call:incoming', (d) => window.ShoniclCall.handleIncoming(d));
    sock.on('call:peers', (d) => window.ShoniclCall.handlePeers(d));
    sock.on('call:offer', (d) => window.ShoniclCall.handleOffer(d));
    sock.on('call:answer', (d) => window.ShoniclCall.handleAnswer(d));
    sock.on('call:ice', (d) => window.ShoniclCall.handleIce(d));
    sock.on('call:participant_left', (d) => window.ShoniclCall.handleParticipantLeft(d));
    sock.on('call:rejected', ({ reason }) => {
      toast(reason === 'busy' ? 'Member dusri call par hai.' : 'Call decline kar di gayi.');
      window.ShoniclCall.handleEnded();
    });
    sock.on('call:ended', () => window.ShoniclCall.handleEnded());

    // Admin live events
    sock.on('settings:updated', (newSettings) => {
      state.settings = { ...state.settings, ...newSettings };
      updateAnnouncement();
      if (state.activeTab === 'privacy') renderPrivacy();
    });
    sock.on('admin:pending_user', (u) => {
      toast(`New pending member: ${u.displayName}`);
      loadAdminData();
    });
    sock.on('admin:force_logout', ({ reason }) => {
      toast(reason || 'Admin ne aapko logout kar diya hai.');
      logout();
    });
  }

  // ---------- E2EE Helpers ----------
  function peerPublicKeyForChat(chat, msg) {
    if (!chat || chat.type !== 'dm') return null;
    const peer = chat.peer || chat.members?.find((m) => m.id !== state.user?.id);
    if (peer?.publicKey) return peer.publicKey;
    if (msg && msg.senderId !== state.user?.id && msg.senderPubKey) return msg.senderPubKey;
    return null;
  }

  async function decryptMessage(msg) {
    if (!msg || msg.deleted || msg.type !== 'text') return;
    if (!msg.e2ee) {
      state.decryptedCache.set(msg.id, msg.text || '');
      return;
    }
    const chat = state.chats.find((c) => c.id === msg.chatId);
    const peerKey = peerPublicKeyForChat(chat, msg);
    const plain = await window.ShoniclCrypto.decryptText(msg.ciphertext, msg.iv, peerKey);
    state.decryptedCache.set(msg.id, plain);
  }

  function msgPreviewText(m) {
    if (!m) return 'No messages yet';
    if (m.deleted) return 'This message was deleted';
    if (m.type === 'voice') return `🎤 Voice message (${fmtDur(m.duration)})`;
    if (m.type === 'image') return '📷 Photo';
    if (m.e2ee) {
      return state.decryptedCache.get(m.id) || '🔒 Encrypted message';
    }
    return m.text || '';
  }

  // ---------- Navigation ----------
  document.querySelectorAll('.bottom-nav .nav-item').forEach((btn) => {
    btn.addEventListener('click', () => switchTab(btn.dataset.tab));
  });

  function switchTab(tab) {
    state.activeTab = tab;
    document.querySelectorAll('.bottom-nav .nav-item').forEach((b) => b.classList.toggle('active', b.dataset.tab === tab));
    document.querySelectorAll('.tab-panel').forEach((p) => p.classList.toggle('active', p.id === `panel-${tab}`));
    const titles = { chats: 'Shonicl', status: 'Status', calls: 'Calls', privacy: 'Privacy & Control', admin: 'Owner Admin' };
    $('topbar-title').textContent = titles[tab] || 'Shonicl';
    $('main-fab').classList.toggle('hidden', tab === 'privacy' || tab === 'admin');
    if (tab === 'chats') renderChats();
    if (tab === 'status') renderStatuses();
    if (tab === 'calls') renderCalls();
    if (tab === 'privacy') renderPrivacy();
    if (tab === 'admin') { loadAdminData(); renderAdmin(); }
  }

  function renderAll() {
    renderChats();
    renderStatuses();
    renderCalls();
    renderPrivacy();
    if (state.user?.role === 'admin') renderAdmin();
    updateUnreadBadge();
  }

  function updateUnreadBadge() {
    const total = state.chats.reduce((acc, c) => acc + (c.unread || 0), 0);
    const badge = $('nav-unread-badge');
    badge.textContent = total > 99 ? '99+' : total;
    badge.classList.toggle('hidden', total === 0);
    const hasUnseenStatus = state.statuses.some((s) => s.userId !== state.user?.id && !s.seenByMe);
    $('nav-status-dot').classList.toggle('hidden', !hasUnseenStatus);
  }

  // ---------- Topbar Actions ----------
  $('btn-toggle-search').onclick = () => {
    $('search-bar').classList.toggle('hidden');
    if (!$('search-bar').classList.contains('hidden')) $('search-input').focus();
  };
  $('btn-clear-search').onclick = () => {
    $('search-input').value = '';
    state.searchQuery = '';
    $('search-bar').classList.add('hidden');
    renderChats();
  };
  $('search-input').oninput = (e) => {
    state.searchQuery = e.target.value.trim().toLowerCase();
    renderChats();
  };
  $('btn-toggle-theme').onclick = () => applyTheme(!document.body.classList.contains('dark'));
  $('btn-new-group-top').onclick = openNewGroupModal;

  $('main-fab').onclick = () => {
    if (state.activeTab === 'status') openNewStatusModal();
    else if (state.activeTab === 'calls') openNewChatModal();
    else openNewChatModal();
  };

  // ---------- Render Chats ----------
  function renderChats() {
    const q = state.searchQuery;
    const filtered = state.chats.filter((c) => !q || (c.name || '').toLowerCase().includes(q));
    if (filtered.length === 0) {
      $('chat-list').innerHTML = `
        <div class="empty-state">
          <div style="font-size:44px;">💬</div>
          <h3>Koi chat abhi nahi hai</h3>
          <p>Neeche red button (+) dabayein aur apni family member se secure chat start karein.</p>
        </div>`;
      return;
    }
    $('chat-list').innerHTML = filtered.map((c) => {
      const online = c.type === 'dm' && c.peer?.online;
      const preview = esc(msgPreviewText(c.lastMessage));
      const groupTag = c.type === 'group' ? `<span class="role-chip">Group</span>` : '';
      return `
        <div class="chat-row" data-chat-id="${esc(c.id)}">
          <div class="avatar" style="background:${esc(c.avatarColor || '#D32F2F')}">
            ${c.avatarUrl ? `<img src="${esc(resolveMediaUrl(c.avatarUrl))}" alt="" />` : esc(initials(c.name))}
            ${online ? '<span class="online-dot"></span>' : ''}
          </div>
          <div class="chat-row-main">
            <div class="chat-row-top">
              <div class="chat-row-name">${esc(c.name)} ${groupTag}</div>
              <div class="chat-row-time ${c.unread ? 'unread' : ''}">${esc(fmtTime(c.updatedAt))}</div>
            </div>
            <div class="chat-row-bottom">
              <div class="chat-row-preview">${preview}</div>
              ${c.unread ? `<span class="badge">${c.unread}</span>` : ''}
            </div>
          </div>
        </div>`;
    }).join('');
    $('chat-list').querySelectorAll('.chat-row').forEach((row) => {
      row.onclick = () => openChatRoom(row.dataset.chatId);
    });
  }

  // ---------- Open Chat Room ----------
  async function openChatRoom(chatId) {
    state.activeChatId = chatId;
    state.replyTo = null;
    state.typingLabel = '';
    $('reply-banner').classList.add('hidden');
    $('emoji-drawer').classList.add('hidden');
    $('chat-room').classList.remove('hidden');

    const chat = state.chats.find((c) => c.id === chatId);
    if (chat) {
      chat.unread = 0;
      updateUnreadBadge();
      const canSend = chat.type !== 'group' || !chat.adminOnlySend || chat.admins?.includes(state.user.id) || state.user.role === 'admin';
      $('composer-bar').classList.toggle('hidden', !canSend);
      $('chat-readonly-bar').classList.toggle('hidden', canSend);
    }
    updateChatHeader();

    if (state.demoMode) {
      state.messages = [...(state._demoMsgs[chatId] || [])];
      renderMessages();
      scrollBottom();
      return;
    }

    try {
      const { messages } = await api(`/api/chats/${chatId}/messages`);
      state.messages = messages || [];
      await Promise.all(state.messages.map((m) => decryptMessage(m)));
      renderMessages();
      scrollBottom();
      state.socket?.emit('message:read', { chatId });
    } catch (err) {
      toast(err.message);
    }
  }

  function closeChatRoom() {
    state.activeChatId = null;
    $('chat-room').classList.add('hidden');
    cancelVoiceRec();
    if (state.demoMode) renderChats();
    else loadChats();
  }
  $('btn-chat-back').onclick = closeChatRoom;

  function updateChatHeader() {
    const chat = state.chats.find((c) => c.id === state.activeChatId);
    if (!chat) return;
    $('chat-room-avatar').style.background = chat.avatarColor || '#D32F2F';
    $('chat-room-avatar').innerHTML = chat.avatarUrl
      ? `<img src="${esc(resolveMediaUrl(chat.avatarUrl))}" alt="" />`
      : esc(initials(chat.name));
    $('chat-room-name').textContent = chat.name;
    if (state.typingLabel) {
      $('chat-room-sub').textContent = state.typingLabel;
    } else if (chat.type === 'group') {
      $('chat-room-sub').textContent = `${chat.members?.length || 1} family members`;
    } else if (chat.peer?.online) {
      $('chat-room-sub').textContent = 'Online';
    } else if (chat.peer?.lastSeen) {
      $('chat-room-sub').textContent = `Last seen ${fmtRelative(chat.peer.lastSeen)}`;
    } else {
      $('chat-room-sub').textContent = 'Encrypted chat';
    }
  }

  function scrollBottom() {
    const el = $('chat-messages');
    requestAnimationFrame(() => { el.scrollTop = el.scrollHeight; });
  }

  function renderMessages() {
    const chat = state.chats.find((c) => c.id === state.activeChatId);
    if (!chat) return;
    const isGroup = chat.type === 'group';
    const e2eeNote = isGroup
      ? '🔒 Private Shonicl Family Group — Admin rules apply.'
      : '🔒 Messages are End-to-End Encrypted (ECDH P-256 + AES-256-GCM). Sirf aap aur aapki family member hi parh sakte hain.';

    const html = [`<div class="e2ee-pill">${e2eeNote}</div>`];
    for (const m of state.messages) {
      const out = m.senderId === state.user?.id;
      const isRead = Array.isArray(m.readBy) && m.readBy.length > 1;
      const isDeliv = Array.isArray(m.deliveredTo) && m.deliveredTo.length > 1;
      const ticks = out
        ? `<span class="msg-ticks ${isRead ? 'read' : ''}">${isRead || isDeliv ? '✓✓' : '✓'}</span>`
        : '';

      let content = '';
      if (m.deleted) {
        content = `<div class="msg-deleted">🚫 Yeh message delete kar diya gaya</div>`;
      } else if (m.type === 'voice') {
        const bars = Array.from({ length: 18 }, (_, i) => {
          const h = 8 + ((i * 7 + (m.duration || 5) * 3) % 18);
          return `<span class="voice-bar" style="height:${h}px"></span>`;
        }).join('');
        content = `
          <div class="voice-player" data-voice-id="${esc(m.id)}" data-voice-url="${esc(resolveMediaUrl(m.mediaUrl))}">
            <button class="voice-play-btn" type="button" title="Play Voice">▶</button>
            <div class="voice-wave">${bars}</div>
            <span style="font-size:11.5px;color:var(--text-muted);">${esc(fmtDur(m.duration || 8))}</span>
            <button class="voice-speed" type="button">1x</button>
          </div>`;
      } else if (m.type === 'image') {
        content = `<img class="msg-image" src="${esc(resolveMediaUrl(m.mediaUrl))}" alt="Photo" />` +
          (m.text ? `<div class="msg-text">${esc(m.text)}</div>` : '');
      } else {
        const plain = m.e2ee ? (state.decryptedCache.get(m.id) ?? m.text ?? '🔒 Encrypted') : (m.text || '');
        content = `<div class="msg-text">${esc(plain)}</div>`;
      }

      const replyHtml = m.replyTo
        ? `<div class="msg-reply-box"><b style="color:var(--brand)">${esc(m.replyTo.senderName || 'Message')}</b><div>${esc(m.replyTo.text || 'Media')}</div></div>`
        : '';

      const rxEntries = Object.values(m.reactions || {});
      const rxHtml = rxEntries.length ? `<div class="msg-reactions">${rxEntries.map(esc).join(' ')}</div>` : '';

      html.push(`
        <div class="msg-row ${out ? 'out' : 'in'}" data-msg-id="${esc(m.id)}">
          <div class="msg-bubble">
            ${!out && isGroup ? `<div class="msg-sender" style="color:${esc(m.senderColor || '#d32f2f')}">${esc(m.senderName || 'Member')}</div>` : ''}
            ${replyHtml}
            ${content}
            <div class="msg-meta">
              ${m.e2ee && !m.deleted ? '<span title="Encrypted">🔒</span>' : ''}
              <span>${esc(fmtTime(m.createdAt))}</span>
              ${ticks}
            </div>
          </div>
          ${rxHtml}
        </div>`);
    }

    $('chat-messages').innerHTML = html.join('');

    // Wire voice playback
    $('chat-messages').querySelectorAll('.voice-player').forEach((vp) => {
      const btn = vp.querySelector('.voice-play-btn');
      const spdBtn = vp.querySelector('.voice-speed');
      const bars = vp.querySelectorAll('.voice-bar');
      let audio = null;
      let speed = 1;
      spdBtn.onclick = (e) => {
        e.stopPropagation();
        speed = speed === 1 ? 1.5 : speed === 1.5 ? 2 : 1;
        spdBtn.textContent = `${speed}x`;
        if (audio) audio.playbackRate = speed;
      };
      btn.onclick = (e) => {
        e.stopPropagation();
        const url = vp.dataset.voiceUrl;
        if (!url) {
          // Demo animated playback
          btn.textContent = '⏸';
          let idx = 0;
          const iv = setInterval(() => {
            bars.forEach((b, i) => b.classList.toggle('played', i <= idx));
            idx++;
            if (idx >= bars.length) {
              clearInterval(iv);
              btn.textContent = '▶';
              bars.forEach((b) => b.classList.remove('played'));
            }
          }, 220 / speed);
          return;
        }
        if (!audio) {
          audio = new Audio(url);
          audio.playbackRate = speed;
          audio.ontimeupdate = () => {
            const pct = audio.duration ? audio.currentTime / audio.duration : 0;
            const cut = Math.floor(pct * bars.length);
            bars.forEach((b, i) => b.classList.toggle('played', i <= cut));
          };
          audio.onended = () => {
            btn.textContent = '▶';
            bars.forEach((b) => b.classList.remove('played'));
          };
        }
        if (audio.paused) { audio.play().catch(() => toast('Audio play nahi ho saka')); btn.textContent = '⏸'; }
        else { audio.pause(); btn.textContent = '▶'; }
      };
    });

    // Wire image full view
    $('chat-messages').querySelectorAll('.msg-image').forEach((img) => {
      img.onclick = (e) => {
        e.stopPropagation();
        openModal(`<img src="${esc(img.src)}" style="width:100%;border-radius:14px;" /><button class="btn btn-outline" style="margin-top:12px;" onclick="document.getElementById('modal-backdrop').click()">Close</button>`);
      };
    });

    // Wire message action sheet (Reply, React, Copy, Delete)
    $('chat-messages').querySelectorAll('.msg-row').forEach((row) => {
      row.onclick = () => {
        const msg = state.messages.find((x) => x.id === row.dataset.msgId);
        if (!msg || msg.deleted) return;
        openMessageActions(msg);
      };
    });
  }

  function openMessageActions(msg) {
    const canDelete = msg.senderId === state.user?.id || state.user?.role === 'admin';
    const textVal = msg.e2ee ? (state.decryptedCache.get(msg.id) || '') : (msg.text || '');
    openModal(`
      <div style="display:flex;justify-content:space-around;margin-bottom:14px;">
        ${['❤️','👍','😂','😮','😢','🙏'].map((em) => `<button class="emoji-btn" data-rx="${em}" type="button">${em}</button>`).join('')}
      </div>
      <div class="card-group" style="border-radius:14px;overflow:hidden;">
        <button id="act-reply" class="list-item" style="width:100%;text-align:left;" type="button"><b>↩️ Reply</b></button>
        ${textVal ? `<button id="act-copy" class="list-item" style="width:100%;text-align:left;" type="button"><b>📋 Copy Text</b></button>` : ''}
        ${canDelete ? `<button id="act-delete" class="list-item" style="width:100%;text-align:left;color:#dc2626;" type="button"><b>🗑️ Delete for Everyone</b></button>` : ''}
      </div>
    `);
    $('modal-body').querySelectorAll('[data-rx]').forEach((b) => {
      b.onclick = () => {
        if (state.demoMode) {
          msg.reactions = msg.reactions || {};
          msg.reactions[state.user.id] = b.dataset.rx;
          renderMessages();
        } else {
          state.socket?.emit('message:react', { chatId: msg.chatId, messageId: msg.id, emoji: b.dataset.rx });
        }
        closeModal();
      };
    });
    $('act-reply').onclick = () => {
      state.replyTo = {
        id: msg.id,
        senderName: msg.senderName || (msg.senderId === state.user.id ? 'You' : 'Member'),
        text: msg.type === 'voice' ? '🎤 Voice message' : msg.type === 'image' ? '📷 Photo' : textVal.slice(0, 80)
      };
      $('reply-sender').textContent = state.replyTo.senderName;
      $('reply-preview').textContent = state.replyTo.text;
      $('reply-banner').classList.remove('hidden');
      closeModal();
      $('msg-input').focus();
    };
    if ($('act-copy')) {
      $('act-copy').onclick = () => {
        navigator.clipboard?.writeText(textVal).catch(() => {});
        toast('Copied!');
        closeModal();
      };
    }
    if ($('act-delete')) {
      $('act-delete').onclick = async () => {
        if (state.demoMode) {
          msg.deleted = true;
          renderMessages();
        } else if (state.user?.role === 'admin' && msg.senderId !== state.user.id) {
          await api(`/api/admin/messages/${msg.id}`, { method: 'DELETE' }).catch((e) => toast(e.message));
        } else {
          state.socket?.emit('message:delete', { chatId: msg.chatId, messageId: msg.id });
        }
        closeModal();
      };
    }
  }

  $('btn-cancel-reply').onclick = () => {
    state.replyTo = null;
    $('reply-banner').classList.add('hidden');
  };

  // Emoji drawer
  $('emoji-drawer').innerHTML = EMOJIS.map((e) => `<button class="emoji-btn" type="button">${e}</button>`).join('');
  $('emoji-drawer').querySelectorAll('.emoji-btn').forEach((b) => {
    b.onclick = () => {
      $('msg-input').value += b.textContent;
      toggleSendIcon();
      $('msg-input').focus();
    };
  });
  $('btn-emoji').onclick = () => $('emoji-drawer').classList.toggle('hidden');

  // Composer Send / Voice button toggle
  function toggleSendIcon() {
    const hasText = $('msg-input').value.trim().length > 0;
    $('icon-mic').classList.toggle('hidden', hasText && !state.mediaRecorder);
    $('icon-send').classList.toggle('hidden', !hasText && !state.mediaRecorder);
  }

  let typingStopTimer = null;
  $('msg-input').addEventListener('input', () => {
    const el = $('msg-input');
    el.style.height = 'auto';
    el.style.height = Math.min(el.scrollHeight, 110) + 'px';
    toggleSendIcon();
    if (!state.demoMode && state.activeChatId) {
      state.socket?.emit('typing:start', { chatId: state.activeChatId });
      clearTimeout(typingStopTimer);
      typingStopTimer = setTimeout(() => {
        state.socket?.emit('typing:stop', { chatId: state.activeChatId });
      }, 1400);
    }
  });

  $('msg-input').addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      if ($('msg-input').value.trim()) sendTextMessage();
    }
  });

  $('btn-send-or-mic').onclick = () => {
    if (state.mediaRecorder) {
      stopAndSendVoice();
    } else if ($('msg-input').value.trim()) {
      sendTextMessage();
    } else {
      startVoiceRec();
    }
  };

  async function sendTextMessage() {
    const text = $('msg-input').value.trim();
    if (!text || !state.activeChatId) return;
    const chat = state.chats.find((c) => c.id === state.activeChatId);
    const replyTo = state.replyTo;
    $('msg-input').value = '';
    $('msg-input').style.height = 'auto';
    state.replyTo = null;
    $('reply-banner').classList.add('hidden');
    $('emoji-drawer').classList.add('hidden');
    toggleSendIcon();

    if (state.demoMode) {
      const m = {
        id: 'demo-' + Date.now(),
        chatId: chat.id,
        senderId: state.user.id,
        senderName: state.user.displayName,
        type: 'text',
        text,
        e2ee: chat.type === 'dm',
        replyTo,
        deliveredTo: [state.user.id, 'demo-wife'],
        readBy: [state.user.id],
        reactions: {},
        createdAt: new Date().toISOString()
      };
      state._demoMsgs[chat.id] = state._demoMsgs[chat.id] || [];
      state._demoMsgs[chat.id].push(m);
      state.messages.push(m);
      chat.lastMessage = m;
      chat.updatedAt = m.createdAt;
      renderMessages();
      scrollBottom();
      return;
    }

    const peerKey = peerPublicKeyForChat(chat, null);
    let payload = { chatId: chat.id, type: 'text', text, e2ee: false, replyTo };
    if (chat.type === 'dm' && peerKey) {
      const enc = await window.ShoniclCrypto.encryptText(text, peerKey);
      if (enc.e2ee) {
        payload = {
          chatId: chat.id,
          type: 'text',
          e2ee: true,
          ciphertext: enc.ciphertext,
          iv: enc.iv,
          senderPubKey: await window.ShoniclCrypto.getPublicKey(),
          replyTo
        };
      }
    }

    state.socket?.emit('message:send', payload, (res) => {
      if (res?.error) toast(res.error);
      else if (res?.message && payload.e2ee) {
        state.decryptedCache.set(res.message.id, text);
      }
    });
  }

  // ---------- Voice Message Recording ----------
  async function startVoiceRec() {
    if (!state.settings?.allowVoiceNotes && state.user?.role !== 'admin') {
      return toast('Admin ne voice messages band kiye hue hain.');
    }
    if (state.demoMode) {
      toast('Demo mode mein voice message send ho raha hai (simulated)');
      const chat = state.chats.find((c) => c.id === state.activeChatId);
      const m = { id: 'dv-' + Date.now(), chatId: chat.id, senderId: state.user.id, type: 'voice', duration: 6, mediaUrl: '', deliveredTo: [state.user.id], readBy: [state.user.id], reactions: {}, createdAt: new Date().toISOString() };
      state._demoMsgs[chat.id].push(m);
      state.messages.push(m);
      renderMessages();
      scrollBottom();
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const mr = new MediaRecorder(stream);
      state.mediaRecorder = mr;
      state.recChunks = [];
      state.recCancelled = false;
      state.recStart = Date.now();
      mr.ondataavailable = (e) => { if (e.data.size > 0) state.recChunks.push(e.data); };
      mr.onstop = async () => {
        stream.getTracks().forEach((t) => t.stop());
        const duration = Math.max(1, Math.round((Date.now() - state.recStart) / 1000));
        clearInterval(state.recTimer);
        $('rec-bar').classList.add('hidden');
        $('composer-input-box').classList.remove('hidden');
        $('btn-send-or-mic').classList.remove('recording');
        state.mediaRecorder = null;
        toggleSendIcon();
        if (state.recCancelled || !state.recChunks.length) return;
        const blob = new Blob(state.recChunks, { type: mr.mimeType || 'audio/webm' });
        const fd = new FormData();
        fd.append('file', blob, `voice-${Date.now()}.webm`);
        try {
          const up = await api('/api/upload', { method: 'POST', body: fd });
          state.socket?.emit('message:send', {
            chatId: state.activeChatId,
            type: 'voice',
            mediaUrl: up.url,
            mimeType: up.mimeType,
            duration,
            replyTo: state.replyTo
          });
          state.replyTo = null;
          $('reply-banner').classList.add('hidden');
        } catch (err) {
          toast('Voice upload failed: ' + err.message);
        }
      };
      mr.start();
      $('composer-input-box').classList.add('hidden');
      $('rec-bar').classList.remove('hidden');
      $('btn-send-or-mic').classList.add('recording');
      $('icon-mic').classList.add('hidden');
      $('icon-send').classList.remove('hidden');
      $('rec-timer').textContent = '0:00';
      state.recTimer = setInterval(() => {
        const s = Math.floor((Date.now() - state.recStart) / 1000);
        $('rec-timer').textContent = fmtDur(s);
      }, 300);
    } catch (err) {
      toast('Mic permission dein: ' + err.message);
    }
  }

  function stopAndSendVoice() {
    if (state.mediaRecorder) state.mediaRecorder.stop();
  }
  function cancelVoiceRec() {
    if (state.mediaRecorder) {
      state.recCancelled = true;
      state.mediaRecorder.stop();
    }
  }
  $('btn-rec-cancel').onclick = cancelVoiceRec;

  // Image attachment
  $('btn-attach-image').onclick = () => $('file-chat-image').click();
  $('file-chat-image').onchange = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !state.activeChatId) return;
    if (state.demoMode) {
      const reader = new FileReader();
      reader.onload = () => {
        const m = { id: 'di-' + Date.now(), chatId: state.activeChatId, senderId: state.user.id, type: 'image', mediaUrl: reader.result, deliveredTo: [state.user.id], readBy: [state.user.id], reactions: {}, createdAt: new Date().toISOString() };
        state._demoMsgs[state.activeChatId].push(m);
        state.messages.push(m);
        renderMessages();
        scrollBottom();
      };
      reader.readAsDataURL(file);
      return;
    }
    try {
      const fd = new FormData();
      fd.append('file', file);
      const up = await api('/api/upload', { method: 'POST', body: fd });
      state.socket?.emit('message:send', {
        chatId: state.activeChatId,
        type: 'image',
        mediaUrl: up.url,
        mimeType: up.mimeType,
        fileName: file.name,
        replyTo: state.replyTo
      });
    } catch (err) {
      toast(err.message);
    }
  };

  // ---------- Calls Buttons Inside Chat ----------
  async function triggerCall(type) {
    const chat = state.chats.find((c) => c.id === state.activeChatId);
    if (!chat) return;
    if (state.demoMode) {
      showCallScreen({ peerName: chat.name, peerColor: chat.avatarColor, type, direction: 'outgoing', state: 'Demo Preview — Real WebRTC calls live server par chalti hain' });
      return;
    }
    try {
      await window.ShoniclCall.startCall({
        chatId: chat.id,
        type,
        peerName: chat.name,
        peerColor: chat.avatarColor,
        isGroup: chat.type === 'group'
      });
    } catch (err) {
      toast(err.message);
    }
  }
  $('btn-call-audio').onclick = () => triggerCall('audio');
  $('btn-call-video').onclick = () => triggerCall('video');

  function showCallScreen(info) {
    $('call-screen').classList.remove('hidden');
    $('call-avatar').textContent = initials(info.peerName);
    $('call-avatar').style.background = info.peerColor || '#D32F2F';
    $('call-peer-name').textContent = info.peerName || 'Family Member';
    $('call-state').textContent = info.state || 'Calling...';
    const isIn = info.direction === 'incoming';
    $('call-incoming-controls').classList.toggle('hidden', !isIn);
    $('call-active-controls').classList.toggle('hidden', isIn);
  }
  $('btn-call-accept').onclick = () => window.ShoniclCall.acceptIncoming();
  $('btn-call-reject').onclick = () => window.ShoniclCall.rejectIncoming();
  $('btn-call-end').onclick = () => {
    if (state.demoMode) { $('call-screen').classList.add('hidden'); return; }
    window.ShoniclCall.endCall();
  };
  $('btn-call-mute').onclick = () => {
    const m = window.ShoniclCall.toggleMute();
    $('btn-call-mute').classList.toggle('active', m);
  };
  $('btn-call-cam').onclick = () => {
    const off = window.ShoniclCall.toggleVideo();
    $('btn-call-cam').classList.toggle('active', off);
  };
  $('btn-call-flip').onclick = () => window.ShoniclCall.flipCamera();

  // ---------- Chat Info / E2EE Safety Number ----------
  $('btn-chat-menu').onclick = openChatInfoModal;
  $('chat-room-info-btn').onclick = openChatInfoModal;
  async function openChatInfoModal() {
    const chat = state.chats.find((c) => c.id === state.activeChatId);
    if (!chat) return;
    let safetyHtml = '';
    if (chat.type === 'dm') {
      const myPub = await window.ShoniclCrypto.getPublicKey();
      const sn = await window.ShoniclCrypto.safetyNumber(myPub, chat.peer?.publicKey);
      safetyHtml = `
        <div class="hint-box">
          <b>&#128274; End-to-End Encryption Safety Number</b><br/>
          <span style="font-family:monospace;font-size:15px;letter-spacing:1px;">${esc(sn)}</span>
        </div>`;
    }
    const isGroupAdmin = chat.type === 'group' && (chat.admins?.includes(state.user.id) || state.user.role === 'admin');
    openModal(`
      <div style="text-align:center;margin-bottom:12px;">
        <div class="avatar lg" style="background:${esc(chat.avatarColor)};margin:0 auto 8px;">${esc(initials(chat.name))}</div>
        <h3 style="margin:0;">${esc(chat.name)}</h3>
        <div style="font-size:12.5px;color:var(--text-muted);">${esc(chat.description || (chat.type === 'dm' ? (chat.peer?.bio || '') : `${chat.members?.length || 1} members`))}</div>
      </div>
      ${safetyHtml}
      ${isGroupAdmin ? `
        <div class="list-item">
          <div class="list-item-info"><div class="list-item-title">Only Admin Can Send Messages</div></div>
          <label class="switch"><input id="chk-admin-only" type="checkbox" ${chat.adminOnlySend ? 'checked' : ''} /><span class="slider"></span></label>
        </div>` : ''}
      ${chat.type === 'group' ? `
        <div class="section-title" style="padding-left:0;">Members (${chat.members?.length || 0})</div>
        <div class="card-group" style="border-radius:12px;overflow:hidden;">
          ${(chat.members || []).map((m) => `
            <div class="list-item">
              <div style="display:flex;align-items:center;gap:10px;">
                <div class="avatar sm" style="background:${esc(m.avatarColor || '#D32F2F')}">${esc(initials(m.displayName))}</div>
                <div><b>${esc(m.displayName)}</b> ${chat.admins?.includes(m.id) ? '<span class="role-chip">Admin</span>' : ''}</div>
              </div>
              ${isGroupAdmin && m.id !== state.user.id ? `<button class="btn-danger btn-sm" data-rm-member="${esc(m.id)}" type="button">Remove</button>` : ''}
            </div>`).join('')}
        </div>` : `
        <button id="btn-toggle-block-peer" class="btn btn-danger" style="width:100%;margin-top:10px;" type="button">
          ${(state.user.blockedUsers || []).includes(chat.peer?.id) ? 'Unblock Member' : 'Block Member'}
        </button>`}
    `);
    if ($('chk-admin-only')) {
      $('chk-admin-only').onchange = async (e) => {
        if (state.demoMode) { chat.adminOnlySend = e.target.checked; toast('Updated (Demo)'); return; }
        await api(`/api/chats/${chat.id}`, { method: 'PATCH', body: { adminOnlySend: e.target.checked } }).catch((err) => toast(err.message));
      };
    }
    $('modal-body').querySelectorAll('[data-rm-member]').forEach((b) => {
      b.onclick = async () => {
        if (state.demoMode) return toast('Demo mode');
        await api(`/api/chats/${chat.id}/members/${b.dataset.rmMember}`, { method: 'DELETE' }).catch((err) => toast(err.message));
        closeModal();
        await loadChats();
      };
    });
    if ($('btn-toggle-block-peer') && chat.peer) {
      $('btn-toggle-block-peer').onclick = async () => {
        const blocked = (state.user.blockedUsers || []).includes(chat.peer.id);
        if (state.demoMode) return toast('Demo mode');
        try {
          const r = await api(`/api/me/block/${chat.peer.id}`, { method: blocked ? 'DELETE' : 'POST' });
          state.user.blockedUsers = r.blockedUsers;
          toast(blocked ? 'Unblocked!' : 'Blocked!');
          closeModal();
        } catch (err) { toast(err.message); }
      };
    }
  }

  // ---------- New Chat / New Group ----------
  async function openNewChatModal() {
    if (!state.demoMode) await loadUsers();
    const others = state.users.filter((u) => u.id !== state.user?.id);
    openModal(`
      <h3 class="modal-title">Start Family Chat</h3>
      <button id="btn-open-grp-modal" class="btn btn-soft" style="width:100%;margin-bottom:12px;" type="button">👥 Create New Family Group</button>
      ${others.length === 0 ? `<p style="color:var(--text-muted);text-align:center;">Abhi koi aur family member join nahi hua. Admin tab se Invite Code share karein!</p>` :
        others.map((u) => `
          <div class="chat-row" style="border-radius:12px;" data-dm-uid="${esc(u.id)}">
            <div class="avatar sm" style="background:${esc(u.avatarColor || '#D32F2F')}">${esc(initials(u.displayName))}${u.online ? '<span class="online-dot"></span>' : ''}</div>
            <div class="chat-row-main">
              <div class="chat-row-name">${esc(u.displayName)} ${u.role === 'admin' ? '<span class="role-chip">Owner</span>' : ''}</div>
              <div class="chat-row-preview">${esc(u.bio || '@' + u.username)}</div>
            </div>
          </div>`).join('')}
    `);
    $('btn-open-grp-modal').onclick = openNewGroupModal;
    $('modal-body').querySelectorAll('[data-dm-uid]').forEach((row) => {
      row.onclick = async () => {
        const uid = row.dataset.dmUid;
        if (state.demoMode) {
          const ex = state.chats.find((c) => c.type === 'dm' && c.peer?.id === uid);
          closeModal();
          if (ex) openChatRoom(ex.id);
          else toast('Demo mein Wife chat open karein.');
          return;
        }
        try {
          const { chat } = await api('/api/chats/dm', { method: 'POST', body: { targetUserId: uid } });
          await loadChats();
          closeModal();
          openChatRoom(chat.id);
        } catch (err) { toast(err.message); }
      };
    });
  }

  function openNewGroupModal() {
    const others = state.users.filter((u) => u.id !== state.user?.id);
    openModal(`
      <h3 class="modal-title">New Family Group</h3>
      <div class="field"><label>Group Name</label><input id="grp-name" type="text" placeholder="e.g. Home Family Group" /></div>
      <div class="field"><label>Group Rules / Description</label><input id="grp-desc" type="text" placeholder="Optional rules" /></div>
      <div class="list-item" style="padding:6px 0;">
        <div class="list-item-info"><div class="list-item-title">Announcement Mode (Admin only)</div></div>
        <label class="switch"><input id="grp-admin-only" type="checkbox" /><span class="slider"></span></label>
      </div>
      <div class="section-title" style="padding:10px 0 4px;">Select Members</div>
      <div style="max-height:180px;overflow-y:auto;">
        ${others.map((u) => `
          <label class="member-pick">
            <span>${esc(u.displayName)}</span>
            <input type="checkbox" class="grp-member-chk" value="${esc(u.id)}" checked />
          </label>`).join('')}
      </div>
      <button id="btn-create-grp" class="btn btn-primary" style="margin-top:12px;" type="button">Create Group</button>
    `);
    $('btn-create-grp').onclick = async () => {
      const name = $('grp-name').value.trim();
      if (!name) return toast('Group naam likhein');
      const memberIds = Array.from(document.querySelectorAll('.grp-member-chk:checked')).map((el) => el.value);
      if (state.demoMode) { toast('Group created (Demo)'); closeModal(); return; }
      try {
        const { chat } = await api('/api/chats/group', {
          method: 'POST',
          body: { name, description: $('grp-desc').value.trim(), adminOnlySend: $('grp-admin-only').checked, memberIds }
        });
        await loadChats();
        closeModal();
        openChatRoom(chat.id);
      } catch (err) { toast(err.message); }
    };
  }

  // ---------- Status / Stories (24h) ----------
  function renderStatuses() {
    const mine = state.statuses.filter((s) => s.userId === state.user?.id);
    const others = state.statuses.filter((s) => s.userId !== state.user?.id);
    $('status-list').innerHTML = `
      <div class="chat-row" id="row-my-status">
        <div class="avatar ${mine.length ? 'ring' : ''}" style="background:${esc(state.user?.avatarColor || '#D32F2F')}">
          ${esc(initials(state.user?.displayName))}
          <span class="online-dot" style="background:var(--brand);display:flex;align-items:center;justify-content:center;color:#fff;font-size:11px;width:18px;height:18px;">+</span>
        </div>
        <div class="chat-row-main">
          <div class="chat-row-name">My Status</div>
          <div class="chat-row-preview">${mine.length ? `${mine.length} active (24h) — Tap to view` : 'Tap to add text or photo status'}</div>
        </div>
        <button id="btn-add-status-inline" class="btn-soft btn-sm" type="button">+ Add</button>
      </div>
      <div class="section-title">Family Updates (24h Auto-Expire)</div>
      ${others.length === 0 ? `<div class="empty-state" style="padding:26px;"><p>Abhi kisi family member ka status nahi hai.</p></div>` :
        others.map((s) => `
          <div class="chat-row" data-status-id="${esc(s.id)}">
            <div class="avatar ring ${s.seenByMe ? 'seen' : ''}" style="background:${esc(s.author?.avatarColor || '#D32F2F')}">
              ${esc(initials(s.author?.displayName))}
            </div>
            <div class="chat-row-main">
              <div class="chat-row-name">${esc(s.author?.displayName || 'Family')}</div>
              <div class="chat-row-preview">${s.type === 'image' ? '📷 Photo Status' : esc(s.text)} &bull; ${esc(fmtRelative(s.createdAt))}</div>
            </div>
          </div>`).join('')}
    `;
    $('btn-add-status-inline').onclick = (e) => { e.stopPropagation(); openNewStatusModal(); };
    $('row-my-status').onclick = () => { if (mine.length) openStoryViewer(mine); else openNewStatusModal(); };
    $('status-list').querySelectorAll('[data-status-id]').forEach((el) => {
      el.onclick = () => {
        const idx = others.findIndex((x) => x.id === el.dataset.statusId);
        openStoryViewer(others.slice(idx));
      };
    });
    updateUnreadBadge();
  }

  function openNewStatusModal() {
    let selectedBg = STATUS_GRADIENTS[0];
    openModal(`
      <h3 class="modal-title">Add 24h Status</h3>
      <div id="status-preview-box" style="background:${selectedBg};color:#fff;border-radius:16px;padding:28px 18px;text-align:center;font-weight:700;font-size:19px;margin-bottom:12px;min-height:110px;display:flex;align-items:center;justify-content:center;">
        Apna status yahan likhein...
      </div>
      <div class="swatches">
        ${STATUS_GRADIENTS.map((g, i) => `<div class="swatch ${i === 0 ? 'selected' : ''}" style="background:${g}" data-grad="${g}"></div>`).join('')}
      </div>
      <div class="field"><textarea id="status-text" rows="2" placeholder="Write a status message..."></textarea></div>
      <div style="display:flex;gap:8px;">
        <button id="btn-status-photo" class="btn btn-outline" style="flex:1;" type="button">📷 Photo Status</button>
        <button id="btn-status-post" class="btn btn-primary" style="flex:1;" type="button">Post Status</button>
      </div>
    `);
    $('status-text').oninput = (e) => { $('status-preview-box').textContent = e.target.value || 'Apna status yahan likhein...'; };
    $('modal-body').querySelectorAll('.swatch').forEach((sw) => {
      sw.onclick = () => {
        $('modal-body').querySelectorAll('.swatch').forEach((x) => x.classList.remove('selected'));
        sw.classList.add('selected');
        selectedBg = sw.dataset.grad;
        $('status-preview-box').style.background = selectedBg;
      };
    });
    $('btn-status-photo').onclick = () => { closeModal(); $('file-status-image').click(); };
    $('btn-status-post').onclick = async () => {
      const text = $('status-text').value.trim();
      if (!text) return toast('Status likhein');
      if (state.demoMode) {
        state.statuses.unshift({ id: 'dst-' + Date.now(), userId: state.user.id, type: 'text', text, bgColor: selectedBg, author: state.user, viewerCount: 0, viewers: [], seenByMe: true, createdAt: new Date().toISOString() });
        renderStatuses();
        closeModal();
        toast('Status posted!');
        return;
      }
      try {
        await api('/api/statuses', { method: 'POST', body: { type: 'text', text, bgColor: selectedBg } });
        closeModal();
        await loadStatuses();
        toast('Status posted (24h)!');
      } catch (err) { toast(err.message); }
    };
  }

  $('file-status-image').onchange = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (state.demoMode) return toast('Live server par photo status upload hota hai.');
    try {
      const fd = new FormData();
      fd.append('file', file);
      const up = await api('/api/upload', { method: 'POST', body: fd });
      await api('/api/statuses', { method: 'POST', body: { type: 'image', mediaUrl: up.url, text: '' } });
      await loadStatuses();
      toast('Photo status posted!');
    } catch (err) { toast(err.message); }
  };

  function openStoryViewer(list) {
    state.storyQueue = list;
    state.storyIndex = 0;
    $('story-viewer').classList.remove('hidden');
    showCurrentStory();
  }

  function showCurrentStory() {
    clearTimeout(state.storyTimer);
    const s = state.storyQueue[state.storyIndex];
    if (!s) return closeStory();
    $('story-progress').innerHTML = state.storyQueue.map((_, i) =>
      `<div class="story-bar"><div class="story-bar-fill" style="width:${i < state.storyIndex ? 100 : 0}%;${i === state.storyIndex ? 'transition:width 5s linear;' : ''}"></div></div>`
    ).join('');
    requestAnimationFrame(() => {
      const cur = $('story-progress').querySelectorAll('.story-bar-fill')[state.storyIndex];
      if (cur) cur.style.width = '100%';
    });
    $('story-avatar').style.background = s.author?.avatarColor || '#D32F2F';
    $('story-avatar').textContent = initials(s.author?.displayName || 'F');
    $('story-author').textContent = s.author?.displayName || 'Family';
    $('story-time').textContent = fmtRelative(s.createdAt);
    $('story-viewer').style.background = s.type === 'image' ? '#000' : (s.bgColor || '#b71c1c');
    $('story-body').innerHTML = s.type === 'image'
      ? `<img src="${esc(resolveMediaUrl(s.mediaUrl))}" alt="Status" />`
      : `<div>${esc(s.text)}</div>`;
    const canDel = s.userId === state.user?.id || state.user?.role === 'admin';
    $('btn-story-delete').classList.toggle('hidden', !canDel);
    $('story-views-label').textContent = canDel ? `👁 ${s.viewerCount || 0} views` : '';
    if (!state.demoMode && s.userId !== state.user?.id) {
      api(`/api/statuses/${s.id}/view`, { method: 'POST' }).catch(() => {});
      s.seenByMe = true;
    }
    state.storyTimer = setTimeout(() => { state.storyIndex++; showCurrentStory(); }, 5000);
  }
  function closeStory() {
    clearTimeout(state.storyTimer);
    $('story-viewer').classList.add('hidden');
    renderStatuses();
  }
  $('btn-story-close').onclick = closeStory;
  $('btn-story-next').onclick = () => { state.storyIndex++; showCurrentStory(); };
  $('btn-story-delete').onclick = async () => {
    const s = state.storyQueue[state.storyIndex];
    if (!s) return;
    if (!state.demoMode) await api(`/api/statuses/${s.id}`, { method: 'DELETE' }).catch(() => {});
    else state.statuses = state.statuses.filter((x) => x.id !== s.id);
    closeStory();
    if (!state.demoMode) await loadStatuses();
    toast('Status deleted');
  };

  // ---------- Calls Tab ----------
  function renderCalls() {
    if (state.calls.length === 0) {
      $('call-list').innerHTML = `<div class="empty-state"><div style="font-size:44px;">📞</div><h3>Koi call history nahi</h3><p>Kisi bhi chat se Audio ya Video call shuru karein.</p></div>`;
      return;
    }
    $('call-list').innerHTML = state.calls.map((c) => {
      const outgoing = c.callerId === state.user?.id;
      const otherName = outgoing ? (c.targets?.[0]?.displayName || c.chatName || 'Family') : (c.caller?.displayName || 'Family');
      const otherColor = outgoing ? (c.targets?.[0]?.avatarColor || '#D32F2F') : (c.caller?.avatarColor || '#D32F2F');
      const missed = c.status === 'missed' || c.status === 'rejected';
      return `
        <div class="chat-row">
          <div class="avatar sm" style="background:${esc(otherColor)}">${esc(initials(otherName))}</div>
          <div class="chat-row-main">
            <div class="chat-row-name" style="color:${missed ? '#dc2626' : 'inherit'}">${esc(otherName)}</div>
            <div class="chat-row-preview">${outgoing ? '↗ Outgoing' : '↙ Incoming'} ${c.type === 'video' ? 'Video' : 'Audio'} &bull; ${c.durationSec ? fmtDur(c.durationSec) : esc(c.status)} &bull; ${esc(fmtRelative(c.startedAt))}</div>
          </div>
          <button class="icon-btn dark-ink" data-call-chat="${esc(c.chatId)}" data-call-type="${esc(c.type)}" style="color:var(--brand);" type="button">
            ${c.type === 'video' ? '🎥' : '📞'}
          </button>
        </div>`;
    }).join('');
    $('call-list').querySelectorAll('[data-call-chat]').forEach((b) => {
      b.onclick = () => {
        state.activeChatId = b.dataset.callChat;
        triggerCall(b.dataset.callType);
      };
    });
  }

  // ---------- Privacy & Profile Tab ----------
  function renderPrivacy() {
    const p = state.user?.privacy || {};
    const hasPin = Boolean(state.pinExpected);
    $('privacy-content').innerHTML = `
      <div class="card-group">
        <div class="list-item" id="btn-edit-profile" style="cursor:pointer;">
          <div style="display:flex;align-items:center;gap:12px;">
            <div class="avatar" style="background:${esc(state.user?.avatarColor || '#D32F2F')}">${esc(initials(state.user?.displayName))}</div>
            <div>
              <div style="font-weight:800;font-size:16px;">${esc(state.user?.displayName || '')} ${state.user?.role === 'admin' ? '<span class="role-chip">Owner</span>' : ''}</div>
              <div style="font-size:12.5px;color:var(--text-muted);">${esc(state.user?.bio || '')}</div>
            </div>
          </div>
          <button class="btn-soft btn-sm" type="button">Edit</button>
        </div>
      </div>

      <div class="section-title">Family Rules (Admin Law)</div>
      <div class="card-group" style="padding:13px 16px;">
        <div style="font-size:13.5px;color:var(--text);">${esc(state.settings?.familyRulesText || 'Be respectful, private & safe.')}</div>
      </div>

      <div class="section-title">Privacy Controls</div>
      <div class="card-group">
        <div class="list-item">
          <div class="list-item-info"><div class="list-item-title">Last Seen</div></div>
          <select id="priv-lastSeen" style="border:1px solid var(--border);border-radius:8px;padding:6px;background:var(--surface-2);">
            <option value="everyone" ${p.lastSeen === 'everyone' ? 'selected' : ''}>Everyone</option>
            <option value="family" ${p.lastSeen === 'family' ? 'selected' : ''}>Family</option>
            <option value="nobody" ${p.lastSeen === 'nobody' ? 'selected' : ''}>Nobody</option>
          </select>
        </div>
        <div class="list-item">
          <div class="list-item-info"><div class="list-item-title">Online Status</div></div>
          <select id="priv-onlineStatus" style="border:1px solid var(--border);border-radius:8px;padding:6px;background:var(--surface-2);">
            <option value="everyone" ${p.onlineStatus === 'everyone' ? 'selected' : ''}>Everyone</option>
            <option value="nobody" ${p.onlineStatus === 'nobody' ? 'selected' : ''}>Nobody</option>
          </select>
        </div>
        <div class="list-item">
          <div class="list-item-info"><div class="list-item-title">Profile Photo</div></div>
          <select id="priv-profilePhoto" style="border:1px solid var(--border);border-radius:8px;padding:6px;background:var(--surface-2);">
            <option value="everyone" ${p.profilePhoto === 'everyone' ? 'selected' : ''}>Everyone</option>
            <option value="family" ${p.profilePhoto === 'family' ? 'selected' : ''}>Family</option>
            <option value="nobody" ${p.profilePhoto === 'nobody' ? 'selected' : ''}>Nobody</option>
          </select>
        </div>
        <div class="list-item">
          <div class="list-item-info"><div class="list-item-title">Read Receipts (Red Double Tick)</div><div class="list-item-sub">Band karne par dusron ko read ticks nahi dikhenge</div></div>
          <label class="switch"><input id="priv-readReceipts" type="checkbox" ${p.readReceipts !== false ? 'checked' : ''} /><span class="slider"></span></label>
        </div>
        <div class="list-item">
          <div class="list-item-info"><div class="list-item-title">Allow Incoming Calls</div></div>
          <label class="switch"><input id="priv-allowCalls" type="checkbox" ${p.allowCalls !== false ? 'checked' : ''} /><span class="slider"></span></label>
        </div>
        <div class="list-item">
          <div class="list-item-info"><div class="list-item-title">Who Can Add Me to Groups</div></div>
          <select id="priv-allowGroupAdd" style="border:1px solid var(--border);border-radius:8px;padding:6px;background:var(--surface-2);">
            <option value="everyone" ${p.allowGroupAdd === 'everyone' ? 'selected' : ''}>Everyone</option>
            <option value="admin" ${p.allowGroupAdd === 'admin' ? 'selected' : ''}>Admin Only</option>
          </select>
        </div>
      </div>

      <div class="section-title">Security & App</div>
      <div class="card-group">
        <div class="list-item">
          <div class="list-item-info"><div class="list-item-title">End-to-End Encryption</div><div class="list-item-sub">ECDH P-256 + AES-256-GCM active on this device</div></div>
          <span class="role-chip">Secured</span>
        </div>
        <div class="list-item" id="btn-set-pin" style="cursor:pointer;">
          <div class="list-item-info"><div class="list-item-title">App Lock (4-Digit PIN)</div><div class="list-item-sub">${hasPin ? 'Enabled — tap to change/remove' : 'Off — tap to protect Shonicl'}</div></div>
          <span style="color:var(--brand);font-weight:700;">${hasPin ? 'ON' : 'Set'}</span>
        </div>
        <div class="list-item" id="btn-priv-server" style="cursor:pointer;">
          <div class="list-item-info"><div class="list-item-title">Server Connection</div><div class="list-item-sub">${esc(state.serverUrl || 'Demo / Offline')}</div></div>
          <span style="color:var(--brand);font-weight:700;">Change</span>
        </div>
        <div class="list-item">
          <div class="list-item-info"><div class="list-item-title">Dark Mode</div></div>
          <label class="switch"><input id="priv-dark" type="checkbox" ${document.body.classList.contains('dark') ? 'checked' : ''} /><span class="slider"></span></label>
        </div>
      </div>

      <div style="padding:18px 16px;">
        <button id="btn-logout" class="btn btn-danger" style="width:100%;padding:12px;" type="button">Sign Out</button>
      </div>
    `;

    const savePriv = async (patch) => {
      state.user.privacy = { ...(state.user.privacy || {}), ...patch };
      if (state.demoMode) return toast('Privacy saved (Demo)');
      try {
        await api('/api/me', { method: 'PATCH', body: { privacy: state.user.privacy } });
        toast('Privacy updated!');
      } catch (err) { toast(err.message); }
    };
    ['lastSeen','onlineStatus','profilePhoto','allowGroupAdd'].forEach((k) => {
      $(`priv-${k}`).onchange = (e) => savePriv({ [k]: e.target.value });
    });
    ['readReceipts','allowCalls'].forEach((k) => {
      $(`priv-${k}`).onchange = (e) => savePriv({ [k]: e.target.checked });
    });
    $('priv-dark').onchange = (e) => applyTheme(e.target.checked);
    $('btn-priv-server').onclick = openServerConfigModal;
    $('btn-edit-profile').onclick = openEditProfileModal;
    $('btn-set-pin').onclick = openPinConfigModal;
    $('btn-logout').onclick = logout;
  }

  function openEditProfileModal() {
    let color = state.user?.avatarColor || '#D32F2F';
    openModal(`
      <h3 class="modal-title">Edit Profile</h3>
      <div class="field"><label>Display Name</label><input id="ep-name" value="${esc(state.user.displayName)}" /></div>
      <div class="field"><label>Bio / About</label><input id="ep-bio" value="${esc(state.user.bio || '')}" /></div>
      <label style="font-size:12px;font-weight:600;color:var(--text-muted);">Avatar Color</label>
      <div class="swatches">
        ${AVATAR_COLORS.map((c) => `<div class="swatch ${c === color ? 'selected' : ''}" style="background:${c}" data-c="${c}"></div>`).join('')}
      </div>
      <button id="btn-save-profile" class="btn btn-primary" type="button">Save Profile</button>
    `);
    $('modal-body').querySelectorAll('.swatch').forEach((s) => {
      s.onclick = () => {
        $('modal-body').querySelectorAll('.swatch').forEach((x) => x.classList.remove('selected'));
        s.classList.add('selected');
        color = s.dataset.c;
      };
    });
    $('btn-save-profile').onclick = async () => {
      const displayName = $('ep-name').value.trim();
      const bio = $('ep-bio').value.trim();
      state.user.displayName = displayName || state.user.displayName;
      state.user.bio = bio;
      state.user.avatarColor = color;
      if (!state.demoMode) {
        await api('/api/me', { method: 'PATCH', body: { displayName, bio, avatarColor: color } }).catch((e) => toast(e.message));
      } else if (displayName) {
        localStorage.setItem('shonicl_otp_name', displayName);
        try {
          const raw = localStorage.getItem('shonicl_otp_session');
          if (raw) {
            const sess = JSON.parse(raw);
            sess.displayName = displayName;
            localStorage.setItem('shonicl_otp_session', JSON.stringify(sess));
          }
        } catch {}
      }
      closeModal();
      renderPrivacy();
      toast('Profile updated!');
    };
  }

  function openPinConfigModal() {
    openModal(`
      <h3 class="modal-title">App Lock PIN</h3>
      <div class="field"><label>4-Digit PIN</label><input id="new-pin-inp" type="password" inputmode="numeric" maxlength="4" placeholder="e.g. 1234" /></div>
      <div style="display:flex;gap:8px;">
        <button id="btn-rm-pin" class="btn btn-danger" style="flex:1;" type="button">Remove PIN</button>
        <button id="btn-save-pin" class="btn btn-primary" style="flex:1;" type="button">Save PIN</button>
      </div>
    `);
    $('btn-save-pin').onclick = () => {
      const v = $('new-pin-inp').value.trim();
      if (!/^\d{4}$/.test(v)) return toast('Sirf 4 digits darj karein');
      localStorage.setItem('shonicl_app_pin', v);
      state.pinExpected = v;
      state.unlocked = true;
      closeModal();
      renderPrivacy();
      toast('App Lock PIN active!');
    };
    $('btn-rm-pin').onclick = () => {
      localStorage.removeItem('shonicl_app_pin');
      state.pinExpected = '';
      closeModal();
      renderPrivacy();
      toast('App Lock PIN remove ho gaya.');
    };
  }

  function logout() {
    if (state.socket) { try { state.socket.disconnect(); } catch {} state.socket = null; }
    state.token = '';
    state.user = null;
    state.demoMode = false;
    state.activeChatId = null;
    localStorage.removeItem('shonicl_token');
    localStorage.removeItem('shonicl_otp_session');
    resetOtpToStep1();
    $('chat-room').classList.add('hidden');
    $('main-screen').classList.add('hidden');
    $('auth-screen').classList.remove('hidden');
  }

  // ---------- ADMIN / OWNER FULL CONTROL PANEL ----------
  function renderAdmin() {
    if (state.user?.role !== 'admin') {
      $('admin-content').innerHTML = `<div class="empty-state"><h3>Admin Only</h3><p>Sirf Shonicl Owner is section ko dekh sakta hai.</p></div>`;
      return;
    }
    const stats = state.adminData.overview?.stats || {};
    const cfg = state.adminData.settings || state.settings || {};
    const users = state.adminData.users || [];
    const pending = users.filter((u) => u.status === 'pending');
    const invites = state.adminData.invites || [];
    const logs = state.adminData.logs || [];

    $('admin-content').innerHTML = `
      <div class="stats-grid">
        <div class="stat-card"><div class="stat-num">${stats.activeUsers ?? 0}</div><div class="stat-lbl">Members</div></div>
        <div class="stat-card"><div class="stat-num" style="color:var(--online);">${stats.onlineNow ?? 0}</div><div class="stat-lbl">Online Now</div></div>
        <div class="stat-card"><div class="stat-num" style="color:var(--warn);">${pending.length}</div><div class="stat-lbl">Pending</div></div>
        <div class="stat-card"><div class="stat-num">${stats.totalMessages ?? 0}</div><div class="stat-lbl">Messages</div></div>
        <div class="stat-card"><div class="stat-num">${stats.activeStatuses ?? 0}</div><div class="stat-lbl">Statuses</div></div>
        <div class="stat-card"><div class="stat-num">${stats.totalCalls ?? 0}</div><div class="stat-lbl">Calls</div></div>
      </div>

      ${pending.length ? `
        <div class="section-title">Pending Approvals (${pending.length})</div>
        <div class="card-group">
          ${pending.map((u) => `
            <div class="list-item">
              <div class="list-item-info"><div class="list-item-title">${esc(u.displayName)}</div><div class="list-item-sub">@${esc(u.username)} ${esc(u.phone || '')}</div></div>
              <div style="display:flex;gap:6px;">
                <button class="btn-success btn-sm" data-adm-approve="${esc(u.id)}" type="button">Approve</button>
                <button class="btn-danger btn-sm" data-adm-del="${esc(u.id)}" type="button">Reject</button>
              </div>
            </div>`).join('')}
        </div>` : ''}

      <div class="section-title" style="display:flex;justify-content:space-between;align-items:center;">
        <span>Family Invite Codes</span>
        <button id="btn-adm-new-invite" class="btn-soft btn-sm" type="button">+ Generate Code</button>
      </div>
      <div class="card-group">
        ${invites.length === 0 ? `<div class="list-item"><span style="color:var(--text-muted);">No invite codes</span></div>` :
          invites.map((i) => `
            <div class="list-item">
              <div class="list-item-info">
                <div class="list-item-title" style="font-family:monospace;color:var(--brand);">${esc(i.code)} ${i.active ? '' : '<span class="role-chip">Used</span>'}</div>
                <div class="list-item-sub">${esc(i.label)} &bull; Used ${i.usedCount}/${i.maxUses}</div>
              </div>
              <div style="display:flex;gap:6px;">
                <button class="btn-soft btn-sm" data-copy-code="${esc(i.code)}" type="button">Copy</button>
                <button class="btn-danger btn-sm" data-revoke-code="${esc(i.code)}" type="button">Revoke</button>
              </div>
            </div>`).join('')}
      </div>

      <div class="section-title">Master App Controls (Sara Control)</div>
      <div class="card-group">
        ${[
          ['inviteOnly', 'Invite-Only Registration', 'Naye member ke liye Invite Code lazmi'],
          ['requireApproval', 'Require Admin Approval', 'Aap approve karein tabhi account khulega'],
          ['allowCalls', 'Enable Audio Calls', 'Family ke darmiyan audio calling'],
          ['allowVideoCalls', 'Enable Video Calls', 'Family ke darmiyan video calling'],
          ['allowVoiceNotes', 'Enable Voice Messages', 'Mic voice notes send karna'],
          ['allowStatus', 'Enable 24h Status', 'Stories / Status updates'],
          ['allowGroupCreate', 'Members Can Create Groups', 'Off ho to sirf Admin group banayega'],
          ['allowMediaUpload', 'Allow Photo / Media Uploads', 'Images share karna'],
          ['maintenanceMode', 'Maintenance Mode (Lock App)', 'Sirf Admin login kar sakega']
        ].map(([k, title, sub]) => `
          <div class="list-item">
            <div class="list-item-info"><div class="list-item-title">${title}</div><div class="list-item-sub">${sub}</div></div>
            <label class="switch"><input type="checkbox" data-cfg="${k}" ${cfg[k] ? 'checked' : ''} /><span class="slider"></span></label>
          </div>`).join('')}
      </div>

      <div class="section-title">Rules, Announcement & TURN Server</div>
      <div class="card-group" style="padding:14px 16px;">
        <div class="field"><label>Family Rules (Kanoon)</label><textarea id="adm-rules" rows="2">${esc(cfg.familyRulesText || '')}</textarea></div>
        <div class="field"><label>Top Announcement Banner</label><input id="adm-announce" value="${esc(cfg.announcement || '')}" placeholder="Optional notice for whole family" /></div>
        <button id="btn-adm-save-rules" class="btn btn-primary btn-sm" style="width:100%;margin-bottom:8px;" type="button">Save Rules & Announcement</button>
        <button id="btn-adm-ice" class="btn btn-outline btn-sm" style="width:100%;" type="button">Configure STUN / TURN (Cross-Country Calls)</button>
      </div>

      <div class="section-title">All Family Members (${users.length})</div>
      <div class="card-group">
        ${users.map((u) => `
          <div class="list-item" style="flex-direction:column;align-items:stretch;gap:8px;">
            <div style="display:flex;align-items:center;justify-content:space-between;">
              <div style="display:flex;align-items:center;gap:10px;">
                <div class="avatar sm" style="background:${esc(u.avatarColor || '#D32F2F')}">${esc(initials(u.displayName))}</div>
                <div>
                  <div style="font-weight:700;">${esc(u.displayName)} ${u.role === 'admin' ? '<span class="role-chip">Admin</span>' : ''} ${u.status === 'banned' ? '<span class="role-chip" style="background:#fee2e2;color:#b91c1c;">Blocked</span>' : ''}</div>
                  <div style="font-size:12px;color:var(--text-muted);">@${esc(u.username)} &bull; ${u.messageCount || 0} msgs</div>
                </div>
              </div>
            </div>
            ${u.id !== state.user.id ? `
              <div class="chip-row">
                <button class="btn-soft btn-sm" data-adm-logout="${esc(u.id)}" type="button">Force Logout</button>
                ${u.status === 'banned'
                  ? `<button class="btn-success btn-sm" data-adm-unban="${esc(u.id)}" type="button">Unblock</button>`
                  : `<button class="btn-danger btn-sm" data-adm-ban="${esc(u.id)}" type="button">Block</button>`}
                <button class="btn-danger btn-sm" data-adm-del="${esc(u.id)}" type="button">Remove</button>
              </div>` : ''}
          </div>`).join('')}
      </div>

      <div class="section-title">Security Audit Logs</div>
      <div class="card-group" style="max-height:240px;overflow-y:auto;">
        ${logs.slice(0, 25).map((l) => `
          <div class="log-row"><b>${esc(l.actorName)}</b> &bull; ${esc(l.action)} — ${esc(l.detail)} <span style="color:var(--text-muted);font-size:11px;">(${esc(fmtRelative(l.createdAt))})</span></div>
        `).join('')}
      </div>
    `;

    // Admin Event Bindings
    const admPatch = async (patch) => {
      state.settings = { ...state.settings, ...patch };
      if (state.adminData.settings) state.adminData.settings = { ...state.adminData.settings, ...patch };
      updateAnnouncement();
      if (state.demoMode) return toast('Saved (Demo)');
      try { await api('/api/admin/settings', { method: 'PATCH', body: patch }); toast('Control updated!'); }
      catch (err) { toast(err.message); }
    };

    $('admin-content').querySelectorAll('[data-cfg]').forEach((chk) => {
      chk.onchange = () => admPatch({ [chk.dataset.cfg]: chk.checked });
    });
    $('btn-adm-save-rules').onclick = () => admPatch({
      familyRulesText: $('adm-rules').value.trim(),
      announcement: $('adm-announce').value.trim()
    });
    $('btn-adm-new-invite').onclick = () => {
      openModal(`
        <h3 class="modal-title">Generate Family Invite Code</h3>
        <div class="field"><label>Label (e.g. Wife UK, Brother)</label><input id="inv-lbl" value="Family Member" /></div>
        <div class="field"><label>Custom Code (optional)</label><input id="inv-custom" placeholder="Leave blank for random" style="text-transform:uppercase" /></div>
        <div class="field"><label>Max Uses</label><input id="inv-max" type="number" min="1" value="1" /></div>
        <button id="btn-inv-create" class="btn btn-primary" type="button">Create Invite Code</button>
      `);
      $('btn-inv-create').onclick = async () => {
        if (state.demoMode) {
          const code = $('inv-custom').value.trim().toUpperCase() || 'SHONICL-' + Math.random().toString(36).slice(2, 6).toUpperCase();
          state.adminData.invites.unshift({ code, label: $('inv-lbl').value.trim(), maxUses: Number($('inv-max').value || 1), usedCount: 0, active: true });
          closeModal(); renderAdmin(); toast(`Created ${code}`); return;
        }
        try {
          const { invite } = await api('/api/admin/invites', {
            method: 'POST',
            body: { label: $('inv-lbl').value.trim(), customCode: $('inv-custom').value.trim(), maxUses: Number($('inv-max').value || 1) }
          });
          closeModal(); await loadAdminData(); toast(`Created ${invite.code}`);
        } catch (err) { toast(err.message); }
      };
    };

    $('btn-adm-ice').onclick = () => {
      const current = JSON.stringify(cfg.iceServers || [{ urls: 'stun:stun.l.google.com:19302' }], null, 2);
      openModal(`
        <h3 class="modal-title">TURN / STUN Config</h3>
        <p style="font-size:12.5px;color:var(--text-muted);margin-top:-6px;">Cross-country video calls (Pakistan &harr; UK/UAE/USA) ke liye Metered/Twilio/Coturn TURN server JSON paste karein.</p>
        <div class="field"><textarea id="ice-json" rows="7" style="font-family:monospace;font-size:12px;">${esc(current)}</textarea></div>
        <button id="btn-save-ice" class="btn btn-primary" type="button">Save ICE Servers</button>
      `);
      $('btn-save-ice').onclick = async () => {
        try {
          const parsed = JSON.parse($('ice-json').value);
          if (!Array.isArray(parsed)) throw new Error('Array JSON hona chahiye');
          await admPatch({ iceServers: parsed });
          closeModal();
        } catch (err) { toast('Invalid JSON: ' + err.message); }
      };
    };

    $('admin-content').querySelectorAll('[data-copy-code]').forEach((b) => {
      b.onclick = () => {
        const msg = `Shonicl Family Invite Code: ${b.dataset.copyCode}\nServer: ${state.serverUrl || 'Deploy URL'}`;
        navigator.clipboard?.writeText(msg).catch(() => {});
        toast(`Copied: ${b.dataset.copyCode}`);
      };
    });
    $('admin-content').querySelectorAll('[data-revoke-code]').forEach((b) => {
      b.onclick = async () => {
        if (state.demoMode) { state.adminData.invites = state.adminData.invites.filter((i) => i.code !== b.dataset.revokeCode); renderAdmin(); return; }
        await api(`/api/admin/invites/${b.dataset.revokeCode}`, { method: 'DELETE' });
        await loadAdminData(); toast('Invite revoked');
      };
    });
    $('admin-content').querySelectorAll('[data-adm-approve]').forEach((b) => {
      b.onclick = async () => {
        if (state.demoMode) { toast('Approved (Demo)'); return; }
        await api(`/api/admin/users/${b.dataset.admApprove}/approve`, { method: 'POST' });
        await loadAdminData(); toast('Member approved!');
      };
    });
    $('admin-content').querySelectorAll('[data-adm-ban]').forEach((b) => {
      b.onclick = async () => {
        if (state.demoMode) { toast('Blocked (Demo)'); return; }
        await api(`/api/admin/users/${b.dataset.admBan}/ban`, { method: 'POST' });
        await loadAdminData(); toast('Member blocked');
      };
    });
    $('admin-content').querySelectorAll('[data-adm-unban]').forEach((b) => {
      b.onclick = async () => {
        if (state.demoMode) { toast('Unblocked (Demo)'); return; }
        await api(`/api/admin/users/${b.dataset.admUnban}/unban`, { method: 'POST' });
        await loadAdminData(); toast('Member unblocked');
      };
    });
    $('admin-content').querySelectorAll('[data-adm-logout]').forEach((b) => {
      b.onclick = async () => {
        if (state.demoMode) { toast('Force logout sent (Demo)'); return; }
        await api(`/api/admin/users/${b.dataset.admLogout}/force-logout`, { method: 'POST' });
        toast('Member logged out');
      };
    });
    $('admin-content').querySelectorAll('[data-adm-del]').forEach((b) => {
      b.onclick = async () => {
        if (state.demoMode) { toast('Removed (Demo)'); return; }
        await api(`/api/admin/users/${b.dataset.admDel}`, { method: 'DELETE' });
        await loadAdminData(); toast('Member removed');
      };
    });
  }

  // ---------- Boot ----------
  async function boot() {
    updateServerLabel();
    if (
      'serviceWorker' in navigator &&
      location.hostname !== 'appassets.androidplatform.net' &&
      (location.protocol === 'https:' || location.hostname === 'localhost')
    ) {
      navigator.serviceWorker.register('sw.js').catch(() => {});
    }
    await checkServerStatus();
    if (state.token && state.serverUrl) {
      try {
        const data = await api('/api/auth/me');
        state.user = data.user;
        state.settings = data.settings || {};
        await enterMainApp();
        return;
      } catch {
        localStorage.removeItem('shonicl_token');
        state.token = '';
      }
    }
    const savedOtpRaw = localStorage.getItem('shonicl_otp_session');
    if (savedOtpRaw) {
      try {
        const sess = JSON.parse(savedOtpRaw);
        if (sess && sess.phone) {
          startDemoMode(sess);
          return;
        }
      } catch {
        localStorage.removeItem('shonicl_otp_session');
      }
    }
  }
  boot();
})();
