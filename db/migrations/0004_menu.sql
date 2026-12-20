-- MarmitaFlow · 0004 · cardápio, preços com histórico, disponibilidade, horários especiais, vitrine pública (Fase 2)
-- A vitrine pública nunca lê tabela base: só as funções store_info e store_menu, por slug.

-- Texto comparável: minúsculas e sem acento.
create function app.norm_text(t text) returns text language sql immutable as $$
  select lower(translate(btrim(coalesce(t, '')),
    'áàâãäéèêëíìîïóòôõöúùûüçñÁÀÂÃÄÉÈÊËÍÌÎÏÓÒÔÕÖÚÙÛÜÇÑ',
    'aaaaaeeeeiiiiooooouuuucnaaaaaeeeeiiiiooooouuuucn'))
$$;
grant execute on function app.norm_text(text) to anon, authenticated;

create function app.set_archived_at() returns trigger language plpgsql as $$
begin
  if new.status = 'archived' then new.archived_at := coalesce(new.archived_at, now()); else new.archived_at := null; end if;
  return new;
end $$;

-- ───────────── tabelas ─────────────
create table public.categories (
  tenant_id uuid not null references public.tenants(id) on delete restrict,
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(btrim(name)) between 1 and 80),
  sort_order int not null default 0,
  is_active boolean not null default true,
  archived_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (tenant_id, id)
);
create unique index categories_name_uq on public.categories (tenant_id, app.norm_text(name)) where archived_at is null;
create trigger categories_updated before update on public.categories for each row execute function app.set_updated_at();

create table public.products (
  tenant_id uuid not null references public.tenants(id) on delete restrict,
  id uuid primary key default gen_random_uuid(),
  category_id uuid not null,
  name text not null check (length(btrim(name)) between 1 and 120),
  description text check (description is null or length(description) <= 1000),
  kind text not null default 'simple' check (kind in ('simple','customizable')),
  prep_time_min int check (prep_time_min is null or prep_time_min between 0 and 240),
  is_featured boolean not null default false,
  sort_order int not null default 0,
  status text not null default 'active' check (status in ('active','paused','archived')),
  archived_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (tenant_id, id),
  foreign key (tenant_id, category_id) references public.categories (tenant_id, id)
);
create index products_category on public.products (tenant_id, category_id, sort_order);
create trigger products_updated before update on public.products for each row execute function app.set_updated_at();
create trigger products_archived before insert or update on public.products for each row execute function app.set_archived_at();

create table public.product_images (
  tenant_id uuid not null references public.tenants(id) on delete restrict,
  id uuid primary key default gen_random_uuid(),
  product_id uuid not null,
  storage_path text not null,
  alt text,
  sort_order int not null default 0,
  created_at timestamptz not null default now(),
  foreign key (tenant_id, product_id) references public.products (tenant_id, id),
  check (storage_path like tenant_id::text || '/%' and storage_path !~ '\.\.')
);

create table public.product_prices (
  tenant_id uuid not null references public.tenants(id) on delete restrict,
  id uuid primary key default gen_random_uuid(),
  product_id uuid not null,
  branch_id uuid,                                  -- nulo = todas as unidades
  price_cents bigint not null check (price_cents >= 0),
  valid_from timestamptz not null default now(),
  valid_to timestamptz,
  created_by uuid,
  foreign key (tenant_id, product_id) references public.products (tenant_id, id),
  foreign key (tenant_id, branch_id) references public.branches (tenant_id, id),
  check (valid_to is null or valid_to > valid_from),
  exclude using gist (product_id with =,
                      (coalesce(branch_id, '00000000-0000-0000-0000-000000000000'::uuid)) with =,
                      tstzrange(valid_from, valid_to) with &&)
);
create index product_prices_lookup on public.product_prices (tenant_id, product_id, valid_from desc);

create table public.product_option_groups (
  tenant_id uuid not null references public.tenants(id) on delete restrict,
  id uuid primary key default gen_random_uuid(),
  product_id uuid not null,
  name text not null check (length(btrim(name)) between 1 and 80),
  role text not null default 'extra' check (role in ('size','protein','side','extra','substitution')),
  min_choices int not null default 0,
  max_choices int not null default 1,
  sort_order int not null default 0,
  unique (tenant_id, id),
  foreign key (tenant_id, product_id) references public.products (tenant_id, id),
  check (min_choices >= 0 and max_choices >= 1 and min_choices <= max_choices)
);

create table public.product_options (
  tenant_id uuid not null references public.tenants(id) on delete restrict,
  id uuid primary key default gen_random_uuid(),
  group_id uuid not null,
  name text not null check (length(btrim(name)) between 1 and 80),
  price_delta_cents bigint not null default 0 check (price_delta_cents >= 0),
  is_available boolean not null default true,
  is_default boolean not null default false,
  sort_order int not null default 0,
  unique (tenant_id, id),
  foreign key (tenant_id, group_id) references public.product_option_groups (tenant_id, id) on delete cascade
);

-- Regras de venda. Linha com paused_until = pausa temporária. Sem paused_until:
-- is_available = true libera só naquela janela; is_available = false bloqueia a janela.
create table public.product_availability (
  tenant_id uuid not null references public.tenants(id) on delete restrict,
  id uuid primary key default gen_random_uuid(),
  product_id uuid not null,
  branch_id uuid,
  weekdays smallint[],
  time_from_min smallint,
  time_to_min smallint,
  is_available boolean not null default true,
  paused_until timestamptz,
  created_at timestamptz not null default now(),
  foreign key (tenant_id, product_id) references public.products (tenant_id, id),
  foreign key (tenant_id, branch_id) references public.branches (tenant_id, id),
  check (weekdays is null or weekdays <@ array[0,1,2,3,4,5,6]::smallint[]),
  check ((time_from_min is null and time_to_min is null)
      or (time_from_min is not null and time_to_min is not null
          and time_from_min between 0 and 1439 and time_to_min between 1 and 1440 and time_to_min > time_from_min))
);
create index product_availability_product on public.product_availability (tenant_id, product_id);

create table public.business_hour_exceptions (
  tenant_id uuid not null references public.tenants(id) on delete restrict,
  id uuid primary key default gen_random_uuid(),
  branch_id uuid not null,
  on_date date not null,
  closed boolean not null default true,
  opens_min smallint,
  closes_min smallint,
  reason text,
  foreign key (tenant_id, branch_id) references public.branches (tenant_id, id),
  unique (branch_id, on_date),
  check (closed or (opens_min is not null and closes_min is not null
                    and opens_min between 0 and 1439 and closes_min between 1 and 1440 and closes_min > opens_min))
);

-- ───────────── limite de produtos do plano (depois da política de acesso) ─────────────
create function app.enforce_product_limit() returns trigger language plpgsql security definer set search_path = '' as $$
declare v_max int := app.plan_limit(new.tenant_id, 'max_products');
begin
  if v_max is not null and new.status <> 'archived'
     and (select count(*) from public.products p where p.tenant_id = new.tenant_id and p.status <> 'archived') > v_max then
    perform app.fail('plan_limit_products', jsonb_build_object('max', v_max));
  end if;
  return null;
end $$;
create trigger products_limit after insert or update of status on public.products
  for each row execute function app.enforce_product_limit();

-- ───────────── regras de negócio no servidor ─────────────
create function app.is_open(p_tenant uuid, p_branch uuid, p_at timestamptz default now()) returns boolean
language plpgsql stable security definer set search_path = '' as $$
declare v_tz text; v_local timestamp; v_dow int; v_min int; v_ex public.business_hour_exceptions;
begin
  if coalesce((select s.store_paused from public.tenant_settings s where s.tenant_id = p_tenant), true) then return false; end if;
  select t.timezone into v_tz from public.tenants t where t.id = p_tenant;
  v_local := p_at at time zone v_tz;
  v_dow := extract(dow from v_local)::int;
  v_min := extract(hour from v_local)::int * 60 + extract(minute from v_local)::int;
  select * into v_ex from public.business_hour_exceptions e
   where e.tenant_id = p_tenant and e.branch_id = p_branch and e.on_date = v_local::date;
  if found then
    return not v_ex.closed and v_min >= v_ex.opens_min and v_min < v_ex.closes_min;
  end if;
  return exists (select 1 from public.business_hours h
                  where h.tenant_id = p_tenant and h.branch_id = p_branch and h.weekday = v_dow
                    and v_min >= h.opens_min and v_min < h.closes_min);
end $$;

create function app.current_price(p_tenant uuid, p_product uuid, p_branch uuid, p_at timestamptz default now()) returns bigint
language sql stable security definer set search_path = '' as $$
  select pp.price_cents from public.product_prices pp
   where pp.tenant_id = p_tenant and pp.product_id = p_product
     and (pp.branch_id = p_branch or pp.branch_id is null)
     and pp.valid_from <= p_at and (pp.valid_to is null or pp.valid_to > p_at)
   order by (pp.branch_id is null) limit 1
$$;

-- 'ok' ou o motivo pelo qual o produto não pode ser vendido agora.
create function app.product_orderable(p_tenant uuid, p_product uuid, p_branch uuid, p_at timestamptz default now()) returns text
language plpgsql stable security definer set search_path = '' as $$
declare v_status text; v_cat_ok boolean; v_tz text; v_local timestamp; v_dow int; v_min int;
begin
  select p.status, (c.is_active and c.archived_at is null) into v_status, v_cat_ok
    from public.products p join public.categories c on c.tenant_id = p.tenant_id and c.id = p.category_id
   where p.tenant_id = p_tenant and p.id = p_product;
  if not found then return 'product_not_found'; end if;
  if v_status <> 'active' then return 'product_' || v_status; end if;
  if not v_cat_ok then return 'category_inactive'; end if;
  select t.timezone into v_tz from public.tenants t where t.id = p_tenant;
  v_local := p_at at time zone v_tz;
  v_dow := extract(dow from v_local)::int;
  v_min := extract(hour from v_local)::int * 60 + extract(minute from v_local)::int;
  if exists (select 1 from public.product_availability a
              where a.tenant_id = p_tenant and a.product_id = p_product and (a.branch_id is null or a.branch_id = p_branch)
                and a.paused_until > p_at) then
    return 'paused';
  end if;
  if exists (select 1 from public.product_availability a
              where a.tenant_id = p_tenant and a.product_id = p_product and (a.branch_id is null or a.branch_id = p_branch)
                and a.paused_until is null and not a.is_available
                and (a.weekdays is null or v_dow = any (a.weekdays))
                and (a.time_from_min is null or (v_min >= a.time_from_min and v_min < a.time_to_min))) then
    return 'blocked';
  end if;
  if exists (select 1 from public.product_availability a
              where a.tenant_id = p_tenant and a.product_id = p_product and (a.branch_id is null or a.branch_id = p_branch)
                and a.paused_until is null and a.is_available)
     and not exists (select 1 from public.product_availability a
              where a.tenant_id = p_tenant and a.product_id = p_product and (a.branch_id is null or a.branch_id = p_branch)
                and a.paused_until is null and a.is_available
                and (a.weekdays is null or v_dow = any (a.weekdays))
                and (a.time_from_min is null or (v_min >= a.time_from_min and v_min < a.time_to_min))) then
    return 'outside_window';
  end if;
  return 'ok';
end $$;

-- A loja só aparece para o público com restaurante ativo e assinatura não cancelada.
create function app.store_visible(p_tenant uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.tenants t where t.id = p_tenant and t.status = 'active')
     and not exists (select 1 from public.subscriptions s where s.tenant_id = p_tenant and s.status = 'cancelled')
$$;

create function app.tenant_by_slug(p_slug text) returns uuid
language sql stable security definer set search_path = '' as $$
  select t.id from public.tenants t where t.slug = lower(btrim(p_slug))
$$;

-- Troca de preço: fecha o vigente e abre o novo no mesmo instante, sem lacuna nem sobreposição.
create function public.set_product_price(p_tenant uuid, p_product uuid, p_branch uuid, p_price_cents bigint) returns uuid
language plpgsql security definer set search_path = '' as $$
declare v_ts timestamptz := clock_timestamp(); v_id uuid; v_old bigint;
begin
  if not app.can_write(p_tenant, null, 'menu.write') then perform app.fail('forbidden'); end if;
  if p_price_cents is null or p_price_cents < 0 then perform app.fail('invalid_price'); end if;
  if not exists (select 1 from public.products where tenant_id = p_tenant and id = p_product) then perform app.fail('product_not_found'); end if;
  select pp.price_cents into v_old from public.product_prices pp
   where pp.tenant_id = p_tenant and pp.product_id = p_product
     and coalesce(pp.branch_id, '00000000-0000-0000-0000-000000000000'::uuid) = coalesce(p_branch, '00000000-0000-0000-0000-000000000000'::uuid)
     and pp.valid_to is null for update;
  if v_old = p_price_cents then
    select pp.id into v_id from public.product_prices pp
     where pp.tenant_id = p_tenant and pp.product_id = p_product and pp.valid_to is null
       and coalesce(pp.branch_id, '00000000-0000-0000-0000-000000000000'::uuid) = coalesce(p_branch, '00000000-0000-0000-0000-000000000000'::uuid);
    return v_id;
  end if;
  update public.product_prices pp set valid_to = v_ts
   where pp.tenant_id = p_tenant and pp.product_id = p_product and pp.valid_to is null
     and coalesce(pp.branch_id, '00000000-0000-0000-0000-000000000000'::uuid) = coalesce(p_branch, '00000000-0000-0000-0000-000000000000'::uuid);
  insert into public.product_prices (tenant_id, product_id, branch_id, price_cents, valid_from, created_by)
  values (p_tenant, p_product, p_branch, p_price_cents, v_ts, auth.uid()) returning id into v_id;
  perform app.audit(p_tenant, 'price_changed', 'products', p_product::text,
                    jsonb_build_object('price_cents', v_old), jsonb_build_object('price_cents', p_price_cents, 'branch_id', p_branch));
  return v_id;
end $$;

-- ───────────── vitrine pública (sem login) ─────────────
create function public.store_info(p_slug text) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare v_t uuid := app.tenant_by_slug(p_slug); v_def uuid;
begin
  if v_t is null or not app.store_visible(v_t) then return null; end if;
  select b.id into v_def from public.branches b where b.tenant_id = v_t and b.is_default;
  return (
    select jsonb_build_object(
      'slug', t.slug, 'name', t.name, 'description', s.description, 'logo', s.logo_path, 'banner', s.banner_path,
      'contact_phone', s.contact_phone, 'whatsapp_phone', s.whatsapp_phone,
      'min_order_cents', s.min_order_cents, 'paused', s.store_paused,
      'open', app.is_open(v_t, v_def, now()),
      'branches', (select coalesce(jsonb_agg(jsonb_build_object('id', b.id, 'name', b.name, 'city', b.city, 'district', b.district,
                                                             'default', b.is_default, 'open', app.is_open(v_t, b.id, now()))
                                              order by b.is_default desc, b.name), '[]'::jsonb)
                     from public.branches b where b.tenant_id = v_t and b.is_active),
      'hours', (select coalesce(jsonb_agg(jsonb_build_object('weekday', h.weekday, 'opens_min', h.opens_min, 'closes_min', h.closes_min)
                                          order by h.weekday, h.opens_min), '[]'::jsonb)
                  from public.business_hours h where h.tenant_id = v_t and h.branch_id = v_def))
    from public.tenants t join public.tenant_settings s on s.tenant_id = t.id where t.id = v_t);
end $$;

create function public.store_menu(p_slug text, p_branch uuid default null) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare v_t uuid := app.tenant_by_slug(p_slug); v_b uuid;
begin
  if v_t is null or not app.store_visible(v_t) then return null; end if;
  select b.id into v_b from public.branches b
   where b.tenant_id = v_t and b.is_active and (b.id = p_branch or (p_branch is null and b.is_default))
   order by b.is_default desc limit 1;
  if v_b is null then return null; end if;
  return jsonb_build_object(
    'branch_id', v_b,
    'open', app.is_open(v_t, v_b, now()),
    'categories', (
      select coalesce(jsonb_agg(jsonb_build_object('id', c.id, 'name', c.name, 'products', (
        select coalesce(jsonb_agg(jsonb_build_object(
          'id', p.id, 'name', p.name, 'description', p.description, 'kind', p.kind, 'featured', p.is_featured,
          'price_cents', app.current_price(v_t, p.id, v_b),
          'image', (select i.storage_path from public.product_images i where i.tenant_id = v_t and i.product_id = p.id order by i.sort_order, i.created_at limit 1),
          'available', app.product_orderable(v_t, p.id, v_b) = 'ok' and app.current_price(v_t, p.id, v_b) is not null,
          'unavailable_reason', case when app.current_price(v_t, p.id, v_b) is null then 'no_price'
                                     when app.product_orderable(v_t, p.id, v_b) = 'ok' then null
                                     else app.product_orderable(v_t, p.id, v_b) end,
          'groups', (select coalesce(jsonb_agg(jsonb_build_object('id', g.id, 'name', g.name, 'role', g.role,
                       'min', g.min_choices, 'max', g.max_choices, 'options', (
                         select coalesce(jsonb_agg(jsonb_build_object('id', o.id, 'name', o.name, 'price_delta_cents', o.price_delta_cents,
                                                                       'available', o.is_available, 'default', o.is_default)
                                                   order by o.sort_order, o.name), '[]'::jsonb)
                           from public.product_options o where o.tenant_id = v_t and o.group_id = g.id))
                     order by g.sort_order, g.name), '[]'::jsonb)
                       from public.product_option_groups g where g.tenant_id = v_t and g.product_id = p.id)
        ) order by p.is_featured desc, p.sort_order, p.name), '[]'::jsonb)
        from public.products p
        where p.tenant_id = v_t and p.category_id = c.id and p.status in ('active','paused')))
        order by c.sort_order, c.name), '[]'::jsonb)
      from public.categories c where c.tenant_id = v_t and c.is_active and c.archived_at is null));
end $$;

-- ───────────── auditoria ─────────────
create trigger categories_audit after insert or update on public.categories for each row execute function app.audit_row();
create trigger products_audit after insert or update on public.products for each row execute function app.audit_row();
create trigger product_options_audit after insert or update or delete on public.product_options for each row execute function app.audit_row();
create trigger business_hour_exceptions_audit after insert or update or delete on public.business_hour_exceptions for each row execute function app.audit_row();

-- ───────────── RLS ─────────────
alter table public.categories enable row level security;
alter table public.products enable row level security;
alter table public.product_images enable row level security;
alter table public.product_prices enable row level security;
alter table public.product_option_groups enable row level security;
alter table public.product_options enable row level security;
alter table public.product_availability enable row level security;
alter table public.business_hour_exceptions enable row level security;

do $$
declare t text;
begin
  foreach t in array array['categories','products','product_images','product_prices','product_option_groups','product_options','product_availability'] loop
    execute format('create policy %I on public.%I for select to authenticated using (app.has_permission(tenant_id, null, %L))', t || '_read', t, 'menu.read');
  end loop;
  -- categorias e produtos: sem exclusão (arquivar); os demais podem ser apagados
  foreach t in array array['categories','products','product_images','product_option_groups','product_options','product_availability'] loop
    execute format('create policy %I on public.%I for insert to authenticated with check (app.can_write(tenant_id, null, %L))', t || '_insert', t, 'menu.write');
    execute format('create policy %I on public.%I for update to authenticated using (app.can_write(tenant_id, null, %L)) with check (app.can_write(tenant_id, null, %L))', t || '_update', t, 'menu.write', 'menu.write');
  end loop;
  foreach t in array array['product_images','product_option_groups','product_options','product_availability'] loop
    execute format('create policy %I on public.%I for delete to authenticated using (app.can_write(tenant_id, null, %L))', t || '_delete', t, 'menu.write');
  end loop;
end $$;

create policy business_hour_exceptions_read on public.business_hour_exceptions for select to authenticated
  using (app.is_member(tenant_id) or app.has_support_grant(tenant_id));
create policy business_hour_exceptions_insert on public.business_hour_exceptions for insert to authenticated
  with check (app.can_write(tenant_id, branch_id, 'settings.write'));
create policy business_hour_exceptions_update on public.business_hour_exceptions for update to authenticated
  using (app.can_write(tenant_id, branch_id, 'settings.write')) with check (app.can_write(tenant_id, branch_id, 'settings.write'));
create policy business_hour_exceptions_delete on public.business_hour_exceptions for delete to authenticated
  using (app.can_write(tenant_id, branch_id, 'settings.write'));

-- ───────────── privilégios ─────────────
grant select on public.categories, public.products, public.product_images, public.product_prices,
  public.product_option_groups, public.product_options, public.product_availability, public.business_hour_exceptions to authenticated;
grant insert, update on public.categories, public.products to authenticated;
grant insert, update, delete on public.product_images, public.product_option_groups, public.product_options,
  public.product_availability, public.business_hour_exceptions to authenticated;
grant execute on function public.set_product_price(uuid, uuid, uuid, bigint) to authenticated;
grant execute on function public.store_info(text), public.store_menu(text, uuid) to anon, authenticated;
