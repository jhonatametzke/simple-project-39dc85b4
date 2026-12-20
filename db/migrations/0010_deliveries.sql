-- MarmitaFlow · 0010 · entregas próprias (Fase 5)
-- Máquina D1 a D9 (seção 6.4). A entrega nasce quando o pedido de delivery fica Pronto (D1) e anda junto com o
-- pedido: sair (D4) leva o pedido a «Saiu para entrega» (T6), entregar (D5) o conclui (T7).
-- Invariantes: I3 (só existe para delivery), I4 (um entregador), I5 (só entregador ativo), I13 (em andamento tem entregador).
-- Reconciliação com a matriz de permissões: as transições D4 a D6 dizem «Entregador ou atendente», então o papel
-- Atendente ganha deliveries.operate; atribuir e resolver problema continuam em deliveries.assign (nota 4).

insert into public.role_permissions (role_id, permission_key)
select r.id, 'deliveries.operate' from public.roles r where r.key = 'attendant' and r.tenant_id is null
on conflict do nothing;

create table public.delivery_drivers (
  tenant_id uuid not null references public.tenants(id) on delete restrict,
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(btrim(name)) between 2 and 120),
  phone text check (phone is null or phone ~ '^\d{10,15}$'),
  document text check (document is null or document ~ '^\d{11}$|^\d{14}$'),
  is_active boolean not null default true,
  notes text check (notes is null or length(notes) <= 300),
  user_id uuid references public.users(id) on delete restrict,       -- nulo até o entregador ter acesso próprio
  archived_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (tenant_id, id)
);
create unique index delivery_drivers_user_uq on public.delivery_drivers (tenant_id, user_id) where user_id is not null;
create trigger delivery_drivers_updated before update on public.delivery_drivers for each row execute function app.set_updated_at();

create function app.guard_driver() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  new.phone := app.normalize_phone(new.phone);
  if new.archived_at is not null then new.is_active := false; end if;
  if new.user_id is not null and not exists (select 1 from public.tenant_memberships m
       where m.tenant_id = new.tenant_id and m.user_id = new.user_id and m.status = 'active') then
    perform app.fail('driver_user_not_member');
  end if;
  return new;
end $$;
create trigger delivery_drivers_guard before insert or update on public.delivery_drivers for each row execute function app.guard_driver();

create table public.deliveries (
  tenant_id uuid not null references public.tenants(id) on delete restrict,
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null unique,
  modality text not null default 'delivery' check (modality = 'delivery'),               -- I3
  branch_id uuid not null,
  driver_id uuid,
  status text not null default 'awaiting_driver' check (status in
    ('awaiting_driver','driver_assigned','out_for_delivery','delivered','problem','cancelled')),
  problem_from text check (problem_from in ('driver_assigned','out_for_delivery')),
  address_snapshot jsonb not null,
  fee_cents bigint not null check (fee_cents >= 0),
  promised_at timestamptz,
  assigned_at timestamptz, left_at timestamptz, delivered_at timestamptz, problem_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (tenant_id, id),
  foreign key (tenant_id, order_id, modality) references public.orders (tenant_id, id, modality),   -- I3
  foreign key (tenant_id, branch_id) references public.branches (tenant_id, id),
  foreign key (tenant_id, driver_id) references public.delivery_drivers (tenant_id, id),
  check (status not in ('driver_assigned','out_for_delivery','delivered') or driver_id is not null),  -- I13
  check ((status = 'problem') = (problem_from is not null))
);
create index deliveries_board on public.deliveries (tenant_id, branch_id, status);
create index deliveries_driver on public.deliveries (tenant_id, driver_id) where status in ('driver_assigned','out_for_delivery','problem');
create trigger deliveries_updated before update on public.deliveries for each row execute function app.set_updated_at();

create table public.delivery_status_history (
  tenant_id uuid not null references public.tenants(id) on delete restrict,
  id uuid primary key default gen_random_uuid(),
  delivery_id uuid not null,
  from_status text,
  to_status text not null,
  driver_id uuid,
  actor_id uuid,
  note text,
  created_at timestamptz not null default clock_timestamp(),
  foreign key (tenant_id, delivery_id) references public.deliveries (tenant_id, id)
);
create index delivery_status_history_delivery on public.delivery_status_history (tenant_id, delivery_id, created_at);
select app.make_append_only('public.delivery_status_history');

create table public.delivery_incidents (
  tenant_id uuid not null references public.tenants(id) on delete restrict,
  id uuid primary key default gen_random_uuid(),
  delivery_id uuid not null,
  type text not null check (type in ('customer_absent','wrong_address','refused','vehicle','other')),
  description text not null check (length(btrim(description)) between 3 and 500),
  reported_by uuid references public.users(id) on delete restrict,
  resolved_at timestamptz,
  resolved_by uuid references public.users(id) on delete restrict,
  resolution text check (resolution in ('retry','reassign','cancelled')),
  created_at timestamptz not null default now(),
  foreign key (tenant_id, delivery_id) references public.deliveries (tenant_id, id),
  check ((resolved_at is null) = (resolution is null))
);
create unique index delivery_incidents_one_open on public.delivery_incidents (delivery_id) where resolved_at is null;
create trigger delivery_incidents_no_delete before delete on public.delivery_incidents for each row execute function app.block_mutation();

-- ───────────── travas de integridade ─────────────
-- Sem security definer de propósito: app.is_internal() olha o usuário que está agindo; dentro de uma função definer ele sempre seria o dono.
create function app.guard_deliveries() returns trigger language plpgsql set search_path = '' as $$
begin
  if tg_op = 'DELETE' then perform app.fail('delivery_delete_forbidden'); end if;
  if tg_op = 'UPDATE' then
    if new.tenant_id <> old.tenant_id or new.order_id <> old.order_id or new.branch_id <> old.branch_id then
      perform app.fail('delivery_identity_immutable');
    end if;
    if (new.status is distinct from old.status or new.driver_id is distinct from old.driver_id) and not app.is_internal() then
      perform app.fail('delivery_change_via_function_only');
    end if;
  end if;
  -- I5: só entregador ativo recebe atribuição (segunda linha; a primeira é a função assign_driver)
  if new.driver_id is not null and (tg_op = 'INSERT' or new.driver_id is distinct from old.driver_id) then
    if not exists (select 1 from public.delivery_drivers d where d.tenant_id = new.tenant_id and d.id = new.driver_id and d.is_active) then
      perform app.fail('driver_inactive');
    end if;
  end if;
  return new;
end $$;
create trigger deliveries_guard before insert or update or delete on public.deliveries for each row execute function app.guard_deliveries();

-- Entrar em «problema» exige ocorrência aberta (o documento exige o registro).
create function app.check_problem_incident() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.status = 'problem' and not exists (select 1 from public.delivery_incidents i where i.tenant_id = new.tenant_id and i.delivery_id = new.id and i.resolved_at is null) then
    perform app.fail('incident_required');
  end if;
  return null;
end $$;
create constraint trigger deliveries_incident after insert or update of status on public.deliveries
  deferrable initially immediate for each row execute function app.check_problem_incident();

-- ───────────── tabela de transições da entrega ─────────────
create table app.delivery_transition_rules (
  from_status text not null,
  to_status text not null,
  code text not null,
  primary key (from_status, to_status)
);
insert into app.delivery_transition_rules (from_status, to_status, code) values
 ('awaiting_driver','driver_assigned','D2'),
 ('driver_assigned','awaiting_driver','D3'),
 ('driver_assigned','out_for_delivery','D4'),
 ('out_for_delivery','delivered','D5'),
 ('driver_assigned','problem','D6'),
 ('out_for_delivery','problem','D6'),
 ('problem','out_for_delivery','D7'),
 ('problem','awaiting_driver','D8'),
 ('awaiting_driver','cancelled','D9'),
 ('driver_assigned','cancelled','D9'),
 ('problem','cancelled','D9');

create function app.delivery_transition(p_tenant uuid, p_delivery uuid, p_to text, p_actor uuid, p_note text default null,
                                        p_driver uuid default null, p_clear_driver boolean default false)
returns public.deliveries language plpgsql security definer set search_path = '' as $$
declare d public.deliveries; v_from text;
begin
  select * into d from public.deliveries where tenant_id = p_tenant and id = p_delivery for update;
  if not found then perform app.fail('delivery_not_found'); end if;
  v_from := d.status;
  if not exists (select 1 from app.delivery_transition_rules r where r.from_status = v_from and r.to_status = p_to) then
    perform app.fail('invalid_delivery_transition', jsonb_build_object('from', v_from, 'to', p_to));
  end if;
  update public.deliveries set
      status = p_to,
      driver_id = case when p_clear_driver then null when p_driver is not null then p_driver else driver_id end,
      assigned_at = case when p_to = 'driver_assigned' then now() when p_to = 'awaiting_driver' then null else assigned_at end,
      left_at = case when p_to = 'out_for_delivery' and left_at is null then now() when p_to = 'awaiting_driver' then null else left_at end,
      delivered_at = case when p_to = 'delivered' then now() else delivered_at end,
      problem_at = case when p_to = 'problem' then now() when v_from = 'problem' then null else problem_at end,
      problem_from = case when p_to = 'problem' then v_from else null end
   where tenant_id = p_tenant and id = p_delivery and status = v_from
   returning * into d;
  if not found then perform app.fail('concurrent_modification'); end if;
  insert into public.delivery_status_history (tenant_id, delivery_id, from_status, to_status, driver_id, actor_id, note)
  values (p_tenant, p_delivery, v_from, p_to, coalesce(d.driver_id, (select h.driver_id from public.delivery_status_history h where h.delivery_id = p_delivery order by h.created_at desc limit 1)), p_actor, p_note);
  perform app.run_hooks('delivery.' || p_to, p_tenant, p_delivery);
  return d;
end $$;

-- ───────────── ganchos do pedido ─────────────
-- D1: pedido de delivery fica Pronto → nasce a entrega (copia endereço e taxa). T9 volta sem duplicar.
create function app.hook_create_delivery(p_tenant uuid, p_order uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare o public.orders; v_id uuid;
begin
  select * into o from public.orders where tenant_id = p_tenant and id = p_order;
  if o.modality <> 'delivery' then return; end if;
  insert into public.deliveries (tenant_id, order_id, branch_id, address_snapshot, fee_cents, promised_at)
  values (p_tenant, p_order, o.branch_id, o.address_snapshot, o.delivery_fee_cents, o.promised_at)
  on conflict (order_id) do nothing returning id into v_id;
  if v_id is not null then
    insert into public.delivery_status_history (tenant_id, delivery_id, from_status, to_status, actor_id) values (p_tenant, v_id, null, 'awaiting_driver', auth.uid());
  end if;
end $$;

-- D9: pedido cancelado cancela a entrega que ainda não terminou.
create function app.hook_cancel_delivery(p_tenant uuid, p_order uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare d public.deliveries;
begin
  select * into d from public.deliveries where tenant_id = p_tenant and order_id = p_order;
  if found and d.status in ('awaiting_driver','driver_assigned','problem') then
    update public.delivery_incidents set resolved_at = now(), resolved_by = auth.uid(), resolution = 'cancelled'
     where tenant_id = p_tenant and delivery_id = d.id and resolved_at is null;
    perform app.delivery_transition(p_tenant, d.id, 'cancelled', auth.uid(), 'pedido cancelado');
  end if;
end $$;

insert into app.hooks (event, seq, fn) values
 ('order.ready',     30, 'app.hook_create_delivery(uuid, uuid)'::regprocedure::regproc),
 ('order.cancelled', 30, 'app.hook_cancel_delivery(uuid, uuid)'::regprocedure::regproc);

-- ───────────── permissões ─────────────
-- Entregador (sem atribuir nem ver pedidos) só opera as entregas atribuídas a ele (nota 6).
create function app.can_operate_delivery(p_tenant uuid, p_delivery uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.deliveries d
    where d.tenant_id = p_tenant and d.id = p_delivery
      and app.can_write(d.tenant_id, d.branch_id, 'deliveries.operate')
      and (app.has_permission(d.tenant_id, d.branch_id, 'deliveries.assign')
           or app.has_permission(d.tenant_id, d.branch_id, 'orders.read')
           or exists (select 1 from public.delivery_drivers dr
                       where dr.tenant_id = d.tenant_id and dr.id = d.driver_id and dr.user_id = auth.uid())))
$$;

create function app.can_read_delivery(p_tenant uuid, p_delivery uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.deliveries d where d.tenant_id = p_tenant and d.id = p_delivery
                   and app.has_permission(d.tenant_id, d.branch_id, 'deliveries.read'))
$$;

-- Trava na ordem pedido → entrega (mesma ordem de todas as outras rotinas, evita impasse).
create function app.lock_delivery(p_tenant uuid, p_delivery uuid) returns public.deliveries
language plpgsql security definer set search_path = '' as $$
declare d public.deliveries;
begin
  select * into d from public.deliveries where tenant_id = p_tenant and id = p_delivery;
  if not found then perform app.fail('delivery_not_found'); end if;
  perform 1 from public.orders where tenant_id = p_tenant and id = d.order_id for update;
  select * into d from public.deliveries where tenant_id = p_tenant and id = p_delivery for update;
  return d;
end $$;

-- ───────────── ações ─────────────
create function public.assign_driver(p_tenant uuid, p_delivery uuid, p_driver uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare d public.deliveries; v_active boolean;
begin
  d := app.lock_delivery(p_tenant, p_delivery);
  if not app.can_write(p_tenant, d.branch_id, 'deliveries.assign') then perform app.fail('forbidden'); end if;
  select dr.is_active into v_active from public.delivery_drivers dr where dr.tenant_id = p_tenant and dr.id = p_driver;
  if not found then perform app.fail('driver_not_found'); end if;
  if not v_active then perform app.fail('driver_inactive'); end if;                                  -- I5
  d := app.delivery_transition(p_tenant, p_delivery, 'driver_assigned', auth.uid(), null, p_driver);  -- D2
  return jsonb_build_object('delivery_id', d.id, 'status', d.status, 'driver_id', d.driver_id);
end $$;

create function public.unassign_driver(p_tenant uuid, p_delivery uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare d public.deliveries;
begin
  d := app.lock_delivery(p_tenant, p_delivery);
  if not app.can_write(p_tenant, d.branch_id, 'deliveries.assign') then perform app.fail('forbidden'); end if;
  d := app.delivery_transition(p_tenant, p_delivery, 'awaiting_driver', auth.uid(), 'entregador removido', null, true);   -- D3
  return jsonb_build_object('delivery_id', d.id, 'status', d.status);
end $$;

create function public.delivery_depart(p_tenant uuid, p_delivery uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare d public.deliveries;
begin
  d := app.lock_delivery(p_tenant, p_delivery);
  if not app.can_operate_delivery(p_tenant, p_delivery) then perform app.fail('forbidden'); end if;
  d := app.delivery_transition(p_tenant, p_delivery, 'out_for_delivery', auth.uid());                                    -- D4
  perform app.order_transition(p_tenant, d.order_id, 'out_for_delivery', 'user', auth.uid());                           -- T6
  return jsonb_build_object('delivery_id', d.id, 'status', d.status);
end $$;

create function public.delivery_complete(p_tenant uuid, p_delivery uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare d public.deliveries;
begin
  d := app.lock_delivery(p_tenant, p_delivery);
  if not app.can_operate_delivery(p_tenant, p_delivery) then perform app.fail('forbidden'); end if;
  d := app.delivery_transition(p_tenant, p_delivery, 'delivered', auth.uid());                                           -- D5
  perform app.order_transition(p_tenant, d.order_id, 'completed', 'user', auth.uid());                                  -- T7
  return jsonb_build_object('delivery_id', d.id, 'status', d.status);
end $$;

create function public.report_delivery_problem(p_tenant uuid, p_delivery uuid, p_type text, p_description text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare d public.deliveries; v_inc uuid;
begin
  d := app.lock_delivery(p_tenant, p_delivery);
  if not app.can_operate_delivery(p_tenant, p_delivery) then perform app.fail('forbidden'); end if;
  if d.status not in ('driver_assigned','out_for_delivery') then
    perform app.fail('invalid_delivery_transition', jsonb_build_object('from', d.status, 'to', 'problem'));
  end if;
  insert into public.delivery_incidents (tenant_id, delivery_id, type, description, reported_by)
  values (p_tenant, p_delivery, p_type, p_description, auth.uid()) returning id into v_inc;
  d := app.delivery_transition(p_tenant, p_delivery, 'problem', auth.uid(), p_description);                              -- D6
  return jsonb_build_object('delivery_id', d.id, 'status', d.status, 'incident_id', v_inc);
end $$;

-- D7 (retry), D8 (reassign) e D9 (cancelled, com a política de reembolso do restaurante, decisão A8).
create function public.resolve_delivery_problem(p_tenant uuid, p_delivery uuid, p_resolution text, p_note text default null,
                                                p_refund_policy text default 'none', p_partial_cents bigint default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare d public.deliveries; o public.orders; v_cancel jsonb;
begin
  d := app.lock_delivery(p_tenant, p_delivery);
  if not app.can_write(p_tenant, d.branch_id, 'deliveries.assign') then perform app.fail('forbidden'); end if;
  if d.status <> 'problem' then perform app.fail('no_open_problem'); end if;
  if p_resolution not in ('retry','reassign','cancelled') then perform app.fail('invalid_resolution'); end if;
  select * into o from public.orders where tenant_id = p_tenant and id = d.order_id;
  if p_resolution = 'cancelled' then
    if length(btrim(coalesce(p_note, ''))) < 3 then perform app.fail('reason_required'); end if;
    update public.delivery_incidents set resolved_at = now(), resolved_by = auth.uid(), resolution = 'cancelled'
     where tenant_id = p_tenant and delivery_id = p_delivery and resolved_at is null;
    v_cancel := app.cancel_order_core(p_tenant, d.order_id, 'operational', 'delivery_problem', p_note, 'user', auth.uid(), p_refund_policy, p_partial_cents);   -- T10f ou T10e + D9
    return jsonb_build_object('delivery_id', p_delivery, 'status', 'cancelled', 'order', v_cancel);
  end if;
  update public.delivery_incidents set resolved_at = now(), resolved_by = auth.uid(), resolution = p_resolution
   where tenant_id = p_tenant and delivery_id = p_delivery and resolved_at is null;
  if p_resolution = 'retry' then
    d := app.delivery_transition(p_tenant, p_delivery, 'out_for_delivery', auth.uid(), p_note);                          -- D7
    if o.status = 'ready' then perform app.order_transition(p_tenant, d.order_id, 'out_for_delivery', 'user', auth.uid()); end if;   -- T6
  else
    d := app.delivery_transition(p_tenant, p_delivery, 'awaiting_driver', auth.uid(), p_note, null, true);               -- D8
    if o.status = 'out_for_delivery' then perform app.order_transition(p_tenant, d.order_id, 'ready', 'user', auth.uid(), p_note); end if;   -- T9
  end if;
  return jsonb_build_object('delivery_id', d.id, 'status', d.status);
end $$;

-- Tela do entregador: só as entregas atribuídas a ele, com nome, telefone e endereço, sem valores (nota 6).
create function public.my_deliveries(p_tenant uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  if auth.uid() is null or not app.has_permission(p_tenant, null, 'deliveries.operate') then perform app.fail('forbidden'); end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'delivery_id', d.id, 'order_number', o.display_number, 'status', d.status, 'promised_at', d.promised_at,
      'customer_name', o.customer_snapshot ->> 'name', 'customer_phone', o.customer_snapshot ->> 'phone',
      'address', d.address_snapshot, 'notes', o.notes,
      'items', (select coalesce(jsonb_agg(jsonb_build_object('name', i.name_snapshot, 'quantity', i.quantity) order by i.name_snapshot), '[]'::jsonb)
                  from public.order_items i where i.tenant_id = o.tenant_id and i.order_id = o.id),
      'problem', (select jsonb_build_object('type', inc.type, 'description', inc.description) from public.delivery_incidents inc
                   where inc.tenant_id = d.tenant_id and inc.delivery_id = d.id and inc.resolved_at is null))
      order by d.promised_at nulls last)
    from public.deliveries d
    join public.delivery_drivers dr on dr.tenant_id = d.tenant_id and dr.id = d.driver_id and dr.user_id = auth.uid()
    join public.orders o on o.tenant_id = d.tenant_id and o.id = d.order_id
    where d.tenant_id = p_tenant and d.status in ('driver_assigned','out_for_delivery','problem')), '[]'::jsonb);
end $$;

-- CPF do entregador: leitura registrada em auditoria, só para quem configura entregas.
create function public.driver_document(p_tenant uuid, p_driver uuid) returns text
language plpgsql security definer set search_path = '' as $$
declare v text;
begin
  if not app.has_permission(p_tenant, null, 'deliveries.configure') then perform app.fail('forbidden'); end if;
  select dr.document into v from public.delivery_drivers dr where dr.tenant_id = p_tenant and dr.id = p_driver;
  if not found then perform app.fail('driver_not_found'); end if;
  perform app.audit(p_tenant, 'driver_document_read', 'delivery_drivers', p_driver::text);
  return v;
end $$;

-- ───────────── auditoria, RLS e privilégios ─────────────
create trigger delivery_drivers_audit after insert or update on public.delivery_drivers for each row execute function app.audit_row_masked();

alter table public.delivery_drivers enable row level security;
alter table public.deliveries enable row level security;
alter table public.delivery_status_history enable row level security;
alter table public.delivery_incidents enable row level security;

create policy delivery_drivers_read on public.delivery_drivers for select to authenticated using (app.has_permission(tenant_id, null, 'deliveries.read'));
create policy delivery_drivers_insert on public.delivery_drivers for insert to authenticated with check (app.can_write(tenant_id, null, 'deliveries.configure'));
create policy delivery_drivers_update on public.delivery_drivers for update to authenticated
  using (app.can_write(tenant_id, null, 'deliveries.configure')) with check (app.can_write(tenant_id, null, 'deliveries.configure'));
create policy deliveries_read on public.deliveries for select to authenticated using (app.has_permission(tenant_id, branch_id, 'deliveries.read'));
create policy delivery_status_history_read on public.delivery_status_history for select to authenticated using (app.can_read_delivery(tenant_id, delivery_id));
create policy delivery_incidents_read on public.delivery_incidents for select to authenticated using (app.can_read_delivery(tenant_id, delivery_id));

do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    alter publication supabase_realtime add table public.deliveries;
  end if;
end $$;

grant select (tenant_id, id, name, phone, is_active, notes, user_id, archived_at, created_at, updated_at) on public.delivery_drivers to authenticated;
grant insert, update on public.delivery_drivers to authenticated;
grant select on public.deliveries, public.delivery_status_history, public.delivery_incidents to authenticated;
grant execute on function app.can_read_delivery(uuid, uuid) to authenticated;
grant execute on function public.assign_driver(uuid, uuid, uuid), public.unassign_driver(uuid, uuid), public.delivery_depart(uuid, uuid),
  public.delivery_complete(uuid, uuid), public.report_delivery_problem(uuid, uuid, text, text),
  public.resolve_delivery_problem(uuid, uuid, text, text, text, bigint), public.my_deliveries(uuid),
  public.driver_document(uuid, uuid) to authenticated;
