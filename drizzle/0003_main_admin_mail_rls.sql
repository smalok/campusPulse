-- Main Admin & Encrypted Mail Settings RLS hardening

CREATE OR REPLACE FUNCTION public.campuspulse_is_admin()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT COALESCE(NULLIF(current_setting('app.current_user_role', true), '') = 'admin', false)
    OR EXISTS (
      SELECT 1 FROM public.users u
      WHERE LOWER(u.email) = public.campuspulse_current_email()
        AND u.role = 'admin'
        AND u.is_active = true
    );
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.campuspulse_is_main_admin()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT COALESCE(NULLIF(current_setting('app.current_user_is_main_admin', true), '') = 'true', false)
    OR EXISTS (
      SELECT 1 FROM public.users u
      WHERE LOWER(u.email) = public.campuspulse_current_email()
        AND u.role = 'admin'
        AND u.is_main_admin = true
        AND u.is_active = true
    );
$$;
--> statement-breakpoint
ALTER TABLE public.mail_settings ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY mail_settings_main_admin_all ON public.mail_settings
  FOR ALL
  USING (public.campuspulse_is_main_admin())
  WITH CHECK (public.campuspulse_is_main_admin());
--> statement-breakpoint
DROP POLICY IF EXISTS users_admin_all ON public.users;
--> statement-breakpoint
CREATE POLICY users_main_admin_all ON public.users
  FOR ALL
  USING (public.campuspulse_is_main_admin())
  WITH CHECK (public.campuspulse_is_main_admin());
--> statement-breakpoint
CREATE POLICY users_admin_select ON public.users
  FOR SELECT
  USING (public.campuspulse_is_admin());
--> statement-breakpoint
DROP POLICY IF EXISTS users_self_update ON public.users;
--> statement-breakpoint
CREATE POLICY users_self_update ON public.users
  FOR UPDATE
  USING (LOWER(email) = public.campuspulse_current_email() AND is_active = true)
  WITH CHECK (
    LOWER(email) = public.campuspulse_current_email()
    AND role = 'student'
    AND is_main_admin = false
    AND is_active = true
  );
