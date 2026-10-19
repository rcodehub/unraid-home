'use strict';
const form = document.getElementById('login-form');
const err = document.getElementById('login-error');
const btn = document.getElementById('login-btn');

const pwBox = document.getElementById('password');
const codeBox = document.getElementById('code');

// Already signed in (or login is off)? Go straight to the page.
fetch('api/session').then((r) => r.json()).then((s) => {
  // Bounce back only when really signed in. Being let through because your home network needs no login
  // still has to allow signing in deliberately — that is how you reach the password, the authenticator
  // and an unlock when the page is locked.
  if (!s.auth || (s.authed && !s.bypass)) { location.replace('./'); return; }
  if (s.totp) {
    document.getElementById('code-row').hidden = false;
    document.getElementById('login-hint').hidden = false;
    pwBox.required = false;
    document.getElementById('pw-label').textContent = 'Password';
  }
}).catch(() => {});

// One or the other: as soon as you type in one box, whatever is in the other is cleared. The server only
// ever looks at one of them (the password wins), so leaving both filled in would quietly ignore the code.
// Clearing happens on typing, not on focus, so clicking into a box by mistake doesn't lose what you typed.
function onlyOne(mine, other) {
  mine.addEventListener('input', () => {
    if (mine.value && other.value) other.value = '';
    mine.classList.toggle('dim', !mine.value && !!other.value);
    other.classList.toggle('dim', !!mine.value);
  });
}
onlyOne(pwBox, codeBox);
onlyOne(codeBox, pwBox);

form.addEventListener('submit', async (e) => {
  e.preventDefault();
  err.hidden = true;
  btn.disabled = true;
  try {
    const r = await fetch('api/login', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      // Send only the one that was filled in, so the server can't silently ignore the other.
      body: JSON.stringify(pwBox.value ? { password: pwBox.value } : { code: codeBox.value }),
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || 'Sign in failed');
    location.replace('./');
  } catch (ex) {
    err.textContent = ex.message;
    err.hidden = false;
    (pwBox.value ? pwBox : codeBox).select();
  } finally {
    btn.disabled = false;
  }
});
