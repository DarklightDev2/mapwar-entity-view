'use strict';
(function () {
  const $ = (id) => document.getElementById(id);
  const form = $('setup-form');
  const label = $('label');
  const other = $('label-other');
  const labelText = () => (label.value === '__other__' ? other.value : label.value).trim();
  const pw = $('pw');
  const pw2 = $('pw2');
  const btn = $('create');
  const strength = $('strength');
  const bar = $('meter-bar');
  const status = $('status');
  const MIN_LEN = 12;
  const MIN_SCORE = 3; // zxcvbn 0-4; 3 means "safely unguessable" against slow hashing
  const WORDS = ['Very weak', 'Weak', 'Fair', 'Strong', 'Very strong'];

  function assess() {
    const p = pw.value;
    const userWords = labelText().split(/\s+/).filter(Boolean).concat(['portal', 'password', 'entity']);
    if (!p) {
      bar.className = '';
      bar.style.width = '0';
      strength.textContent = 'At least 12 characters. Four or more random words work well.';
      return false;
    }
    const r = zxcvbn(p, userWords);
    bar.style.width = ((r.score + 1) * 20) + '%';
    bar.className = 's' + r.score;
    const problems = [];
    if (p.length < MIN_LEN) problems.push('Use at least ' + MIN_LEN + ' characters.');
    if (r.score < MIN_SCORE) {
      if (r.feedback.warning) problems.push(r.feedback.warning + '.');
      (r.feedback.suggestions || []).forEach((s) => problems.push(s));
      if (!r.feedback.warning && !(r.feedback.suggestions || []).length) problems.push('Add more words or characters.');
    }
    strength.textContent = WORDS[r.score] + '. ' + (problems.length ? problems.join(' ') : 'Good.');
    return problems.length === 0;
  }

  function update() {
    const ok = assess();
    const same = pw.value.length > 0 && pw.value === pw2.value;
    btn.disabled = !(ok && same && labelText().length > 0);
    status.textContent = pw2.value && !same ? 'The two passwords do not match.' : '';
  }

  [label, other, pw, pw2].forEach((el) => el.addEventListener('input', update));
  label.addEventListener('change', () => { other.hidden = label.value !== '__other__'; if (!other.hidden) other.focus(); update(); });

  form.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    if (btn.disabled) return;
    btn.disabled = true;
    status.textContent = 'Creating your code. This takes a few seconds…';
    try {
      const r = await Portal.createRegistration(pw.value, labelText());
      $('code').value = r.code;
      $('fp').textContent = r.fingerprint;
      $('result').hidden = false;
      status.textContent = 'Done. Your password was not saved anywhere.';
      pw.value = '';
      pw2.value = '';
      update();
      status.textContent = 'Done. Your password was not saved anywhere.';
      $('result').scrollIntoView({ behavior: 'smooth' });
    } catch (e) {
      status.textContent = 'Something went wrong (' + (e && e.message ? e.message : 'unknown') + '). Try a current version of Chrome, Firefox, Edge or Safari.';
      btn.disabled = false;
    }
  });

  $('copy').addEventListener('click', async () => {
    const t = $('code');
    try {
      await navigator.clipboard.writeText(t.value);
      $('copy').textContent = 'Copied';
    } catch (e) {
      t.select();
      $('copy').textContent = 'Press Ctrl+C or Cmd+C to copy';
    }
  });
})();
