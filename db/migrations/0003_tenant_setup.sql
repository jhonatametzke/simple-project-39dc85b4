-- MarmitaFlow · 0003 · planos, assinatura, configurações, horários, criação de restaurante (Fase 1)
-- Decisão A5: limites e recursos em JSON agora; preços e cobrança ficam para a Fase 9.
-- Decisões A7 e A10: aceite automático por padrão (prazo manual de 5 min) e 15 min para pagar.

alter table public.tenants add column activated_at timestamptz;

create table public.plans (
  id uuid primary key default gen_random_uuid(),
  key text not null unique,
  name text not null,
  limits jsonb not null default '{}'::jsonb,     -- valor nulo = sem limite
  features jsonb not null default '{}'::jsonb,
  is_active boolean not null default true,
  created_at timestamptz not null default now()
);

insert into public.plans (key, name, limits, features) values
 ('trial','Teste',  '{"max_branches":1,"max_users":3,"max_products":60,"max_orders_month":150}',
                    '{"coupons":false,"stock":false,"reports":"basic"}'),
 ('start','Start',  '{"max_branches":1,"max_users":6,"max_products":300,"max_orders_month":1500}',
                    '{"coupons":true,"stock":true,"reports":"basic"}'),
 ('pro','Pro',      '{"max_branches":5,"max_users":30,"max_products":null,"max_orders_month":null}',
                    '{"coupons":true,"stock":true,"reports":"full"}');

create table public.subscriptions (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null unique references public.tenants(id) on delete restrict,
  plan_id uuid not null references public.plans(id) on delete restrict,
  status text not null default 'trialing' check (status in ('trialing','active','past_due','cancelled')),
  trial_ends_at timestamptz,
  current_period_end timestamptz,
  cancelled_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create trigger subscriptions_updated before update on public.subscriptions for each row execute function app.set_updated_at();

create table public.tenant_settings (
  tenant_id uuid primary key references public.tenants(id) on delete restrict,
  accept_mode text not null default 'auto' check (accept_mode in ('auto','manual')),
  accept_timeout_minutes int not null default 5 check (accept_timeout_minutes between 1 and 60),
  payment_timeout_minutes int not null default 15 check (payment_timeout_minutes between 5 and 120),
  store_paused boolean not null default false,
  min_order_cents bigint not null default 0 check (min_order_cents >= 0),
  contact_phone text,
  whatsapp_phone text,
  description text check (description is null or length(description) <= 500),
  logo_path text,
  banner_path text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create trigger tenant_settings_updated before update on public.tenant_settings for each row execute function app.set_updated_at();

-- Horários em minutos desde 00:00. Funcionamento que passa da meia-noite vira dois intervalos.
create table public.business_hours (
  tenant_id uuid not null references public.tenants(id) on delete restrict,
  id uuid primary key default gen_random_uuid(),
  branch_id uuid not null,
  weekday smallint not null check (weekday between 0 and 6),
  opens_min smallint not null check (opens_min between 0 and 1439),
  closes_min smallint not null check (closes_min between 1 and 1440),
  created_at timestamptz not null default now(),
  foreign key (tenant_id, branch_id) references public.branches (tenant_id, id),
  unique (tenant_id, id),
  check (closes_min > opens_min),
  exclude using gist (branch_id with =, weekday with =, int4range(opens_min, closes_min) with &&)
);

-- ───────────── limites do plano ─────────────
create function app.plan_limit(p_tenant uuid, p_key text) returns int
language sql stable security definer set search_path = '' as $$
  select nullif(p.limits ->> p_key, '')::int
  from public.subscriptions s join public.plans p on p.id = s.plan_id
  where s.tenant_id = p_tenant
$$;

-- Os limites rodam DEPOIS da inserção (AFTER): a política de acesso (RLS) é avaliada antes dos
-- gatilhos AFTER, então quem não tem acesso ao restaurante recebe "permissão negada" e nunca
-- descobre o estado do plano de outro restaurante.
create function app.enforce_branch_limit() returns trigger language plpgsql security definer set search_path = '' as $$
declare v_max int := app.plan_limit(new.tenant_id, 'max_branches');
begin
  if v_max is not null and new.is_active
     and (select count(*) from public.branches b where b.tenant_id = new.tenant_id and b.is_active) > v_max then
    perform app.fail('plan_limit_branches', jsonb_build_object('max', v_max));
  end if;
  return null;
end $$;
create trigger branches_limit after insert or update of is_active on public.branches
  for each row execute function app.enforce_branch_limit();

create function app.enforce_user_limit() returns trigger language plpgsql security definer set search_path = '' as $$
declare v_max int := app.plan_limit(new.tenant_id, 'max_users');
begin
  if new.status = 'active' and v_max is not null
     and (select count(distinct m.user_id) from public.tenant_memberships m
           where m.tenant_id = new.tenant_id and m.status = 'active') > v_max then
    perform app.fail('plan_limit_users', jsonb_build_object('max', v_max));
  end if;
  return null;
end $$;
create trigger tenant_memberships_limit after insert or update of status on public.tenant_memberships
  for each row execute function app.enforce_user_limit();

-- Escrita só em restaurante ativo ou em implantação e com assinatura não cancelada.
create or replace function app.tenant_writable(p_tenant uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.tenants t where t.id = p_tenant and t.status in ('onboarding','active'))
     and not exists (select 1 from public.subscriptions s where s.tenant_id = p_tenant and s.status = 'cancelled')
$$;

create function app.is_platform_admin_full() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.platform_admins where user_id = auth.uid() and level = 'admin')
$$;

-- ───────────── auditoria ─────────────
create trigger subscriptions_audit after insert or update on public.subscriptions for each row execute function app.audit_row();
create trigger tenant_settings_audit after insert or update on public.tenant_settings for each row execute function app.audit_row();
create trigger business_hours_audit after insert or update or delete on public.business_hours for each row execute function app.audit_row();

-- ───────────── RLS ─────────────
alter table public.plans enable row level security;
alter table public.subscriptions enable row level security;
alter table public.tenant_settings enable row level security;
alter table public.business_hours enable row level security;

create policy plans_read on public.plans for select to authenticated using (is_active);

create policy subscriptions_read on public.subscriptions for select to authenticated
  using (app.has_permission(tenant_id, null, 'billing.read') or app.is_platform_admin_full());

create policy tenant_settings_read on public.tenant_settings for select to authenticated
  using (app.is_member(tenant_id) or app.has_support_grant(tenant_id));
create policy tenant_settings_update on public.tenant_settings for update to authenticated
  using (app.can_write(tenant_id, null, 'settings.write')) with check (app.can_write(tenant_id, null, 'settings.write'));

create policy business_hours_read on public.business_hours for select to authenticated
  using (app.is_member(tenant_id) or app.has_support_grant(tenant_id));
create policy business_hours_insert on public.business_hours for insert to authenticated
  with check (app.can_write(tenant_id, branch_id, 'settings.write'));
create policy business_hours_update on public.business_hours for update to authenticated
  using (app.can_write(tenant_id, branch_id, 'settings.write')) with check (app.can_write(tenant_id, branch_id, 'settings.write'));
create policy business_hours_delete on public.business_hours for delete to authenticated
  using (app.can_write(tenant_id, branch_id, 'settings.write'));

-- ───────────── funções públicas ─────────────
create function public.create_tenant(p_name text, p_slug text, p_branch_name text default null)
returns uuid language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := auth.uid(); v_tenant uuid; v_owner uuid; v_plan uuid;
begin
  if v_uid is null then perform app.fail('unauthenticated'); end if;
  if (select count(*) from public.tenant_memberships m join public.roles r on r.id = m.role_id
       where m.user_id = v_uid and r.key = 'owner' and r.tenant_id is null) >= 5 then
    perform app.fail('too_many_tenants');
  end if;
  select id into v_owner from public.roles where key = 'owner' and tenant_id is null;
  select id into v_plan from public.plans where key = 'trial';
  begin
    insert into public.tenants (slug, name) values (lower(btrim(p_slug)), btrim(p_name)) returning id into v_tenant;
  exception
    when unique_violation then perform app.fail('slug_taken');
    when check_violation then perform app.fail('invalid_tenant_data');
  end;
  insert into public.subscriptions (tenant_id, plan_id, status, trial_ends_at)
  values (v_tenant, v_plan, 'trialing', now() + interval '14 days');
  insert into public.tenant_settings (tenant_id) values (v_tenant);
  insert into public.branches (tenant_id, name, is_default) values (v_tenant, coalesce(nullif(btrim(p_branch_name), ''), 'Matriz'), true);
  insert into public.tenant_memberships (tenant_id, user_id, role_id, status) values (v_tenant, v_uid, v_owner, 'active');
  return v_tenant;
end $$;

-- Sai de "implantação": exige endereço da unidade principal.
create function public.activate_tenant(p_tenant uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare v_status text;
begin
  if not app.can_write(p_tenant, null, 'settings.write') then perform app.fail('forbidden'); end if;
  select status into v_status from public.tenants where id = p_tenant for update;
  if v_status <> 'onboarding' then perform app.fail('not_onboarding'); end if;
  if not exists (select 1 from public.branches b where b.tenant_id = p_tenant and b.is_default
                  and nullif(btrim(b.street), '') is not null and nullif(btrim(b.city), '') is not null and nullif(btrim(b.state), '') is not null) then
    perform app.fail('branch_address_required');
  end if;
  update public.tenants set status = 'active', activated_at = now() where id = p_tenant;
end $$;

create function public.admin_set_tenant_status(p_tenant uuid, p_status text, p_reason text default null) returns void
language plpgsql security definer set search_path = '' as $$
declare v_old text;
begin
  if not app.is_platform_admin_full() then perform app.fail('forbidden'); end if;
  if p_status not in ('active','suspended','archived') then perform app.fail('invalid_status'); end if;
  select status into v_old from public.tenants where id = p_tenant for update;
  if not found then perform app.fail('not_found'); end if;
  if v_old = 'archived' then perform app.fail('archived_is_final'); end if;
  -- p_status = 'active' significa reativar: volta a 'active' se já foi ativado um dia, senão a 'onboarding'.
  if p_status = 'active' and v_old <> 'suspended' then perform app.fail('use_activate_tenant'); end if;
  if p_status = 'suspended' and length(btrim(coalesce(p_reason, ''))) < 5 then perform app.fail('reason_required'); end if;
  update public.tenants
     set status = case when p_status = 'active' and activated_at is null then 'onboarding' else p_status end,
         suspended_at = case when p_status = 'suspended' then now() end,
         suspended_reason = case when p_status = 'suspended' then p_reason end,
         archived_at = case when p_status = 'archived' then now() end
   where id = p_tenant;
end $$;

create function public.admin_set_subscription(p_tenant uuid, p_status text, p_plan_key text default null) returns void
language plpgsql security definer set search_path = '' as $$
declare v_plan uuid;
begin
  if not app.is_platform_admin_full() then perform app.fail('forbidden'); end if;
  if p_status not in ('trialing','active','past_due','cancelled') then perform app.fail('invalid_status'); end if;
  if p_plan_key is not null then
    select id into v_plan from public.plans where key = p_plan_key and is_active;
    if not found then perform app.fail('plan_not_found'); end if;
  end if;
  update public.subscriptions
     set status = p_status,
         plan_id = coalesce(v_plan, plan_id),
         cancelled_at = case when p_status = 'cancelled' then now() else null end
   where tenant_id = p_tenant;
  if not found then perform app.fail('not_found'); end if;
end $$;

-- ───────────── privilégios ─────────────
grant select on public.plans, public.subscriptions, public.tenant_settings, public.business_hours to authenticated;
grant update (accept_mode, accept_timeout_minutes, payment_timeout_minutes, store_paused, min_order_cents,
              contact_phone, whatsapp_phone, description, logo_path, banner_path) on public.tenant_settings to authenticated;
grant insert, update, delete on public.business_hours to authenticated;
grant execute on function app.is_platform_admin_full() to authenticated;
grant execute on function public.create_tenant(text, text, text), public.activate_tenant(uuid),
  public.admin_set_tenant_status(uuid, text, text), public.admin_set_subscription(uuid, text, text) to authenticated;
