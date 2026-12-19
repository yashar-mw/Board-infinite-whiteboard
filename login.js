'use strict';

/* ============================================================
   Elements
   ============================================================ */

const page = document.getElementById('login-page');
const tabLogin = document.getElementById('tab-login');
const tabSignup = document.getElementById('tab-signup');
const formLogin = document.getElementById('form-login');
const formSignup = document.getElementById('form-signup');
const linkToLogin = document.getElementById('link-to-login');

const inputLoginUsername = document.getElementById('login-username');
const inputLoginPassword = document.getElementById('login-password');
const inputLoginRemember = document.getElementById('login-remember');
const btnLogin = document.getElementById('btn-login');
const errorLogin = document.getElementById('login-error');

const inputSignupName = document.getElementById('signup-name');
const inputSignupUsername = document.getElementById('signup-username');
const inputSignupPassword = document.getElementById('signup-password');
const inputSignupConfirm = document.getElementById('signup-confirm');
const btnSignup = document.getElementById('btn-signup');
const errorSignup = document.getElementById('signup-error');

const hintLength = document.getElementById('hint-length');
const hintUpper = document.getElementById('hint-upper');
const hintLower = document.getElementById('hint-lower');

/* ============================================================
   Tab switching
   ============================================================ */

function showLogin() {
  tabLogin.classList.add('tab-active');
  tabSignup.classList.remove('tab-active');
  tabLogin.setAttribute('aria-selected', 'true');
  tabSignup.setAttribute('aria-selected', 'false');
  formLogin.classList.add('form-active');
  formSignup.classList.remove('form-active');
  errorLogin.style.display = 'none';
  errorSignup.style.display = 'none';
  inputLoginUsername.focus();
}

function showSignup() {
  tabSignup.classList.add('tab-active');
  tabLogin.classList.remove('tab-active');
  tabSignup.setAttribute('aria-selected', 'true');
  tabLogin.setAttribute('aria-selected', 'false');
  formSignup.classList.add('form-active');
  formLogin.classList.remove('form-active');
  errorLogin.style.display = 'none';
  errorSignup.style.display = 'none';
  inputSignupName.focus();
}

tabLogin.addEventListener('click', showLogin);
tabSignup.addEventListener('click', showSignup);
linkToLogin.addEventListener('click', (event) => {
  event.preventDefault();
  showLogin();
});

/* ============================================================
   Password hint validation (real time)
   ============================================================ */

function updatePasswordHints(password) {
  const lenOk = password.length >= 8;
  const upperOk = /[A-Z]/.test(password);
  const lowerOk = /[a-z]/.test(password);

  hintLength.classList.toggle('valid', lenOk);
  hintUpper.classList.toggle('valid', upperOk);
  hintLower.classList.toggle('valid', lowerOk);
}

inputSignupPassword.addEventListener('input', (event) => {
  updatePasswordHints(event.target.value);
});

/* ============================================================
   Error display helpers
   ============================================================ */

function showError(element, message) {
  element.textContent = message;
  element.style.display = 'block';
}

function hideError(element) {
  element.style.display = 'none';
}

/* ============================================================
   API helpers
   ============================================================ */

async function postJson(urlPath, payload) {
  const response = await fetch(urlPath, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
    credentials: 'include',
    body: JSON.stringify(payload)
  });
  const data = await response.json().catch(() => ({}));
  return { ok: response.ok, status: response.status, data };
}

/* ============================================================
   Form submission
   ============================================================ */

formLogin.addEventListener('submit', async (event) => {
  event.preventDefault();
  hideError(errorLogin);
  btnLogin.disabled = true;
  btnLogin.textContent = 'Signing in…';

  const result = await postJson('/api/login', {
    username: inputLoginUsername.value.trim(),
    password: inputLoginPassword.value,
    rememberMe: inputLoginRemember.checked
  });

  btnLogin.disabled = false;
  btnLogin.textContent = 'Log in';

  if (result.ok) {
    window.location.href = '/';
  } else {
    showError(errorLogin, result.data.error || 'Unable to sign in.');
  }
});

formSignup.addEventListener('submit', async (event) => {
  event.preventDefault();
  hideError(errorSignup);

  const name = inputSignupName.value.trim();
  const username = inputSignupUsername.value.trim();
  const password = inputSignupPassword.value;
  const confirm = inputSignupConfirm.value;

  if (!name || !username || !password || !confirm) {
    showError(errorSignup, 'All fields are required.');
    return;
  }

  if (password !== confirm) {
    showError(errorSignup, 'Passwords do not match.');
    return;
  }

  // Client-side password policy check before sending.
  const lenOk = password.length >= 8;
  const upperOk = /[A-Z]/.test(password);
  const lowerOk = /[a-z]/.test(password);
  if (!lenOk || !upperOk || !lowerOk) {
    showError(errorSignup, 'Password must be 8+ characters with at least one uppercase and one lowercase letter.');
    return;
  }

  btnSignup.disabled = true;
  btnSignup.textContent = 'Creating account…';

  const result = await postJson('/api/signup', {
    name,
    username,
    password,
    confirmPassword: confirm
  });

  btnSignup.disabled = false;
  btnSignup.textContent = 'Create account';

  if (result.ok) {
    window.location.href = '/';
  } else {
    const field = result.data.field;
    if (field === 'username') {
      inputSignupUsername.focus();
    }
    showError(errorSignup, result.data.error || 'Unable to create account.');
  }
});

/* ============================================================
   Init
   ============================================================ */

updatePasswordHints('');
showLogin();
