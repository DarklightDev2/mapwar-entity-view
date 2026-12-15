/* Check a registration code: validate it the same way tools/build.py does and show its label and fingerprint.
 * Runs entirely in the browser. The code holds only a public key and a password-locked private key. */
'use strict';
(function () {
  const $ = (id) => document.getElementById(id);
  const PREFIX = 'RPK1.';

  function line(text, cls) {
    const p = document.createElement('p');
    if (cls) p.className = cls;
    p.textContent = text;
    return p;
  }

  async function check(raw) {
    const code = String(raw || '').replace(/\s+/g, '');
    if (!code.startsWith(PREFIX)) throw new Error('This is not a portal registration code: it should start with RPK1.');
    let payload;
    try {
      payload = JSON.parse(new TextDecoder().decode(Portal.unb64u(code.slice(PREFIX.length))));
    } catch (e) {
      throw new Error('The code is damaged: part of it may be missing or changed. Ask the player to copy it again.');
    }
    const kdf = (payload && payload.kdf) || {};
    if (kdf.alg !== 'argon2id' || !(kdf.m >= 19456 && kdf.m <= 262144) || !(kdf.t >= 1 && kdf.t <= 10) || kdf.p !== 1) {
      throw new Error('The code uses settings this portal does not accept.');
    }
    let salt, iv, wrapped, pub;
    try {
      [salt, iv, wrapped, pub] = ['salt', 'iv', 'wrapped', 'pub'].map((k) => Portal.unb64u(payload[k]));
    } catch (e) {
      throw new Error('The code is damaged: part of it may be missing or changed. Ask the player to copy it again.');
    }
    if (salt.length !== 16 || iv.length !== 12 || wrapped.length < 100 || wrapped.length > 300 || pub.length !== 65) {
      throw new Error('The code is damaged: its key has the wrong size. Ask the player to copy it again.');
    }
    try {
      await crypto.subtle.importKey('raw', pub, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
    } catch (e) {
      throw new Error('The code is damaged: its key is not valid. Ask the player to copy it again.');
    }
    return { label: String(payload.label || '').slice(0, 80), fingerprint: await Portal.fingerprint(pub) };
  }

  $('check-form').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const out = $('result');
    out.replaceChildren();
    try {
      const r = await check($('code').value);
      out.append(line('Valid code.', 'ok'));
      out.append(line('Entity: ' + (r.label || '(none given)')));
      const fp = document.createElement('p');
      fp.append('Fingerprint: ');
      const s = document.createElement('strong');
      s.textContent = r.fingerprint;
      fp.append(s);
      out.append(fp);
      out.append(line('If the player saw the same fingerprint on the setup page, the code arrived intact.', 'muted'));
    } catch (e) {
      out.append(line(e.message || 'This code could not be read.', 'error'));
    }
  });
})();
