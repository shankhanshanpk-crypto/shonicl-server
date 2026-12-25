// Shonicl End-to-End Encryption Module
// Uses native WebCrypto API: ECDH (P-256) key exchange + AES-256-GCM authenticated encryption.
// Private keys stay strictly on the user's device in localStorage.
window.ShoniclCrypto = (() => {
  const STORE_PRIV = 'shonicl_e2ee_priv_jwk';
  const STORE_PUB = 'shonicl_e2ee_pub_jwk';
  const secretCache = new Map();

  function supported() {
    return Boolean(window.crypto && window.crypto.subtle);
  }

  function bufToB64(buf) {
    const bytes = new Uint8Array(buf);
    let bin = '';
    for (let i = 0; i < bytes.byteLength; i++) bin += String.fromCharCode(bytes[i]);
    return btoa(bin);
  }

  function b64ToBuf(b64) {
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return bytes.buffer;
  }

  async function ensureKeyPair() {
    if (!supported()) return { publicKeyJwk: null, privateKey: null };
    try {
      const savedPriv = localStorage.getItem(STORE_PRIV);
      const savedPub = localStorage.getItem(STORE_PUB);
      if (savedPriv && savedPub) {
        const privJwk = JSON.parse(savedPriv);
        const pubJwk = JSON.parse(savedPub);
        const privateKey = await crypto.subtle.importKey(
          'jwk',
          privJwk,
          { name: 'ECDH', namedCurve: 'P-256' },
          true,
          ['deriveKey']
        );
        return { publicKeyJwk: pubJwk, privateKey };
      }
    } catch {
      // Regenerate below
    }

    const pair = await crypto.subtle.generateKey(
      { name: 'ECDH', namedCurve: 'P-256' },
      true,
      ['deriveKey']
    );
    const privJwk = await crypto.subtle.exportKey('jwk', pair.privateKey);
    const pubJwk = await crypto.subtle.exportKey('jwk', pair.publicKey);
    localStorage.setItem(STORE_PRIV, JSON.stringify(privJwk));
    localStorage.setItem(STORE_PUB, JSON.stringify(pubJwk));
    secretCache.clear();
    return { publicKeyJwk: pubJwk, privateKey: pair.privateKey };
  }

  async function deriveSharedKey(peerPublicKeyJwk) {
    const cacheKey = JSON.stringify(peerPublicKeyJwk);
    if (secretCache.has(cacheKey)) return secretCache.get(cacheKey);
    const { privateKey } = await ensureKeyPair();
    if (!privateKey || !peerPublicKeyJwk) return null;
    const peerKey = await crypto.subtle.importKey(
      'jwk',
      peerPublicKeyJwk,
      { name: 'ECDH', namedCurve: 'P-256' },
      false,
      []
    );
    const aesKey = await crypto.subtle.deriveKey(
      { name: 'ECDH', public: peerKey },
      privateKey,
      { name: 'AES-GCM', length: 256 },
      false,
      ['encrypt', 'decrypt']
    );
    secretCache.set(cacheKey, aesKey);
    return aesKey;
  }

  async function encryptText(plaintext, peerPublicKeyJwk) {
    if (!supported() || !peerPublicKeyJwk) return { e2ee: false, text: plaintext };
    try {
      const aesKey = await deriveSharedKey(peerPublicKeyJwk);
      if (!aesKey) return { e2ee: false, text: plaintext };
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const encoded = new TextEncoder().encode(plaintext);
      const cipher = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, aesKey, encoded);
      return {
        e2ee: true,
        ciphertext: bufToB64(cipher),
        iv: bufToB64(iv)
      };
    } catch {
      return { e2ee: false, text: plaintext };
    }
  }

  async function decryptText(ciphertext, ivB64, peerPublicKeyJwk) {
    if (!supported() || !ciphertext || !ivB64 || !peerPublicKeyJwk) {
      return '🔒 Encrypted message';
    }
    try {
      const aesKey = await deriveSharedKey(peerPublicKeyJwk);
      if (!aesKey) return '🔒 Encrypted message';
      const plain = await crypto.subtle.decrypt(
        { name: 'AES-GCM', iv: new Uint8Array(b64ToBuf(ivB64)) },
        aesKey,
        b64ToBuf(ciphertext)
      );
      return new TextDecoder().decode(plain);
    } catch {
      return '🔒 Encrypted message (device key changed)';
    }
  }

  async function safetyNumber(pubA, pubB) {
    if (!supported() || !pubA || !pubB) return 'SHA-UNAVAILABLE';
    const sorted = [JSON.stringify(pubA), JSON.stringify(pubB)].sort().join('|');
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(sorted));
    const bytes = new Uint8Array(digest);
    const groups = [];
    for (let i = 0; i < 12; i += 2) {
      const n = ((bytes[i] << 8) | bytes[i + 1]) % 10000;
      groups.push(String(n).padStart(4, '0'));
    }
    return groups.join(' ');
  }

  async function getPublicKey() {
    const { publicKeyJwk } = await ensureKeyPair();
    return publicKeyJwk;
  }

  return { supported, ensureKeyPair, getPublicKey, encryptText, decryptText, safetyNumber };
})();
