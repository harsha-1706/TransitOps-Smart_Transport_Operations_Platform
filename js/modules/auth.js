import { getSupabase } from '../supabaseClient.js';
import { setBusyButton } from '../utils.js';

export async function fetchSessionContext() {
  const sb = getSupabase();
  const { data: { session }, error: sessErr } = await sb.auth.getSession();
  if (sessErr || !session?.user) return null;

  const user = session.user;
  const [{ data: profile, error: profErr }, { data: roleRow, error: roleErr }] = await Promise.all([
    sb.from('profiles').select('id, email, full_name, phone, notification_prefs, is_active').eq('id', user.id).maybeSingle(),
    sb.from('user_roles').select('role').eq('user_id', user.id).maybeSingle(),
  ]);

  if (profErr) throw profErr;
  if (roleErr) throw roleErr;

  if (profile && profile.is_active === false) {
    await sb.auth.signOut();
    throw new Error('Your TransitOps account has been deactivated. Contact a Fleet Manager.');
  }

  return {
    user,
    profile: profile || {
      id: user.id,
      email: user.email,
      full_name: user.user_metadata?.full_name || user.email?.split('@')[0] || 'User',
      phone: '',
      notification_prefs: { license_expiry: true, maintenance_alerts: true, trip_updates: true, email_digest: false },
      is_active: true,
    },
    role: roleRow?.role || 'Dispatcher',
  };
}

export function bindAuthUI({ onAuthenticated }) {
  const authTabs = document.getElementById('authTabs');
  const loginForm = document.getElementById('loginForm');
  const signupForm = document.getElementById('signupForm');
  const resetForm = document.getElementById('resetForm');
  const recoveryForm = document.getElementById('recoveryForm');
  const errEl = document.getElementById('authError');
  const msgEl = document.getElementById('authMessage');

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

  const switchMode = (mode) => {
    clearFeedback();
    document.querySelectorAll('.auth-tab').forEach((t) => {
      t.classList.toggle('active', t.dataset.authMode === mode);
    });
    loginForm.classList.toggle('hidden', mode !== 'login');
    signupForm.classList.toggle('hidden', mode !== 'signup');
    resetForm.classList.toggle('hidden', mode !== 'reset');
    recoveryForm.classList.toggle('hidden', mode !== 'recovery');
    authTabs.classList.toggle('hidden', mode === 'recovery');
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
      const sb = getSupabase();
      const { error } = await sb.auth.signInWithPassword({ email, password });
      if (error) throw error;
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
      const sb = getSupabase();
      const { data, error } = await sb.auth.signUp({
        email,
        password,
        options: {
          data: { full_name: fullName },
          emailRedirectTo: window.location.origin + window.location.pathname,
        },
      });
      if (error) throw error;
      if (data?.session) {
        await onAuthenticated();
      } else {
        setMessage('Account created! Please check your email to verify your address, then sign in.');
        switchMode('login');
        document.getElementById('loginEmail').value = email;
        setMessage('Account created! Confirm your email if required by your workspace, then sign in.');
      }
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
    setBusyButton(btn, true, 'Sending link...');
    try {
      const email = document.getElementById('resetEmail').value.trim();
      const sb = getSupabase();
      const { error } = await sb.auth.resetPasswordForEmail(email, {
        redirectTo: window.location.origin + window.location.pathname,
      });
      if (error) throw error;
      setMessage('Password reset instructions have been sent to your email.');
    } catch (err) {
      setError(err.message || 'Could not send reset email.');
    } finally {
      setBusyButton(btn, false);
    }
  };

  recoveryForm.onsubmit = async (e) => {
    e.preventDefault();
    clearFeedback();
    const btn = document.getElementById('recoverySubmit');
    const pw = document.getElementById('recoveryPassword').value;
    const confirm = document.getElementById('recoveryConfirm').value;
    if (pw !== confirm) {
      setError('Passwords do not match.');
      return;
    }
    setBusyButton(btn, true, 'Updating...');
    try {
      const sb = getSupabase();
      const { error } = await sb.auth.updateUser({ password: pw });
      if (error) throw error;
      setMessage('Password updated successfully! Loading workspace...');
      await onAuthenticated();
    } catch (err) {
      setError(err.message || 'Failed to update password.');
    } finally {
      setBusyButton(btn, false);
    }
  };

  return { switchMode, setError, setMessage };
}
