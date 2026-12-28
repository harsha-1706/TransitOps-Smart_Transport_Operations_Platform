import { ApiError, api, clearCsrfToken } from '../apiClient.js';
import { setBusyButton } from '../utils.js';

export function extractResetTokenFromLocation() {
  if (typeof window === 'undefined') return '';
  const hash = String(window.location.hash || '');
  const hashMatch = hash.match(/reset-token=([^&]+)/i);
  if (hashMatch && hashMatch[1]) {
    const token = decodeURIComponent(hashMatch[1]).trim();
    window.history.replaceState(null, '', window.location.pathname + window.location.search);
    return token;
  }
  const searchParams = new URLSearchParams(window.location.search);
  const qToken = searchParams.get('reset-token') || searchParams.get('token') || '';
  if (qToken) {
    searchParams.delete('reset-token');
    searchParams.delete('token');
    const remaining = searchParams.toString();
    window.history.replaceState(null, '', window.location.pathname + (remaining ? `?${remaining}` : ''));
    return qToken.trim();
  }
  return '';
}

export async function fetchSessionContext() {
  try {
    const data = await api.get('/auth/me', { suppressAuthHandler: true });
    if (!data?.user) return null;

    if (data.profile && data.profile.is_active === false) {
      await logoutUser();
      throw new Error('Your TransitOps account has been deactivated. Contact a Fleet Manager.');
    }

    return {
      user: data.user,
      profile: data.profile || {
        id: data.user.id,
        email: data.user.email,
        full_name: data.user.email?.split('@')[0] || 'User',
        phone: '',
        notification_prefs: {
          license_expiry: true,
          maintenance_alerts: true,
          trip_updates: true,
          email_digest: false,
        },
        is_active: true,
      },
      role: data.role || 'Dispatcher',
    };
  } catch (err) {
    if (err instanceof ApiError && err.status === 401) {
      clearCsrfToken();
      return null;
    }
    throw err;
  }
}

export async function logoutUser() {
  try {
    await api.post('/auth/logout', {}, { suppressAuthHandler: true });
  } catch {
    // Always clear local CSRF state even if session is already expired
  } finally {
    clearCsrfToken();
  }
}

export function bindAuthUI({ onAuthenticated }) {
  const authTabs = document.getElementById('authTabs');
  const loginForm = document.getElementById('loginForm');
  const signupForm = document.getElementById('signupForm');
  const resetForm = document.getElementById('resetForm');
  const recoveryForm = document.getElementById('recoveryForm');
  const recoveryTokenField = document.getElementById('recoveryTokenField');
  const recoveryTokenInput = document.getElementById('recoveryToken');
  const errEl = document.getElementById('authError');
  const msgEl = document.getElementById('authMessage');

  let capturedResetToken = '';

  const clearFeedback = () => {
    errEl.textContent = '';
    msgEl.textContent = '';
    msgEl.classList.add('hidden');
  };

  const setError = (msg) => {
    msgEl.classList.add('hidden');
    errEl.textContent = msg;
  };

  const setMessage = (msg) => {
    errEl.textContent = '';
    msgEl.textContent = msg;
    msgEl.classList.remove('hidden');
  };

  const switchMode = (mode, options = {}) => {
    clearFeedback();
    document.querySelectorAll('.auth-tab').forEach((t) => {
      t.classList.toggle('active', t.dataset.authMode === mode);
    });
    loginForm.classList.toggle('hidden', mode !== 'login');
    signupForm.classList.toggle('hidden', mode !== 'signup');
    resetForm.classList.toggle('hidden', mode !== 'reset');
    recoveryForm.classList.toggle('hidden', mode !== 'recovery');
    authTabs.classList.toggle('hidden', mode === 'recovery');

    if (mode === 'recovery') {
      const token = options.token || capturedResetToken || '';
      capturedResetToken = token;
      if (recoveryTokenInput) recoveryTokenInput.value = token;
      if (recoveryTokenField) recoveryTokenField.classList.toggle('hidden', Boolean(token));
    }
  };

  document.querySelectorAll('.auth-tab').forEach((btn) => {
    btn.addEventListener('click', () => switchMode(btn.dataset.authMode));
  });

  loginForm.onsubmit = async (e) => {
    e.preventDefault();
    clearFeedback();
    const btn = document.getElementById('loginSubmit');
    setBusyButton(btn, true, 'Signing in...');
    try {
      const email = document.getElementById('loginEmail').value.trim();
      const password = document.getElementById('loginPassword').value;
      await api.post('/auth/login', { email, password }, { suppressAuthHandler: true });
      document.getElementById('loginPassword').value = '';
      await onAuthenticated();
    } catch (err) {
      setError(err.message || 'Unable to sign in.');
    } finally {
      setBusyButton(btn, false);
    }
  };

  signupForm.onsubmit = async (e) => {
    e.preventDefault();
    clearFeedback();
    const btn = document.getElementById('signupSubmit');
    setBusyButton(btn, true, 'Creating account...');
    try {
      const fullName = document.getElementById('signupName').value.trim();
      const email = document.getElementById('signupEmail').value.trim();
      const password = document.getElementById('signupPassword').value;
      await api.post(
        '/auth/signup',
        { full_name: fullName, email, password },
        { suppressAuthHandler: true },
      );
      document.getElementById('signupPassword').value = '';
      await onAuthenticated();
    } catch (err) {
      setError(err.message || 'Registration failed.');
    } finally {
      setBusyButton(btn, false);
    }
  };

  resetForm.onsubmit = async (e) => {
    e.preventDefault();
    clearFeedback();
    const btn = document.getElementById('resetSubmit');
    setBusyButton(btn, true, 'Sending request...');
    try {
      const email = document.getElementById('resetEmail').value.trim();
      const res = await api.post('/auth/forgot-password', { email }, { suppressAuthHandler: true });
      setMessage(res?.message || 'Password reset instructions have been sent to your email.');
    } catch (err) {
      setError(err.message || 'Could not initiate password reset.');
    } finally {
      setBusyButton(btn, false);
    }
  };

  recoveryForm.onsubmit = async (e) => {
    e.preventDefault();
    clearFeedback();
    const btn = document.getElementById('recoverySubmit');
    const token = (recoveryTokenInput?.value || capturedResetToken || '').trim();
    const pw = document.getElementById('recoveryPassword').value;
    const confirm = document.getElementById('recoveryConfirm').value;

    if (!token) {
      setError('A valid password reset token is required.');
      return;
    }
    if (pw !== confirm) {
      setError('Passwords do not match.');
      return;
    }
    setBusyButton(btn, true, 'Updating...');
    try {
      await api.post('/auth/reset-password', { token, new_password: pw }, { suppressAuthHandler: true });
      capturedResetToken = '';
      if (recoveryTokenInput) recoveryTokenInput.value = '';
      document.getElementById('recoveryPassword').value = '';
      document.getElementById('recoveryConfirm').value = '';
      switchMode('login');
      setMessage('Password updated successfully! Please sign in with your new password.');
    } catch (err) {
      setError(err.message || 'Failed to update password.');
    } finally {
      setBusyButton(btn, false);
    }
  };

  return { switchMode, setError, setMessage };
}
