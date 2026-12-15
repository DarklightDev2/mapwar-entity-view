/* Entity portal: shared encryption code.
 *
 * Registration (setup page, in the player's browser):
 *   - make an ECDH P-256 key pair
 *   - lock the private key with AES-256-GCM under a key made from the password by Argon2id
 *   - the registration code holds the public key and the locked private key, never the password
 *
 * Each published data file (made by tools/build.py):
 *   - a fresh P-256 key pair per file; ECDH with the entity's public key; HKDF-SHA-256 -> AES-256-GCM key
 *   - the entity's data is encrypted with that key
 *
 * Opening a file (viewer page, in the player's browser):
 *   password -> Argon2id -> unlock private key -> ECDH -> HKDF -> decrypt
 */
'use strict';
(function () {
  const enc = new TextEncoder();
  const dec = new TextDecoder();
  const KDF_DEFAULT = { alg: 'argon2id', m: 65536, t: 3, p: 1 }; // 64 MiB, 3 passes, 1 lane
  const KEY_AAD = 'rpgportal-key-v1|';
  const DATA_INFO = 'rpgportal-data-v1|';
  const CODE_PREFIX = 'RPK1.';

  function b64u(bytes) {
    const b = new Uint8Array(bytes);
    let s = '';
    for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode.apply(null, b.subarray(i, i + 0x8000));
    return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }

  function unb64u(str) {
    if (typeof str !== 'string' || !/^[A-Za-z0-9_-]*$/.test(str)) throw new Error('bad-encoding');
    let s = str.replace(/-/g, '+').replace(/_/g, '/');
    while (s.length % 4) s += '=';
    const bin = atob(s);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  function randomBytes(n) {
    const b = new Uint8Array(n);
    crypto.getRandomValues(b);
    return b;
  }

  // Only accept the parameter ranges this site creates, so a bad file cannot make a browser hang.
  function checkKdf(k) {
    if (!k || k.alg !== 'argon2id') throw new Error('bad-kdf');
    const m = k.m | 0, t = k.t | 0, p = k.p | 0;
    if (m < 19456 || m > 262144 || t < 1 || t > 10 || p !== 1) throw new Error('bad-kdf');
    return { m, t, p };
  }

  async function deriveLockKey(password, salt, kdf) {
    const { m, t, p } = checkKdf(kdf);
    const raw = await hashwasm.argon2id({
      password: String(password).normalize('NFC'),
      salt,
      parallelism: p,
      iterations: t,
      memorySize: m,
      hashLength: 32,
      outputType: 'binary',
    });
    const key = await crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);
    raw.fill(0);
    return key;
  }

  async function fingerprint(pubRaw) {
    const h = new Uint8Array(await crypto.subtle.digest('SHA-256', pubRaw));
    const hex = Array.from(h.slice(0, 6), (x) => x.toString(16).padStart(2, '0')).join('').toUpperCase();
    return hex.match(/.{4}/g).join('-');
  }

  async function unlockPrivateKey(password, key) {
    const lockKey = await deriveLockKey(password, unb64u(key.salt), key.kdf);
    let pkcs8;
    try {
      pkcs8 = await crypto.subtle.decrypt(
        { name: 'AES-GCM', iv: unb64u(key.iv), additionalData: enc.encode(KEY_AAD + key.pub) },
        lockKey,
        unb64u(key.wrapped)
      );
    } catch (e) {
      const err = new Error('wrong-password');
      err.code = 'wrong-password';
      throw err;
    }
    const priv = await crypto.subtle.importKey('pkcs8', pkcs8, { name: 'ECDH', namedCurve: 'P-256' }, false, ['deriveBits']);
    new Uint8Array(pkcs8).fill(0);
    return priv;
  }

  async function createRegistration(password, label) {
    const pair = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
    const pub = new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey));
    const pkcs8 = new Uint8Array(await crypto.subtle.exportKey('pkcs8', pair.privateKey));
    const pubB64 = b64u(pub);
    const salt = randomBytes(16);
    const iv = randomBytes(12);
    const kdf = Object.assign({}, KDF_DEFAULT);
    const lockKey = await deriveLockKey(password, salt, kdf);
    const wrapped = new Uint8Array(
      await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: enc.encode(KEY_AAD + pubB64) }, lockKey, pkcs8)
    );
    pkcs8.fill(0);
    const key = { v: 1, kdf, salt: b64u(salt), iv: b64u(iv), wrapped: b64u(wrapped), pub: pubB64 };
    await unlockPrivateKey(password, key); // self-check before handing out the code
    const payload = Object.assign({ label: String(label || '').trim().slice(0, 80) }, key);
    return { code: CODE_PREFIX + b64u(enc.encode(JSON.stringify(payload))), fingerprint: await fingerprint(pub) };
  }

  async function openBox(priv, box, id) {
    const eph = await crypto.subtle.importKey('raw', unb64u(box.eph), { name: 'ECDH', namedCurve: 'P-256' }, false, []);
    const shared = await crypto.subtle.deriveBits({ name: 'ECDH', public: eph }, priv, 256);
    const base = await crypto.subtle.importKey('raw', shared, 'HKDF', false, ['deriveKey']);
    const info = enc.encode(DATA_INFO + id);
    const aes = await crypto.subtle.deriveKey(
      { name: 'HKDF', hash: 'SHA-256', salt: unb64u(box.salt), info },
      base,
      { name: 'AES-GCM', length: 256 },
      false,
      ['decrypt']
    );
    const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64u(box.iv), additionalData: info }, aes, unb64u(box.ct));
    return JSON.parse(dec.decode(plain).trim());
  }

  window.Portal = Object.freeze({ createRegistration, unlockPrivateKey, openBox, fingerprint, unb64u });
})();
