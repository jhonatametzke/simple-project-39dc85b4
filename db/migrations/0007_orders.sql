-- MarmitaFlow · 0007 · pedidos e máquina de estados (Fase 3)
-- O status só muda por app.order_transition (compare-and-set sob trava), que grava o histórico na mesma
-- transação (I10). Ninguém pela API tem UPDATE em orders (I1). A criação do pedido (create_order) fica na
-- 0008, porque nasce junto com o pagamento (T1 + P1).
-- Nota de desvio do documento da Fase 0: create_order saiu da 0007 para a 0008 pelo motivo acima.

alter table public.tenant_settings
  add column modalities_enabled text[] not null default array['delivery','pickup']
    check (modalities_enabled <@ array['delivery','pickup','dine_in']::text[] and cardinality(modalities_enabled) >= 1),
  add column payment_methods_enabled text[] not null default array['pix','credit_card']
    check (payment_methods_enabled <@ array['pix','credit_card','debit_card']::text[] and cardinality(payment_methods_enabled) >= 1),
  add column prep_time_min int not null default 40 check (prep_time_min between 5 and 240),
  add column delivery_time_min int not null default 30 check (delivery_time_min between 0 and 240),
  add column late_threshold_min int not null default 15 check (late_threshold_min between 0 and 240);
grant update (modalities_enabled, payment_methods_enabled, prep_time_min, delivery_time_min, late_threshold_min)
  on public.tenant_settings to authenticated;

-- ───────────── ganchos entre fases ─────────────
-- Cada fase registra o que acontece depois de um evento (ex.: pedido pronto cria a entrega).
-- Assinatura do gancho: função(p_tenant uuid, p_id uuid) retornando void.
create table app.hooks (
  event text not null,
  seq int not null,
  fn regproc not null,
  primary key (event, seq)
);

create function app.run_hooks(p_event text, p_tenant uuid, p_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare r record;
begin
  for r in select h.fn from app.hooks h where h.event = p_event order by h.seq loop
    execute format('select %s($1, $2)', r.fn) using p_tenant, p_id;
  end loop;
end $$;

-- ───────────── tabelas ─────────────
create table public.orders (
  tenant_id uuid not null references public.tenants(id) on delete restrict,
  id uuid primary key default gen_random_uuid(),
  branch_id uuid not null,
  display_number int not null check (display_number > 0),
  local_date date not null,
  channel text not null check (channel in ('storefront','whatsapp','counter')),
  modality text not null check (modality in ('delivery','pickup','dine_in')),
  status text not null default 'pending_payment' check (status in
    ('pending_payment','paid','confirmed','preparing','ready','out_for_delivery','completed','cancelled')),
  customer_id uuid,
  customer_snapshot jsonb not null,
  address_snapshot jsonb,
  subtotal_cents bigint not null check (subtotal_cents > 0),
  discount_cents bigint not null default 0 check (discount_cents >= 0),
  delivery_fee_cents bigint not null default 0 check (delivery_fee_cents >= 0),
  total_cents bigint not null check (total_cents > 0),
  coupon_id uuid,                                  -- a chave estrangeira entra na Fase 8
  payment_reference text not null unique,
  public_token text not null unique check (length(public_token) >= 40),
  checkout_token text check (checkout_token is null or length(checkout_token) between 8 and 100),
  attended_by uuid references public.users(id) on delete restrict,
  scheduled_for timestamptz check (scheduled_for is null),   -- agendamento fora do MVP (decisão A3)
  promised_at timestamptz,
  notes text check (notes is null or length(notes) <= 500),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  paid_at timestamptz, confirmed_at timestamptz, preparing_at timestamptz, ready_at timestamptz,
  out_for_delivery_at timestamptz, completed_at timestamptz, cancelled_at timestamptz,
  unique (tenant_id, id),
  unique (tenant_id, id, modality),
  unique (tenant_id, branch_id, local_date, display_number),
  unique (tenant_id, checkout_token),
  foreign key (tenant_id, branch_id) references public.branches (tenant_id, id),
  foreign key (tenant_id, customer_id) references public.customers (tenant_id, id),
  check (total_cents = subtotal_cents - discount_cents + delivery_fee_cents),         -- I7
  check (discount_cents <= subtotal_cents),
  check (modality <> 'dine_in' or channel = 'counter'),
  check (modality <> 'delivery' or address_snapshot is not null)
);
create index orders_board on public.orders (tenant_id, branch_id, status, created_at desc);
create index orders_day on public.orders (tenant_id, local_date);
create index orders_customer on public.orders (tenant_id, customer_id);
create trigger orders_updated before update on public.orders for each row execute function app.set_updated_at();

create table public.order_items (
  tenant_id uuid not null references public.tenants(id) on delete restrict,
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null,
  product_id uuid,
  name_snapshot text not null,
  unit_price_cents bigint not null check (unit_price_cents >= 0),
  options_total_cents bigint not null default 0 check (options_total_cents >= 0),
  quantity int not null check (quantity between 1 and 50),
  line_total_cents bigint not null,
  notes text check (notes is null or length(notes) <= 200),
  unique (tenant_id, id),
  foreign key (tenant_id, order_id) references public.orders (tenant_id, id),
  foreign key (tenant_id, product_id) references public.products (tenant_id, id),
  check (line_total_cents = (unit_price_cents + options_total_cents) * quantity)
);
create index order_items_order on public.order_items (tenant_id, order_id);

create table public.order_item_options (
  tenant_id uuid not null references public.tenants(id) on delete restrict,
  id uuid primary key default gen_random_uuid(),
  order_item_id uuid not null,
  option_id uuid,
  group_name_snapshot text not null,
  option_name_snapshot text not null,
  price_delta_cents bigint not null default 0 check (price_delta_cents >= 0),
  foreign key (tenant_id, order_item_id) references public.order_items (tenant_id, id),
  foreign key (tenant_id, option_id) references public.product_options (tenant_id, id) on delete set null (option_id)
);

create table public.order_status_history (
  tenant_id uuid not null references public.tenants(id) on delete restrict,
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null,
  from_status text,
  to_status text not null,
  actor_type text not null check (actor_type in ('customer','user','system','provider')),
  actor_id uuid,
  reason text,
  created_at timestamptz not null default clock_timestamp(),     -- relógio real: várias mudanças na mesma transação saem em ordem
  foreign key (tenant_id, order_id) references public.orders (tenant_id, id)
);
create index order_status_history_order on public.order_status_history (tenant_id, order_id, created_at);
select app.make_append_only('public.order_status_history');

create table public.order_notes (
  tenant_id uuid not null references public.tenants(id) on delete restrict,
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null,
  author_id uuid not null references public.users(id) on delete restrict,
  body text not null check (length(btrim(body)) between 1 and 1000),
  created_at timestamptz not null default now(),
  foreign key (tenant_id, order_id) references public.orders (tenant_id, id)
);
select app.make_append_only('public.order_notes');

create table public.order_cancellations (
  tenant_id uuid not null references public.tenants(id) on delete restrict,
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null unique,
  kind text not null check (kind in ('before_payment','after_payment','operational','customer_request','payment_failure')),
  reason_code text,
  reason_text text check (reason_text is null or length(reason_text) <= 500),
  requested_by uuid,
  decided_by uuid,
  refund_policy_applied text not null default 'none' check (refund_policy_applied in ('full','partial','none')),
  refund_id uuid,                                  -- chave estrangeira entra na 0008
  created_at timestamptz not null default now(),
  foreign key (tenant_id, order_id) references public.orders (tenant_id, id)
);

create table public.order_sequences (
  tenant_id uuid not null references public.tenants(id) on delete restrict,
  branch_id uuid not null,
  local_date date not null,
  last_number int not null default 0,
  primary key (branch_id, local_date),
  foreign key (tenant_id, branch_id) references public.branches (tenant_id, id)
);

-- Próximo número de exibição: incremento atômico, sem repetir com atendimentos simultâneos.
create function app.next_display_number(p_tenant uuid, p_branch uuid, p_date date) returns int
language sql security definer set search_path = '' as $$
  insert into public.order_sequences (tenant_id, branch_id, local_date, last_number)
  values (p_tenant, p_branch, p_date, 1)
  on conflict (branch_id, local_date) do update set last_number = public.order_sequences.last_number + 1
  returning last_number
$$;

-- ───────────── travas de integridade ─────────────
create function app.guard_orders() returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' then perform app.fail('order_delete_forbidden'); end if;
  if new.tenant_id <> old.tenant_id or new.id <> old.id or new.branch_id <> old.branch_id
     or new.channel <> old.channel or new.modality <> old.modality or new.display_number <> old.display_number
     or new.local_date <> old.local_date or new.payment_reference <> old.payment_reference
     or new.public_token <> old.public_token or new.created_at <> old.created_at then
    perform app.fail('order_identity_immutable');
  end if;
  if new.subtotal_cents <> old.subtotal_cents or new.discount_cents <> old.discount_cents
     or new.delivery_fee_cents <> old.delivery_fee_cents or new.total_cents <> old.total_cents then
    perform app.fail('order_amounts_immutable');                                              -- I7 e I8
  end if;
  if new.status is distinct from old.status and not app.is_internal() then
    perform app.fail('status_change_via_function_only');                                      -- I1
  end if;
  if (new.customer_snapshot is distinct from old.customer_snapshot or new.address_snapshot is distinct from old.address_snapshot
      or new.notes is distinct from old.notes) and not app.is_internal() then
    perform app.fail('order_snapshot_immutable');
  end if;
  return new;
end $$;
create trigger orders_guard before update or delete on public.orders for each row execute function app.guard_orders();

-- I8: itens e opções só nascem junto do pedido (ainda aguardando pagamento) e nunca mudam.
create function app.guard_order_lines() returns trigger language plpgsql security definer set search_path = '' as $$
declare v_status text;
begin
  if tg_op <> 'INSERT' then perform app.fail('order_lines_immutable'); end if;
  if tg_table_name = 'order_items' then
    select o.status into v_status from public.orders o where o.tenant_id = new.tenant_id and o.id = new.order_id;
  else
    select o.status into v_status from public.order_items i join public.orders o on o.tenant_id = i.tenant_id and o.id = i.order_id
     where i.tenant_id = new.tenant_id and i.id = new.order_item_id;
  end if;
  if v_status is distinct from 'pending_payment' then perform app.fail('order_lines_frozen'); end if;
  return new;
end $$;
create trigger order_items_guard before insert or update or delete on public.order_items for each row execute function app.guard_order_lines();
create trigger order_item_options_guard before insert or update or delete on public.order_item_options for each row execute function app.guard_order_lines();
create trigger order_cancellations_no_delete before delete on public.order_cancellations for each row execute function app.block_mutation();

-- ───────────── tabela de transições ─────────────
create table app.order_transition_rules (
  from_status text not null,
  to_status text not null,
  modality text not null default 'any' check (modality in ('any','delivery','pickup','dine_in')),
  permission text,
  system_only boolean not null default false,
  reason_required boolean not null default false,
  code text not null,
  primary key (from_status, to_status, modality)
);
insert into app.order_transition_rules (from_status, to_status, modality, permission, system_only, reason_required, code) values
 ('pending_payment','paid',            'any',      null,                true,  false, 'T2'),
 ('paid',           'confirmed',       'any',      'orders.confirm',    false, false, 'T3'),
 ('confirmed',      'preparing',       'any',      'kitchen.update',    false, false, 'T4'),
 ('preparing',      'ready',           'any',      'kitchen.update',    false, false, 'T5'),
 ('ready',          'out_for_delivery','delivery', null,                true,  false, 'T6'),
 ('out_for_delivery','completed',      'delivery', null,                true,  false, 'T7'),
 ('ready',          'completed',       'pickup',   'orders.update',     false, false, 'T8'),
 ('ready',          'completed',       'dine_in',  'orders.update',     false, false, 'T8'),
 ('out_for_delivery','ready',          'delivery', null,                true,  false, 'T9'),
 ('pending_payment','cancelled',       'any',      'orders.cancel',     false, false, 'T10a'),
 ('paid',           'cancelled',       'any',      'orders.cancel',     false, false, 'T10b'),
 ('confirmed',      'cancelled',       'any',      'orders.cancel',     false, false, 'T10c'),
 ('preparing',      'cancelled',       'any',      'orders.cancel_late',false, true,  'T10d'),
 ('ready',          'cancelled',       'any',      'orders.cancel_late',false, true,  'T10e'),
 ('out_for_delivery','cancelled',      'delivery', null,                true,  true,  'T10f');

-- ───────────── a transição (único caminho para mudar o status) ─────────────
create function app.order_transition(p_tenant uuid, p_order uuid, p_to text, p_actor_type text, p_actor uuid, p_reason text default null)
returns public.orders language plpgsql security definer set search_path = '' as $$
declare o public.orders; r app.order_transition_rules; s public.tenant_settings; v_from text;
begin
  select * into o from public.orders where tenant_id = p_tenant and id = p_order for update;
  if not found then perform app.fail('order_not_found'); end if;
  v_from := o.status;
  select * into r from app.order_transition_rules t
   where t.from_status = o.status and t.to_status = p_to and t.modality in ('any', o.modality)
   order by (t.modality = 'any') limit 1;
  if not found then
    perform app.fail('invalid_transition', jsonb_build_object('from', o.status, 'to', p_to, 'modality', o.modality));
  end if;
  if r.reason_required and length(btrim(coalesce(p_reason, ''))) < 3 then perform app.fail('reason_required'); end if;
  select * into s from public.tenant_settings where tenant_id = p_tenant;
  update public.orders set
      status = p_to,
      paid_at = case when p_to = 'paid' then now() else paid_at end,
      confirmed_at = case when p_to = 'confirmed' then now() else confirmed_at end,
      preparing_at = case when p_to = 'preparing' then now() else preparing_at end,
      ready_at = case when p_to = 'ready' and ready_at is null then now() else ready_at end,
      out_for_delivery_at = case when p_to = 'out_for_delivery' then now() when p_to = 'ready' then null else out_for_delivery_at end,
      completed_at = case when p_to = 'completed' then now() else completed_at end,
      cancelled_at = case when p_to = 'cancelled' then now() else cancelled_at end,
      promised_at = case when p_to = 'confirmed'
                         then now() + make_interval(mins => s.prep_time_min + case when o.modality = 'delivery' then s.delivery_time_min else 0 end)
                         else promised_at end
   where tenant_id = p_tenant and id = p_order and status = v_from
   returning * into o;
  if not found then perform app.fail('concurrent_modification'); end if;
  insert into public.order_status_history (tenant_id, order_id, from_status, to_status, actor_type, actor_id, reason)
  values (p_tenant, p_order, v_from, p_to, p_actor_type, p_actor, p_reason);
  perform app.run_hooks('order.' || p_to, p_tenant, p_order);
  select * into o from public.orders where tenant_id = p_tenant and id = p_order;
  return o;
end $$;

-- Aceite automático (decisão A7): pago e aceite automático ligado → confirma na mesma transação.
create function app.hook_auto_accept(p_tenant uuid, p_order uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if (select s.accept_mode from public.tenant_settings s where s.tenant_id = p_tenant) = 'auto' then
    perform app.order_transition(p_tenant, p_order, 'confirmed', 'system', null, 'aceite automático');
  end if;
end $$;
insert into app.hooks (event, seq, fn) values ('order.paid', 10, 'app.hook_auto_accept(uuid, uuid)'::regprocedure::regproc);

-- Transições feitas por pessoas (cancelar tem função própria, com reembolso).
create function public.transition_order(p_tenant uuid, p_order uuid, p_to text, p_reason text default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare o public.orders; r app.order_transition_rules;
begin
  select * into o from public.orders where tenant_id = p_tenant and id = p_order for update;
  if not found then perform app.fail('order_not_found'); end if;
  if p_to = 'cancelled' then perform app.fail('use_cancel_order'); end if;
  select * into r from app.order_transition_rules t
   where t.from_status = o.status and t.to_status = p_to and t.modality in ('any', o.modality)
   order by (t.modality = 'any') limit 1;
  if not found then
    perform app.fail('invalid_transition', jsonb_build_object('from', o.status, 'to', p_to, 'modality', o.modality));
  end if;
  if r.system_only then perform app.fail('system_only_transition'); end if;
  if not app.can_write(p_tenant, o.branch_id, r.permission) then perform app.fail('forbidden'); end if;
  o := app.order_transition(p_tenant, p_order, p_to, 'user', auth.uid(), p_reason);
  return jsonb_build_object('order_id', o.id, 'status', o.status, 'display_number', o.display_number);
end $$;

create function public.add_order_note(p_tenant uuid, p_order uuid, p_body text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare v_branch uuid; v_id uuid;
begin
  select o.branch_id into v_branch from public.orders o where o.tenant_id = p_tenant and o.id = p_order;
  if not found then perform app.fail('order_not_found'); end if;
  if not app.can_write(p_tenant, v_branch, 'orders.notes') then perform app.fail('forbidden'); end if;
  insert into public.order_notes (tenant_id, order_id, author_id, body) values (p_tenant, p_order, auth.uid(), p_body) returning id into v_id;
  return v_id;
end $$;

-- Alertas derivados (atraso não é estado): aceite vencido e pedido atrasado.
create function public.order_alerts(p_tenant uuid, p_branch uuid default null) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare s public.tenant_settings;
begin
  if not app.has_permission(p_tenant, p_branch, 'orders.read') then perform app.fail('forbidden'); end if;
  select * into s from public.tenant_settings where tenant_id = p_tenant;
  return coalesce((
    select jsonb_agg(a order by (a->>'since')) from (
      select jsonb_build_object('type', 'accept_overdue', 'order_id', o.id, 'display_number', o.display_number,
                                'since', o.paid_at + make_interval(mins => s.accept_timeout_minutes)) a
        from public.orders o
       where o.tenant_id = p_tenant and (p_branch is null or o.branch_id = p_branch) and o.status = 'paid'
         and s.accept_mode = 'manual' and o.paid_at + make_interval(mins => s.accept_timeout_minutes) < now()
      union all
      select jsonb_build_object('type', 'late', 'order_id', o.id, 'display_number', o.display_number,
                                'since', o.promised_at + make_interval(mins => s.late_threshold_min))
        from public.orders o
       where o.tenant_id = p_tenant and (p_branch is null or o.branch_id = p_branch)
         and o.status in ('confirmed','preparing','ready','out_for_delivery')
         and o.promised_at + make_interval(mins => s.late_threshold_min) < now()
    ) x), '[]'::jsonb);
end $$;

-- Eliminação de cliente (LGPD) agora também limpa os dados pessoais copiados nos pedidos.
create or replace function public.anonymize_customer(p_tenant uuid, p_customer uuid, p_request uuid default null) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not app.can_write(p_tenant, null, 'customers.anonymize') then perform app.fail('forbidden'); end if;
  if not exists (select 1 from public.customers where tenant_id = p_tenant and id = p_customer) then perform app.fail('customer_not_found'); end if;
  update public.customers
     set name = 'Cliente anonimizado', phone = null, email = null, anonymized_at = coalesce(anonymized_at, now())
   where tenant_id = p_tenant and id = p_customer;
  delete from public.customer_addresses where tenant_id = p_tenant and customer_id = p_customer;
  delete from public.customer_preferences where tenant_id = p_tenant and customer_id = p_customer;
  update public.customer_consents set revoked_at = now() where tenant_id = p_tenant and customer_id = p_customer and revoked_at is null;
  update public.orders
     set customer_snapshot = jsonb_build_object('anonymized', true),
         address_snapshot = case when address_snapshot is null then null else jsonb_build_object('anonymized', true) end,
         notes = null
   where tenant_id = p_tenant and customer_id = p_customer;
  update public.data_subject_requests
     set status = 'done', closed_at = now(), handled_by = auth.uid()
   where tenant_id = p_tenant and customer_id = p_customer and type = 'deletion' and status in ('open','in_progress')
     and (p_request is null or id = p_request);
  perform app.audit(p_tenant, 'customer_anonymized', 'customers', p_customer::text);
end $$;

-- ───────────── RLS ─────────────
create function app.can_read_order(p_tenant uuid, p_order uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.orders o
                  where o.tenant_id = p_tenant and o.id = p_order and app.has_permission(o.tenant_id, o.branch_id, 'orders.read'))
$$;

alter table public.orders enable row level security;
alter table public.order_items enable row level security;
alter table public.order_item_options enable row level security;
alter table public.order_status_history enable row level security;
alter table public.order_notes enable row level security;
alter table public.order_cancellations enable row level security;
alter table public.order_sequences enable row level security;

create policy orders_read on public.orders for select to authenticated using (app.has_permission(tenant_id, branch_id, 'orders.read'));
create policy order_items_read on public.order_items for select to authenticated using (app.can_read_order(tenant_id, order_id));
create policy order_item_options_read on public.order_item_options for select to authenticated
  using (exists (select 1 from public.order_items i where i.tenant_id = order_item_options.tenant_id and i.id = order_item_id
                   and app.can_read_order(i.tenant_id, i.order_id)));
create policy order_status_history_read on public.order_status_history for select to authenticated using (app.can_read_order(tenant_id, order_id));
create policy order_notes_read on public.order_notes for select to authenticated using (app.can_read_order(tenant_id, order_id));
create policy order_cancellations_read on public.order_cancellations for select to authenticated using (app.can_read_order(tenant_id, order_id));

create trigger orders_audit after insert on public.orders for each row execute function app.audit_row_masked();

grant execute on function app.can_read_order(uuid, uuid) to authenticated;
grant select on public.orders, public.order_items, public.order_item_options, public.order_status_history,
  public.order_notes, public.order_cancellations to authenticated;
grant execute on function public.transition_order(uuid, uuid, text, text), public.add_order_note(uuid, uuid, text),
  public.order_alerts(uuid, uuid) to authenticated;
