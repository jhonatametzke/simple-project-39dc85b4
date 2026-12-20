-- MarmitaFlow · 0008 · pagamentos, reembolsos, criação do pedido e webhook (Fase 3)
-- Só um evento do provedor, já validado, aprova um pagamento. Nada vem da página de sucesso do checkout.
-- A verificação da assinatura acontece na Edge Function (precisa do segredo do provedor); o banco recebe
-- o evento já verificado por apply_provider_event, que só o service_role executa.
-- O provedor ainda não foi escolhido (decisão A1): o banco é neutro; o adaptador real vem depois.

-- ───────────── utilidades ─────────────
create function app.try_uuid(t text) returns uuid language plpgsql immutable as $$
begin return t::uuid; exception when invalid_text_representation then return null; end $$;
grant execute on function app.try_uuid(text) to anon, authenticated, service_role;

create function app.log_event(p_tenant uuid, p_level text, p_source text, p_type text, p_payload jsonb default '{}'::jsonb) returns void
language sql security definer set search_path = '' as $$
  insert into public.system_events (tenant_id, level, source, event_type, payload) values (p_tenant, p_level, p_source, p_type, p_payload)
$$;

-- ───────────── tabelas ─────────────
create table public.payment_provider_accounts (
  tenant_id uuid not null references public.tenants(id) on delete restrict,
  id uuid primary key default gen_random_uuid(),
  provider text not null check (provider ~ '^[a-z][a-z0-9_]{1,29}$'),
  mode text not null default 'sandbox' check (mode in ('sandbox','live')),
  external_account_id text,
  credentials_ref text check (credentials_ref is null or credentials_ref ~ '^(vault|secret|env):[A-Za-z0-9_./-]{1,200}$'),
  webhook_secret_ref text check (webhook_secret_ref is null or webhook_secret_ref ~ '^(vault|secret|env):[A-Za-z0-9_./-]{1,200}$'),
  methods_enabled text[] not null default array['pix','credit_card']
    check (methods_enabled <@ array['pix','credit_card','debit_card']::text[] and cardinality(methods_enabled) >= 1),
  status text not null default 'pending' check (status in ('pending','active','disabled')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (tenant_id, id)
);
create unique index payment_provider_accounts_one_active on public.payment_provider_accounts (tenant_id) where status = 'active';
create trigger payment_provider_accounts_updated before update on public.payment_provider_accounts for each row execute function app.set_updated_at();

create table public.payments (
  tenant_id uuid not null references public.tenants(id) on delete restrict,
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null,
  provider_account_id uuid not null,
  method text not null check (method in ('pix','credit_card','debit_card')),
  reference text not null unique,
  provider_payment_id text,
  amount_cents bigint not null check (amount_cents > 0),
  refunded_cents bigint not null default 0 check (refunded_cents >= 0),
  currency text not null default 'BRL' check (currency = 'BRL'),
  status text not null default 'pending' check (status in
    ('pending','approved','failed','expired','cancelled','partially_refunded','refunded')),
  expires_at timestamptz not null,
  approved_at timestamptz,
  late boolean not null default false,
  provider_fee_cents bigint not null default 0 check (provider_fee_cents >= 0),
  net_cents bigint,
  provider_data jsonb not null default '{}'::jsonb,      -- só para exibir (QR, código copia e cola); nunca segredos
  needs_provider_cancel boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (tenant_id, id),
  foreign key (tenant_id, order_id) references public.orders (tenant_id, id),
  foreign key (tenant_id, provider_account_id) references public.payment_provider_accounts (tenant_id, id),
  check (refunded_cents <= amount_cents),                                                    -- I12
  check ((status in ('approved','partially_refunded','refunded')) = (approved_at is not null)),
  check (status <> 'refunded' or refunded_cents = amount_cents),
  check (status <> 'partially_refunded' or (refunded_cents > 0 and refunded_cents < amount_cents))
);
create unique index payments_one_pending on public.payments (order_id) where status = 'pending';
create unique index payments_provider_id_uq on public.payments (provider_account_id, provider_payment_id) where provider_payment_id is not null;
create index payments_pending_expiry on public.payments (expires_at) where status = 'pending';
create trigger payments_updated before update on public.payments for each row execute function app.set_updated_at();

create function app.guard_payments() returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' then perform app.fail('payment_delete_forbidden'); end if;                -- I14
  if new.tenant_id <> old.tenant_id or new.order_id <> old.order_id or new.amount_cents <> old.amount_cents
     or new.reference <> old.reference or new.method <> old.method or new.provider_account_id <> old.provider_account_id then
    perform app.fail('payment_identity_immutable');
  end if;
  if (new.status is distinct from old.status or new.refunded_cents <> old.refunded_cents or new.late <> old.late
      or new.approved_at is distinct from old.approved_at) and not app.is_internal() then
    perform app.fail('payment_change_via_function_only');
  end if;
  return new;
end $$;
create trigger payments_guard before update or delete on public.payments for each row execute function app.guard_payments();

create table public.payment_attempts (
  tenant_id uuid not null references public.tenants(id) on delete restrict,
  id uuid primary key default gen_random_uuid(),
  payment_id uuid not null,
  attempt_no int not null check (attempt_no > 0),
  method text check (method in ('pix','credit_card','debit_card')),
  status text not null check (status in ('pending','approved','refused','expired','cancelled')),
  provider_attempt_id text,
  refusal_code text,
  card_brand text,
  card_last4 text check (card_last4 is null or card_last4 ~ '^\d{4}$'),          -- nunca o número do cartão
  created_at timestamptz not null default now(),
  unique (payment_id, attempt_no),
  foreign key (tenant_id, payment_id) references public.payments (tenant_id, id)
);

create table public.payment_events (
  id uuid primary key default gen_random_uuid(),
  provider text not null,
  external_event_id text not null,
  tenant_id uuid references public.tenants(id) on delete restrict,        -- vem do pagamento casado, nunca do corpo
  payment_id uuid references public.payments(id) on delete restrict,
  type text not null,
  payload jsonb not null default '{}'::jsonb,
  processing_status text not null default 'received' check (processing_status in ('received','applied','ignored','error')),
  received_at timestamptz not null default now(),
  processed_at timestamptz,
  error text,
  unique (provider, external_event_id)                                      -- I6
);
create index payment_events_payment on public.payment_events (payment_id);
create trigger payment_events_no_delete before delete on public.payment_events for each row execute function app.block_mutation();

create table public.refunds (
  tenant_id uuid not null references public.tenants(id) on delete restrict,
  id uuid primary key default gen_random_uuid(),
  payment_id uuid not null,
  order_id uuid not null,
  amount_cents bigint not null check (amount_cents > 0),
  status text not null default 'requested' check (status in ('requested','processing','completed','failed')),
  reason text not null check (length(btrim(reason)) >= 3),
  requested_by uuid references public.users(id) on delete restrict,
  provider_refund_id text,
  idempotency_key text not null unique,
  completed_at timestamptz,
  failed_at timestamptz,
  failure_reason text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (tenant_id, id),
  foreign key (tenant_id, payment_id) references public.payments (tenant_id, id),
  foreign key (tenant_id, order_id) references public.orders (tenant_id, id),
  check ((status = 'completed') = (completed_at is not null)),
  check ((status = 'failed') = (failed_at is not null))
);
create unique index refunds_provider_id_uq on public.refunds (payment_id, provider_refund_id) where provider_refund_id is not null;
create index refunds_payment on public.refunds (tenant_id, payment_id);
create trigger refunds_updated before update on public.refunds for each row execute function app.set_updated_at();
create trigger refunds_no_delete before delete on public.refunds for each row execute function app.block_mutation();

alter table public.order_cancellations
  add foreign key (tenant_id, refund_id) references public.refunds (tenant_id, id);

create function app.guard_refunds() returns trigger language plpgsql as $$
begin
  if tg_op = 'UPDATE' and (new.payment_id <> old.payment_id or new.order_id <> old.order_id or new.amount_cents <> old.amount_cents) then
    perform app.fail('refund_identity_immutable');
  end if;
  if not app.is_internal() then perform app.fail('refund_change_via_function_only'); end if;
  return new;
end $$;
create trigger refunds_guard before insert or update on public.refunds for each row execute function app.guard_refunds();

-- I12, segunda linha: a soma dos reembolsos ativos nunca passa do valor pago.
create function app.check_refund_sum() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if (select coalesce(sum(r.amount_cents), 0) from public.refunds r
       where r.payment_id = new.payment_id and r.status in ('requested','processing','completed'))
     > (select p.amount_cents from public.payments p where p.id = new.payment_id) then
    perform app.fail('refund_exceeds_paid');
  end if;
  return null;
end $$;
create trigger refunds_sum after insert or update on public.refunds for each row execute function app.check_refund_sum();

-- ───────────── cupom (a Fase 8 substitui esta função) ─────────────
create function app.coupon_discount(p_tenant uuid, p_code text, p_subtotal_cents bigint, p_channel text, p_customer uuid, p_lines jsonb)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  perform app.fail('coupon_invalid', jsonb_build_object('reason', 'coupons_not_available'));
  return null;
end $$;

-- ───────────── reembolso: pedido (R1) ─────────────
create function app.request_refund_core(p_tenant uuid, p_payment uuid, p_amount bigint, p_reason text, p_actor uuid, p_key text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare pay public.payments; v_reserved bigint; v_id uuid;
begin
  select * into pay from public.payments where tenant_id = p_tenant and id = p_payment for update;
  if not found then perform app.fail('payment_not_found'); end if;
  select r.id into v_id from public.refunds r where r.idempotency_key = p_key;
  if found then return v_id; end if;                                                   -- mesma chave: não duplica
  if pay.status not in ('approved','partially_refunded') then perform app.fail('payment_not_refundable', jsonb_build_object('status', pay.status)); end if;
  select coalesce(sum(r.amount_cents), 0) into v_reserved from public.refunds r
   where r.payment_id = p_payment and r.status in ('requested','processing','completed');
  if p_amount is null or p_amount <= 0 or v_reserved + p_amount > pay.amount_cents then
    perform app.fail('refund_exceeds_paid', jsonb_build_object('available_cents', pay.amount_cents - v_reserved));
  end if;
  insert into public.refunds (tenant_id, payment_id, order_id, amount_cents, reason, requested_by, idempotency_key)
  values (p_tenant, p_payment, pay.order_id, p_amount, p_reason, p_actor, p_key) returning id into v_id;
  return v_id;
end $$;

-- R3: reembolso concluído → atualiza o pagamento (P6, P7, P8).
create function app.complete_refund(p_refund uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare rf public.refunds; pay public.payments; v_new bigint;
begin
  select * into rf from public.refunds where id = p_refund;
  perform 1 from public.orders where tenant_id = rf.tenant_id and id = rf.order_id for update;
  select * into pay from public.payments where id = rf.payment_id for update;
  update public.refunds set status = 'completed', completed_at = now(), failed_at = null, failure_reason = null
   where id = p_refund and status in ('requested','processing') returning * into rf;
  if not found then return; end if;
  v_new := pay.refunded_cents + rf.amount_cents;
  update public.payments
     set refunded_cents = v_new,
         status = case when v_new >= pay.amount_cents then 'refunded' else 'partially_refunded' end
   where id = pay.id;
  perform app.run_hooks('refund.completed', rf.tenant_id, rf.id);
end $$;

-- ───────────── cancelamento (T10a a T10f) ─────────────
create function app.cancel_order_core(p_tenant uuid, p_order uuid, p_kind text, p_reason_code text, p_reason_text text,
                                      p_actor_type text, p_actor uuid, p_policy text, p_partial_cents bigint default null,
                                      p_payment_end text default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare o public.orders; pay public.payments; v_refund uuid; v_amount bigint := 0; v_policy text := 'none'; v_reserved bigint;
begin
  select * into o from public.orders where tenant_id = p_tenant and id = p_order for update;
  if not found then perform app.fail('order_not_found'); end if;
  select * into pay from public.payments where tenant_id = p_tenant and order_id = p_order order by created_at desc limit 1 for update;
  if p_policy not in ('full','partial','none') then perform app.fail('invalid_refund_policy'); end if;

  if o.status = 'pending_payment' then
    if found and pay.status = 'pending' then                                          -- P3, P4 ou P5
      update public.payments
         set status = coalesce(p_payment_end, case when p_kind = 'payment_failure' then 'failed' else 'cancelled' end),
             needs_provider_cancel = coalesce(p_payment_end, case when p_kind = 'payment_failure' then 'failed' else 'cancelled' end) <> 'failed'
       where id = pay.id;
    end if;
  elsif o.status in ('paid','confirmed','preparing','ready','out_for_delivery') then
    if pay.id is null or pay.status not in ('approved','partially_refunded') then perform app.fail('payment_not_approved'); end if;
    if o.status in ('paid','confirmed') and p_policy <> 'full' then perform app.fail('full_refund_required'); end if;   -- decisão A8
    select coalesce(sum(r.amount_cents), 0) into v_reserved from public.refunds r
     where r.payment_id = pay.id and r.status in ('requested','processing','completed');
    if p_policy = 'full' then
      v_amount := pay.amount_cents - v_reserved;
      if v_amount <= 0 then perform app.fail('refund_exceeds_paid'); end if;
    elsif p_policy = 'partial' then
      if p_partial_cents is null or p_partial_cents <= 0 or p_partial_cents >= pay.amount_cents - v_reserved then
        perform app.fail('invalid_partial_amount', jsonb_build_object('max_exclusive_cents', pay.amount_cents - v_reserved));
      end if;
      v_amount := p_partial_cents;
    end if;
    if v_amount > 0 then
      v_refund := app.request_refund_core(p_tenant, pay.id, v_amount,
                    'Cancelamento do pedido ' || o.display_number || ': ' || coalesce(nullif(btrim(p_reason_text), ''), p_reason_code, 'sem motivo'),
                    p_actor, 'cancel:' || p_order::text);
      v_policy := p_policy;
    end if;
  else
    perform app.fail('invalid_transition', jsonb_build_object('from', o.status, 'to', 'cancelled'));
  end if;

  perform app.order_transition(p_tenant, p_order, 'cancelled', p_actor_type, p_actor, coalesce(nullif(btrim(p_reason_text), ''), p_reason_code));
  insert into public.order_cancellations (tenant_id, order_id, kind, reason_code, reason_text, requested_by, decided_by, refund_policy_applied, refund_id)
  values (p_tenant, p_order, p_kind, p_reason_code, p_reason_text, case when p_actor_type = 'customer' then null else p_actor end, p_actor, v_policy, v_refund);
  return jsonb_build_object('order_id', p_order, 'status', 'cancelled', 'refund_id', v_refund, 'refund_cents', v_amount, 'policy', v_policy);
end $$;

-- ───────────── criação do pedido (T1) e do pagamento (P1) ─────────────
create function app.order_result(p_order uuid, p_replay boolean) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'order_id', o.id, 'display_number', o.display_number, 'status', o.status, 'public_token', o.public_token,
    'subtotal_cents', o.subtotal_cents, 'discount_cents', o.discount_cents, 'delivery_fee_cents', o.delivery_fee_cents,
    'total_cents', o.total_cents, 'idempotent_replay', p_replay,
    'payment', (select jsonb_build_object('id', p.id, 'reference', p.reference, 'method', p.method, 'status', p.status,
                                          'amount_cents', p.amount_cents, 'expires_at', p.expires_at,
                                          'provider', a.provider, 'provider_account_id', a.id, 'provider_data', p.provider_data)
                  from public.payments p join public.payment_provider_accounts a on a.tenant_id = p.tenant_id and a.id = p.provider_account_id
                 where p.tenant_id = o.tenant_id and p.order_id = o.id order by p.created_at desc limit 1))
  from public.orders o where o.id = p_order
$$;

create function app.create_order_core(p_tenant uuid, p_in jsonb, p_channel text, p_attended_by uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  s public.tenant_settings; v_tz text; v_token text; v_existing uuid;
  v_branch uuid; v_modality text; v_method text; v_acct public.payment_provider_accounts;
  it jsonb; v_pid uuid; v_qty int; v_price bigint; v_pname text; v_orderable text;
  v_opt record; v_grp record; v_oid_txt text; v_oid uuid; v_sel jsonb; v_opts_total bigint;
  v_subtotal bigint := 0; v_lines jsonb := '[]'::jsonb; v_line jsonb; v_pids uuid[] := '{}';
  v_name text; v_phone text; v_email text; v_customer uuid; v_cust jsonb := p_in -> 'customer';
  v_addr jsonb := p_in -> 'address'; v_addr_snap jsonb; v_quote jsonb; v_fee bigint := 0; f text;
  v_cd jsonb; v_discount bigint := 0; v_coupon uuid; v_total bigint; v_expected bigint;
  v_local date; v_number int; v_order public.orders; v_item_id uuid; v_notes text;
begin
  if coalesce(jsonb_typeof(p_in), '') <> 'object' then perform app.fail('invalid_payload'); end if;
  v_token := nullif(btrim(p_in ->> 'checkout_token'), '');
  if v_token is not null then                                                           -- idempotência
    select o.id into v_existing from public.orders o where o.tenant_id = p_tenant and o.checkout_token = v_token;
    if found then return app.order_result(v_existing, true); end if;
  end if;

  select * into s from public.tenant_settings where tenant_id = p_tenant;
  select t.timezone into v_tz from public.tenants t where t.id = p_tenant;
  if p_channel = 'storefront' then
    if not app.store_visible(p_tenant) then perform app.fail('store_unavailable'); end if;
  elsif not app.tenant_writable(p_tenant) then perform app.fail('store_unavailable');
  end if;

  select b.id into v_branch from public.branches b
   where b.tenant_id = p_tenant and b.is_active
     and (b.id = app.try_uuid(p_in ->> 'branch_id') or (nullif(p_in ->> 'branch_id', '') is null and b.is_default));
  if v_branch is null then perform app.fail('branch_not_found'); end if;
  if p_attended_by is not null and not app.can_write(p_tenant, v_branch, 'orders.create') then perform app.fail('forbidden'); end if;

  v_modality := p_in ->> 'modality';
  if v_modality is null or v_modality not in ('delivery','pickup','dine_in') then perform app.fail('invalid_modality'); end if;
  if v_modality = 'dine_in' and p_channel <> 'counter' then perform app.fail('invalid_modality'); end if;
  if not (v_modality = any (s.modalities_enabled)) then perform app.fail('modality_not_enabled', jsonb_build_object('modality', v_modality)); end if;
  if p_channel = 'storefront' and not app.is_open(p_tenant, v_branch, now()) then perform app.fail('store_closed'); end if;   -- T1: loja aberta

  v_method := coalesce(nullif(p_in ->> 'payment_method', ''), 'pix');
  select * into v_acct from public.payment_provider_accounts a where a.tenant_id = p_tenant and a.status = 'active';
  if not found then perform app.fail('payments_not_configured'); end if;
  if not (v_method = any (s.payment_methods_enabled) and v_method = any (v_acct.methods_enabled)) then
    perform app.fail('method_not_enabled', jsonb_build_object('method', v_method));
  end if;

  -- itens: revalidação completa no servidor, preço recalculado
  if coalesce(jsonb_typeof(p_in -> 'items'), '') <> 'array' or jsonb_array_length(p_in -> 'items') = 0 then perform app.fail('empty_cart'); end if;
  if jsonb_array_length(p_in -> 'items') > 40 then perform app.fail('too_many_items'); end if;
  for it in select e from jsonb_array_elements(p_in -> 'items') e loop
    if coalesce(jsonb_typeof(it), '') <> 'object' or (it ->> 'quantity') is null or (it ->> 'quantity') !~ '^\d{1,3}$'
       or (it ->> 'quantity')::int not between 1 and 50 then perform app.fail('invalid_quantity'); end if;
    v_qty := (it ->> 'quantity')::int;
    v_pid := app.try_uuid(it ->> 'product_id');
    v_orderable := case when v_pid is null then 'product_not_found' else app.product_orderable(p_tenant, v_pid, v_branch, now()) end;
    if v_orderable <> 'ok' then perform app.fail('product_unavailable', jsonb_build_object('product_id', it ->> 'product_id', 'reason', v_orderable)); end if;
    v_price := app.current_price(p_tenant, v_pid, v_branch, now());
    if v_price is null then perform app.fail('product_unavailable', jsonb_build_object('product_id', v_pid, 'reason', 'no_price')); end if;
    select p.name into v_pname from public.products p where p.tenant_id = p_tenant and p.id = v_pid;
    if length(coalesce(it ->> 'notes', '')) > 200 then perform app.fail('invalid_notes'); end if;

    v_sel := '[]'::jsonb; v_opts_total := 0;
    if jsonb_typeof(it -> 'options') = 'array' then
      for v_oid_txt in select jsonb_array_elements_text(it -> 'options') loop
        v_oid := app.try_uuid(v_oid_txt);
        select o.id, o.name, o.price_delta_cents, o.is_available, g.id as group_id, g.name as group_name into v_opt
          from public.product_options o
          join public.product_option_groups g on g.tenant_id = o.tenant_id and g.id = o.group_id
         where o.tenant_id = p_tenant and o.id = v_oid and g.product_id = v_pid;
        if not found then perform app.fail('option_invalid', jsonb_build_object('option_id', v_oid_txt)); end if;
        if not v_opt.is_available then perform app.fail('option_unavailable', jsonb_build_object('option_id', v_opt.id, 'name', v_opt.name)); end if;
        if v_sel @> jsonb_build_array(jsonb_build_object('id', v_opt.id)) then perform app.fail('option_duplicate', jsonb_build_object('option_id', v_opt.id)); end if;
        v_sel := v_sel || jsonb_build_object('id', v_opt.id, 'group_id', v_opt.group_id, 'group', v_opt.group_name,
                                             'name', v_opt.name, 'delta', v_opt.price_delta_cents);
        v_opts_total := v_opts_total + v_opt.price_delta_cents;
      end loop;
    end if;
    for v_grp in select g.id, g.name, g.min_choices, g.max_choices,
                        (select count(*) from jsonb_array_elements(v_sel) e where (e ->> 'group_id')::uuid = g.id) as n
                   from public.product_option_groups g where g.tenant_id = p_tenant and g.product_id = v_pid loop
      if v_grp.n < v_grp.min_choices then
        perform app.fail('option_group_min', jsonb_build_object('group_id', v_grp.id, 'group', v_grp.name, 'min', v_grp.min_choices, 'selected', v_grp.n));
      elsif v_grp.n > v_grp.max_choices then
        perform app.fail('option_group_max', jsonb_build_object('group_id', v_grp.id, 'group', v_grp.name, 'max', v_grp.max_choices, 'selected', v_grp.n));
      end if;
    end loop;
    v_lines := v_lines || jsonb_build_object('product_id', v_pid, 'name', v_pname, 'unit', v_price, 'opts_total', v_opts_total,
                 'qty', v_qty, 'line', (v_price + v_opts_total) * v_qty, 'notes', nullif(btrim(it ->> 'notes'), ''), 'options', v_sel);
    v_subtotal := v_subtotal + (v_price + v_opts_total) * v_qty;
    v_pids := v_pids || v_pid;
  end loop;

  -- cliente
  if coalesce(jsonb_typeof(v_cust), '') <> 'object' then perform app.fail('invalid_customer'); end if;
  v_name := btrim(v_cust ->> 'name');
  if v_name is null or length(v_name) not between 2 and 120 then perform app.fail('invalid_customer'); end if;
  v_phone := app.normalize_phone(v_cust ->> 'phone');
  if v_phone is null or v_phone !~ '^\d{10,15}$' then perform app.fail('invalid_phone'); end if;
  v_email := nullif(lower(btrim(v_cust ->> 'email')), '');
  if v_email is not null and v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then perform app.fail('invalid_email'); end if;
  v_notes := nullif(btrim(p_in ->> 'notes'), '');
  if length(coalesce(v_notes, '')) > 500 then perform app.fail('invalid_notes'); end if;

  -- entrega: região, taxa e pedido mínimo da região
  if v_modality = 'delivery' then
    if coalesce(jsonb_typeof(v_addr), '') <> 'object' then perform app.fail('invalid_address', jsonb_build_object('field', 'address')); end if;
    foreach f in array array['street','district','city','state'] loop
      if nullif(btrim(v_addr ->> f), '') is null then perform app.fail('invalid_address', jsonb_build_object('field', f)); end if;
    end loop;
    if upper(btrim(v_addr ->> 'state')) !~ '^[A-Z]{2}$' then perform app.fail('invalid_address', jsonb_build_object('field', 'state')); end if;
    v_quote := app.delivery_quote(p_tenant, v_branch, v_addr ->> 'district', v_subtotal, now());
    if not (v_quote ->> 'deliverable')::boolean then perform app.fail('delivery_unavailable', v_quote); end if;
    v_fee := (v_quote ->> 'fee_cents')::bigint;
    v_addr_snap := jsonb_build_object('street', btrim(v_addr ->> 'street'), 'number', nullif(btrim(v_addr ->> 'number'), ''),
      'complement', nullif(btrim(v_addr ->> 'complement'), ''), 'district', btrim(v_addr ->> 'district'),
      'city', btrim(v_addr ->> 'city'), 'state', upper(btrim(v_addr ->> 'state')),
      'postal_code', nullif(regexp_replace(coalesce(v_addr ->> 'postal_code', ''), '\D', '', 'g'), ''),
      'reference', nullif(btrim(v_addr ->> 'reference'), ''), 'zone_id', v_quote ->> 'zone_id', 'zone', v_quote ->> 'zone');
  end if;
  if v_subtotal < s.min_order_cents then perform app.fail('below_minimum', jsonb_build_object('min_order_cents', s.min_order_cents)); end if;

  -- cliente existente é reaproveitado sem ser alterado (quem digita um telefone não edita o cadastro de outra pessoa)
  insert into public.customers (tenant_id, name, phone, email) values (p_tenant, v_name, v_phone, v_email)
  on conflict (tenant_id, phone) where phone is not null do nothing returning id into v_customer;
  if v_customer is null then select c.id into v_customer from public.customers c where c.tenant_id = p_tenant and c.phone = v_phone; end if;
  if (select count(*) from public.orders o where o.tenant_id = p_tenant and o.customer_id = v_customer and o.status = 'pending_payment') >= 3 then
    perform app.fail('too_many_pending_orders');
  end if;

  -- cupom
  if nullif(btrim(p_in ->> 'coupon_code'), '') is not null then
    v_cd := app.coupon_discount(p_tenant, btrim(p_in ->> 'coupon_code'), v_subtotal, p_channel, v_customer, v_lines);
    v_coupon := (v_cd ->> 'coupon_id')::uuid; v_discount := (v_cd ->> 'discount_cents')::bigint;
  end if;
  v_total := v_subtotal - v_discount + v_fee;
  if v_total <= 0 then perform app.fail('invalid_total'); end if;
  if nullif(p_in ->> 'expected_total_cents', '') is not null then                      -- preço mudou com o carrinho aberto
    if (p_in ->> 'expected_total_cents') !~ '^\d{1,12}$' then perform app.fail('invalid_payload'); end if;
    v_expected := (p_in ->> 'expected_total_cents')::bigint;
    if v_expected <> v_total then
      perform app.fail('price_changed', jsonb_build_object('total_cents', v_total, 'subtotal_cents', v_subtotal,
                                                           'delivery_fee_cents', v_fee, 'expected_total_cents', v_expected));
    end if;
  end if;

  insert into public.customer_consents (tenant_id, customer_id, purpose, source, policy_version)
  values (p_tenant, v_customer, 'order_processing', case when p_channel = 'storefront' then 'storefront' else 'staff' end, p_in ->> 'policy_version')
  on conflict (customer_id, purpose) where revoked_at is null do nothing;
  if (p_in #>> '{consent,marketing}') = 'true' then
    insert into public.customer_consents (tenant_id, customer_id, purpose, source, policy_version)
    values (p_tenant, v_customer, 'marketing', case when p_channel = 'storefront' then 'storefront' else 'staff' end, p_in ->> 'policy_version')
    on conflict (customer_id, purpose) where revoked_at is null do nothing;
  end if;
  if (p_in #>> '{consent,whatsapp}') = 'true' then                       -- aviso automático do pedido por WhatsApp (Fase 6)
    insert into public.customer_consents (tenant_id, customer_id, purpose, source, policy_version)
    values (p_tenant, v_customer, 'whatsapp', case when p_channel = 'storefront' then 'storefront' else 'staff' end, p_in ->> 'policy_version')
    on conflict (customer_id, purpose) where revoked_at is null do nothing;
  end if;

  v_local := (now() at time zone v_tz)::date;
  begin
    v_number := app.next_display_number(p_tenant, v_branch, v_local);
    insert into public.orders (tenant_id, branch_id, display_number, local_date, channel, modality, customer_id, customer_snapshot,
                               address_snapshot, subtotal_cents, discount_cents, delivery_fee_cents, total_cents, coupon_id,
                               payment_reference, public_token, checkout_token, attended_by, notes)
    values (p_tenant, v_branch, v_number, v_local, p_channel, v_modality, v_customer,
            jsonb_build_object('name', v_name, 'phone', v_phone, 'email', v_email),
            v_addr_snap, v_subtotal, v_discount, v_fee, v_total, v_coupon,
            'MF-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 20)),
            replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', ''),
            v_token, p_attended_by, v_notes)
    returning * into v_order;
  exception when unique_violation then
    select o.id into v_existing from public.orders o where o.tenant_id = p_tenant and o.checkout_token = v_token;
    if found then return app.order_result(v_existing, true); end if;
    raise;
  end;

  for v_line in select e from jsonb_array_elements(v_lines) e loop
    insert into public.order_items (tenant_id, order_id, product_id, name_snapshot, unit_price_cents, options_total_cents, quantity, line_total_cents, notes)
    values (p_tenant, v_order.id, (v_line ->> 'product_id')::uuid, v_line ->> 'name', (v_line ->> 'unit')::bigint,
            (v_line ->> 'opts_total')::bigint, (v_line ->> 'qty')::int, (v_line ->> 'line')::bigint, v_line ->> 'notes')
    returning id into v_item_id;
    insert into public.order_item_options (tenant_id, order_item_id, option_id, group_name_snapshot, option_name_snapshot, price_delta_cents)
    select p_tenant, v_item_id, (o ->> 'id')::uuid, o ->> 'group', o ->> 'name', (o ->> 'delta')::bigint
      from jsonb_array_elements(v_line -> 'options') o;
  end loop;

  insert into public.order_status_history (tenant_id, order_id, from_status, to_status, actor_type, actor_id)
  values (p_tenant, v_order.id, null, 'pending_payment', case when p_channel = 'storefront' then 'customer' else 'user' end, p_attended_by);
  insert into public.payments (tenant_id, order_id, provider_account_id, method, reference, amount_cents, expires_at)   -- P1
  values (p_tenant, v_order.id, v_acct.id, v_method, v_order.payment_reference, v_total, now() + make_interval(mins => s.payment_timeout_minutes));
  perform app.run_hooks('order.created', p_tenant, v_order.id);
  return app.order_result(v_order.id, false);
end $$;

create function public.create_order(p_slug text, p_in jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_t uuid := app.tenant_by_slug(p_slug);
begin
  if v_t is null then perform app.fail('store_unavailable'); end if;
  return app.create_order_core(v_t, p_in, 'storefront', null);
end $$;

create function public.create_order_staff(p_tenant uuid, p_channel text, p_in jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  if p_channel not in ('counter','whatsapp') then perform app.fail('invalid_channel'); end if;
  if auth.uid() is null or not app.can_write(p_tenant, null, 'orders.create') then perform app.fail('forbidden'); end if;
  return app.create_order_core(p_tenant, p_in, p_channel, auth.uid());
end $$;

-- ───────────── cancelar e reembolsar ─────────────
create function public.cancel_order(p_tenant uuid, p_order uuid, p_reason_code text, p_reason_text text default null,
                                    p_refund_policy text default 'full', p_partial_cents bigint default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare o public.orders; v_perm text; v_kind text;
begin
  select * into o from public.orders where tenant_id = p_tenant and id = p_order for update;
  if not found then perform app.fail('order_not_found'); end if;
  if o.status = 'out_for_delivery' then perform app.fail('cancel_via_delivery'); end if;                   -- T10f só pela entrega
  v_perm := case when o.status in ('preparing','ready') then 'orders.cancel_late' else 'orders.cancel' end;
  if not app.can_write(p_tenant, o.branch_id, v_perm) then perform app.fail('forbidden'); end if;
  if v_perm = 'orders.cancel_late' and length(btrim(coalesce(p_reason_text, p_reason_code, ''))) < 3 then perform app.fail('reason_required'); end if;
  v_kind := case o.status when 'pending_payment' then 'before_payment' when 'paid' then 'after_payment' when 'confirmed' then 'after_payment' else 'operational' end;
  return app.cancel_order_core(p_tenant, p_order, v_kind, p_reason_code, p_reason_text, 'user', auth.uid(), p_refund_policy, p_partial_cents);
end $$;

-- O cliente cancela pelo link do pedido até a confirmação (decisão A8: reembolso total).
create function public.customer_cancel_order(p_public_token text, p_reason text default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare o public.orders;
begin
  select * into o from public.orders where public_token = p_public_token for update;
  if not found then perform app.fail('order_not_found'); end if;
  if o.status not in ('pending_payment','paid','confirmed') then perform app.fail('cancel_not_allowed', jsonb_build_object('status', o.status)); end if;
  return app.cancel_order_core(o.tenant_id, o.id, case when o.status = 'pending_payment' then 'before_payment' else 'customer_request' end,
                               'customer_cancelled', p_reason, 'customer', null, 'full');
end $$;

create function public.request_refund(p_tenant uuid, p_payment uuid, p_amount_cents bigint, p_reason text, p_key text default null) returns uuid
language plpgsql security definer set search_path = '' as $$
declare v_order uuid;
begin
  if not app.can_write(p_tenant, null, 'payments.refund') then perform app.fail('forbidden'); end if;
  select p.order_id into v_order from public.payments p where p.tenant_id = p_tenant and p.id = p_payment;
  if not found then perform app.fail('payment_not_found'); end if;
  perform 1 from public.orders where tenant_id = p_tenant and id = v_order for update;                     -- ordem de trava: pedido, depois pagamento
  return app.request_refund_core(p_tenant, p_payment, p_amount_cents, p_reason, auth.uid(), coalesce(p_key, 'manual:' || gen_random_uuid()::text));
end $$;

create function public.retry_refund(p_tenant uuid, p_refund uuid, p_reason text) returns void
language plpgsql security definer set search_path = '' as $$
declare rf public.refunds; pay public.payments; v_reserved bigint;
begin
  if not app.can_write(p_tenant, null, 'payments.refund') then perform app.fail('forbidden'); end if;
  if length(btrim(coalesce(p_reason, ''))) < 3 then perform app.fail('reason_required'); end if;
  select * into rf from public.refunds where tenant_id = p_tenant and id = p_refund;
  if not found then perform app.fail('refund_not_found'); end if;
  perform 1 from public.orders where tenant_id = p_tenant and id = rf.order_id for update;
  select * into pay from public.payments where id = rf.payment_id for update;
  select coalesce(sum(r.amount_cents), 0) into v_reserved from public.refunds r
   where r.payment_id = rf.payment_id and r.status in ('requested','processing','completed') and r.id <> rf.id;
  if v_reserved + rf.amount_cents > pay.amount_cents then perform app.fail('refund_exceeds_paid'); end if;
  update public.refunds set status = 'requested', failed_at = null, failure_reason = null, reason = p_reason,
         idempotency_key = 'retry:' || gen_random_uuid()::text, requested_by = auth.uid()
   where id = p_refund and status = 'failed';                                                              -- R5
  if not found then perform app.fail('refund_not_failed'); end if;
end $$;

-- ───────────── funções do servidor (Edge Functions e rotinas): só service_role ─────────────
create function public.attach_provider_charge(p_payment uuid, p_provider_payment_id text, p_provider_data jsonb default '{}'::jsonb,
                                              p_expires_at timestamptz default null) returns void
language plpgsql security definer set search_path = '' as $$
begin
  update public.payments
     set provider_payment_id = p_provider_payment_id, provider_data = coalesce(p_provider_data, '{}'::jsonb),
         expires_at = coalesce(p_expires_at, expires_at)
   where id = p_payment and status = 'pending';
  if not found then perform app.fail('payment_not_pending'); end if;
end $$;

create function public.report_charge_creation_failed(p_payment uuid, p_error text default null) returns void
language plpgsql security definer set search_path = '' as $$
declare pay public.payments;
begin
  select * into pay from public.payments where id = p_payment;
  if not found then perform app.fail('payment_not_found'); end if;
  perform app.log_event(pay.tenant_id, 'error', 'payments', 'charge_creation_failed', jsonb_build_object('payment_id', p_payment, 'error', left(p_error, 300)));
  if pay.status = 'pending' then
    perform app.cancel_order_core(pay.tenant_id, pay.order_id, 'payment_failure', 'charge_creation_failed', left(p_error, 300), 'system', null, 'none');
  end if;
end $$;

-- P4: expira pagamentos vencidos (com tolerância). A rotina consulta o provedor antes, para não perder pagamento em trânsito.
create function public.expire_pending_payments(p_grace_minutes int default 2, p_limit int default 200) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare r record; v_out jsonb := '[]'::jsonb;
begin
  for r in select p.id, p.tenant_id, p.order_id, p.provider_payment_id, p.provider_account_id from public.payments p
            where p.status = 'pending' and p.expires_at + make_interval(mins => p_grace_minutes) < now()
            order by p.expires_at limit p_limit loop
    perform app.cancel_order_core(r.tenant_id, r.order_id, 'before_payment', 'payment_expired', 'Tempo para pagar esgotado', 'system', null, 'none', null, 'expired');
    v_out := v_out || jsonb_build_object('payment_id', r.id, 'provider_payment_id', r.provider_payment_id, 'provider_account_id', r.provider_account_id);
  end loop;
  return v_out;
end $$;

-- O que a rotina de operação precisa fazer com o provedor: criar a cobrança que ficou sem criar (a Edge Function caiu depois do pedido),
-- cancelar cobranças de pedidos cancelados ou vencidos e enviar reembolsos pedidos. Cada item traz o provedor e a REFERÊNCIA do segredo
-- (nunca o segredo): quem executa busca o valor no cofre ou nas variáveis do ambiente.
create function public.pending_provider_work(p_limit int default 100, p_min_age_seconds int default 30) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'create_charges', coalesce((
      select jsonb_agg(jsonb_build_object('payment_id', p.id, 'reference', p.reference, 'method', p.method, 'amount_cents', p.amount_cents,
                                          'expires_at', p.expires_at, 'provider', a.provider, 'credentials_ref', a.credentials_ref, 'provider_account_id', a.id) order by p.created_at)
        from (select * from public.payments where status = 'pending' and provider_payment_id is null
                 and created_at < now() - make_interval(secs => p_min_age_seconds) order by created_at limit p_limit) p
        join public.payment_provider_accounts a on a.tenant_id = p.tenant_id and a.id = p.provider_account_id), '[]'::jsonb),
    'cancel_charges', coalesce((
      select jsonb_agg(jsonb_build_object('payment_id', p.id, 'provider_payment_id', p.provider_payment_id, 'provider_account_id', a.id,
                                          'provider', a.provider, 'credentials_ref', a.credentials_ref) order by p.updated_at)
        from (select * from public.payments where needs_provider_cancel and provider_payment_id is not null order by updated_at limit p_limit) p
        join public.payment_provider_accounts a on a.tenant_id = p.tenant_id and a.id = p.provider_account_id), '[]'::jsonb),
    'refunds', coalesce((
      select jsonb_agg(jsonb_build_object('refund_id', r.id, 'payment_id', r.payment_id, 'provider_payment_id', p.provider_payment_id,
                                          'amount_cents', r.amount_cents, 'idempotency_key', r.idempotency_key, 'provider_account_id', a.id,
                                          'provider', a.provider, 'credentials_ref', a.credentials_ref) order by r.created_at)
        from (select * from public.refunds where status = 'requested' order by created_at limit p_limit) r
        join public.payments p on p.tenant_id = r.tenant_id and p.id = r.payment_id
        join public.payment_provider_accounts a on a.tenant_id = p.tenant_id and a.id = p.provider_account_id), '[]'::jsonb))
$$;

create function public.ack_provider_cancel(p_payment uuid) returns void
language sql security definer set search_path = '' as $$
  update public.payments set needs_provider_cancel = false where id = p_payment
$$;

-- R2 e R4
create function public.mark_refund_processing(p_refund uuid, p_provider_refund_id text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  update public.refunds set status = 'processing', provider_refund_id = p_provider_refund_id where id = p_refund and status = 'requested';
  if not found then perform app.fail('refund_not_requested'); end if;
end $$;

create function public.mark_refund_failed(p_refund uuid, p_reason text default null) returns void
language plpgsql security definer set search_path = '' as $$
declare rf public.refunds;
begin
  select * into rf from public.refunds where id = p_refund;
  if not found then perform app.fail('refund_not_found'); end if;
  perform 1 from public.orders where tenant_id = rf.tenant_id and id = rf.order_id for update;
  update public.refunds set status = 'failed', failed_at = now(), failure_reason = left(p_reason, 300)
   where id = p_refund and status in ('requested','processing');
  if found then
    perform app.log_event(rf.tenant_id, 'warn', 'payments', 'refund_failed', jsonb_build_object('refund_id', p_refund));
    perform app.run_hooks('refund.failed', rf.tenant_id, rf.id);                                           -- avisa o restaurante, como no webhook
  end if;
end $$;

create function public.reject_provider_event(p_provider text, p_reason text, p_meta jsonb default '{}'::jsonb) returns void
language sql security definer set search_path = '' as $$
  select app.log_event(null, 'warn', coalesce(left(p_provider, 60), 'unknown'), 'webhook_rejected', jsonb_build_object('reason', left(p_reason, 200), 'meta', p_meta))
$$;

-- O webhook (seção 6.5). Chamado só depois de a assinatura ser verificada na Edge Function.
-- Resultados: applied | ignored | duplicate | unmatched. Falha passageira = exceção (a Edge Function responde 5xx e o provedor repete).
create function public.apply_provider_event(p_provider text, p_external_event_id text, p_type text, p_reference text,
                                            p_provider_object_id text, p_amount_cents bigint, p_currency text,
                                            p_payload jsonb, p_attempt jsonb default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_event uuid; pay public.payments; rf public.refunds; o public.orders; v_acct_provider text;
  v_status text := 'applied'; v_note text; v_n int; v_fee bigint;
begin
  if nullif(btrim(p_provider), '') is null or nullif(btrim(p_external_event_id), '') is null or nullif(btrim(p_type), '') is null then
    perform app.fail('invalid_event');
  end if;
  insert into public.payment_events (provider, external_event_id, type, payload)
  values (p_provider, p_external_event_id, p_type, coalesce(p_payload, '{}'::jsonb))
  on conflict (provider, external_event_id) do nothing returning id into v_event;
  if v_event is null then return jsonb_build_object('result', 'duplicate'); end if;                       -- I6

  if p_type like 'refund.%' then
    select * into rf from public.refunds r
     where r.idempotency_key = p_reference or (p_provider_object_id is not null and r.provider_refund_id = p_provider_object_id)
     order by (r.idempotency_key = p_reference) desc limit 1;                                              -- a referência manda sobre o id do provedor
    if found then select * into pay from public.payments where id = rf.payment_id; end if;
  else
    select * into pay from public.payments p
     where p.reference = p_reference or (p_provider_object_id is not null and p.provider_payment_id = p_provider_object_id)
     order by (p.reference = p_reference) desc limit 1;                                                    -- a referência manda sobre o id do provedor
  end if;
  if pay.id is null then
    update public.payment_events set processing_status = 'error', error = 'payment_not_found', processed_at = now() where id = v_event;
    perform app.log_event(null, 'warn', p_provider, 'webhook_unmatched', jsonb_build_object('event', p_external_event_id, 'type', p_type));
    return jsonb_build_object('result', 'unmatched');
  end if;
  update public.payment_events set tenant_id = pay.tenant_id, payment_id = pay.id where id = v_event;      -- o restaurante vem do pagamento

  select a.provider into v_acct_provider from public.payment_provider_accounts a where a.tenant_id = pay.tenant_id and a.id = pay.provider_account_id;
  if v_acct_provider is distinct from p_provider then
    v_status := 'ignored'; v_note := 'provider_mismatch';
  else
    select * into o from public.orders where tenant_id = pay.tenant_id and id = pay.order_id for update;     -- trava: pedido, depois pagamento
    select * into pay from public.payments where id = pay.id for update;

    if p_type = 'payment.approved' then
      if p_amount_cents is distinct from pay.amount_cents or upper(coalesce(p_currency, 'BRL')) <> pay.currency then
        v_status := 'ignored'; v_note := 'amount_mismatch';
        perform app.log_event(pay.tenant_id, 'warn', p_provider, 'amount_mismatch',
                              jsonb_build_object('payment_id', pay.id, 'expected', pay.amount_cents, 'received', p_amount_cents));
      elsif pay.status = 'pending' and o.status = 'pending_payment' then                                     -- P2 → T2
        v_fee := case when (p_payload ->> 'provider_fee_cents') ~ '^\d{1,12}$' then (p_payload ->> 'provider_fee_cents')::bigint else 0 end;
        update public.payments
           set status = 'approved', approved_at = now(), provider_payment_id = coalesce(provider_payment_id, p_provider_object_id),
               provider_fee_cents = least(v_fee, amount_cents), net_cents = amount_cents - least(v_fee, amount_cents)
         where id = pay.id;
        perform app.order_transition(pay.tenant_id, pay.order_id, 'paid', 'provider', null, 'pagamento aprovado');
        perform app.run_hooks('payment.approved', pay.tenant_id, pay.id);
      elsif pay.status in ('pending','failed','expired','cancelled') then                                     -- P9: aprovação tardia
        v_fee := case when (p_payload ->> 'provider_fee_cents') ~ '^\d{1,12}$' then (p_payload ->> 'provider_fee_cents')::bigint else 0 end;
        update public.payments                                                                               -- a tarifa também vale: o provedor cobra mesmo no pagamento tardio
           set status = 'approved', approved_at = now(), late = true, needs_provider_cancel = false,
               provider_payment_id = coalesce(provider_payment_id, p_provider_object_id),
               provider_fee_cents = least(v_fee, amount_cents), net_cents = amount_cents - least(v_fee, amount_cents)
         where id = pay.id;
        perform app.request_refund_core(pay.tenant_id, pay.id, pay.amount_cents, 'Pagamento aprovado após o prazo: reembolso total automático', null, 'late:' || pay.id::text);
        perform app.run_hooks('payment.late_approved', pay.tenant_id, pay.id);
        perform app.log_event(pay.tenant_id, 'warn', p_provider, 'late_payment', jsonb_build_object('payment_id', pay.id, 'order_id', pay.order_id));
        v_note := 'late_payment_refunding';
      else
        v_status := 'ignored'; v_note := 'already_approved';
      end if;

    elsif p_type = 'payment.attempt_refused' then
      if pay.status <> 'pending' then
        v_status := 'ignored'; v_note := 'payment_not_pending';
      else
        select coalesce(max(attempt_no), 0) + 1 into v_n from public.payment_attempts where payment_id = pay.id;
        insert into public.payment_attempts (tenant_id, payment_id, attempt_no, method, status, provider_attempt_id, refusal_code, card_brand, card_last4)
        values (pay.tenant_id, pay.id, v_n, coalesce(p_attempt ->> 'method', pay.method), 'refused', p_attempt ->> 'provider_attempt_id',
                p_attempt ->> 'refusal_code', p_attempt ->> 'card_brand', nullif(p_attempt ->> 'card_last4', ''));
        if (select count(*) from public.payment_attempts where payment_id = pay.id and status = 'refused') >= 3 then      -- P3: tentativas esgotadas
          perform app.cancel_order_core(pay.tenant_id, pay.order_id, 'payment_failure', 'attempts_exhausted', 'Cartão recusado 3 vezes', 'provider', null, 'none');
          v_note := 'attempts_exhausted';
        else
          v_note := 'attempt_recorded';
        end if;
      end if;

    elsif p_type = 'payment.failed' then
      if pay.status = 'pending' then
        perform app.cancel_order_core(pay.tenant_id, pay.order_id, 'payment_failure', 'provider_failed', null, 'provider', null, 'none');
      else v_status := 'ignored'; v_note := 'payment_not_pending'; end if;

    elsif p_type = 'payment.expired' then
      if pay.status = 'pending' then
        perform app.cancel_order_core(pay.tenant_id, pay.order_id, 'before_payment', 'payment_expired', 'Tempo para pagar esgotado', 'provider', null, 'none', null, 'expired');
      else v_status := 'ignored'; v_note := 'payment_not_pending'; end if;

    elsif p_type = 'refund.completed' then
      if rf.id is null then v_status := 'ignored'; v_note := 'refund_not_found';
      elsif rf.status in ('requested','processing') then
        if p_provider_object_id is not null and rf.provider_refund_id is null then
          update public.refunds set provider_refund_id = p_provider_object_id where id = rf.id;
        end if;
        perform app.complete_refund(rf.id);                                                                  -- R3 → P6, P7, P8
      else v_status := 'ignored'; v_note := 'refund_not_open'; end if;

    elsif p_type = 'refund.failed' then
      if rf.id is null then v_status := 'ignored'; v_note := 'refund_not_found';
      elsif rf.status in ('requested','processing') then
        update public.refunds set status = 'failed', failed_at = now(), failure_reason = left(p_payload ->> 'reason', 300) where id = rf.id;   -- R4
        perform app.log_event(pay.tenant_id, 'warn', p_provider, 'refund_failed', jsonb_build_object('refund_id', rf.id));
        perform app.run_hooks('refund.failed', pay.tenant_id, rf.id);
      else v_status := 'ignored'; v_note := 'refund_not_open'; end if;
    else
      v_status := 'ignored'; v_note := 'unknown_type';
    end if;
  end if;

  update public.payment_events set processing_status = v_status, error = case when v_status = 'ignored' then v_note end, processed_at = now() where id = v_event;
  return jsonb_build_object('result', v_status, 'note', v_note, 'payment_id', pay.id, 'order_id', pay.order_id);
end $$;

-- ───────────── acompanhamento pelo link (sem login, sem dados pessoais) ─────────────
create function public.track_order(p_public_token text) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare o public.orders;
begin
  select * into o from public.orders where public_token = p_public_token;
  if not found then return null; end if;
  return jsonb_build_object(
    'number', o.display_number, 'status', o.status, 'modality', o.modality, 'created_at', o.created_at, 'promised_at', o.promised_at,
    'subtotal_cents', o.subtotal_cents, 'discount_cents', o.discount_cents, 'delivery_fee_cents', o.delivery_fee_cents, 'total_cents', o.total_cents,
    'store', (select jsonb_build_object('name', t.name, 'slug', t.slug, 'phone', s.contact_phone)
                from public.tenants t join public.tenant_settings s on s.tenant_id = t.id where t.id = o.tenant_id),
    'items', (select coalesce(jsonb_agg(jsonb_build_object('name', i.name_snapshot, 'quantity', i.quantity, 'notes', i.notes, 'line_total_cents', i.line_total_cents,
                'options', (select coalesce(jsonb_agg(x.option_name_snapshot order by x.option_name_snapshot), '[]'::jsonb)
                              from public.order_item_options x where x.tenant_id = i.tenant_id and x.order_item_id = i.id)) order by i.name_snapshot), '[]'::jsonb)
                from public.order_items i where i.tenant_id = o.tenant_id and i.order_id = o.id),
    'timeline', (select coalesce(jsonb_agg(jsonb_build_object('status', h.to_status, 'at', h.created_at) order by h.created_at), '[]'::jsonb)
                   from public.order_status_history h where h.tenant_id = o.tenant_id and h.order_id = o.id),
    'payment', (select jsonb_build_object('status', p.status, 'method', p.method, 'expires_at', p.expires_at,
                  'provider_data', case when p.status = 'pending' then p.provider_data else '{}'::jsonb end)
                  from public.payments p where p.tenant_id = o.tenant_id and p.order_id = o.id order by p.created_at desc limit 1),
    'refund', (select jsonb_build_object('status', r.status, 'amount_cents', r.amount_cents)
                 from public.refunds r where r.tenant_id = o.tenant_id and r.order_id = o.id order by r.created_at desc limit 1),
    'cancel_allowed', o.status in ('pending_payment','paid','confirmed'));
end $$;

-- ───────────── RLS e privilégios ─────────────
alter table public.payment_provider_accounts enable row level security;
alter table public.payments enable row level security;
alter table public.payment_attempts enable row level security;
alter table public.payment_events enable row level security;
alter table public.refunds enable row level security;

create policy payment_provider_accounts_read on public.payment_provider_accounts for select to authenticated
  using (app.has_permission(tenant_id, null, 'payments.configure'));
create policy payment_provider_accounts_insert on public.payment_provider_accounts for insert to authenticated
  with check (app.can_write(tenant_id, null, 'payments.configure'));
create policy payment_provider_accounts_update on public.payment_provider_accounts for update to authenticated
  using (app.can_write(tenant_id, null, 'payments.configure')) with check (app.can_write(tenant_id, null, 'payments.configure'));
create policy payments_read on public.payments for select to authenticated using (app.has_permission(tenant_id, null, 'payments.read'));
create policy payment_attempts_read on public.payment_attempts for select to authenticated using (app.has_permission(tenant_id, null, 'payments.read'));
create policy payment_events_read on public.payment_events for select to authenticated
  using (tenant_id is not null and app.has_permission(tenant_id, null, 'payments.read'));
create policy refunds_read on public.refunds for select to authenticated using (app.has_permission(tenant_id, null, 'payments.read'));

create trigger payment_provider_accounts_audit after insert or update on public.payment_provider_accounts for each row execute function app.audit_row();
create trigger refunds_audit after insert or update on public.refunds for each row execute function app.audit_row();

grant select on public.payment_provider_accounts, public.payments, public.payment_attempts, public.payment_events, public.refunds to authenticated;
grant insert, update on public.payment_provider_accounts to authenticated;

grant execute on function public.create_order(text, jsonb), public.track_order(text), public.customer_cancel_order(text, text) to anon, authenticated;
grant execute on function public.create_order_staff(uuid, text, jsonb), public.cancel_order(uuid, uuid, text, text, text, bigint),
  public.request_refund(uuid, uuid, bigint, text, text), public.retry_refund(uuid, uuid, text) to authenticated;
grant execute on function public.attach_provider_charge(uuid, text, jsonb, timestamptz), public.report_charge_creation_failed(uuid, text),
  public.expire_pending_payments(int, int), public.pending_provider_work(int, int), public.ack_provider_cancel(uuid),
  public.mark_refund_processing(uuid, text), public.mark_refund_failed(uuid, text), public.reject_provider_event(text, text, jsonb),
  public.apply_provider_event(text, text, text, text, text, bigint, text, jsonb, jsonb) to service_role;
