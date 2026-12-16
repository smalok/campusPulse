-- CampusPulse PostgreSQL Row Level Security (RLS) Policies
-- Compatible with both standard PostgreSQL / Cloud SQL session context and Supabase JWT claims.

CREATE OR REPLACE FUNCTION public.campuspulse_current_email()
RETURNS text
LANGUAGE sql
STABLE
AS $$
  SELECT LOWER(COALESCE(
    NULLIF(current_setting('app.current_user_email', true), ''),
    NULLIF(current_setting('request.jwt.claims', true), '')::jsonb ->> 'email'
  ));
$$;
--> statement-breakpoint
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
    );
$$;
--> statement-breakpoint
ALTER TABLE public.users ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.events ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.event_eligible_students ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.attendance_records ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.attendance_attempts ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.attendance_modifications ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.email_logs ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.absentee_responses ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.audit_logs ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
-- users: admins manage all; students read/update only their own non-privileged fields
CREATE POLICY users_admin_all ON public.users
  FOR ALL
  USING (public.campuspulse_is_admin())
  WITH CHECK (public.campuspulse_is_admin());
--> statement-breakpoint
CREATE POLICY users_self_select ON public.users
  FOR SELECT
  USING (LOWER(email) = public.campuspulse_current_email());
--> statement-breakpoint
CREATE POLICY users_self_update ON public.users
  FOR UPDATE
  USING (LOWER(email) = public.campuspulse_current_email())
  WITH CHECK (LOWER(email) = public.campuspulse_current_email() AND role = 'student');
--> statement-breakpoint
-- events: admins manage; authenticated users can view events
CREATE POLICY events_admin_all ON public.events
  FOR ALL
  USING (public.campuspulse_is_admin())
  WITH CHECK (public.campuspulse_is_admin());
--> statement-breakpoint
CREATE POLICY events_authenticated_select ON public.events
  FOR SELECT
  USING (public.campuspulse_current_email() IS NOT NULL);
--> statement-breakpoint
-- event_eligible_students: admins manage; students view own enrollments & self-register when open
CREATE POLICY eligible_admin_all ON public.event_eligible_students
  FOR ALL
  USING (public.campuspulse_is_admin())
  WITH CHECK (public.campuspulse_is_admin());
--> statement-breakpoint
CREATE POLICY eligible_student_select ON public.event_eligible_students
  FOR SELECT
  USING (LOWER(email) = public.campuspulse_current_email());
--> statement-breakpoint
CREATE POLICY eligible_student_self_insert ON public.event_eligible_students
  FOR INSERT
  WITH CHECK (
    LOWER(email) = public.campuspulse_current_email()
    AND source = 'self_registration'
    AND EXISTS (
      SELECT 1 FROM public.events e
      WHERE e.id = event_id
        AND e.registration_mode IN ('open', 'both')
    )
  );
--> statement-breakpoint
-- attendance_records: admins manage; students read own records only (cannot alter)
CREATE POLICY attendance_admin_all ON public.attendance_records
  FOR ALL
  USING (public.campuspulse_is_admin())
  WITH CHECK (public.campuspulse_is_admin());
--> statement-breakpoint
CREATE POLICY attendance_student_select ON public.attendance_records
  FOR SELECT
  USING (
    EXISTS (
      SELECT 1 FROM public.event_eligible_students s
      WHERE s.id = eligible_student_id
        AND LOWER(s.email) = public.campuspulse_current_email()
    )
  );
--> statement-breakpoint
-- attendance_attempts: admins read/insert; students read own attempts
CREATE POLICY attempts_admin_all ON public.attendance_attempts
  FOR ALL
  USING (public.campuspulse_is_admin())
  WITH CHECK (public.campuspulse_is_admin());
--> statement-breakpoint
CREATE POLICY attempts_student_select ON public.attendance_attempts
  FOR SELECT
  USING (LOWER(email) = public.campuspulse_current_email());
--> statement-breakpoint
-- attendance_modifications: immutable history readable by admin and the affected student
CREATE POLICY modifications_admin_select_insert ON public.attendance_modifications
  FOR SELECT
  USING (public.campuspulse_is_admin());
--> statement-breakpoint
CREATE POLICY modifications_admin_insert ON public.attendance_modifications
  FOR INSERT
  WITH CHECK (public.campuspulse_is_admin());
--> statement-breakpoint
CREATE POLICY modifications_student_select ON public.attendance_modifications
  FOR SELECT
  USING (
    EXISTS (
      SELECT 1 FROM public.event_eligible_students s
      WHERE s.id = eligible_student_id
        AND LOWER(s.email) = public.campuspulse_current_email()
    )
  );
--> statement-breakpoint
-- email_logs: admins manage; students read only emails sent to their address
CREATE POLICY email_logs_admin_all ON public.email_logs
  FOR ALL
  USING (public.campuspulse_is_admin())
  WITH CHECK (public.campuspulse_is_admin());
--> statement-breakpoint
CREATE POLICY email_logs_student_select ON public.email_logs
  FOR SELECT
  USING (LOWER(recipient_email) = public.campuspulse_current_email());
--> statement-breakpoint
-- absentee_responses: admins manage/review; students read/submit own explanation
CREATE POLICY responses_admin_all ON public.absentee_responses
  FOR ALL
  USING (public.campuspulse_is_admin())
  WITH CHECK (public.campuspulse_is_admin());
--> statement-breakpoint
CREATE POLICY responses_student_select ON public.absentee_responses
  FOR SELECT
  USING (LOWER(student_email) = public.campuspulse_current_email());
--> statement-breakpoint
CREATE POLICY responses_student_insert ON public.absentee_responses
  FOR INSERT
  WITH CHECK (LOWER(student_email) = public.campuspulse_current_email());
--> statement-breakpoint
CREATE POLICY responses_student_update ON public.absentee_responses
  FOR UPDATE
  USING (LOWER(student_email) = public.campuspulse_current_email())
  WITH CHECK (LOWER(student_email) = public.campuspulse_current_email());
--> statement-breakpoint
-- audit_logs: admins read/insert only
CREATE POLICY audit_admin_select ON public.audit_logs
  FOR SELECT
  USING (public.campuspulse_is_admin());
--> statement-breakpoint
CREATE POLICY audit_admin_insert ON public.audit_logs
  FOR INSERT
  WITH CHECK (public.campuspulse_is_admin());
