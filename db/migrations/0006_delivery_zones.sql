-- MarmitaFlow · 0006 · regiões de entrega e taxas (Fase 2)
-- Vêm antes dos pedidos porque o checkout calcula a taxa pela região do endereço (Documento Mestre §4, módulo 04).
-- MVP: região = lista de bairros. Raio e polígono ficam para evolução.

create table public.delivery_zones (
  tenant_id uuid not null references public.tenants(id) on delete restrict,
  id uuid primary key default gen_random_uuid(),
  branch_id uuid not null,
  name text not null check (length(btrim(name)) between 1 and 80),
  kind text not null default 'districts' check (kind = 'districts'),
  districts text[] not null check (cardinality(districts) between 1 and 200),
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (tenant_id, id),
  foreign key (tenant_id, branch_id) references public.branches (tenant_id, id)
);
create unique index delivery_zones_name_uq on public.delivery_zones (branch_id, app.norm_text(name));
create trigger delivery_zones_updated before update on public.delivery_zones for each row execute function app.set_updated_at();

-- Um bairro não pode estar em duas regiões ativas da mesma unidade (sem acento nem caixa).
create function app.check_zone_overlap() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.is_active and exists (
       select 1 from public.delivery_zones z
        where z.tenant_id = new.tenant_id and z.branch_id = new.branch_id and z.is_active and z.id <> new.id
          and app.norm_array(z.districts) && app.norm_array(new.districts)) then
    perform app.fail('zone_district_overlap');
  end if;
  return null;
end $$;
create trigger delivery_zones_overlap after insert or update of districts, is_active on public.delivery_zones
  for each row execute function app.check_zone_overlap();

create table public.delivery_fees (
  tenant_id uuid not null references public.tenants(id) on delete restrict,
  id uuid primary key default gen_random_uuid(),
  zone_id uuid not null,
  fee_cents bigint not null check (fee_cents >= 0),
  min_order_cents bigint not null default 0 check (min_order_cents >= 0),
  free_above_cents bigint check (free_above_cents is null or free_above_cents > 0),
  valid_from timestamptz not null default now(),
  valid_to timestamptz,
  created_by uuid,
  foreign key (tenant_id, zone_id) references public.delivery_zones (tenant_id, id),
  check (valid_to is null or valid_to > valid_from),
  exclude using gist (zone_id with =, tstzrange(valid_from, valid_to) with &&)
);

alter table public.customer_addresses
  add foreign key (tenant_id, delivery_zone_id) references public.delivery_zones (tenant_id, id);

create function public.set_delivery_fee(p_tenant uuid, p_zone uuid, p_fee_cents bigint,
                                        p_min_order_cents bigint default 0, p_free_above_cents bigint default null) returns uuid
language plpgsql security definer set search_path = '' as $$
declare v_ts timestamptz := clock_timestamp(); v_id uuid;
begin
  if not app.can_write(p_tenant, null, 'deliveries.configure') then perform app.fail('forbidden'); end if;
  if not exists (select 1 from public.delivery_zones where tenant_id = p_tenant and id = p_zone) then perform app.fail('zone_not_found'); end if;
  if p_fee_cents is null or p_fee_cents < 0 or coalesce(p_min_order_cents, 0) < 0 then perform app.fail('invalid_fee'); end if;
  update public.delivery_fees set valid_to = v_ts where tenant_id = p_tenant and zone_id = p_zone and valid_to is null;
  insert into public.delivery_fees (tenant_id, zone_id, fee_cents, min_order_cents, free_above_cents, valid_from, created_by)
  values (p_tenant, p_zone, p_fee_cents, coalesce(p_min_order_cents, 0), p_free_above_cents, v_ts, auth.uid())
  returning id into v_id;
  perform app.audit(p_tenant, 'delivery_fee_changed', 'delivery_zones', p_zone::text, null,
                    jsonb_build_object('fee_cents', p_fee_cents, 'min_order_cents', p_min_order_cents, 'free_above_cents', p_free_above_cents));
  return v_id;
end $$;

-- Cotação: região pelo bairro (sem acento nem caixa), taxa vigente, taxa grátis acima do valor definido.
create function app.delivery_quote(p_tenant uuid, p_branch uuid, p_district text, p_subtotal_cents bigint, p_at timestamptz default now()) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare r record;
begin
  select z.id, z.name, f.fee_cents, f.min_order_cents, f.free_above_cents into r
    from public.delivery_zones z
    join public.delivery_fees f on f.tenant_id = z.tenant_id and f.zone_id = z.id
                               and f.valid_from <= p_at and (f.valid_to is null or f.valid_to > p_at)
   where z.tenant_id = p_tenant and z.branch_id = p_branch and z.is_active
     and app.norm_text(p_district) = any (app.norm_array(z.districts))
   limit 1;
  if not found then return jsonb_build_object('deliverable', false, 'reason', 'district_not_served'); end if;
  if p_subtotal_cents < r.min_order_cents then
    return jsonb_build_object('deliverable', false, 'reason', 'below_zone_minimum', 'zone_id', r.id, 'zone', r.name,
                              'min_order_cents', r.min_order_cents);
  end if;
  return jsonb_build_object('deliverable', true, 'zone_id', r.id, 'zone', r.name,
    'fee_cents', case when r.free_above_cents is not null and p_subtotal_cents >= r.free_above_cents then 0 else r.fee_cents end,
    'free_above_cents', r.free_above_cents, 'min_order_cents', r.min_order_cents);
end $$;

create function public.store_delivery_quote(p_slug text, p_branch uuid, p_district text, p_subtotal_cents bigint) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare v_t uuid := app.tenant_by_slug(p_slug);
begin
  if v_t is null or not app.store_visible(v_t) then return null; end if;
  if not exists (select 1 from public.branches b where b.tenant_id = v_t and b.id = p_branch and b.is_active) then return null; end if;
  return app.delivery_quote(v_t, p_branch, p_district, coalesce(p_subtotal_cents, 0));
end $$;

create function public.store_zones(p_slug text, p_branch uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare v_t uuid := app.tenant_by_slug(p_slug);
begin
  if v_t is null or not app.store_visible(v_t) then return null; end if;
  return (select coalesce(jsonb_agg(jsonb_build_object('name', z.name, 'districts', z.districts, 'fee_cents', f.fee_cents,
                                                       'min_order_cents', f.min_order_cents, 'free_above_cents', f.free_above_cents)
                                    order by z.name), '[]'::jsonb)
            from public.delivery_zones z
            join public.delivery_fees f on f.tenant_id = z.tenant_id and f.zone_id = z.id and f.valid_to is null
           where z.tenant_id = v_t and z.branch_id = p_branch and z.is_active);
end $$;

create trigger delivery_zones_audit after insert or update on public.delivery_zones for each row execute function app.audit_row();

alter table public.delivery_zones enable row level security;
alter table public.delivery_fees enable row level security;
create policy delivery_zones_read on public.delivery_zones for select to authenticated using (app.has_permission(tenant_id, null, 'deliveries.read'));
create policy delivery_zones_insert on public.delivery_zones for insert to authenticated with check (app.can_write(tenant_id, null, 'deliveries.configure'));
create policy delivery_zones_update on public.delivery_zones for update to authenticated
  using (app.can_write(tenant_id, null, 'deliveries.configure')) with check (app.can_write(tenant_id, null, 'deliveries.configure'));
create policy delivery_fees_read on public.delivery_fees for select to authenticated using (app.has_permission(tenant_id, null, 'deliveries.read'));

grant select on public.delivery_zones, public.delivery_fees to authenticated;
grant insert, update on public.delivery_zones to authenticated;
grant execute on function public.set_delivery_fee(uuid, uuid, bigint, bigint, bigint) to authenticated;
grant execute on function public.store_delivery_quote(text, uuid, text, bigint), public.store_zones(text, uuid) to anon, authenticated;
