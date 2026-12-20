-- MarmitaFlow · 0011 · WhatsApp híbrido e avisos (Fase 6)
-- Decisão A6: o MVP começa por botão/link (a mensagem fica pronta e a pessoa envia pelo próprio WhatsApp);
-- o modo «api» (envio automático por provedor oficial) usa a mesma fila e só envia com consentimento do cliente.
-- Os avisos ao cliente nascem dos ganchos do pedido, da entrega e do reembolso (nunca de código solto no app).
-- Os avisos internos (notifications) alertam a equipe: pedido aguardando aceite, problema na entrega, reembolso
-- que falhou, pagamento tardio, mensagem que não saiu. Não carregam nome nem telefone do cliente.

alter table public.tenant_settings
  add column public_base_url text check (public_base_url is null or public_base_url ~ '^https://[A-Za-z0-9.-]+(:\d+)?$');
grant update (public_base_url) on public.tenant_settings to authenticated;

-- ───────────── conexão com o WhatsApp ─────────────
create table public.whatsapp_connections (
  tenant_id uuid not null references public.tenants(id) on delete restrict,
  id uuid primary key default gen_random_uuid(),
  branch_id uuid,                                                   -- nulo = vale para o restaurante todo
  mode text not null default 'link' check (mode in ('link','api')),
  phone text not null check (phone ~ '^\d{12,13}$'),
  provider text check (provider is null or length(btrim(provider)) between 2 and 40),
  credentials_ref text check (credentials_ref is null or credentials_ref ~ '^(vault|secret|env):[A-Za-z0-9_./-]{1,100}$'),
  status text not null default 'pending' check (status in ('pending','connected','disconnected','error')),
  last_error text check (last_error is null or length(last_error) <= 300),
  verified_at timestamptz,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (tenant_id, id),
  foreign key (tenant_id, branch_id) references public.branches (tenant_id, id),
  check (mode = 'link' or (provider is not null and credentials_ref is not null))
);
create unique index whatsapp_connections_one_active on public.whatsapp_connections
  (tenant_id, coalesce(branch_id, '00000000-0000-0000-0000-000000000000'::uuid)) where is_active;
create trigger whatsapp_connections_updated before update on public.whatsapp_connections for each row execute function app.set_updated_at();
create trigger whatsapp_connections_audit after insert or update on public.whatsapp_connections for each row execute function app.audit_row_masked();

-- ───────────── modelos de mensagem ─────────────
-- Variáveis aceitas: {{nome}} {{numero}} {{loja}} {{link}} {{previsao}} {{situacao}}. Qualquer outra é recusada.
create table app.default_templates (
  event text primary key,
  body text not null,
  enabled_default boolean not null default true
);
insert into app.default_templates (event, body, enabled_default) values
 ('payment.approved',  'Olá, {{nome}}! Recebemos o pagamento do pedido #{{numero}} na {{loja}}. Assim que o restaurante aceitar, avisamos você. Acompanhe: {{link}}', true),
 ('order.confirmed',   'Olá, {{nome}}! Seu pedido #{{numero}} na {{loja}} foi confirmado e já está indo para a cozinha. Previsão: {{previsao}}. Acompanhe: {{link}}', true),
 ('order.preparing',   '{{nome}}, seu pedido #{{numero}} está em preparo.', false),
 ('order.ready',       'Pedido #{{numero}}: {{situacao}}. Acompanhe: {{link}}', true),
 ('order.out_for_delivery', 'Pedido #{{numero}}: {{situacao}}. Acompanhe: {{link}}', true),
 ('order.completed',   'Pedido #{{numero}}: {{situacao}}. Obrigado por pedir na {{loja}}, {{nome}}!', true),
 ('order.cancelled',   'Olá, {{nome}}. O pedido #{{numero}} da {{loja}} foi cancelado. Se houve pagamento, o reembolso é feito pelo mesmo meio. Detalhes: {{link}}', true),
 ('refund.completed',  '{{nome}}, o reembolso do pedido #{{numero}} foi concluído. O prazo para aparecer na fatura ou na conta depende do seu banco.', true);

create table public.message_templates (
  tenant_id uuid not null references public.tenants(id) on delete restrict,
  id uuid primary key default gen_random_uuid(),
  event text not null check (event in ('payment.approved','order.confirmed','order.preparing','order.ready','order.out_for_delivery','order.completed','order.cancelled','refund.completed')),
  channel text not null default 'whatsapp' check (channel = 'whatsapp'),
  body text not null check (length(btrim(body)) between 5 and 1000),
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (tenant_id, id),
  unique (tenant_id, event, channel)
);
create trigger message_templates_updated before update on public.message_templates for each row execute function app.set_updated_at();
create trigger message_templates_audit after insert or update or delete on public.message_templates for each row execute function app.audit_row();

create function app.check_template_body() returns trigger language plpgsql set search_path = '' as $$
begin
  if regexp_replace(new.body, '\{\{\s*(nome|numero|loja|link|previsao|situacao)\s*\}\}', '', 'g') ~ '\{\{|\}\}' then
    perform app.fail('template_invalid_placeholder');
  end if;
  return new;
end $$;
create trigger message_templates_body before insert or update on public.message_templates for each row execute function app.check_template_body();

-- ───────────── fila de mensagens (e registro do que foi enviado) ─────────────
create table public.message_logs (
  tenant_id uuid not null references public.tenants(id) on delete restrict,
  id uuid primary key default gen_random_uuid(),
  branch_id uuid not null,
  order_id uuid not null,
  customer_id uuid,
  event text not null,
  channel text not null default 'whatsapp' check (channel = 'whatsapp'),
  mode text not null check (mode in ('link','api')),
  to_phone text,
  body text,
  status text not null default 'queued' check (status in ('queued','sent','failed','skipped')),
  skip_reason text check (skip_reason is null or skip_reason in ('no_consent','public_url_missing','dismissed_by_staff','anonymized')),
  attempts int not null default 0 check (attempts between 0 and 3),
  next_attempt_at timestamptz not null default now(),
  provider_message_id text,
  last_error text check (last_error is null or length(last_error) <= 300),
  sent_by uuid references public.users(id) on delete restrict,
  dedupe_key text not null,
  created_at timestamptz not null default now(),
  sent_at timestamptz,
  unique (tenant_id, id),
  unique (tenant_id, dedupe_key),
  foreign key (tenant_id, branch_id) references public.branches (tenant_id, id),
  foreign key (tenant_id, order_id) references public.orders (tenant_id, id),
  foreign key (tenant_id, customer_id) references public.customers (tenant_id, id) on delete set null (customer_id),
  check (status <> 'queued' or (to_phone is not null and body is not null)),
  check ((status = 'skipped') = (skip_reason is not null)),
  check (status <> 'sent' or sent_at is not null)
);
create index message_logs_queue on public.message_logs (next_attempt_at) where status = 'queued' and mode = 'api';
create index message_logs_order on public.message_logs (tenant_id, order_id, created_at);
create index message_logs_pending on public.message_logs (tenant_id, branch_id, created_at) where status = 'queued' and mode = 'link';

create function app.guard_message_logs() returns trigger language plpgsql set search_path = '' as $$
begin
  if tg_op = 'DELETE' then perform app.fail('message_log_delete_forbidden'); end if;
  if not app.is_internal() then perform app.fail('message_log_via_function_only'); end if;
  if new.tenant_id <> old.tenant_id or new.order_id <> old.order_id or new.event <> old.event or new.dedupe_key <> old.dedupe_key then
    perform app.fail('message_log_identity_immutable');
  end if;
  return new;
end $$;
create trigger message_logs_guard before update or delete on public.message_logs for each row execute function app.guard_message_logs();

-- Titular anonimizado: o texto enviado e o telefone saem do registro (o fato de ter havido aviso fica).
create function app.scrub_messages_on_anonymize() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if old.anonymized_at is null and new.anonymized_at is not null then
    update public.message_logs
       set to_phone = null, body = null,
           status = case when status = 'queued' then 'skipped' else status end,
           skip_reason = case when status = 'queued' then 'anonymized' else skip_reason end
     where tenant_id = new.tenant_id and customer_id = new.id;
  end if;
  return null;
end $$;
create trigger customers_scrub_messages after update of anonymized_at on public.customers for each row execute function app.scrub_messages_on_anonymize();

-- ───────────── avisos internos ─────────────
create table public.notifications (
  tenant_id uuid not null references public.tenants(id) on delete restrict,
  id uuid primary key default gen_random_uuid(),
  branch_id uuid,
  type text not null check (type in ('accept_pending','delivery_problem','refund_failed','late_payment','message_failed')),
  severity text not null default 'warn' check (severity in ('info','warn','critical')),
  required_permission text not null references public.permissions(key),
  title text not null check (length(title) between 3 and 200),
  ref_type text check (ref_type in ('order','delivery','payment','refund','message')),
  ref_id uuid,
  dedupe_key text not null,
  created_at timestamptz not null default now(),
  resolved_at timestamptz,
  unique (tenant_id, id),
  unique (tenant_id, dedupe_key),
  foreign key (tenant_id, branch_id) references public.branches (tenant_id, id)
);
create index notifications_open on public.notifications (tenant_id, created_at desc) where resolved_at is null;
create index notifications_ref on public.notifications (tenant_id, ref_type, ref_id);

create table public.notification_reads (
  tenant_id uuid not null references public.tenants(id) on delete restrict,
  notification_id uuid not null,
  user_id uuid not null references public.users(id) on delete cascade,
  read_at timestamptz not null default now(),
  primary key (notification_id, user_id),
  foreign key (tenant_id, notification_id) references public.notifications (tenant_id, id)
);

create function app.notify(p_tenant uuid, p_branch uuid, p_type text, p_perm text, p_title text, p_ref_type text, p_ref uuid,
                           p_dedupe text, p_severity text default 'warn') returns void
language sql security definer set search_path = '' as $$
  insert into public.notifications (tenant_id, branch_id, type, severity, required_permission, title, ref_type, ref_id, dedupe_key)
  values (p_tenant, p_branch, p_type, p_severity, p_perm, p_title, p_ref_type, p_ref, p_dedupe)
  on conflict (tenant_id, dedupe_key) do nothing
$$;
create function app.resolve_notifications(p_tenant uuid, p_ref_type text, p_ref uuid, p_type text default null) returns void
language sql security definer set search_path = '' as $$
  update public.notifications set resolved_at = now()
   where tenant_id = p_tenant and ref_type = p_ref_type and ref_id = p_ref and resolved_at is null and (p_type is null or type = p_type)
$$;

-- ───────────── montagem da mensagem ─────────────
create function app.url_encode(p text) returns text language sql immutable set search_path = '' as $$
  select coalesce(string_agg(case when b between 48 and 57 or b between 65 and 90 or b between 97 and 122 or b in (45, 46, 95, 126)
                                  then chr(b) else '%' || upper(lpad(to_hex(b), 2, '0')) end, '' order by i), '')
    from (select get_byte(s.bytes, i) as b, i
            from (select pg_catalog.convert_to(p, 'UTF8') as bytes) s, generate_series(0, length(s.bytes) - 1) i) t
$$;

create function app.wa_url(p_phone text, p_body text) returns text language sql immutable set search_path = '' as $$
  select 'https://wa.me/' || p_phone || '?text=' || app.url_encode(p_body)
$$;

-- O nome entra por último: se o cliente digitar «{{link}}» no nome, vira texto puro, nunca variável.
create function app.render_message(p_tpl text, p_order uuid) returns text
language plpgsql stable security definer set search_path = '' as $$
declare o public.orders; t public.tenants; s public.tenant_settings; v text;
begin
  select * into o from public.orders where id = p_order;
  select * into t from public.tenants where id = o.tenant_id;
  select * into s from public.tenant_settings where tenant_id = o.tenant_id;
  v := regexp_replace(p_tpl, '\{\{\s*(\w+)\s*\}\}', '{{\1}}', 'g');
  v := replace(v, '{{numero}}', o.display_number::text);
  v := replace(v, '{{loja}}', t.name);
  v := replace(v, '{{link}}', coalesce(s.public_base_url, '') || '/' || t.slug || '/pedido/' || o.public_token);
  v := replace(v, '{{previsao}}', coalesce(to_char(o.promised_at at time zone t.timezone, 'HH24:MI'), 'a combinar'));
  v := replace(v, '{{situacao}}', app.order_label(o.status, o.modality));
  v := replace(v, '{{nome}}', coalesce(nullif(split_part(btrim(o.customer_snapshot ->> 'name'), ' ', 1), ''), 'cliente'));
  return v;
end $$;

create function app.enqueue_message(p_tenant uuid, p_order uuid, p_event text, p_dedupe text) returns void
language plpgsql security definer set search_path = '' as $$
declare o public.orders; c public.whatsapp_connections; t public.message_templates; d app.default_templates;
        v_tpl text; v_phone text; v_status text := 'queued'; v_reason text; s public.tenant_settings;
begin
  select * into o from public.orders where tenant_id = p_tenant and id = p_order;
  if not found or o.modality = 'dine_in' then return; end if;                       -- quem está no balcão é atendido no balcão
  select * into c from public.whatsapp_connections w
   where w.tenant_id = p_tenant and w.is_active and w.status = 'connected' and (w.branch_id = o.branch_id or w.branch_id is null)
   order by (w.branch_id is null) limit 1;
  if not found then return; end if;
  select * into d from app.default_templates where event = p_event;
  select * into t from public.message_templates where tenant_id = p_tenant and event = p_event and channel = 'whatsapp';
  if found then
    if not t.is_active then return; end if;
    v_tpl := t.body;
  else
    if d.event is null or not d.enabled_default then return; end if;
    v_tpl := d.body;
  end if;
  v_phone := o.customer_snapshot ->> 'phone';
  if v_phone is null or (o.customer_snapshot ->> 'anonymized') is not null then return; end if;
  if c.mode = 'api' then
    select * into s from public.tenant_settings where tenant_id = p_tenant;
    if not exists (select 1 from public.customer_consents k where k.tenant_id = p_tenant and k.customer_id = o.customer_id and k.purpose = 'whatsapp' and k.revoked_at is null) then
      v_status := 'skipped'; v_reason := 'no_consent';
    elsif s.public_base_url is null then
      v_status := 'skipped'; v_reason := 'public_url_missing';
    end if;
  end if;
  insert into public.message_logs (tenant_id, branch_id, order_id, customer_id, event, mode, to_phone, body, status, skip_reason, dedupe_key)
  values (p_tenant, o.branch_id, p_order, o.customer_id, p_event, c.mode, v_phone, app.render_message(v_tpl, p_order), v_status, v_reason, p_dedupe)
  on conflict (tenant_id, dedupe_key) do nothing;
end $$;

-- ───────────── ganchos: avisos ao cliente ─────────────
create function app.hook_msg_paid(p_tenant uuid, p_order uuid) returns void language plpgsql security definer set search_path = '' as $$
begin
  -- com aceite automático o cliente recebe só a confirmação; com aceite manual, avisa que o pagamento chegou
  if (select s.accept_mode from public.tenant_settings s where s.tenant_id = p_tenant) = 'manual' then
    perform app.enqueue_message(p_tenant, p_order, 'payment.approved', 'order:' || p_order || ':payment.approved');
  end if;
end $$;
create function app.hook_msg_confirmed(p_tenant uuid, p_order uuid) returns void language sql security definer set search_path = '' as $$
  select app.enqueue_message(p_tenant, p_order, 'order.confirmed', 'order:' || p_order || ':order.confirmed') $$;
create function app.hook_msg_preparing(p_tenant uuid, p_order uuid) returns void language sql security definer set search_path = '' as $$
  select app.enqueue_message(p_tenant, p_order, 'order.preparing', 'order:' || p_order || ':order.preparing') $$;
create function app.hook_msg_ready(p_tenant uuid, p_order uuid) returns void language sql security definer set search_path = '' as $$
  select app.enqueue_message(p_tenant, p_order, 'order.ready', 'order:' || p_order || ':order.ready') $$;
create function app.hook_msg_out(p_tenant uuid, p_order uuid) returns void language sql security definer set search_path = '' as $$
  select app.enqueue_message(p_tenant, p_order, 'order.out_for_delivery', 'order:' || p_order || ':order.out_for_delivery') $$;
create function app.hook_msg_completed(p_tenant uuid, p_order uuid) returns void language sql security definer set search_path = '' as $$
  select app.enqueue_message(p_tenant, p_order, 'order.completed', 'order:' || p_order || ':order.completed') $$;
create function app.hook_msg_cancelled(p_tenant uuid, p_order uuid) returns void language plpgsql security definer set search_path = '' as $$
begin
  -- quem desistiu antes de pagar não precisa de aviso de cancelamento
  if exists (select 1 from public.orders o where o.tenant_id = p_tenant and o.id = p_order and o.paid_at is not null) then
    perform app.enqueue_message(p_tenant, p_order, 'order.cancelled', 'order:' || p_order || ':order.cancelled');
  end if;
end $$;
create function app.hook_msg_refund(p_tenant uuid, p_refund uuid) returns void language sql security definer set search_path = '' as $$
  select app.enqueue_message(p_tenant, r.order_id, 'refund.completed', 'refund:' || r.id) from public.refunds r where r.tenant_id = p_tenant and r.id = p_refund $$;

-- ───────────── ganchos: avisos internos ─────────────
create function app.hook_ntf_accept(p_tenant uuid, p_order uuid) returns void language plpgsql security definer set search_path = '' as $$
declare o public.orders;
begin
  select * into o from public.orders where tenant_id = p_tenant and id = p_order;
  if (select s.accept_mode from public.tenant_settings s where s.tenant_id = p_tenant) = 'manual' then
    perform app.notify(p_tenant, o.branch_id, 'accept_pending', 'orders.confirm', 'Pedido #' || o.display_number || ' pago e aguardando aceite',
                       'order', p_order, 'accept:' || p_order);
  end if;
end $$;
create function app.hook_ntf_accepted(p_tenant uuid, p_order uuid) returns void language sql security definer set search_path = '' as $$
  select app.resolve_notifications(p_tenant, 'order', p_order, 'accept_pending') $$;
create function app.hook_ntf_delivery_problem(p_tenant uuid, p_delivery uuid) returns void language plpgsql security definer set search_path = '' as $$
declare d public.deliveries; v_inc uuid; v_num int;
begin
  select * into d from public.deliveries where tenant_id = p_tenant and id = p_delivery;
  select i.id into v_inc from public.delivery_incidents i where i.tenant_id = p_tenant and i.delivery_id = p_delivery and i.resolved_at is null;
  select o.display_number into v_num from public.orders o where o.tenant_id = p_tenant and o.id = d.order_id;
  perform app.notify(p_tenant, d.branch_id, 'delivery_problem', 'deliveries.assign', 'Problema na entrega do pedido #' || v_num,
                     'delivery', p_delivery, 'dprob:' || coalesce(v_inc::text, p_delivery::text), 'critical');
end $$;
create function app.hook_ntf_delivery_moved(p_tenant uuid, p_delivery uuid) returns void language sql security definer set search_path = '' as $$
  select app.resolve_notifications(p_tenant, 'delivery', p_delivery, 'delivery_problem') $$;
create function app.hook_ntf_refund_failed(p_tenant uuid, p_refund uuid) returns void language plpgsql security definer set search_path = '' as $$
declare r public.refunds; v_num int;
begin
  select * into r from public.refunds where tenant_id = p_tenant and id = p_refund;
  select o.display_number into v_num from public.orders o where o.tenant_id = p_tenant and o.id = r.order_id;
  perform app.notify(p_tenant, null, 'refund_failed', 'payments.refund', 'Reembolso do pedido #' || v_num || ' falhou',
                     'refund', p_refund, 'rfail:' || p_refund || ':' || floor(extract(epoch from clock_timestamp()) * 1000)::bigint, 'critical');
end $$;
create function app.hook_ntf_refund_done(p_tenant uuid, p_refund uuid) returns void language sql security definer set search_path = '' as $$
  select app.resolve_notifications(p_tenant, 'refund', p_refund, 'refund_failed') $$;
create function app.hook_ntf_late_payment(p_tenant uuid, p_payment uuid) returns void language plpgsql security definer set search_path = '' as $$
declare v_num int;
begin
  select o.display_number into v_num from public.payments p join public.orders o on o.tenant_id = p.tenant_id and o.id = p.order_id where p.tenant_id = p_tenant and p.id = p_payment;
  perform app.notify(p_tenant, null, 'late_payment', 'payments.read', 'Pagamento tardio no pedido #' || v_num || ': reembolso automático aberto',
                     'payment', p_payment, 'late:' || p_payment);
end $$;

insert into app.hooks (event, seq, fn) values
 ('order.paid',             40, 'app.hook_msg_paid(uuid, uuid)'::regprocedure::regproc),
 ('order.confirmed',        40, 'app.hook_msg_confirmed(uuid, uuid)'::regprocedure::regproc),
 ('order.preparing',        40, 'app.hook_msg_preparing(uuid, uuid)'::regprocedure::regproc),
 ('order.ready',            40, 'app.hook_msg_ready(uuid, uuid)'::regprocedure::regproc),
 ('order.out_for_delivery', 40, 'app.hook_msg_out(uuid, uuid)'::regprocedure::regproc),
 ('order.completed',        40, 'app.hook_msg_completed(uuid, uuid)'::regprocedure::regproc),
 ('order.cancelled',        40, 'app.hook_msg_cancelled(uuid, uuid)'::regprocedure::regproc),
 ('refund.completed',       40, 'app.hook_msg_refund(uuid, uuid)'::regprocedure::regproc),
 ('order.paid',             50, 'app.hook_ntf_accept(uuid, uuid)'::regprocedure::regproc),
 ('order.confirmed',        50, 'app.hook_ntf_accepted(uuid, uuid)'::regprocedure::regproc),
 ('delivery.problem',       50, 'app.hook_ntf_delivery_problem(uuid, uuid)'::regprocedure::regproc),
 ('delivery.out_for_delivery', 50, 'app.hook_ntf_delivery_moved(uuid, uuid)'::regprocedure::regproc),
 ('delivery.awaiting_driver',  50, 'app.hook_ntf_delivery_moved(uuid, uuid)'::regprocedure::regproc),
 ('delivery.cancelled',     50, 'app.hook_ntf_delivery_moved(uuid, uuid)'::regprocedure::regproc),
 ('refund.failed',          50, 'app.hook_ntf_refund_failed(uuid, uuid)'::regprocedure::regproc),
 ('refund.completed',       50, 'app.hook_ntf_refund_done(uuid, uuid)'::regprocedure::regproc),
 ('payment.late_approved',  50, 'app.hook_ntf_late_payment(uuid, uuid)'::regprocedure::regproc);

-- ───────────── ações: conexão e modelos ─────────────
create function public.set_whatsapp_connection(p_tenant uuid, p_branch uuid, p_mode text, p_phone text,
                                               p_provider text default null, p_credentials_ref text default null) returns uuid
language plpgsql security definer set search_path = '' as $$
declare v_phone text := app.normalize_phone(p_phone); v_id uuid;
begin
  if not app.can_write(p_tenant, p_branch, 'messaging.manage') then perform app.fail('forbidden'); end if;
  if p_mode not in ('link','api') then perform app.fail('invalid_mode'); end if;
  if v_phone is null or v_phone !~ '^\d{12,13}$' then perform app.fail('invalid_phone'); end if;
  if p_mode = 'api' and (p_provider is null or p_credentials_ref is null) then perform app.fail('provider_required'); end if;
  update public.whatsapp_connections set is_active = false, status = 'disconnected'
   where tenant_id = p_tenant and is_active and branch_id is not distinct from p_branch;
  insert into public.whatsapp_connections (tenant_id, branch_id, mode, phone, provider, credentials_ref, status, verified_at)
  values (p_tenant, p_branch, p_mode, v_phone, p_provider, p_credentials_ref,
          case when p_mode = 'link' then 'connected' else 'pending' end, case when p_mode = 'link' then now() end)
  returning id into v_id;
  return v_id;
end $$;

create function public.disable_whatsapp_connection(p_tenant uuid, p_connection uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare c public.whatsapp_connections;
begin
  select * into c from public.whatsapp_connections where tenant_id = p_tenant and id = p_connection;
  if not found or not app.can_write(p_tenant, c.branch_id, 'messaging.manage') then perform app.fail('forbidden'); end if;
  update public.whatsapp_connections set is_active = false, status = 'disconnected' where tenant_id = p_tenant and id = p_connection;
end $$;

-- Verificação do número no provedor (feita pela rotina de borda, com service_role).
create function public.report_whatsapp_verification(p_connection uuid, p_ok boolean, p_error text default null) returns void
language sql security definer set search_path = '' as $$
  update public.whatsapp_connections
     set status = case when p_ok then 'connected' else 'error' end, verified_at = case when p_ok then now() end, last_error = left(p_error, 300)
   where id = p_connection and is_active and mode = 'api'
$$;

create function public.set_message_template(p_tenant uuid, p_event text, p_body text default null, p_active boolean default true) returns uuid
language plpgsql security definer set search_path = '' as $$
declare v_id uuid; v_body text;
begin
  if not app.can_write(p_tenant, null, 'messaging.manage') then perform app.fail('forbidden'); end if;
  select coalesce(p_body, (select d.body from app.default_templates d where d.event = p_event)) into v_body;
  if v_body is null then perform app.fail('invalid_event'); end if;
  insert into public.message_templates (tenant_id, event, body, is_active) values (p_tenant, p_event, v_body, p_active)
  on conflict (tenant_id, event, channel) do update set body = excluded.body, is_active = excluded.is_active
  returning id into v_id;
  return v_id;
end $$;

create function public.reset_message_template(p_tenant uuid, p_event text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not app.can_write(p_tenant, null, 'messaging.manage') then perform app.fail('forbidden'); end if;
  delete from public.message_templates where tenant_id = p_tenant and event = p_event;
end $$;

create function public.list_message_templates(p_tenant uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  if not (app.has_permission(p_tenant, null, 'messaging.manage') or app.has_permission(p_tenant, null, 'orders.update')) then perform app.fail('forbidden'); end if;
  return (select jsonb_agg(jsonb_build_object('event', d.event, 'body', coalesce(t.body, d.body), 'is_default', t.id is null,
                                              'active', coalesce(t.is_active, d.enabled_default)) order by d.event)
            from app.default_templates d left join public.message_templates t on t.tenant_id = p_tenant and t.event = d.event);
end $$;

-- Prévia com dados de exemplo, para o gerente ver como a mensagem fica antes de salvar.
create function public.preview_message_template(p_tenant uuid, p_body text) returns text
language plpgsql stable security definer set search_path = '' as $$
declare t public.tenants; s public.tenant_settings; v text;
begin
  if not app.has_permission(p_tenant, null, 'messaging.manage') then perform app.fail('forbidden'); end if;
  if regexp_replace(p_body, '\{\{\s*(nome|numero|loja|link|previsao|situacao)\s*\}\}', '', 'g') ~ '\{\{|\}\}' then perform app.fail('template_invalid_placeholder'); end if;
  select * into t from public.tenants where id = p_tenant;
  select * into s from public.tenant_settings where tenant_id = p_tenant;
  v := regexp_replace(p_body, '\{\{\s*(\w+)\s*\}\}', '{{\1}}', 'g');
  v := replace(v, '{{numero}}', '123');
  v := replace(v, '{{loja}}', t.name);
  v := replace(v, '{{link}}', coalesce(s.public_base_url, '') || '/' || t.slug || '/pedido/exemplo');
  v := replace(v, '{{previsao}}', '19:30');
  v := replace(v, '{{situacao}}', 'Pedido confirmado');
  return replace(v, '{{nome}}', 'Maria');
end $$;

-- ───────────── ações: envio pelo botão/link e fila automática ─────────────
create function public.pending_messages(p_tenant uuid, p_branch uuid default null) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  return coalesce((
    select jsonb_agg(jsonb_build_object('message_id', m.id, 'order_id', m.order_id, 'order_number', o.display_number, 'event', m.event,
                                        'to_phone', m.to_phone, 'body', m.body, 'url', app.wa_url(m.to_phone, m.body), 'created_at', m.created_at)
                     order by m.created_at)
      from public.message_logs m join public.orders o on o.tenant_id = m.tenant_id and o.id = m.order_id
     where m.tenant_id = p_tenant and m.status = 'queued' and m.mode = 'link' and (p_branch is null or m.branch_id = p_branch)
       and app.has_permission(m.tenant_id, m.branch_id, 'orders.update')), '[]'::jsonb);
end $$;

create function public.mark_message_sent(p_tenant uuid, p_message uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare m public.message_logs;
begin
  select * into m from public.message_logs where tenant_id = p_tenant and id = p_message for update;
  if not found or not app.can_write(p_tenant, m.branch_id, 'orders.update') then perform app.fail('forbidden'); end if;
  if m.mode <> 'link' or m.status <> 'queued' then perform app.fail('message_not_pending'); end if;
  update public.message_logs set status = 'sent', sent_at = now(), sent_by = auth.uid() where id = p_message;
end $$;

create function public.dismiss_message(p_tenant uuid, p_message uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare m public.message_logs;
begin
  select * into m from public.message_logs where tenant_id = p_tenant and id = p_message for update;
  if not found or not app.can_write(p_tenant, m.branch_id, 'orders.update') then perform app.fail('forbidden'); end if;
  if m.status <> 'queued' then perform app.fail('message_not_pending'); end if;
  update public.message_logs set status = 'skipped', skip_reason = 'dismissed_by_staff' where id = p_message;
end $$;

-- Rotina de envio do modo api: pega o lote, conta a tentativa e agenda a próxima (2, 4 e 8 minutos).
create function public.claim_outbound_messages(p_limit int default 20) returns jsonb
language sql security definer set search_path = '' as $$
  with picked as (
    select m.id from public.message_logs m
     where m.status = 'queued' and m.mode = 'api' and m.next_attempt_at <= now()
     order by m.created_at limit greatest(1, least(coalesce(p_limit, 20), 100)) for update skip locked
  ), upd as (
    update public.message_logs m
       set attempts = m.attempts + 1, next_attempt_at = now() + make_interval(mins => power(2, m.attempts + 1)::int)
      from picked where m.id = picked.id
    returning m.*
  )
  select coalesce(jsonb_agg(jsonb_build_object('message_id', u.id, 'tenant_id', u.tenant_id, 'to_phone', u.to_phone, 'body', u.body,
                                               'attempt', u.attempts, 'provider', c.provider, 'credentials_ref', c.credentials_ref,
                                               'from_phone', c.phone) order by u.created_at), '[]'::jsonb)
    from upd u
    join public.whatsapp_connections c on c.tenant_id = u.tenant_id and c.is_active and c.mode = 'api'
     and (c.branch_id = u.branch_id or c.branch_id is null)
$$;

create function public.report_message_result(p_message uuid, p_ok boolean, p_provider_message_id text default null, p_error text default null) returns text
language plpgsql security definer set search_path = '' as $$
declare m public.message_logs; v_num int;
begin
  select * into m from public.message_logs where id = p_message and mode = 'api' and status = 'queued' for update;
  if not found then return 'ignored'; end if;
  if p_ok then
    update public.message_logs set status = 'sent', sent_at = now(), provider_message_id = left(p_provider_message_id, 100), last_error = null where id = p_message;
    return 'sent';
  end if;
  if m.attempts >= 3 then
    update public.message_logs set status = 'failed', last_error = left(p_error, 300) where id = p_message;
    select o.display_number into v_num from public.orders o where o.tenant_id = m.tenant_id and o.id = m.order_id;
    perform app.notify(m.tenant_id, m.branch_id, 'message_failed', 'orders.update', 'Aviso do pedido #' || v_num || ' não saiu pelo WhatsApp',
                       'message', m.id, 'mfail:' || m.id);
    return 'failed';
  end if;
  update public.message_logs set last_error = left(p_error, 300) where id = p_message;
  return 'retry';
end $$;

-- ───────────── ações: avisos internos ─────────────
create function public.my_notifications(p_tenant uuid, p_only_open boolean default true, p_limit int default 50) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  if auth.uid() is null then perform app.fail('unauthenticated'); end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object('id', n.id, 'type', n.type, 'severity', n.severity, 'title', n.title, 'ref_type', n.ref_type, 'ref_id', n.ref_id,
                                        'created_at', n.created_at, 'resolved', n.resolved_at is not null,
                                        'read', exists (select 1 from public.notification_reads r where r.notification_id = n.id and r.user_id = auth.uid()))
                     order by n.created_at desc)
      from (select * from public.notifications x
             where x.tenant_id = p_tenant and (not p_only_open or x.resolved_at is null)
               and app.has_permission(x.tenant_id, x.branch_id, x.required_permission)
             order by x.created_at desc limit greatest(1, least(coalesce(p_limit, 50), 200))) n), '[]'::jsonb);
end $$;

create function public.mark_notifications_read(p_tenant uuid, p_ids uuid[]) returns int
language plpgsql security definer set search_path = '' as $$
declare v_n int;
begin
  if auth.uid() is null then perform app.fail('unauthenticated'); end if;
  insert into public.notification_reads (tenant_id, notification_id, user_id)
  select n.tenant_id, n.id, auth.uid() from public.notifications n
   where n.tenant_id = p_tenant and n.id = any (p_ids) and app.has_permission(n.tenant_id, n.branch_id, n.required_permission)
  on conflict do nothing;
  get diagnostics v_n = row_count;
  return v_n;
end $$;

-- ───────────── RLS e privilégios ─────────────
alter table public.whatsapp_connections enable row level security;
alter table public.message_templates enable row level security;
alter table public.message_logs enable row level security;
alter table public.notifications enable row level security;
alter table public.notification_reads enable row level security;

create policy whatsapp_connections_read on public.whatsapp_connections for select to authenticated using (app.has_permission(tenant_id, branch_id, 'messaging.manage'));
create policy message_templates_read on public.message_templates for select to authenticated
  using (app.has_permission(tenant_id, null, 'messaging.manage') or app.has_permission(tenant_id, null, 'orders.update'));
create policy message_logs_read on public.message_logs for select to authenticated using (app.has_permission(tenant_id, branch_id, 'orders.read'));
create policy notifications_read on public.notifications for select to authenticated using (app.has_permission(tenant_id, branch_id, required_permission));
create policy notification_reads_own on public.notification_reads for select to authenticated using (user_id = auth.uid());

do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    alter publication supabase_realtime add table public.notifications;
  end if;
end $$;

grant select (tenant_id, id, branch_id, mode, phone, provider, status, last_error, verified_at, is_active, created_at, updated_at) on public.whatsapp_connections to authenticated;
grant select on public.message_templates, public.message_logs, public.notifications, public.notification_reads to authenticated;
grant execute on function public.set_whatsapp_connection(uuid, uuid, text, text, text, text), public.disable_whatsapp_connection(uuid, uuid),
  public.set_message_template(uuid, text, text, boolean), public.reset_message_template(uuid, text), public.list_message_templates(uuid),
  public.preview_message_template(uuid, text), public.pending_messages(uuid, uuid), public.mark_message_sent(uuid, uuid),
  public.dismiss_message(uuid, uuid), public.my_notifications(uuid, boolean, int), public.mark_notifications_read(uuid, uuid[]) to authenticated;
grant execute on function public.claim_outbound_messages(int), public.report_message_result(uuid, boolean, text, text),
  public.report_whatsapp_verification(uuid, boolean, text) to service_role;
