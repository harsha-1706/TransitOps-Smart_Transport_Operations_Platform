import { createClient } from 'npm:@supabase/supabase-js@2.49.4';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

const VALID_ROLES = new Set(['Manager', 'Safety Officer', 'Dispatcher', 'Financial Analyst']);

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  });
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders });
  }
  if (req.method !== 'POST') {
    return jsonResponse({ error: 'Method not allowed' }, 405);
  }

  try {
    const supabaseUrl = Deno.env.get('SUPABASE_URL') ?? '';
    const anonKey = Deno.env.get('SUPABASE_ANON_KEY') ?? '';
    const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';

    if (!supabaseUrl || !anonKey || !serviceKey) {
      return jsonResponse({ error: 'Server environment is misconfigured.' }, 500);
    }

    const authHeader = req.headers.get('Authorization') ?? '';
    if (!authHeader.startsWith('Bearer ')) {
      return jsonResponse({ error: 'Missing Authorization token.' }, 401);
    }

    const userClient = createClient(supabaseUrl, anonKey, {
      global: { headers: { Authorization: authHeader } },
      auth: { persistSession: false },
    });

    const { data: userData, error: userErr } = await userClient.auth.getUser();
    if (userErr || !userData?.user) {
      return jsonResponse({ error: 'Invalid or expired session.' }, 401);
    }

    const callerId = userData.user.id;
    const adminClient = createClient(supabaseUrl, serviceKey, {
      auth: { persistSession: false },
    });

    // Trusted server-side RBAC check
    const [{ data: callerRole }, { data: callerProfile }] = await Promise.all([
      adminClient.from('user_roles').select('role').eq('user_id', callerId).maybeSingle(),
      adminClient.from('profiles').select('is_active, email').eq('id', callerId).maybeSingle(),
    ]);

    if (!callerProfile?.is_active || callerRole?.role !== 'Manager') {
      return jsonResponse({ error: 'Forbidden: Manager role required.' }, 403);
    }

    const payload = await req.json();
    const action = String(payload?.action ?? '');

    if (action === 'list') {
      const [{ data: profiles, error: pErr }, { data: roles, error: rErr }] = await Promise.all([
        adminClient.from('profiles').select('id, email, full_name, phone, is_active, created_at, updated_at').order('created_at', { ascending: false }),
        adminClient.from('user_roles').select('user_id, role, assigned_by, updated_at'),
      ]);
      if (pErr || rErr) {
        return jsonResponse({ error: pErr?.message || rErr?.message || 'Failed to list users.' }, 500);
      }
      const roleMap = new Map((roles ?? []).map((r) => [r.user_id, r]));
      const users = (profiles ?? []).map((p) => ({
        ...p,
        role: roleMap.get(p.id)?.role ?? 'Dispatcher',
      }));
      return jsonResponse({ users });
    }

    if (action === 'create') {
      const email = String(payload?.email ?? '').trim().toLowerCase();
      const password = String(payload?.password ?? '');
      const fullName = String(payload?.full_name ?? '').trim();
      const phone = payload?.phone ? String(payload.phone).trim() : null;
      const role = String(payload?.role ?? 'Dispatcher');

      if (!email || !email.includes('@')) {
        return jsonResponse({ error: 'A valid email address is required.' }, 400);
      }
      if (password.length < 8) {
        return jsonResponse({ error: 'Password must be at least 8 characters.' }, 400);
      }
      if (!VALID_ROLES.has(role)) {
        return jsonResponse({ error: 'Invalid role selected.' }, 400);
      }

      const { data: created, error: createErr } = await adminClient.auth.admin.createUser({
        email,
        password,
        email_confirm: true,
        user_metadata: { full_name: fullName || email.split('@')[0] },
      });

      if (createErr || !created?.user) {
        return jsonResponse({ error: createErr?.message ?? 'Failed to create user.' }, 400);
      }

      const newUserId = created.user.id;
      await adminClient.from('profiles').upsert({
        id: newUserId,
        email,
        full_name: fullName || email.split('@')[0],
        phone,
        is_active: true,
      });

      await adminClient.from('user_roles').upsert(
        { user_id: newUserId, role, assigned_by: callerId },
        { onConflict: 'user_id' },
      );

      await adminClient.from('activity_logs').insert({
        actor_id: callerId,
        actor_email: callerProfile.email,
        actor_role: 'Manager',
        action: 'USER_PROVISIONED',
        entity_type: 'user_role',
        entity_id: newUserId,
        summary: `Provisioned user ${email} with role ${role}`,
        metadata: { email, role },
      });

      return jsonResponse({
        user: { id: newUserId, email, full_name: fullName || email.split('@')[0], phone, role, is_active: true },
      }, 201);
    }

    if (action === 'update_role') {
      const targetUserId = String(payload?.user_id ?? '');
      const newRole = String(payload?.role ?? '');
      const isActive = typeof payload?.is_active === 'boolean' ? payload.is_active : undefined;

      if (!targetUserId || !VALID_ROLES.has(newRole)) {
        return jsonResponse({ error: 'Valid user_id and role are required.' }, 400);
      }

      const { data: targetRole } = await adminClient
        .from('user_roles')
        .select('role')
        .eq('user_id', targetUserId)
        .maybeSingle();

      if (targetRole?.role === 'Manager' && (newRole !== 'Manager' || isActive === false)) {
        const { data: activeManagers } = await adminClient
          .from('user_roles')
          .select('user_id, profiles!inner(is_active)')
          .eq('role', 'Manager')
          .eq('profiles.is_active', true);

        if ((activeManagers?.length ?? 0) <= 1) {
          return jsonResponse({ error: 'Cannot demote or deactivate the last active Manager.' }, 400);
        }
      }

      const { error: roleErr } = await adminClient
        .from('user_roles')
        .upsert({ user_id: targetUserId, role: newRole, assigned_by: callerId }, { onConflict: 'user_id' });

      if (roleErr) {
        return jsonResponse({ error: roleErr.message }, 400);
      }

      if (isActive !== undefined) {
        await adminClient.from('profiles').update({ is_active: isActive }).eq('id', targetUserId);
      }

      await adminClient.from('activity_logs').insert({
        actor_id: callerId,
        actor_email: callerProfile.email,
        actor_role: 'Manager',
        action: 'USER_ROLE_UPDATED',
        entity_type: 'user_role',
        entity_id: targetUserId,
        summary: `Updated user ${targetUserId} role to ${newRole}${isActive === false ? ' (deactivated)' : ''}`,
        metadata: { target_user_id: targetUserId, new_role: newRole, is_active: isActive },
      });

      return jsonResponse({ success: true });
    }

    return jsonResponse({ error: `Unsupported action: ${action}` }, 400);
  } catch (err) {
    return jsonResponse({ error: err instanceof Error ? err.message : 'Unexpected server error.' }, 500);
  }
});
