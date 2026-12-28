-- TransitOps Smart Transport Operations Platform
-- Neon Migration 003: Server-Side Auth Sessions Table for Revocable JWT Sessions

CREATE TABLE IF NOT EXISTS public.auth_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  user_agent text,
  ip_address text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_auth_sessions_user_active
  ON public.auth_sessions (user_id, expires_at DESC)
  WHERE revoked_at IS NULL;
