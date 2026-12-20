-- 0020 · Abuso da vitrine: enxurrada de pedidos sem pagamento e bloqueio de um telefone (auditoria M1 e M2)
--
-- M1. A vitrine é aberta: qualquer um cria pedido (e cliente) com telefone inventado, sem limite. Pedido sem pagamento não chega à
--     cozinha, mas enche a lista de clientes, grava dado de pessoas que não existem e lota «Aguardando pagamento».
-- M2. O limite de 3 pedidos aguardando pagamento por telefone pode ser usado contra o dono do telefone: 3 pedidos falsos e ele não
--     consegue pedir. Sem verificar o telefone (código por mensagem) não dá para saber quem é o dono.
--
-- O que o banco consegue fazer sozinho (e esta migração faz):
--  1. Teto por loja de pedidos da vitrine SEM pagamento na última hora (`tenant_settings.storefront_unpaid_per_hour`, padrão 60).
--     Passou do teto, só barra quem NUNCA pagou naquela loja: cliente que já pagou antes continua pedindo, e o pedido feito por
--     quem atende (balcão, WhatsApp) nunca é barrado. Assim o teto não vira um jeito de tirar a loja do ar para quem já é cliente.
--  2. O limite de 3 pedidos pendentes por telefone vale só para a vitrine; quem atende faz o pedido do cliente pelo painel.
--  3. Rotina `anonymize_unpaid_customers`: anonimiza cliente que só tem pedidos nunca pagos e parados há dias.
--
-- O que NÃO está aqui e continua dependendo de infraestrutura: limite de requisições por origem (gateway) e verificação anti-robô
-- no fechamento do pedido, e a verificação do telefone por código. O banco não enxerga a origem da requisição.

alter table public.tenant_settings
  add column storefront_unpaid_per_hour int not null default 60 check (storefront_unpaid_per_hour between 1 and 1000);
grant update (storefront_unpaid_per_hour) on public.tenant_settings to authenticated;

-- Limites aplicados na criação do pedido. Só a vitrine (visitante anônimo) é limitada; quem atende responde pelo pedido.
create function app.guard_storefront_abuse(p_tenant uuid, p_customer uuid, p_channel text) returns void
language plpgsql security definer set search_path = '' as $$
declare v_cap int; v_unpaid int;
begin
  if p_channel is distinct from 'storefront' then return; end if;
  -- M2 · por telefone: o mesmo limite de antes (3 pedidos aguardando pagamento)
  if (select count(*) from public.orders o where o.tenant_id = p_tenant and o.customer_id = p_customer and o.status = 'pending_payment') >= 3 then
    perform app.fail('too_many_pending_orders');
  end if;
  -- M1 · por loja: pedidos da vitrine sem pagamento na última hora; só barra quem nunca pagou nesta loja
  select s.storefront_unpaid_per_hour into v_cap from public.tenant_settings s where s.tenant_id = p_tenant;
  if v_cap is not null
     and not exists (select 1 from public.orders o where o.tenant_id = p_tenant and o.customer_id = p_customer and o.paid_at is not null) then
    select count(*) into v_unpaid from public.orders o
     where o.tenant_id = p_tenant and o.channel = 'storefront' and o.paid_at is null and o.created_at > now() - interval '1 hour';
    if v_unpaid >= v_cap then perform app.fail('storefront_busy'); end if;
  end if;
end $$;

-- create_order_core: igual ao da 0008, trocando só o bloco do limite por telefone pela chamada acima.
create or replace function app.create_order_core(p_tenant uuid, p_in jsonb, p_channel text, p_attended_by uuid) returns jsonb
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

-- Limpeza: anonimiza cliente que tem pedidos mas nenhum nunca foi pago, nenhum está em aberto e o último tem mais de p_days dias
-- (o rastro que a enxurrada deixa). Cliente sem nenhum pedido (cadastrado por quem atende) e cliente com pedido pago não entram.
create function public.anonymize_unpaid_customers(p_days int default 7, p_limit int default 500) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare r record; v_n int := 0; v_days int := greatest(1, coalesce(p_days, 7));
begin
  for r in
    select c.tenant_id, c.id
      from public.customers c
     where c.anonymized_at is null
       and exists (select 1 from public.orders o where o.tenant_id = c.tenant_id and o.customer_id = c.id)
       and not exists (select 1 from public.orders o where o.tenant_id = c.tenant_id and o.customer_id = c.id
                          and (o.paid_at is not null or o.status not in ('pending_payment', 'cancelled')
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
grant execute on function public.anonymize_unpaid_customers(int, int) to service_role;
