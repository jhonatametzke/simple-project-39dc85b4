-- MarmitaFlow · 0015 · o que o usuário logado pode ver e fazer (alimenta o painel)
-- O painel monta o menu a partir daqui; a segurança continua toda no banco (RLS e funções), este retorno só evita mostrar botões que falhariam.

create function public.my_access() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare v_uid uuid := auth.uid();
begin
  if v_uid is null then perform app.fail('unauthenticated'); end if;
  return jsonb_build_object(
    'user', (select jsonb_build_object('id', u.id, 'name', u.name) from public.users u where u.id = v_uid),
    'platform_admin', (select a.level from public.platform_admins a where a.user_id = v_uid),
    'tenants', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', t.id, 'name', t.name, 'slug', t.slug, 'status', t.status,
        'plan', (select jsonb_build_object('key', p.key, 'name', p.name, 'features', p.features, 'subscription_status', s.status)
                   from public.subscriptions s join public.plans p on p.id = s.plan_id where s.tenant_id = t.id),
        'branches', (select coalesce(jsonb_agg(jsonb_build_object('id', b.id, 'name', b.name, 'is_default', b.is_default) order by b.is_default desc, b.name), '[]'::jsonb)
                       from public.branches b
                      where b.tenant_id = t.id and b.is_active
                        and exists (select 1 from public.tenant_memberships m where m.tenant_id = t.id and m.user_id = v_uid and m.status = 'active'
                                       and (m.branch_id is null or m.branch_id = b.id))),
        'roles', (select coalesce(jsonb_agg(jsonb_build_object('key', r.key, 'name', r.name, 'branch_id', m.branch_id)), '[]'::jsonb)
                    from public.tenant_memberships m join public.roles r on r.id = m.role_id
                   where m.tenant_id = t.id and m.user_id = v_uid and m.status = 'active'),
        'permissions', (select coalesce(jsonb_agg(distinct rp.permission_key), '[]'::jsonb)
                          from public.tenant_memberships m join public.role_permissions rp on rp.role_id = m.role_id
                         where m.tenant_id = t.id and m.user_id = v_uid and m.status = 'active'),
        'writable', app.tenant_writable(t.id),
        -- ajustes operacionais que qualquer membro precisa para trabalhar (modalidades, pausa, modo de aceite): vêm junto e poupam uma consulta por tela
        'settings', (select jsonb_build_object('public_base_url', ts.public_base_url, 'modalities_enabled', ts.modalities_enabled,
                            'payment_methods_enabled', ts.payment_methods_enabled, 'store_paused', ts.store_paused, 'accept_mode', ts.accept_mode)
                       from public.tenant_settings ts where ts.tenant_id = t.id)) order by t.name)
      from public.tenants t
     where exists (select 1 from public.tenant_memberships m where m.tenant_id = t.id and m.user_id = v_uid and m.status = 'active')), '[]'::jsonb));
end $$;

grant execute on function public.my_access() to authenticated;
