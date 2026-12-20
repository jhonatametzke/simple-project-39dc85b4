-- MarmitaFlow · 0014 · Fase 9: planos comerciais, monitoramento da plataforma e fechamento da LGPD
-- Nada aqui define preço nem prazo de retenção: são decisões comerciais e jurídicas (A5, A13). O banco só passa a ter onde guardá-las.

-- ───────────── planos comerciais ─────────────
alter table public.plans
  add column description text check (description is null or length(description) <= 300),
  add column price_cents bigint check (price_cents is null or price_cents >= 0);       -- nulo = preço ainda não definido (etapa comercial)

-- O administrador da plataforma cria ou ajusta um plano. Só chaves conhecidas entram em limites e recursos:
-- um erro de digitação não pode virar um limite que ninguém aplica.
create function public.admin_set_plan(p_key text, p_name text, p_limits jsonb, p_features jsonb,
                                      p_price_cents bigint default null, p_active boolean default true,
                                      p_description text default null) returns uuid
language plpgsql security definer set search_path = '' as $$
declare k text; v jsonb; v_id uuid;
begin
  if not app.is_platform_admin_full() then perform app.fail('forbidden'); end if;
  if p_key !~ '^[a-z][a-z0-9_]{1,29}$' then perform app.fail('invalid_plan_key'); end if;
  if length(btrim(coalesce(p_name, ''))) not between 1 and 60 then perform app.fail('invalid_plan_name'); end if;
  if jsonb_typeof(p_limits) is distinct from 'object' or jsonb_typeof(p_features) is distinct from 'object' then perform app.fail('invalid_plan_json'); end if;
  for k, v in select * from jsonb_each(p_limits) loop
    if k not in ('max_branches','max_users','max_products','max_orders_month') then perform app.fail('unknown_limit', jsonb_build_object('key', k)); end if;
    if jsonb_typeof(v) = 'null' then continue; end if;                                -- nulo = sem limite
    if jsonb_typeof(v) <> 'number' or (v #>> '{}') !~ '^\d{1,9}$' then perform app.fail('invalid_limit', jsonb_build_object('key', k)); end if;
  end loop;
  for k, v in select * from jsonb_each(p_features) loop
    if k in ('coupons','stock') then
      if jsonb_typeof(v) <> 'boolean' then perform app.fail('invalid_feature', jsonb_build_object('key', k)); end if;
    elsif k = 'reports' then
      if v not in ('"basic"'::jsonb, '"full"'::jsonb) then perform app.fail('invalid_feature', jsonb_build_object('key', k)); end if;
    else perform app.fail('unknown_feature', jsonb_build_object('key', k)); end if;
  end loop;
  if p_price_cents is not null and p_price_cents < 0 then perform app.fail('invalid_price'); end if;
  insert into public.plans (key, name, limits, features, price_cents, is_active, description)
  values (p_key, btrim(p_name), p_limits, p_features, p_price_cents, coalesce(p_active, true), p_description)
  on conflict (key) do update
     set name = excluded.name, limits = excluded.limits, features = excluded.features,
         price_cents = excluded.price_cents, is_active = excluded.is_active, description = excluded.description
  returning id into v_id;
  perform app.audit(null, 'plan_set', 'plans', p_key, null, jsonb_build_object('limits', p_limits, 'features', p_features, 'price_cents', p_price_cents));
  return v_id;
end $$;

-- Quanto do plano o restaurante já usa. Os limites de unidades, usuários e produtos são aplicados no cadastro;
-- o de pedidos por mês é apenas informativo: a venda ao cliente final nunca é bloqueada por plano (decisão comercial pendente).
create function public.tenant_plan_usage(p_tenant uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare s public.subscriptions; p public.plans; v_usage jsonb;
begin
  if not app.has_permission(p_tenant, null, 'settings.read') then perform app.fail('forbidden'); end if;
  select * into s from public.subscriptions where tenant_id = p_tenant;
  if not found then perform app.fail('not_found'); end if;
  select * into p from public.plans where id = s.plan_id;
  v_usage := jsonb_build_object(
    'max_branches',     (select count(*) from public.branches b where b.tenant_id = p_tenant and b.is_active),
    'max_users',        (select count(*) from public.tenant_memberships m where m.tenant_id = p_tenant and m.status = 'active'),
    'max_products',     (select count(*) from public.products x where x.tenant_id = p_tenant and x.status <> 'archived'),
    'max_orders_month', (select count(*) from public.orders o where o.tenant_id = p_tenant and o.status <> 'cancelled'
                            and o.created_at >= date_trunc('month', now())));
  return jsonb_build_object(
    'plan', jsonb_build_object('key', p.key, 'name', p.name, 'price_cents', p.price_cents, 'features', p.features),
    'subscription', jsonb_build_object('status', s.status, 'trial_ends_at', s.trial_ends_at, 'current_period_end', s.current_period_end),
    'limits', (select jsonb_object_agg(l.key, jsonb_build_object('limit', nullif(l.value, 'null'::jsonb), 'used', v_usage -> l.key,
                 'over', l.value <> 'null'::jsonb and (v_usage ->> l.key)::int > (l.value #>> '{}')::int)) from jsonb_each(p.limits) l));
end $$;

-- ───────────── monitoramento ─────────────
-- Fila e saúde da plataforma para o administrador: só contagens, nunca dados de cliente.
-- Cada número é algo que deveria estar zerado ou pequeno; crescer indica que uma rotina parou.
create function public.platform_health() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  if not app.is_platform_admin() then perform app.fail('forbidden'); end if;
  return jsonb_build_object(
    'generated_at', now(),
    'tenants', (select coalesce(jsonb_object_agg(status, n), '{}'::jsonb) from (select status, count(*) n from public.tenants group by status) t),
    'subscriptions', (select coalesce(jsonb_object_agg(status, n), '{}'::jsonb) from (select status, count(*) n from public.subscriptions group by status) t),
    'queues', jsonb_build_object(
      'payments_expired_not_closed', (select count(*) from public.payments where status = 'pending' and expires_at < now() - interval '5 minutes'),
      'charges_not_created',         (select count(*) from public.payments where status = 'pending' and provider_payment_id is null and created_at < now() - interval '2 minutes'),
      'provider_cancels_pending',    (select count(*) from public.payments where needs_provider_cancel and updated_at < now() - interval '10 minutes'),
      'refunds_not_sent',            (select count(*) from public.refunds where status = 'requested' and created_at < now() - interval '10 minutes'),
      'refunds_failed',              (select count(*) from public.refunds where status = 'failed'),
      'messages_stuck',              (select count(*) from public.message_logs where status = 'queued' and mode = 'api' and next_attempt_at < now() - interval '15 minutes'),
      'delivery_incidents_open',     (select count(*) from public.delivery_incidents where resolved_at is null)),
    'last_24h', jsonb_build_object(
      'webhooks_rejected', (select count(*) from public.system_events where event_type = 'webhook_rejected' and created_at > now() - interval '24 hours'),
      'amount_mismatches', (select count(*) from public.system_events where event_type = 'amount_mismatch' and created_at > now() - interval '24 hours'),
      'late_payments',     (select count(*) from public.system_events where event_type = 'late_payment' and created_at > now() - interval '24 hours'),
      'errors',            (select count(*) from public.system_events where level = 'error' and created_at > now() - interval '24 hours'),
      'orders_created',    (select count(*) from public.orders where created_at > now() - interval '24 hours')));
end $$;

-- ───────────── LGPD: direitos dos titulares e retenção ─────────────
-- Retenção (decisão A13): nenhum restaurante anonimiza clientes sozinho até definir o prazo. Valor nulo = nunca automaticamente.
alter table public.tenant_settings
  add column retention_months int check (retention_months is null or retention_months between 6 and 120);
grant update (retention_months) on public.tenant_settings to authenticated;

-- A anonimização passa a ter um núcleo sem checagem de permissão, usado pela ação do atendente e pela rotina de retenção.
create function app.anonymize_customer_core(p_tenant uuid, p_customer uuid, p_request uuid, p_source text) returns void
language plpgsql security definer set search_path = '' as $$
begin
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
  perform app.audit(p_tenant, 'customer_anonymized', 'customers', p_customer::text, null, jsonb_build_object('source', p_source));
end $$;

create or replace function public.anonymize_customer(p_tenant uuid, p_customer uuid, p_request uuid default null) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not app.can_write(p_tenant, null, 'customers.anonymize') then perform app.fail('forbidden'); end if;
  if not exists (select 1 from public.customers where tenant_id = p_tenant and id = p_customer) then perform app.fail('customer_not_found'); end if;
  perform app.anonymize_customer_core(p_tenant, p_customer, p_request, 'request');
end $$;

-- Acesso e portabilidade: tudo o que o restaurante guarda sobre a pessoa, num JSON que pode ser entregue a ela.
-- Não inclui dados de outros clientes, valores internos do restaurante nem identificadores técnicos.
create function public.export_customer_data(p_tenant uuid, p_customer uuid, p_request uuid default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare c public.customers; req public.data_subject_requests; v jsonb;
begin
  if not app.has_permission(p_tenant, null, 'customers.read') then perform app.fail('forbidden'); end if;
  select * into c from public.customers where tenant_id = p_tenant and id = p_customer;
  if not found then perform app.fail('customer_not_found'); end if;
  if c.anonymized_at is not null then perform app.fail('customer_anonymized'); end if;
  if p_request is not null then
    if not app.can_write(p_tenant, null, 'customers.write') then perform app.fail('forbidden'); end if;
    select * into req from public.data_subject_requests where tenant_id = p_tenant and id = p_request and customer_id = p_customer;
    if not found then perform app.fail('request_not_found'); end if;
    if req.type not in ('access','portability') then perform app.fail('request_type_mismatch'); end if;
  end if;
  v := jsonb_build_object(
    'generated_at', now(),
    'customer', jsonb_build_object('name', c.name, 'phone', c.phone, 'email', c.email, 'registered_at', c.created_at),
    'addresses', (select coalesce(jsonb_agg(to_jsonb(a) - 'tenant_id' - 'customer_id' - 'id' order by a.created_at), '[]'::jsonb)
                    from public.customer_addresses a where a.tenant_id = p_tenant and a.customer_id = p_customer),
    'preferences', (select coalesce(jsonb_object_agg(p.key, p.value), '{}'::jsonb)
                      from public.customer_preferences p where p.tenant_id = p_tenant and p.customer_id = p_customer),
    'consents', (select coalesce(jsonb_agg(jsonb_build_object('purpose', k.purpose, 'granted_at', k.granted_at, 'revoked_at', k.revoked_at,
                                                              'source', k.source, 'policy_version', k.policy_version) order by k.granted_at), '[]'::jsonb)
                   from public.customer_consents k where k.tenant_id = p_tenant and k.customer_id = p_customer),
    'orders', (select coalesce(jsonb_agg(jsonb_build_object(
                  'number', o.display_number, 'date', o.local_date, 'created_at', o.created_at, 'status', o.status, 'modality', o.modality,
                  'address', o.address_snapshot, 'notes', o.notes,
                  'subtotal_cents', o.subtotal_cents, 'discount_cents', o.discount_cents, 'delivery_fee_cents', o.delivery_fee_cents, 'total_cents', o.total_cents,
                  'items', (select coalesce(jsonb_agg(jsonb_build_object('name', i.name_snapshot, 'quantity', i.quantity, 'line_total_cents', i.line_total_cents, 'notes', i.notes)), '[]'::jsonb)
                              from public.order_items i where i.tenant_id = o.tenant_id and i.order_id = o.id)) order by o.created_at), '[]'::jsonb)
                 from public.orders o where o.tenant_id = p_tenant and o.customer_id = p_customer),
    'messages', (select jsonb_build_object('sent', count(*) filter (where m.status = 'sent'), 'total', count(*))
                   from public.message_logs m where m.tenant_id = p_tenant and m.customer_id = p_customer));
  if p_request is not null then
    update public.data_subject_requests set status = 'done', closed_at = now(), handled_by = auth.uid()
     where tenant_id = p_tenant and id = p_request and status in ('open','in_progress');
  end if;
  perform app.audit(p_tenant, 'customer_data_exported', 'customers', p_customer::text);       -- o conteúdo não vai para o log
  return v;
end $$;

-- Rotina de retenção (só o servidor): anonimiza quem não compra há mais que o prazo do restaurante, sem pedido em andamento
-- e sem pedido de acesso ou portabilidade aberto (a resposta ao titular vem antes).
create function public.run_retention(p_limit int default 500) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare r record; v_n int := 0;
begin
  for r in
    select c.tenant_id, c.id
      from public.customers c
      join public.tenant_settings s on s.tenant_id = c.tenant_id and s.retention_months is not null
     where c.anonymized_at is null
       and c.created_at < now() - make_interval(months => s.retention_months)
       and coalesce((select max(o.created_at) from public.orders o where o.tenant_id = c.tenant_id and o.customer_id = c.id), c.created_at)
           < now() - make_interval(months => s.retention_months)
       and not exists (select 1 from public.orders o where o.tenant_id = c.tenant_id and o.customer_id = c.id and o.status not in ('completed','cancelled'))
       and not exists (select 1 from public.data_subject_requests q where q.tenant_id = c.tenant_id and q.customer_id = c.id
                          and q.type in ('access','portability') and q.status in ('open','in_progress'))
     order by c.created_at
     limit greatest(1, least(coalesce(p_limit, 500), 5000))
  loop
    perform app.anonymize_customer_core(r.tenant_id, r.id, null, 'retention');
    v_n := v_n + 1;
  end loop;
  return jsonb_build_object('anonymized', v_n);
end $$;

grant execute on function public.admin_set_plan(text, text, jsonb, jsonb, bigint, boolean, text), public.tenant_plan_usage(uuid),
  public.platform_health(), public.export_customer_data(uuid, uuid, uuid) to authenticated;
grant execute on function public.run_retention(int) to service_role;
