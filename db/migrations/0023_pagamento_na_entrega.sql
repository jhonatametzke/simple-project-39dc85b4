-- 0023 · Pagamento na entrega ou na retirada (decisão do responsável de 20/12/2026: não haverá pagamento online)
--
-- Antes: o pedido nascia `pending_payment`, o provedor aprovava o pagamento e só então a loja aceitava (`paid` → `confirmed`).
-- Agora: o pedido nasce `pending_confirmation` («aguardando a loja confirmar»), a loja confirma (`confirmed`) e o recebimento é
-- registrado pela própria loja quando o dinheiro entra (`register_payment`). Devolução também é manual (`register_refund`).
--
-- Mantém-se a máquina financeira (`payments`, `refunds`, razão `financial_transactions`, fechamento de caixa, conciliação): o que
-- sai é tudo o que dependia de provedor (conta do provedor, tentativas, eventos, webhook, QR, validade, tarifa, reembolso por provedor).
--
-- Os limites contra abuso da vitrine (0020) assumiam que pagar era a barreira. Sem pagamento online todo pedido começa «não pago»,
-- então a barreira passa a ser a confirmação da loja: o limite por telefone conta pedidos ainda não confirmados e o teto por loja só
-- barra quem nunca teve um pedido confirmado.
--
-- Veja docs/PAGAMENTO-NA-ENTREGA.md.

create function pg_temp.drop_checks(p_table regclass, p_pattern text) returns void language plpgsql as $$
declare c record;
begin
  for c in select conname from pg_constraint where conrelid = p_table and contype = 'c' and pg_get_constraintdef(oid) like p_pattern loop
    execute format('alter table %s drop constraint %I', p_table, c.conname);
  end loop;
end $$;

-- ───────────── 1. estados do pedido ─────────────
select pg_temp.drop_checks('public.orders', '%pending_payment%');
alter table public.orders disable trigger orders_guard;
update public.orders set status = 'pending_confirmation' where status in ('pending_payment', 'paid');
alter table public.orders enable trigger orders_guard;
alter table public.orders alter column status set default 'pending_confirmation';
alter table public.orders add constraint orders_status_check check (status in
  ('pending_confirmation','confirmed','preparing','ready','out_for_delivery','completed','cancelled'));
comment on column public.orders.paid_at is 'Quando a loja registrou o recebimento (register_payment). Não é mais um estado do pedido.';

delete from app.order_transition_rules where from_status in ('pending_payment', 'paid');
insert into app.order_transition_rules (from_status, to_status, modality, permission, system_only, reason_required, code) values
 ('pending_confirmation', 'confirmed', 'any', 'orders.confirm', false, false, 'T3'),
 ('pending_confirmation', 'cancelled', 'any', 'orders.cancel',  false, false, 'T10a');

-- ───────────── 2. configuração da loja ─────────────
select pg_temp.drop_checks('public.tenant_settings', '%payment_methods_enabled%');
alter table public.tenant_settings alter column payment_methods_enabled set default array['cash','pix','credit_card','debit_card'];
update public.tenant_settings set payment_methods_enabled = array_append(payment_methods_enabled, 'cash') where not ('cash' = any (payment_methods_enabled));
alter table public.tenant_settings add constraint tenant_settings_payment_methods_check
  check (payment_methods_enabled <@ array['cash','pix','credit_card','debit_card']::text[] and cardinality(payment_methods_enabled) >= 1);

-- aceite automático mandaria pedido de qualquer telefone direto para a cozinha: o padrão agora é a loja confirmar
alter table public.tenant_settings alter column accept_mode set default 'manual';
update public.tenant_settings set accept_mode = 'manual' where accept_mode = 'auto';

-- prazo da loja para confirmar: passado ele, a rotina cancela o pedido (substitui o prazo para pagar)
alter table public.tenant_settings
  add column confirm_expire_minutes int not null default 60 check (confirm_expire_minutes between 10 and 1440);
grant update (confirm_expire_minutes) on public.tenant_settings to authenticated;
alter table public.tenant_settings drop column payment_timeout_minutes;

alter table public.tenant_settings rename column storefront_unpaid_per_hour to storefront_unconfirmed_per_hour;

-- ───────────── 3. pagamento = registro de recebimento ─────────────
alter table public.payments
  drop column provider_account_id, drop column provider_payment_id, drop column provider_data,
  drop column needs_provider_cancel, drop column expires_at;
select pg_temp.drop_checks('public.payments', '%credit_card%');
alter table public.payments add constraint payments_method_check check (method in ('cash','pix','credit_card','debit_card'));
alter table public.payments add column change_for_cents bigint
  check (change_for_cents is null or change_for_cents >= amount_cents);
alter table public.payments add constraint payments_change_only_cash check (change_for_cents is null or method = 'cash');
comment on column public.payments.change_for_cents is 'Troco para quanto (só dinheiro): o cliente vai pagar com uma nota de valor maior.';
select pg_temp.drop_checks('public.financial_transactions', '%credit_card%');
alter table public.financial_transactions add constraint financial_transactions_method_check
  check (method is null or method in ('cash','pix','credit_card','debit_card'));

-- tira do caminho tudo o que era do provedor (os ganchos antigos saem antes: `fn` é regproc e não segue a função apagada)
delete from app.hooks where event in ('order.paid', 'payment.late_approved');
do $$ declare r record;
begin
  for r in select p.oid::regprocedure as sig from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where n.nspname in ('public', 'app')
              and p.proname in ('attach_provider_charge', 'report_charge_creation_failed', 'expire_pending_payments', 'pending_provider_work',
                                'ack_provider_cancel', 'mark_refund_processing', 'mark_refund_failed', 'reject_provider_event',
                                'apply_provider_event', 'retry_refund', 'request_refund', 'cancel_order_core', 'hook_msg_paid',
                                'hook_ntf_late_payment', 'anonymize_unpaid_customers')
  loop execute 'drop function ' || r.sig; end loop;
end $$;
drop table if exists public.payment_events, public.payment_attempts, public.payment_provider_accounts cascade;

-- ───────────── 4. mensagens ao cliente ─────────────
-- «payment.approved» (pagamento recebido) vira «order.received» (recebemos o pedido; a loja vai confirmar)
do $$ declare c record; t regclass;
begin
  for c in select conrelid::regclass as tbl, conname, pg_get_constraintdef(oid) as def from pg_constraint
            where contype = 'c' and connamespace = 'public'::regnamespace and pg_get_constraintdef(oid) like '%payment.approved%' loop
    execute format('alter table %s drop constraint %I', c.tbl, c.conname);
    set local session_replication_role = replica;                       -- tabelas só de acréscimo não deixam atualizar
    execute format('update %s set event = ''order.received'' where event = ''payment.approved''', c.tbl);
    set local session_replication_role = origin;
    execute format('alter table %s add constraint %I %s', c.tbl, c.conname, replace(c.def, 'payment.approved', 'order.received'));
  end loop;
end $$;
update app.default_templates set event = 'order.received',
  body = 'Olá, {{nome}}! Recebemos o seu pedido #{{numero}} na {{loja}}. Assim que a loja confirmar, avisamos você. Acompanhe: {{link}}'
 where event = 'payment.approved';
update public.message_templates set body = 'Olá, {{nome}}! Recebemos o seu pedido #{{numero}} na {{loja}}. Assim que a loja confirmar, avisamos você. Acompanhe: {{link}}'
 where event = 'order.received' and body like '%Recebemos o pagamento%';
-- cancelamento e devolução: sem estorno automático, quem devolve é a loja
update app.default_templates set body = 'Olá, {{nome}}. O pedido #{{numero}} da {{loja}} foi cancelado. Se você já tinha pago, a loja combina a devolução com você. Detalhes: {{link}}' where event = 'order.cancelled';
update public.message_templates set body = 'Olá, {{nome}}. O pedido #{{numero}} da {{loja}} foi cancelado. Se você já tinha pago, a loja combina a devolução com você. Detalhes: {{link}}'
 where event = 'order.cancelled' and body like '%o reembolso é feito pelo mesmo meio%';
update app.default_templates set body = '{{nome}}, a loja registrou a devolução do valor do pedido #{{numero}}.' where event = 'refund.completed';
update public.message_templates set body = '{{nome}}, a loja registrou a devolução do valor do pedido #{{numero}}.'
 where event = 'refund.completed' and body like '%O prazo para aparecer na fatura%';

-- ───────────── 5. permissão de registrar o recebimento ─────────────
insert into public.permissions (key, description) values ('payments.register', 'Registrar recebimento do pedido');
insert into public.role_permissions (role_id, permission_key)
select r.id, 'payments.register' from public.roles r where r.tenant_id is null and r.key in ('owner', 'manager', 'attendant', 'finance');

-- ───────────── criação do pedido (sem provedor) ─────────────
create or replace function app.create_order_core(p_tenant uuid, p_in jsonb, p_channel text, p_attended_by uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  s public.tenant_settings; v_tz text; v_token text; v_existing uuid;
  v_branch uuid; v_modality text; v_method text; v_change bigint;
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

  -- sem escolha explícita (balcão, WhatsApp, cliente antigo): dinheiro, ou a primeira forma que a loja aceita
  v_method := coalesce(nullif(p_in ->> 'payment_method', ''), case when 'cash' = any (s.payment_methods_enabled) then 'cash' else s.payment_methods_enabled[1] end);
  if not (v_method = any (s.payment_methods_enabled)) then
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
  perform app.guard_storefront_abuse(p_tenant, v_customer, p_channel);                  -- limites contra abuso da vitrine (0020)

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

  if nullif(p_in ->> 'change_for_cents', '') is not null then                           -- troco para quanto (só dinheiro)
    if v_method <> 'cash' or (p_in ->> 'change_for_cents') !~ '^\d{1,12}$' then perform app.fail('invalid_change'); end if;
    v_change := (p_in ->> 'change_for_cents')::bigint;
    if v_change < v_total then perform app.fail('invalid_change', jsonb_build_object('total_cents', v_total)); end if;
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
  values (p_tenant, v_order.id, null, 'pending_confirmation', case when p_channel = 'storefront' then 'customer' else 'user' end, p_attended_by);
  insert into public.payments (tenant_id, order_id, method, reference, amount_cents, change_for_cents)   -- a receber
  values (p_tenant, v_order.id, v_method, v_order.payment_reference, v_total, v_change);
  perform app.run_hooks('order.created', p_tenant, v_order.id);
  return app.order_result(v_order.id, false);
end $$;

-- ───────────── resultado do pedido ─────────────
create or replace function app.order_result(p_order uuid, p_replay boolean) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'order_id', o.id, 'display_number', o.display_number, 'status', o.status, 'public_token', o.public_token,
    'subtotal_cents', o.subtotal_cents, 'discount_cents', o.discount_cents, 'delivery_fee_cents', o.delivery_fee_cents,
    'total_cents', o.total_cents, 'idempotent_replay', p_replay,
    'payment', (select jsonb_build_object('id', p.id, 'reference', p.reference, 'method', p.method, 'status', p.status,
                                          'amount_cents', p.amount_cents, 'change_for_cents', p.change_for_cents)
                  from public.payments p where p.tenant_id = o.tenant_id and p.order_id = o.id order by p.created_at desc limit 1))
  from public.orders o where o.id = p_order
$$;

-- ───────────── limpeza de clientes que nunca tiveram pedido confirmado ─────────────
create or replace function public.anonymize_unconfirmed_customers(p_days int default 7, p_limit int default 500) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare r record; v_n int := 0; v_days int := greatest(1, coalesce(p_days, 7));
begin
  for r in
    select c.tenant_id, c.id
      from public.customers c
     where c.anonymized_at is null
       and exists (select 1 from public.orders o where o.tenant_id = c.tenant_id and o.customer_id = c.id)
       and not exists (select 1 from public.orders o where o.tenant_id = c.tenant_id and o.customer_id = c.id
                          and (o.confirmed_at is not null or o.status not in ('pending_confirmation', 'cancelled')
                               or o.created_at > now() - make_interval(days => v_days)))
       and not exists (select 1 from public.data_subject_requests q where q.tenant_id = c.tenant_id and q.customer_id = c.id
                          and q.type in ('access', 'portability') and q.status in ('open', 'in_progress'))
     order by c.created_at
     limit greatest(1, least(coalesce(p_limit, 500), 5000))
  loop
    perform app.anonymize_customer_core(r.tenant_id, r.id, null, 'unpaid_cleanup');
    v_n := v_n + 1;
  end loop;
  return jsonb_build_object('anonymized', v_n);
end $$;
-- o grant de execute está no fim da migração

-- ───────────── alertas: pedido sem confirmação além do prazo de aceite ─────────────
create or replace function public.order_alerts(p_tenant uuid, p_branch uuid default null) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare s public.tenant_settings;
begin
  if not app.has_permission(p_tenant, p_branch, 'orders.read') then perform app.fail('forbidden'); end if;
  select * into s from public.tenant_settings where tenant_id = p_tenant;
  return coalesce((
    select jsonb_agg(a order by (a->>'since')) from (
      select jsonb_build_object('type', 'accept_overdue', 'order_id', o.id, 'display_number', o.display_number,
                                'since', o.created_at + make_interval(mins => s.accept_timeout_minutes)) a
        from public.orders o
       where o.tenant_id = p_tenant and (p_branch is null or o.branch_id = p_branch) and o.status = 'pending_confirmation'
         and s.accept_mode = 'manual' and o.created_at + make_interval(mins => s.accept_timeout_minutes) < now()
      union all
      select jsonb_build_object('type', 'late', 'order_id', o.id, 'display_number', o.display_number,
                                'since', o.promised_at + make_interval(mins => s.late_threshold_min))
        from public.orders o
       where o.tenant_id = p_tenant and (p_branch is null or o.branch_id = p_branch)
         and o.status in ('confirmed','preparing','ready','out_for_delivery')
         and o.promised_at + make_interval(mins => s.late_threshold_min) < now()
    ) x), '[]'::jsonb);
end $$;

-- ───────────── linhas do pedido só nascem junto do pedido, ainda sem confirmação ─────────────
create or replace function app.guard_order_lines() returns trigger language plpgsql security definer set search_path = '' as $$
declare v_status text;
begin
  if tg_op <> 'INSERT' then perform app.fail('order_lines_immutable'); end if;
  if tg_table_name = 'order_items' then
    select o.status into v_status from public.orders o where o.tenant_id = new.tenant_id and o.id = new.order_id;
  else
    select o.status into v_status from public.order_items i join public.orders o on o.tenant_id = i.tenant_id and o.id = i.order_id
     where i.tenant_id = new.tenant_id and i.id = new.order_item_id;
  end if;
  if v_status is distinct from 'pending_confirmation' then perform app.fail('order_lines_frozen'); end if;
  return new;
end $$;

-- ───────────── acompanhamento do pedido pelo cliente ─────────────
create or replace function public.track_order(p_public_token text) returns jsonb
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
    'payment', (select jsonb_build_object('status', p.status, 'method', p.method, 'amount_cents', p.amount_cents, 'change_for_cents', p.change_for_cents)
                  from public.payments p where p.tenant_id = o.tenant_id and p.order_id = o.id order by p.created_at desc limit 1),
    'refund', (select jsonb_build_object('status', r.status, 'amount_cents', r.amount_cents)
                 from public.refunds r where r.tenant_id = o.tenant_id and r.order_id = o.id order by r.created_at desc limit 1),
    'delay', case when o.status in ('confirmed','preparing') then
                (select jsonb_build_object('flagged_at', max(k.at)) from public.kitchen_events k
                  where k.tenant_id = o.tenant_id and k.order_id = o.id and k.type = 'delay_flagged' having count(*) > 0) end,
    'cancel_allowed', o.status in ('pending_confirmation','confirmed')
                        and not exists (select 1 from public.payments p where p.tenant_id = o.tenant_id and p.order_id = o.id and p.status <> 'pending'));
end $$;

-- ───────────── rótulo do estado do pedido ─────────────
create or replace function app.order_label(p_status text, p_modality text) returns text language sql immutable as $$
  select case p_status
    when 'pending_confirmation' then 'Aguardando a loja confirmar'
    when 'confirmed' then 'Pedido confirmado'
    when 'preparing' then 'Em preparo'
    when 'ready' then case p_modality when 'delivery' then 'Aguardando entregador' when 'pickup' then 'Aguardando retirada' else 'Pronto para servir' end
    when 'out_for_delivery' then 'Saiu para entrega'
    when 'completed' then case p_modality when 'delivery' then 'Entregue' when 'pickup' then 'Retirado' else 'Servido' end
    when 'cancelled' then 'Cancelado'
  end
$$;

-- ───────────── painel gerencial · public.dashboard_overview ─────────────
create or replace function public.dashboard_overview(p_tenant uuid, p_from date, p_to date, p_branch uuid default null) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare v_tz text; v_days int; v jsonb;
begin
  if not app.has_permission(p_tenant, p_branch, 'reports.read') then perform app.fail('forbidden'); end if;
  if p_from is null or p_to is null or p_to < p_from or p_to - p_from > 92 then perform app.fail('invalid_period'); end if;
  select timezone into v_tz from public.tenants where id = p_tenant;
  v_days := p_to - p_from + 1;

  with vis as (                                  -- o que esta pessoa pode ver: o período e o período anterior, do mesmo tamanho
    select x.id, x.display_number, x.local_date, x.status, x.modality, x.channel, x.customer_id, x.total_cents, x.discount_cents, x.delivery_fee_cents,
           x.created_at, x.paid_at, x.confirmed_at, x.ready_at, x.completed_at, x.promised_at
      from public.orders x
     where x.tenant_id = p_tenant and (p_branch is null or x.branch_id = p_branch)
       and x.local_date between p_from - v_days and p_to
       and app.has_permission(x.tenant_id, x.branch_id, 'reports.read')
  ), cur as (select * from vis where local_date >= p_from),
     s as (select * from cur where status in ('confirmed','preparing','ready','out_for_delivery','completed')),
     ps as (select * from vis where local_date < p_from and status in ('confirmed','preparing','ready','out_for_delivery','completed')),
     dl as (select dv.id, dv.status, dv.driver_id, dv.left_at, dv.delivered_at, dv.promised_at, dv.fee_cents       -- entregas dos pedidos do período
              from public.deliveries dv join cur c on c.id = dv.order_id where dv.tenant_id = p_tenant),
     stk as (select i.name, i.unit, coalesce(b.quantity, 0) qty, i.min_quantity                                       -- estoque da filial (só com inventory.read)
               from public.inventory_items i
               left join public.inventory_balances b on b.tenant_id = i.tenant_id and b.item_id = i.id and b.branch_id = p_branch
              where i.tenant_id = p_tenant and p_branch is not null and i.archived_at is null and i.is_active)
  select jsonb_build_object(
    'period', jsonb_build_object('from', p_from, 'to', p_to, 'days', v_days),
    'totals', jsonb_build_object(
      'placed', (select count(*) from cur),
      'paid', (select count(*) from cur where paid_at is not null),
      'sales', (select count(*) from s),
      'revenue_cents', (select coalesce(sum(total_cents), 0) from s),
      'average_ticket_cents', (select round(avg(total_cents))::bigint from s),
      'delivery_fees_cents', (select coalesce(sum(delivery_fee_cents), 0) from s),
      'discounts_cents', (select coalesce(sum(discount_cents), 0) from s),
      'refunded_cents', (select coalesce(sum(total_cents), 0) from cur where status = 'cancelled' and paid_at is not null),
      'cancelled_after_payment', (select count(*) from cur where status = 'cancelled' and paid_at is not null),
      'abandoned', (select count(*) from cur where status = 'cancelled' and paid_at is null),
      'unpaid_open', (select count(*) from cur where status = 'pending_confirmation')),
    'previous', jsonb_build_object(
      'placed', (select count(*) from vis where local_date < p_from),
      'paid', (select count(*) from vis where local_date < p_from and paid_at is not null),
      'sales', (select count(*) from ps),
      'revenue_cents', (select coalesce(sum(total_cents), 0) from ps),
      'average_ticket_cents', (select round(avg(total_cents))::bigint from ps)),
    'by_day', (select coalesce(jsonb_agg(jsonb_build_object('date', d.day, 'orders', coalesce(a.n, 0), 'revenue_cents', coalesce(a.rev, 0),
                                                            'placed', coalesce(b.n, 0)) order by d.day), '[]'::jsonb)
                 from (select p_from + i as day from generate_series(0, v_days - 1) i) d
                 left join (select local_date, count(*) n, sum(total_cents) rev from s group by 1) a on a.local_date = d.day
                 left join (select local_date, count(*) n from cur group by 1) b on b.local_date = d.day),
    'by_hour', (select jsonb_agg(jsonb_build_object('hour', h.hr, 'orders', coalesce(c.n, 0)) order by h.hr)
                  from generate_series(0, 23) h(hr)
                  left join (select extract(hour from created_at at time zone v_tz)::int hr, count(*) n from s group by 1) c on c.hr = h.hr),
    'by_weekday', (select jsonb_agg(jsonb_build_object('dow', w.dow, 'orders', coalesce(c.n, 0), 'revenue_cents', coalesce(c.rev, 0),
                                                       'days', (select count(*) from generate_series(0, v_days - 1) i where extract(dow from p_from + i)::int = w.dow)) order by w.dow)
                     from generate_series(0, 6) w(dow)
                     left join (select extract(dow from local_date)::int dow, count(*) n, sum(total_cents)::bigint rev from s group by 1) c on c.dow = w.dow),
    'deliveries', jsonb_build_object(
      'total', (select count(*) from dl),
      'by_status', (select coalesce(jsonb_object_agg(q.k, q.n), '{}'::jsonb) from (select status k, count(*) n from dl group by 1) q),
      'delivered', (select count(*) from dl where status = 'delivered'),
      'avg_route_minutes', (select round(avg(extract(epoch from (delivered_at - left_at)) / 60))::int from dl where delivered_at is not null and left_at is not null),
      'with_promise', (select count(*) from dl where status = 'delivered' and promised_at is not null),
      'on_time', (select count(*) from dl where status = 'delivered' and promised_at is not null and delivered_at <= promised_at),
      'fees_cents', (select coalesce(sum(fee_cents), 0) from dl where status <> 'cancelled'),
      'by_driver', (select coalesce(jsonb_agg(jsonb_build_object('name', q.name, 'deliveries', q.n, 'delivered', q.done, 'avg_minutes', q.avg_min) order by q.n desc, q.name), '[]'::jsonb)
                      from (select dr.name, count(*)::int n, (count(*) filter (where dl.status = 'delivered'))::int done,
                                   round(avg(extract(epoch from (dl.delivered_at - dl.left_at)) / 60) filter (where dl.delivered_at is not null and dl.left_at is not null))::int avg_min
                              from dl join public.delivery_drivers dr on dr.tenant_id = p_tenant and dr.id = dl.driver_id
                             group by dr.id, dr.name order by n desc, dr.name limit 8) q),
      'incidents', jsonb_build_object(
        'total', (select count(*) from public.delivery_incidents di join dl on dl.id = di.delivery_id where di.tenant_id = p_tenant),
        'open', (select count(*) from public.delivery_incidents di join dl on dl.id = di.delivery_id where di.tenant_id = p_tenant and di.resolved_at is null),
        'by_type', (select coalesce(jsonb_object_agg(q.k, q.n), '{}'::jsonb)
                      from (select di.type k, count(*) n from public.delivery_incidents di join dl on dl.id = di.delivery_id where di.tenant_id = p_tenant group by 1) q))),
    'stock', case when p_branch is not null and app.has_permission(p_tenant, p_branch, 'inventory.read') then jsonb_build_object(
      'items', (select count(*) from stk),
      'low', (select count(*) from stk where qty <= min_quantity),
      'list', (select coalesce(jsonb_agg(jsonb_build_object('name', name, 'unit', unit, 'quantity', qty, 'min_quantity', min_quantity) order by qty - min_quantity, name), '[]'::jsonb)
                 from stk where qty <= min_quantity),
      'consumed', (select coalesce(jsonb_agg(jsonb_build_object('name', q.name, 'unit', q.unit, 'quantity', q.qty) order by q.qty desc, q.name), '[]'::jsonb)
                     from (select i.name, i.unit, sum(-m.quantity) qty
                             from public.inventory_movements m join public.inventory_items i on i.tenant_id = m.tenant_id and i.id = m.item_id
                            where m.tenant_id = p_tenant and m.branch_id = p_branch and m.kind = 'consumption'
                              and (m.created_at at time zone v_tz)::date between p_from and p_to
                            group by i.id, i.name, i.unit order by qty desc, i.name limit 6) q)) end,
    'recent', (select coalesce(jsonb_agg(jsonb_build_object('number', r.display_number, 'status', r.status, 'modality', r.modality, 'channel', r.channel,
                                                            'total_cents', r.total_cents, 'date', r.local_date, 'time', to_char(r.created_at at time zone v_tz, 'HH24:MI'))
                                         order by r.created_at desc, r.id), '[]'::jsonb)
                 from (select * from cur order by created_at desc, id limit 10) r),
    'top_products', (select coalesce(jsonb_agg(jsonb_build_object('name', t.name, 'quantity', t.qty, 'revenue_cents', t.revenue) order by t.qty desc, t.name), '[]'::jsonb)
                       from (select i.name_snapshot as name, sum(i.quantity)::int as qty, sum(i.line_total_cents)::bigint as revenue
                               from public.order_items i join s on s.id = i.order_id
                              where i.tenant_id = p_tenant group by 1 order by qty desc, name limit 8) t),
    'by_modality', (select coalesce(jsonb_object_agg(k, n), '{}'::jsonb) from (select modality k, count(*) n from s group by 1) q),
    'by_channel', (select coalesce(jsonb_object_agg(k, n), '{}'::jsonb) from (select channel k, count(*) n from s group by 1) q),
    'by_method', (select coalesce(jsonb_object_agg(q.method, jsonb_build_object('orders', q.n, 'revenue_cents', q.rev)), '{}'::jsonb)
                    from (select p.method, count(*) n, sum(p.amount_cents)::bigint rev from public.payments p join s on s.id = p.order_id
                           where p.tenant_id = p_tenant and p.approved_at is not null group by 1) q),
    'coupons', (select coalesce(jsonb_agg(jsonb_build_object('code', q.code, 'uses', q.uses, 'discount_cents', q.disc) order by q.uses desc, q.code), '[]'::jsonb)
                  from (select c.code, count(*)::int uses, sum(cr.discount_cents)::bigint disc
                          from public.coupon_redemptions cr join s on s.id = cr.order_id
                          join public.coupons c on c.tenant_id = cr.tenant_id and c.id = cr.coupon_id
                         where cr.tenant_id = p_tenant and cr.status <> 'released' group by c.code order by uses desc, c.code limit 5) q),
    'customers', jsonb_build_object(
      'unique', (select count(distinct customer_id) from s where customer_id is not null),
      'new', (select count(distinct s.customer_id) from s where s.customer_id is not null
                 and not exists (select 1 from public.orders y where y.tenant_id = p_tenant and y.customer_id = s.customer_id and y.local_date < p_from
                                    and y.status in ('confirmed','preparing','ready','out_for_delivery','completed')))),
    'operations', jsonb_build_object(
      'avg_prep_minutes', (select round(avg(extract(epoch from (ready_at - confirmed_at)) / 60))::int from s where ready_at is not null and confirmed_at is not null),
      'completed', (select count(*) from s where status = 'completed'),
      'with_promise', (select count(*) from s where status = 'completed' and promised_at is not null),
      'on_time', (select count(*) from s where status = 'completed' and promised_at is not null and completed_at <= promised_at)),
    'now', jsonb_build_object(                   -- o que está aberto agora, independente do período escolhido
      'by_status', (select coalesce(jsonb_object_agg(q.k, q.n), '{}'::jsonb)
                      from (select o.status k, count(*) n from public.orders o
                             where o.tenant_id = p_tenant and (p_branch is null or o.branch_id = p_branch)
                               and o.status in ('pending_confirmation','confirmed','preparing','ready','out_for_delivery')
                               and app.has_permission(o.tenant_id, o.branch_id, 'reports.read') group by 1) q),
      'late', (select count(*) from public.orders o
                where o.tenant_id = p_tenant and (p_branch is null or o.branch_id = p_branch)
                  and o.status in ('confirmed','preparing','ready','out_for_delivery') and o.promised_at < now()
                  and app.has_permission(o.tenant_id, o.branch_id, 'reports.read')))
  ) into v;
  return v;
end $$;

-- ───────────── painel gerencial · public.platform_overview ─────────────
create or replace function public.platform_overview(p_from date, p_to date) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare v_days int; v jsonb;
begin
  if not app.is_platform_admin() then perform app.fail('forbidden'); end if;
  if p_from is null or p_to is null or p_to < p_from or p_to - p_from > 92 then perform app.fail('invalid_period'); end if;
  v_days := p_to - p_from + 1;

  with vis as (
    select o.id, o.tenant_id, o.local_date, o.status, o.modality, o.channel, o.total_cents, o.paid_at
      from public.orders o where o.local_date between p_from - v_days and p_to
  ), cur as (select * from vis where local_date >= p_from),
     s as (select * from cur where status in ('confirmed','preparing','ready','out_for_delivery','completed')),
     ps as (select * from vis where local_date < p_from and status in ('confirmed','preparing','ready','out_for_delivery','completed')),
     dl as (select dv.status, dv.left_at, dv.delivered_at, dv.promised_at from public.deliveries dv join cur c on c.id = dv.order_id)
  select jsonb_build_object(
    'period', jsonb_build_object('from', p_from, 'to', p_to, 'days', v_days),
    'tenants', jsonb_build_object(
      'by_status', (select coalesce(jsonb_object_agg(k, n), '{}'::jsonb) from (select status k, count(*) n from public.tenants group by 1) q),
      'new', (select count(*) from public.tenants t where (t.created_at at time zone t.timezone)::date between p_from and p_to),
      'with_sales', (select count(distinct tenant_id) from s),
      'with_sales_previous', (select count(distinct tenant_id) from ps)),
    'totals', jsonb_build_object(
      'placed', (select count(*) from cur),
      'paid', (select count(*) from cur where paid_at is not null),
      'sales', (select count(*) from s),
      'revenue_cents', (select coalesce(sum(total_cents), 0) from s),
      'average_ticket_cents', (select round(avg(total_cents))::bigint from s),
      'cancelled_after_payment', (select count(*) from cur where status = 'cancelled' and paid_at is not null),
      'abandoned', (select count(*) from cur where status = 'cancelled' and paid_at is null),
      'unpaid_open', (select count(*) from cur where status = 'pending_confirmation'),
      'refunded_cents', (select coalesce(sum(total_cents), 0) from cur where status = 'cancelled' and paid_at is not null)),
    'previous', jsonb_build_object(
      'placed', (select count(*) from vis where local_date < p_from),
      'paid', (select count(*) from vis where local_date < p_from and paid_at is not null),
      'sales', (select count(*) from ps),
      'revenue_cents', (select coalesce(sum(total_cents), 0) from ps)),
    'by_weekday', (select jsonb_agg(jsonb_build_object('dow', w.dow, 'orders', coalesce(c.n, 0), 'revenue_cents', coalesce(c.rev, 0),
                                                       'days', (select count(*) from generate_series(0, v_days - 1) i where extract(dow from p_from + i)::int = w.dow)) order by w.dow)
                     from generate_series(0, 6) w(dow)
                     left join (select extract(dow from local_date)::int dow, count(*) n, sum(total_cents)::bigint rev from s group by 1) c on c.dow = w.dow),
    'deliveries', jsonb_build_object(
      'total', (select count(*) from dl),
      'by_status', (select coalesce(jsonb_object_agg(q.k, q.n), '{}'::jsonb) from (select status k, count(*) n from dl group by 1) q),
      'delivered', (select count(*) from dl where status = 'delivered'),
      'avg_route_minutes', (select round(avg(extract(epoch from (delivered_at - left_at)) / 60))::int from dl where delivered_at is not null and left_at is not null),
      'with_promise', (select count(*) from dl where status = 'delivered' and promised_at is not null),
      'on_time', (select count(*) from dl where status = 'delivered' and promised_at is not null and delivered_at <= promised_at)),
    'tenants_list', (select coalesce(jsonb_agg(jsonb_build_object('name', q.name, 'slug', q.slug, 'status', q.status, 'plan', q.plan, 'subscription', q.sub,
                                                                  'orders', q.n, 'revenue_cents', q.rev, 'since', q.since) order by q.rev desc, q.name), '[]'::jsonb)
                       from (select t.name, t.slug, t.status, p.name plan, sub.status sub, coalesce(a.n, 0)::int n, coalesce(a.rev, 0)::bigint rev,
                                    (t.created_at at time zone t.timezone)::date since
                               from public.tenants t
                               left join public.subscriptions sub on sub.tenant_id = t.id
                               left join public.plans p on p.id = sub.plan_id
                               left join (select tenant_id, count(*) n, sum(total_cents) rev from s group by 1) a on a.tenant_id = t.id
                              order by rev desc, t.name limit 50) q),
    'by_day', (select coalesce(jsonb_agg(jsonb_build_object('date', d.day, 'orders', coalesce(a.n, 0), 'revenue_cents', coalesce(a.rev, 0),
                                                            'tenants', coalesce(a.t, 0)) order by d.day), '[]'::jsonb)
                 from (select p_from + i as day from generate_series(0, v_days - 1) i) d
                 left join (select local_date, count(*) n, sum(total_cents) rev, count(distinct tenant_id) t from s group by 1) a on a.local_date = d.day),
    'top_tenants', (select coalesce(jsonb_agg(jsonb_build_object('name', q.name, 'slug', q.slug, 'orders', q.n, 'revenue_cents', q.rev) order by q.rev desc, q.name), '[]'::jsonb)
                      from (select t.name, t.slug, count(*)::int n, sum(s.total_cents)::bigint rev from s join public.tenants t on t.id = s.tenant_id
                             group by t.id order by rev desc, t.name limit 8) q),
    'plans', (select coalesce(jsonb_agg(jsonb_build_object('key', p.key, 'name', p.name, 'tenants', x.n) order by x.n desc, p.name), '[]'::jsonb)
                from public.plans p join (select plan_id, count(*)::int n from public.subscriptions group by 1) x on x.plan_id = p.id),
    'subscriptions', (select coalesce(jsonb_object_agg(k, n), '{}'::jsonb) from (select status k, count(*) n from public.subscriptions group by 1) q),
    'payments', (select jsonb_build_object('created', count(*), 'approved', count(*) filter (where p.approved_at is not null),
                                           'expired', count(*) filter (where p.status = 'expired'), 'failed', count(*) filter (where p.status = 'failed'),
                                           'late', count(*) filter (where p.late))
                   from public.payments p join cur c on c.id = p.order_id),                 -- pelo dia do pedido, como todo o resto (e não pelo relógio do servidor)
    'by_method', (select coalesce(jsonb_object_agg(k, n), '{}'::jsonb)
                    from (select p.method k, count(*) n from public.payments p join cur c on c.id = p.order_id where p.approved_at is not null group by 1) q),
    'by_modality', (select coalesce(jsonb_object_agg(k, n), '{}'::jsonb) from (select modality k, count(*) n from s group by 1) q),
    'by_channel', (select coalesce(jsonb_object_agg(k, n), '{}'::jsonb) from (select channel k, count(*) n from s group by 1) q)
  ) into v;
  return v;
end $$;

-- ───────────── cupom de primeira compra vale para quem nunca teve pedido confirmado ─────────────
create or replace function app.coupon_discount(p_tenant uuid, p_code text, p_subtotal_cents bigint, p_channel text, p_customer uuid, p_lines jsonb)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare c public.coupons; v_base bigint; v_disc bigint; v_restricted boolean;
begin
  if not app.plan_feature(p_tenant, 'coupons') then perform app.fail('coupon_invalid', jsonb_build_object('reason', 'coupons_not_available')); end if;
  select * into c from public.coupons where tenant_id = p_tenant and code = upper(btrim(p_code));
  if not found then perform app.fail('coupon_invalid', jsonb_build_object('reason', 'not_found')); end if;
  if not c.is_active or c.archived_at is not null then perform app.fail('coupon_invalid', jsonb_build_object('reason', 'inactive')); end if;
  if c.starts_at is not null and c.starts_at > now() then perform app.fail('coupon_invalid', jsonb_build_object('reason', 'not_started')); end if;
  if c.ends_at is not null and c.ends_at <= now() then perform app.fail('coupon_invalid', jsonb_build_object('reason', 'expired')); end if;
  if not (p_channel = any (c.channels)) then perform app.fail('coupon_invalid', jsonb_build_object('reason', 'channel')); end if;
  if p_subtotal_cents < c.min_order_cents then perform app.fail('coupon_invalid', jsonb_build_object('reason', 'min_order', 'min_order_cents', c.min_order_cents)); end if;
  if c.first_order_only and exists (select 1 from public.orders o where o.tenant_id = p_tenant and o.customer_id = p_customer and o.confirmed_at is not null) then
    perform app.fail('coupon_invalid', jsonb_build_object('reason', 'first_order_only'));
  end if;
  if c.max_uses is not null and app.coupon_uses(c.id) >= c.max_uses then perform app.fail('coupon_invalid', jsonb_build_object('reason', 'exhausted')); end if;
  if c.max_uses_per_customer is not null and app.coupon_uses(c.id, p_customer) >= c.max_uses_per_customer then
    perform app.fail('coupon_invalid', jsonb_build_object('reason', 'customer_limit'));
  end if;
  select exists (select 1 from public.coupon_products cp where cp.coupon_id = c.id) into v_restricted;
  if v_restricted then
    select coalesce(sum((l ->> 'line')::bigint), 0) into v_base from jsonb_array_elements(p_lines) l
     where exists (select 1 from public.coupon_products cp where cp.coupon_id = c.id and cp.product_id = (l ->> 'product_id')::uuid);
    if v_base = 0 then perform app.fail('coupon_invalid', jsonb_build_object('reason', 'no_eligible_products')); end if;
  else
    v_base := p_subtotal_cents;
  end if;
  v_disc := case c.kind when 'percent' then least((v_base * c.value) / 100, coalesce(c.max_discount_cents, v_base)) else least(c.value, v_base) end;
  v_disc := least(v_disc, p_subtotal_cents);
  if v_disc <= 0 then perform app.fail('coupon_invalid', jsonb_build_object('reason', 'no_discount')); end if;
  return jsonb_build_object('coupon_id', c.id, 'discount_cents', v_disc, 'code', c.code);
end $$;

-- ───────────── vitrine · public.store_info ─────────────
create or replace function public.store_info(p_slug text) returns jsonb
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
      -- como o cliente pode receber e pagar AGORA: o que a loja ligou (o pagamento é feito na entrega ou na retirada)
      'modalities', (select coalesce(jsonb_agg(m order by case m when 'delivery' then 1 else 2 end), '[]'::jsonb)
                       from unnest(s.modalities_enabled) m where m in ('delivery','pickup')),
      'payment_methods', (select coalesce(jsonb_agg(m order by case m when 'cash' then 1 when 'pix' then 2 when 'credit_card' then 3 else 4 end), '[]'::jsonb)
                            from unnest(s.payment_methods_enabled) m),
      'prep_time_min', s.prep_time_min, 'delivery_time_min', s.delivery_time_min,
      'branches', (select coalesce(jsonb_agg(jsonb_build_object('id', b.id, 'name', b.name, 'city', b.city, 'district', b.district,
                                                             'street', b.street, 'number', b.number, 'state', b.state,
                                                             'default', b.is_default, 'open', app.is_open(v_t, b.id, now()))
                                              order by b.is_default desc, b.name), '[]'::jsonb)
                     from public.branches b where b.tenant_id = v_t and b.is_active),
      'hours', (select coalesce(jsonb_agg(jsonb_build_object('weekday', h.weekday, 'opens_min', h.opens_min, 'closes_min', h.closes_min)
                                          order by h.weekday, h.opens_min), '[]'::jsonb)
                  from public.business_hours h where h.tenant_id = v_t and h.branch_id = v_def))
    from public.tenants t join public.tenant_settings s on s.tenant_id = t.id where t.id = v_t);
end $$;

-- ───────────── saúde da plataforma · public.platform_health ─────────────
create or replace function public.platform_health() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  if not app.is_platform_admin() then perform app.fail('forbidden'); end if;
  return jsonb_build_object(
    'generated_at', now(),
    'tenants', (select coalesce(jsonb_object_agg(status, n), '{}'::jsonb) from (select status, count(*) n from public.tenants group by status) t),
    'subscriptions', (select coalesce(jsonb_object_agg(status, n), '{}'::jsonb) from (select status, count(*) n from public.subscriptions group by status) t),
    'queues', jsonb_build_object(
      'unconfirmed_orders_overdue',  (select count(*) from public.orders o join public.tenant_settings s on s.tenant_id = o.tenant_id
                                       where o.status = 'pending_confirmation' and o.created_at + make_interval(mins => s.confirm_expire_minutes) < now() - interval '5 minutes'),
      'refunds_failed',              (select count(*) from public.refunds where status = 'failed'),
      'messages_stuck',              (select count(*) from public.message_logs where status = 'queued' and mode = 'api' and next_attempt_at < now() - interval '15 minutes'),
      'delivery_incidents_open',     (select count(*) from public.delivery_incidents where resolved_at is null)),
    'last_24h', jsonb_build_object(
      'errors',            (select count(*) from public.system_events where level = 'error' and created_at > now() - interval '24 hours'),
      'orders_created',    (select count(*) from public.orders where created_at > now() - interval '24 hours')));
end $$;

-- ───────────── 6. regras novas: recebimento, devolução, cancelamento, expiração ─────────────
-- O método e o troco só mudam por função (e o método só enquanto o pagamento está a receber).
create or replace function app.guard_payments() returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' then perform app.fail('payment_delete_forbidden'); end if;                -- I14
  if new.tenant_id <> old.tenant_id or new.order_id <> old.order_id or new.amount_cents <> old.amount_cents
     or new.reference <> old.reference or (new.method <> old.method and old.status <> 'pending') then
    perform app.fail('payment_identity_immutable');
  end if;
  if (new.status is distinct from old.status or new.refunded_cents <> old.refunded_cents or new.late <> old.late
      or new.approved_at is distinct from old.approved_at or new.method <> old.method
      or new.change_for_cents is distinct from old.change_for_cents) and not app.is_internal() then
    perform app.fail('payment_change_via_function_only');
  end if;
  return new;
end $$;

-- A loja registra o recebimento (dinheiro, maquininha ou Pix direto para a conta dela) quando o dinheiro entra.
create function public.register_payment(p_tenant uuid, p_order uuid, p_method text default null, p_note text default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare o public.orders; pay public.payments; v_method text;
begin
  select * into o from public.orders where tenant_id = p_tenant and id = p_order for update;
  if not found then perform app.fail('order_not_found'); end if;
  if not app.can_write(p_tenant, o.branch_id, 'payments.register') then perform app.fail('forbidden'); end if;
  if o.status not in ('confirmed','preparing','ready','out_for_delivery','completed') then
    perform app.fail('payment_not_registrable', jsonb_build_object('status', o.status));         -- antes da confirmação ou depois do cancelamento
  end if;
  select * into pay from public.payments where tenant_id = p_tenant and order_id = p_order order by created_at desc limit 1 for update;
  if not found then perform app.fail('payment_not_found'); end if;
  if pay.status <> 'pending' then perform app.fail('payment_already_registered', jsonb_build_object('status', pay.status)); end if;
  v_method := coalesce(nullif(btrim(p_method), ''), pay.method);
  if v_method not in ('cash','pix','credit_card','debit_card') then perform app.fail('method_not_enabled', jsonb_build_object('method', v_method)); end if;
  if length(coalesce(p_note, '')) > 200 then perform app.fail('invalid_notes'); end if;
  update public.payments
     set method = v_method, status = 'approved', approved_at = now(), net_cents = amount_cents,
         change_for_cents = case when v_method = 'cash' then change_for_cents end
   where id = pay.id;
  update public.orders set paid_at = now() where tenant_id = p_tenant and id = p_order;
  perform app.audit(p_tenant, 'payment_registered', 'payments', pay.id::text, null,
                    jsonb_build_object('order_id', p_order, 'method', v_method, 'amount_cents', pay.amount_cents, 'note', nullif(btrim(p_note), '')));
  perform app.run_hooks('payment.approved', p_tenant, pay.id);                                    -- lança a venda no financeiro
  return jsonb_build_object('payment_id', pay.id, 'order_id', p_order, 'method', v_method, 'amount_cents', pay.amount_cents);
end $$;

-- Devolução manual: a loja devolveu o dinheiro ao cliente e registra aqui (sai do caixa). Nada é processado por provedor.
create function public.register_refund(p_tenant uuid, p_payment uuid, p_amount_cents bigint, p_reason text, p_key text default null) returns uuid
language plpgsql security definer set search_path = '' as $$
declare v_order uuid; v_id uuid;
begin
  if not app.can_write(p_tenant, null, 'payments.refund') then perform app.fail('forbidden'); end if;
  if length(btrim(coalesce(p_reason, ''))) < 3 then perform app.fail('reason_required'); end if;
  select p.order_id into v_order from public.payments p where p.tenant_id = p_tenant and p.id = p_payment;
  if not found then perform app.fail('payment_not_found'); end if;
  perform 1 from public.orders where tenant_id = p_tenant and id = v_order for update;           -- ordem de trava: pedido, depois pagamento
  v_id := app.request_refund_core(p_tenant, p_payment, p_amount_cents, p_reason, auth.uid(), coalesce(p_key, 'manual:' || gen_random_uuid()::text));
  perform app.complete_refund(v_id);
  return v_id;
end $$;

create function app.cancel_order_core(p_tenant uuid, p_order uuid, p_kind text, p_reason_code text, p_reason_text text,
                                      p_actor_type text, p_actor uuid, p_policy text, p_partial_cents bigint default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare o public.orders; pay public.payments; v_refund uuid; v_amount bigint := 0; v_policy text := 'none'; v_reserved bigint;
begin
  select * into o from public.orders where tenant_id = p_tenant and id = p_order for update;
  if not found then perform app.fail('order_not_found'); end if;
  if p_policy not in ('full','partial','none') then perform app.fail('invalid_refund_policy'); end if;
  if o.status not in ('pending_confirmation','confirmed','preparing','ready','out_for_delivery') then
    perform app.fail('invalid_transition', jsonb_build_object('from', o.status, 'to', 'cancelled'));
  end if;
  select * into pay from public.payments where tenant_id = p_tenant and order_id = p_order order by created_at desc limit 1 for update;
  if found and pay.status = 'pending' then
    update public.payments set status = 'cancelled' where id = pay.id;                           -- nada foi recebido: só fecha o registro
  elsif found and pay.status in ('approved','partially_refunded') then                           -- já recebido: devolução registrada na hora
    if o.status = 'confirmed' and p_policy <> 'full' then perform app.fail('full_refund_required'); end if;   -- decisão A8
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
      perform app.complete_refund(v_refund);
      v_policy := p_policy;
    end if;
  end if;
  perform app.order_transition(p_tenant, p_order, 'cancelled', p_actor_type, p_actor, coalesce(nullif(btrim(p_reason_text), ''), p_reason_code));
  insert into public.order_cancellations (tenant_id, order_id, kind, reason_code, reason_text, requested_by, decided_by, refund_policy_applied, refund_id)
  values (p_tenant, p_order, p_kind, p_reason_code, p_reason_text, case when p_actor_type = 'customer' then null else p_actor end, p_actor, v_policy, v_refund);
  return jsonb_build_object('order_id', p_order, 'status', 'cancelled', 'refund_id', v_refund, 'refund_cents', v_amount, 'policy', v_policy);
end $$;

create or replace function public.cancel_order(p_tenant uuid, p_order uuid, p_reason_code text, p_reason_text text default null,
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
  v_kind := case o.status when 'pending_confirmation' then 'before_payment' when 'confirmed' then 'after_payment' else 'operational' end;
  return app.cancel_order_core(p_tenant, p_order, v_kind, p_reason_code, p_reason_text, 'user', auth.uid(), p_refund_policy, p_partial_cents);
end $$;

-- O cliente cancela pelo link do pedido até a loja começar o preparo, desde que nada tenha sido recebido ainda.
create or replace function public.customer_cancel_order(p_public_token text, p_reason text default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare o public.orders;
begin
  select * into o from public.orders where public_token = p_public_token for update;
  if not found then perform app.fail('order_not_found'); end if;
  if o.status not in ('pending_confirmation','confirmed')
     or exists (select 1 from public.payments p where p.tenant_id = o.tenant_id and p.order_id = o.id and p.status <> 'pending') then
    perform app.fail('cancel_not_allowed', jsonb_build_object('status', o.status));
  end if;
  return app.cancel_order_core(o.tenant_id, o.id, case when o.status = 'pending_confirmation' then 'before_payment' else 'customer_request' end,
                               'customer_cancelled', p_reason, 'customer', null, 'none');
end $$;

-- Rotina: a loja não confirmou a tempo (confirm_expire_minutes), o pedido é cancelado e o cliente é avisado.
create function public.expire_unconfirmed_orders(p_limit int default 200) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare r record; v_n int := 0;
begin
  for r in select o.tenant_id, o.id from public.orders o join public.tenant_settings s on s.tenant_id = o.tenant_id
            where o.status = 'pending_confirmation' and o.created_at + make_interval(mins => s.confirm_expire_minutes) < now()
            order by o.created_at limit greatest(1, least(coalesce(p_limit, 200), 1000)) loop
    perform app.cancel_order_core(r.tenant_id, r.id, 'before_payment', 'confirmation_expired', 'A loja não confirmou a tempo', 'system', null, 'none');
    v_n := v_n + 1;
  end loop;
  return jsonb_build_object('expired', v_n);
end $$;

-- ───────────── 7. abuso da vitrine: a barreira agora é a confirmação da loja ─────────────
create or replace function app.guard_storefront_abuse(p_tenant uuid, p_customer uuid, p_channel text) returns void
language plpgsql security definer set search_path = '' as $$
declare v_cap int; v_open int;
begin
  if p_channel is distinct from 'storefront' then return; end if;
  -- por telefone: no máximo 3 pedidos esperando a loja confirmar
  if (select count(*) from public.orders o where o.tenant_id = p_tenant and o.customer_id = p_customer and o.status = 'pending_confirmation') >= 3 then
    perform app.fail('too_many_pending_orders');
  end if;
  -- por loja: pedidos da vitrine ainda sem confirmação na última hora; só barra quem nunca teve um pedido confirmado nesta loja
  select s.storefront_unconfirmed_per_hour into v_cap from public.tenant_settings s where s.tenant_id = p_tenant;
  if v_cap is not null
     and not exists (select 1 from public.orders o where o.tenant_id = p_tenant and o.customer_id = p_customer and o.confirmed_at is not null) then
    select count(*) into v_open from public.orders o
     where o.tenant_id = p_tenant and o.channel = 'storefront' and o.confirmed_at is null and o.created_at > now() - interval '1 hour';
    if v_open >= v_cap then perform app.fail('storefront_busy'); end if;
  end if;
end $$;

-- ───────────── 8. avisos ─────────────
create function app.hook_msg_received(p_tenant uuid, p_order uuid) returns void language plpgsql security definer set search_path = '' as $$
begin
  -- com aceite automático o cliente recebe só a confirmação; com aceite manual, avisa que o pedido chegou e a loja vai confirmar
  if (select s.accept_mode from public.tenant_settings s where s.tenant_id = p_tenant) = 'manual' then
    perform app.enqueue_message(p_tenant, p_order, 'order.received', 'order:' || p_order || ':order.received');
  end if;
end $$;

create or replace function app.hook_msg_cancelled(p_tenant uuid, p_order uuid) returns void language plpgsql security definer set search_path = '' as $$
begin
  -- quem cancelou o próprio pedido não precisa de aviso; recusa ou vencimento da loja, sim
  if not exists (select 1 from public.order_status_history h
                  where h.tenant_id = p_tenant and h.order_id = p_order and h.to_status = 'cancelled' and h.actor_type = 'customer') then
    perform app.enqueue_message(p_tenant, p_order, 'order.cancelled', 'order:' || p_order || ':order.cancelled');
  end if;
end $$;

create or replace function app.hook_ntf_accept(p_tenant uuid, p_order uuid) returns void language plpgsql security definer set search_path = '' as $$
declare o public.orders;
begin
  select * into o from public.orders where tenant_id = p_tenant and id = p_order;
  if (select s.accept_mode from public.tenant_settings s where s.tenant_id = p_tenant) = 'manual' then
    perform app.notify(p_tenant, o.branch_id, 'accept_pending', 'orders.confirm', 'Pedido #' || o.display_number || ' aguardando confirmação',
                       'order', p_order, 'accept:' || p_order);
  end if;
end $$;

-- ───────────── 9. ganchos do novo fluxo ─────────────
insert into app.hooks (event, seq, fn) values
 ('order.created',   15, 'app.hook_auto_accept(uuid, uuid)'::regprocedure::regproc),
 ('order.created',   40, 'app.hook_msg_received(uuid, uuid)'::regprocedure::regproc),
 ('order.created',   50, 'app.hook_ntf_accept(uuid, uuid)'::regprocedure::regproc),
 ('order.confirmed', 30, 'app.hook_coupon_redeem(uuid, uuid)'::regprocedure::regproc),
 ('order.cancelled', 45, 'app.hook_ntf_accepted(uuid, uuid)'::regprocedure::regproc);

-- ───────────── 10. permissões das funções ─────────────
grant execute on function public.register_payment(uuid, uuid, text, text), public.register_refund(uuid, uuid, bigint, text, text) to authenticated;
grant execute on function public.expire_unconfirmed_orders(int), public.anonymize_unconfirmed_customers(int, int) to service_role;
grant select on public.payments, public.refunds to authenticated;
-- quem registra o recebimento precisa ver o pagamento do pedido (forma escolhida, valor, troco); sem isto o atendente não via o botão
drop policy payments_read on public.payments;
create policy payments_read on public.payments for select to authenticated
  using (app.has_permission(tenant_id, null, 'payments.read') or app.has_permission(tenant_id, null, 'payments.register'));
