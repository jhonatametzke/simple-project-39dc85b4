-- MarmitaFlow · 0002 · contas, acesso, permissões, auditoria (Fase 1)

-- ───────────── restaurantes ─────────────
create table public.tenants (
  id uuid primary key default gen_random_uuid(),
  slug text not null unique,
  name text not null check (length(btrim(name)) between 2 and 120),
  legal_name text,
  document text check (document is null or document ~ '^\d{11}$|^\d{14}$'),
  status text not null default 'onboarding' check (status in ('onboarding','active','suspended','archived')),
  timezone text not null default 'America/Sao_Paulo',
  suspended_at timestamptz,
  suspended_reason text,
  archived_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint tenants_slug_format check (slug ~ '^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$'),
  constraint tenants_slug_reserved check (slug <> all (array[
    'admin','api','app','www','login','logout','cadastro','painel','dashboard','loja','static','assets',
    'suporte','ajuda','marmitaflow','saas','cozinha','entregas','webhook','webhooks','auth','public','pedido','pedidos']))
);
create trigger tenants_updated before update on public.tenants for each row execute function app.set_updated_at();

-- perfil de aplicação ligado 1 para 1 ao usuário de autenticação
create table public.users (
  id uuid primary key references auth.users(id) on delete restrict,
  name text not null default '',
  phone text,
  avatar_path text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create trigger users_updated before update on public.users for each row execute function app.set_updated_at();

create function app.handle_new_user() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  insert into public.users (id, name)
  values (new.id, coalesce(new.raw_user_meta_data->>'name', split_part(coalesce(new.email, ''), '@', 1)))
  on conflict (id) do nothing;
  return new;
end $$;
create trigger on_auth_user_created after insert on auth.users for each row execute function app.handle_new_user();

create table public.permissions (
  key text primary key,
  description text not null
);

create table public.roles (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid references public.tenants(id) on delete restrict,   -- nulo = papel padrão do sistema
  key text not null check (key ~ '^[a-z][a-z0-9_]{1,40}$'),
  name text not null,
  created_at timestamptz not null default now()
);
create unique index roles_key_uq on public.roles (coalesce(tenant_id, '00000000-0000-0000-0000-000000000000'::uuid), key);

create function app.guard_role() returns trigger language plpgsql as $$
begin
  if new.tenant_id is not null and exists (select 1 from public.roles r where r.tenant_id is null and r.key = new.key) then
    perform app.fail('role_key_reserved');
  end if;
  if tg_op = 'UPDATE' and old.tenant_id is null then perform app.fail('system_role_immutable'); end if;
  return new;
end $$;
create trigger roles_guard before insert or update on public.roles for each row execute function app.guard_role();

create table public.role_permissions (
  role_id uuid not null references public.roles(id) on delete cascade,
  permission_key text not null references public.permissions(key) on delete restrict,
  primary key (role_id, permission_key)
);

create table public.branches (
  tenant_id uuid not null references public.tenants(id) on delete restrict,
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(btrim(name)) >= 2),
  street text, number text, complement text, district text, city text, state text, postal_code text,
  phone text,
  is_active boolean not null default true,
  is_default boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (tenant_id, id)
);
create unique index branches_one_default on public.branches (tenant_id) where is_default;
create trigger branches_updated before update on public.branches for each row execute function app.set_updated_at();

create function app.guard_branch() returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' then perform app.fail('branch_delete_forbidden'); end if;
  if old.is_default and (new.is_active = false or new.is_default = false) and not app.is_internal() then
    perform app.fail('default_branch_required');
  end if;
  if new.tenant_id <> old.tenant_id then perform app.fail('tenant_immutable'); end if;
  return new;
end $$;
create trigger branches_guard before update or delete on public.branches for each row execute function app.guard_branch();

create table public.tenant_memberships (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete restrict,
  user_id uuid not null references public.users(id) on delete restrict,
  role_id uuid not null references public.roles(id) on delete restrict,
  branch_id uuid,
  status text not null default 'active' check (status in ('invited','active','disabled')),
  invited_by uuid references public.users(id) on delete restrict,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  foreign key (tenant_id, branch_id) references public.branches (tenant_id, id)
);
create unique index tenant_memberships_uq on public.tenant_memberships
  (tenant_id, user_id, coalesce(branch_id, '00000000-0000-0000-0000-000000000000'::uuid));
create index tenant_memberships_user on public.tenant_memberships (user_id, status);
create trigger tenant_memberships_updated before update on public.tenant_memberships for each row execute function app.set_updated_at();

create function app.guard_membership() returns trigger language plpgsql as $$
begin
  if not exists (select 1 from public.roles r where r.id = new.role_id and (r.tenant_id is null or r.tenant_id = new.tenant_id)) then
    perform app.fail('role_not_in_tenant');
  end if;
  return new;
end $$;
create trigger tenant_memberships_guard before insert or update on public.tenant_memberships for each row execute function app.guard_membership();

create table public.platform_admins (
  user_id uuid primary key references public.users(id) on delete restrict,
  level text not null default 'admin' check (level in ('admin','support')),
  mfa_required boolean not null default true,
  created_at timestamptz not null default now()
);

create table public.support_access_grants (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete restrict,
  admin_user_id uuid not null references public.platform_admins(user_id) on delete restrict,
  reason text not null check (length(btrim(reason)) >= 5),
  granted_by uuid references public.users(id) on delete restrict,   -- nulo quando aberto por chamado
  ticket_ref text,
  starts_at timestamptz not null default now(),
  expires_at timestamptz not null,
  scope text[] not null default array['read'],
  revoked_at timestamptz,
  created_at timestamptz not null default now(),
  check (expires_at > starts_at and expires_at <= starts_at + interval '7 days'),
  check (granted_by is not null or length(btrim(coalesce(ticket_ref, ''))) >= 3)
);
create index support_access_grants_lookup on public.support_access_grants (tenant_id, admin_user_id, expires_at);

create table public.audit_logs (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid references public.tenants(id) on delete restrict,   -- nulo = evento da plataforma
  actor_type text not null check (actor_type in ('user','system','provider','customer')),
  actor_id uuid,
  action text not null,
  entity_type text,
  entity_id text,
  before jsonb,
  after jsonb,
  support_grant_id uuid references public.support_access_grants(id) on delete restrict,
  ip inet,
  user_agent text,
  at timestamptz not null default now()
);
create index audit_logs_tenant_at on public.audit_logs (tenant_id, at desc);
create index audit_logs_entity on public.audit_logs (tenant_id, entity_type, entity_id);
select app.make_append_only('public.audit_logs');

create table public.system_events (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid references public.tenants(id) on delete restrict,
  level text not null default 'info' check (level in ('debug','info','warn','error')),
  source text not null,
  event_type text not null,
  payload jsonb not null default '{}'::jsonb,
  correlation_id text,
  created_at timestamptz not null default now()
);
create index system_events_created on public.system_events (created_at desc);
create index system_events_type on public.system_events (event_type, created_at desc);

-- ───────────── permissões e papéis padrão ─────────────
insert into public.permissions (key, description) values
 ('orders.read','Ver pedidos'),('orders.create','Criar pedido (balcão, WhatsApp)'),('orders.confirm','Aceitar pedido pago'),
 ('orders.update','Avançar status do pedido'),('orders.cancel','Cancelar até Confirmado'),
 ('orders.cancel_late','Cancelar a partir de Em preparação'),('orders.notes','Notas internas do pedido'),
 ('kitchen.read','Ver a fila da cozinha'),('kitchen.update','Alterar status na cozinha'),
 ('deliveries.read','Ver entregas'),('deliveries.assign','Atribuir entregador e resolver problemas'),
 ('deliveries.operate','Operar entregas (sair, concluir, problema)'),('deliveries.configure','Regiões, taxas e entregadores'),
 ('customers.read','Ver clientes'),('customers.write','Editar clientes'),('customers.anonymize','Anonimizar cliente (LGPD)'),
 ('menu.read','Ver cardápio'),('menu.write','Editar cardápio'),
 ('inventory.read','Ver estoque'),('inventory.write','Movimentar estoque'),
 ('promotions.read','Ver promoções'),('promotions.write','Editar promoções'),
 ('finance.read','Ver financeiro'),('finance.manage','Fechar caixa'),
 ('payments.read','Ver pagamentos'),('payments.refund','Solicitar reembolso'),('payments.configure','Configurar pagamentos'),
 ('reports.read','Ver relatórios'),
 ('settings.read','Ver configurações'),('settings.write','Editar configurações'),
 ('team.read','Ver equipe'),('team.manage','Gerir equipe'),
 ('messaging.manage','Gerir mensagens e WhatsApp'),
 ('audit.read','Ver auditoria'),('billing.read','Ver assinatura');

insert into public.roles (tenant_id, key, name) values
 (null,'owner','Proprietário'),(null,'manager','Gerente'),(null,'attendant','Atendente'),
 (null,'kitchen','Cozinha'),(null,'driver','Entregador'),(null,'finance','Financeiro');

insert into public.role_permissions (role_id, permission_key)
select r.id, p.key from public.roles r cross join public.permissions p where r.key = 'owner' and r.tenant_id is null;

insert into public.role_permissions (role_id, permission_key)
select r.id, p.key from public.roles r cross join public.permissions p
where r.key = 'manager' and r.tenant_id is null and p.key not in ('payments.configure','billing.read','audit.read');

insert into public.role_permissions (role_id, permission_key)
select r.id, k from public.roles r,
 unnest(array['orders.read','orders.create','orders.confirm','orders.update','orders.cancel','orders.notes',
              'kitchen.read','deliveries.read','customers.read','customers.write','menu.read']) k
where r.key = 'attendant' and r.tenant_id is null;

insert into public.role_permissions (role_id, permission_key)
select r.id, k from public.roles r, unnest(array['kitchen.read','kitchen.update']) k
where r.key = 'kitchen' and r.tenant_id is null;

insert into public.role_permissions (role_id, permission_key)
select r.id, 'deliveries.operate' from public.roles r where r.key = 'driver' and r.tenant_id is null;

insert into public.role_permissions (role_id, permission_key)
select r.id, k from public.roles r,
 unnest(array['orders.read','payments.read','payments.refund','finance.read','finance.manage','reports.read']) k
where r.key = 'finance' and r.tenant_id is null;

-- ───────────── funções de acesso ─────────────
create function app.is_platform_admin() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.platform_admins where user_id = auth.uid())
$$;

create function app.has_support_grant(p_tenant uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select app.is_platform_admin() and exists (
    select 1 from public.support_access_grants g
    where g.tenant_id = p_tenant and g.admin_user_id = auth.uid()
      and g.revoked_at is null and now() >= g.starts_at and now() < g.expires_at)
$$;

create function app.is_member(p_tenant uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.tenant_memberships m
                 where m.tenant_id = p_tenant and m.user_id = auth.uid() and m.status = 'active')
$$;

-- Permissão do usuário logado no restaurante (e unidade, quando informada).
-- O administrador do SaaS só lê, e só com concessão de suporte ativa (decisão A12).
create function app.has_permission(p_tenant uuid, p_branch uuid, p_perm text) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.tenant_memberships m
    join public.role_permissions rp on rp.role_id = m.role_id
    where m.tenant_id = p_tenant and m.user_id = auth.uid() and m.status = 'active'
      and rp.permission_key = p_perm
      and (m.branch_id is null or p_branch is null or m.branch_id = p_branch)
  ) or (p_perm like '%.read' and app.has_support_grant(p_tenant))
$$;

create function app.tenant_writable(p_tenant uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.tenants t where t.id = p_tenant and t.status in ('onboarding','active'))
$$;

-- Escrita: permissão e restaurante não suspenso nem arquivado.
create function app.can_write(p_tenant uuid, p_branch uuid, p_perm text) returns boolean
language sql stable security definer set search_path = '' as $$
  select app.has_permission(p_tenant, p_branch, p_perm) and app.tenant_writable(p_tenant)
$$;

create function app.shares_tenant(p_user uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.tenant_memberships a
    join public.tenant_memberships b on b.tenant_id = a.tenant_id
    where a.user_id = auth.uid() and a.status = 'active' and b.user_id = p_user)
$$;

create function app.is_owner(p_tenant uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.tenant_memberships m join public.roles r on r.id = m.role_id
    where m.tenant_id = p_tenant and m.user_id = auth.uid() and m.status = 'active'
      and r.key = 'owner' and r.tenant_id is null)
$$;

-- ───────────── auditoria ─────────────
create function app.audit(p_tenant uuid, p_action text, p_entity_type text, p_entity_id text,
                          p_before jsonb default null, p_after jsonb default null) returns void
language plpgsql security definer set search_path = '' as $$
declare v_grant uuid;
begin
  if p_tenant is not null and app.is_platform_admin() then
    select g.id into v_grant from public.support_access_grants g
     where g.tenant_id = p_tenant and g.admin_user_id = auth.uid() and g.revoked_at is null
       and now() >= g.starts_at and now() < g.expires_at limit 1;
  end if;
  insert into public.audit_logs (tenant_id, actor_type, actor_id, action, entity_type, entity_id, before, after, support_grant_id)
  values (p_tenant, case when auth.uid() is null then 'system' else 'user' end, auth.uid(),
          p_action, p_entity_type, p_entity_id, p_before, p_after, v_grant);
end $$;

create function app.audit_row() returns trigger language plpgsql security definer set search_path = '' as $$
declare j_old jsonb := case when tg_op in ('UPDATE','DELETE') then to_jsonb(old) end;
        j_new jsonb := case when tg_op in ('INSERT','UPDATE') then to_jsonb(new) end;
        j jsonb := coalesce(j_new, j_old);
        v_tenant uuid := coalesce((j->>'tenant_id')::uuid, case when tg_table_name = 'tenants' then (j->>'id')::uuid end);
begin
  perform app.audit(v_tenant, lower(tg_op), tg_table_name, coalesce(j->>'id', j->>'user_id', j->>'tenant_id'), j_old, j_new);
  return null;
end $$;

create trigger tenants_audit after insert or update on public.tenants for each row execute function app.audit_row();
create trigger branches_audit after insert or update on public.branches for each row execute function app.audit_row();
create trigger tenant_memberships_audit after insert or update on public.tenant_memberships for each row execute function app.audit_row();
create trigger roles_audit after insert or update or delete on public.roles for each row execute function app.audit_row();
create trigger support_access_grants_audit after insert or update on public.support_access_grants for each row execute function app.audit_row();
create trigger platform_admins_audit after insert or update or delete on public.platform_admins for each row execute function app.audit_row();

-- ───────────── RLS ─────────────
alter table public.tenants enable row level security;
alter table public.users enable row level security;
alter table public.permissions enable row level security;
alter table public.roles enable row level security;
alter table public.role_permissions enable row level security;
alter table public.branches enable row level security;
alter table public.tenant_memberships enable row level security;
alter table public.platform_admins enable row level security;
alter table public.support_access_grants enable row level security;
alter table public.audit_logs enable row level security;
alter table public.system_events enable row level security;

create policy tenants_read on public.tenants for select to authenticated
  using (app.is_member(id) or app.is_platform_admin());

create policy users_read on public.users for select to authenticated
  using (id = auth.uid() or app.shares_tenant(id) or app.is_platform_admin());
create policy users_update_self on public.users for update to authenticated
  using (id = auth.uid()) with check (id = auth.uid());

create policy permissions_read on public.permissions for select to authenticated using (true);

create policy roles_read on public.roles for select to authenticated
  using (tenant_id is null or app.is_member(tenant_id));

create policy role_permissions_read on public.role_permissions for select to authenticated
  using (exists (select 1 from public.roles r where r.id = role_id and (r.tenant_id is null or app.is_member(r.tenant_id))));

create policy branches_read on public.branches for select to authenticated
  using (app.has_permission(tenant_id, id, 'settings.read') or app.is_member(tenant_id) or app.has_support_grant(tenant_id));
create policy branches_insert on public.branches for insert to authenticated
  with check (app.can_write(tenant_id, null, 'settings.write'));
create policy branches_update on public.branches for update to authenticated
  using (app.can_write(tenant_id, null, 'settings.write')) with check (app.can_write(tenant_id, null, 'settings.write'));

create policy memberships_read on public.tenant_memberships for select to authenticated
  using (user_id = auth.uid() or app.has_permission(tenant_id, null, 'team.read'));

create policy platform_admins_read on public.platform_admins for select to authenticated
  using (user_id = auth.uid() or app.is_platform_admin());

create policy grants_read on public.support_access_grants for select to authenticated
  using (admin_user_id = auth.uid() or app.has_permission(tenant_id, null, 'team.read'));

create policy audit_read on public.audit_logs for select to authenticated
  using ((tenant_id is not null and app.has_permission(tenant_id, null, 'audit.read'))
         or (tenant_id is null and app.is_platform_admin()));

create policy system_events_read on public.system_events for select to authenticated
  using (app.is_platform_admin());

-- ───────────── funções públicas: equipe ─────────────
create function public.add_member(p_tenant uuid, p_user uuid, p_role_key text, p_branch uuid default null)
returns uuid language plpgsql security definer set search_path = '' as $$
declare v_role public.roles; v_id uuid;
begin
  if not app.can_write(p_tenant, null, 'team.manage') then perform app.fail('forbidden'); end if;
  select * into v_role from public.roles r
   where r.key = p_role_key and (r.tenant_id is null or r.tenant_id = p_tenant) limit 1;
  if not found then perform app.fail('role_not_found'); end if;
  if v_role.tenant_id is null and v_role.key in ('owner','manager') and not app.is_owner(p_tenant) then
    perform app.fail('forbidden_role');
  end if;
  if v_role.tenant_id is not null and exists (
       select 1 from public.role_permissions rp
        where rp.role_id = v_role.id and rp.permission_key in ('payments.configure','billing.read','audit.read','team.manage'))
     and not app.is_owner(p_tenant) then
    perform app.fail('forbidden_role');
  end if;
  if not exists (select 1 from public.users where id = p_user) then perform app.fail('user_not_found'); end if;
  insert into public.tenant_memberships (tenant_id, user_id, role_id, branch_id, status, invited_by)
  values (p_tenant, p_user, v_role.id, p_branch, 'active', auth.uid())
  returning id into v_id;
  return v_id;
end $$;

create function public.set_member_status(p_tenant uuid, p_user uuid, p_status text)
returns void language plpgsql security definer set search_path = '' as $$
declare v_target_owner boolean;
begin
  if not app.can_write(p_tenant, null, 'team.manage') then perform app.fail('forbidden'); end if;
  if p_status not in ('active','disabled') then perform app.fail('invalid_status'); end if;
  select exists (select 1 from public.tenant_memberships m join public.roles r on r.id = m.role_id
                 where m.tenant_id = p_tenant and m.user_id = p_user and r.key = 'owner' and r.tenant_id is null)
    into v_target_owner;
  if v_target_owner and not app.is_owner(p_tenant) then perform app.fail('forbidden_role'); end if;
  if v_target_owner and p_status = 'disabled' and not exists (
       select 1 from public.tenant_memberships m join public.roles r on r.id = m.role_id
        where m.tenant_id = p_tenant and m.user_id <> p_user and m.status = 'active' and r.key = 'owner' and r.tenant_id is null) then
    perform app.fail('last_owner');
  end if;
  update public.tenant_memberships set status = p_status where tenant_id = p_tenant and user_id = p_user;
  if not found then perform app.fail('member_not_found'); end if;
end $$;

create function public.create_custom_role(p_tenant uuid, p_key text, p_name text, p_permissions text[])
returns uuid language plpgsql security definer set search_path = '' as $$
declare v_id uuid; v_perm text;
begin
  if not app.can_write(p_tenant, null, 'team.manage') then perform app.fail('forbidden'); end if;
  foreach v_perm in array p_permissions loop
    if not exists (select 1 from public.permissions where key = v_perm) then perform app.fail('permission_not_found', jsonb_build_object('key', v_perm)); end if;
    if v_perm in ('payments.configure','billing.read','audit.read','team.manage') and not app.is_owner(p_tenant) then
      perform app.fail('forbidden_permission', jsonb_build_object('key', v_perm));
    end if;
    if not app.has_permission(p_tenant, null, v_perm) then perform app.fail('forbidden_permission', jsonb_build_object('key', v_perm)); end if;
  end loop;
  insert into public.roles (tenant_id, key, name) values (p_tenant, p_key, p_name) returning id into v_id;
  insert into public.role_permissions (role_id, permission_key) select v_id, unnest(p_permissions);
  return v_id;
end $$;

-- ───────────── funções públicas: acesso de suporte (decisão A12) ─────────────
create function public.grant_support_access(p_tenant uuid, p_admin_user uuid, p_reason text, p_hours int default 24)
returns uuid language plpgsql security definer set search_path = '' as $$
declare v_id uuid;
begin
  if not app.has_permission(p_tenant, null, 'team.manage') then perform app.fail('forbidden'); end if;
  if not exists (select 1 from public.platform_admins where user_id = p_admin_user) then perform app.fail('not_platform_admin'); end if;
  if p_hours < 1 or p_hours > 168 then perform app.fail('invalid_duration'); end if;
  insert into public.support_access_grants (tenant_id, admin_user_id, reason, granted_by, expires_at)
  values (p_tenant, p_admin_user, p_reason, auth.uid(), now() + make_interval(hours => p_hours))
  returning id into v_id;
  return v_id;
end $$;

create function public.admin_open_support_grant(p_tenant uuid, p_ticket_ref text, p_reason text, p_hours int default 4)
returns uuid language plpgsql security definer set search_path = '' as $$
declare v_id uuid;
begin
  if not app.is_platform_admin() then perform app.fail('forbidden'); end if;
  if p_hours < 1 or p_hours > 8 then perform app.fail('invalid_duration'); end if;
  insert into public.support_access_grants (tenant_id, admin_user_id, reason, ticket_ref, expires_at)
  values (p_tenant, auth.uid(), p_reason, p_ticket_ref, now() + make_interval(hours => p_hours))
  returning id into v_id;
  return v_id;
end $$;

create function public.revoke_support_access(p_grant uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare g public.support_access_grants;
begin
  select * into g from public.support_access_grants where id = p_grant;
  if not found then perform app.fail('not_found'); end if;
  if not (g.admin_user_id = auth.uid() or app.has_permission(g.tenant_id, null, 'team.manage')) then perform app.fail('forbidden'); end if;
  update public.support_access_grants set revoked_at = now() where id = p_grant and revoked_at is null;
end $$;

create function public.support_log_access(p_grant uuid, p_resource text, p_note text default null) returns void
language plpgsql security definer set search_path = '' as $$
declare g public.support_access_grants;
begin
  select * into g from public.support_access_grants
   where id = p_grant and admin_user_id = auth.uid() and revoked_at is null and now() >= starts_at and now() < expires_at;
  if not found then perform app.fail('no_active_grant'); end if;
  perform app.audit(g.tenant_id, 'support_read', p_resource, null, null, jsonb_build_object('note', p_note, 'grant', p_grant));
end $$;

-- ───────────── privilégios ─────────────
grant select on public.tenants, public.users, public.permissions, public.roles, public.role_permissions,
  public.branches, public.tenant_memberships, public.platform_admins, public.support_access_grants,
  public.audit_logs, public.system_events to authenticated;
grant insert, update on public.branches to authenticated;
grant update (name, phone, avatar_path) on public.users to authenticated;
grant execute on function app.is_platform_admin(), app.has_support_grant(uuid), app.is_member(uuid),
  app.has_permission(uuid, uuid, text), app.tenant_writable(uuid), app.can_write(uuid, uuid, text),
  app.shares_tenant(uuid), app.is_owner(uuid) to authenticated;
grant execute on function public.add_member(uuid, uuid, text, uuid), public.set_member_status(uuid, uuid, text),
  public.create_custom_role(uuid, text, text, text[]), public.grant_support_access(uuid, uuid, text, int),
  public.admin_open_support_grant(uuid, text, text, int), public.revoke_support_access(uuid),
  public.support_log_access(uuid, text, text) to authenticated;
