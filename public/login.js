'use strict';
const form = document.getElementById('login-form');
const err = document.getElementById('login-error');
const btn = document.getElementById('login-btn');

// Already signed in (or login is off)? Go straight to the page.
fetch('api/session').then((r) => r.json()).then((s) => {
  if (!s.auth || s.authed) { location.replace('./'); return; }
  if (s.totp) { document.getElementById('code-row').hidden = false; document.getElementById('password').required = false; document.getElementById('pw-label').textContent = 'Password'; }
}).catch(() => {});

form.addEventListener('submit', async (e) => {
  e.preventDefault();
  err.hidden = true;
  btn.disabled = true;
  try {
    const r = await fetch('api/login', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: document.getElementById('password').value, code: document.getElementById('code').value }),
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || 'Sign in failed');
    location.replace('./');
  } catch (ex) {
    err.textContent = ex.message;
    err.hidden = false;
    document.getElementById(document.getElementById('password').value ? 'password' : 'code').select();
  } finally {
    btn.disabled = false;
  }
});
