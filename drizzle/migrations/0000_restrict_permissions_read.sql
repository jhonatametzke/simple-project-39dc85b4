ALTER POLICY permissions_read ON public.permissions
  TO authenticated
  USING (
    (select app.is_platform_admin())
    OR EXISTS (
      SELECT 1
      FROM public.tenant_memberships AS membership
      WHERE membership.user_id = (select auth.uid())
        AND membership.status = 'active'
    )
  );