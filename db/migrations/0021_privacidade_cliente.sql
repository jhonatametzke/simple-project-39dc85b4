-- MarmitaFlow · 0021 · auditoria M5: o cliente exerce os próprios direitos pela vitrine (LGPD)
--
-- Antes: só o restaurante registrava consentimento e abria pedido de titular (migração 0019); o cliente, que é o titular, não tinha
-- como parar os avisos, pedir seus dados ou pedir a eliminação sem ligar para a loja.
--
-- O que muda:
--   1. Quatro funções abertas ao visitante, todas pelo token do pedido (o mesmo que já acompanha e cancela o pedido):
--        privacy_notice(slug)           identificação de quem responde pelos dados, versão do aviso e prazo de guarda
--        my_privacy(token)              o que a loja guarda de consentimento e pedidos de titular daquela pessoa (telefone só mascarado)
--        my_set_consent(token, ...)     dar ou retirar o aviso por WhatsApp e as promoções
--        my_open_request(token, ...)    pedir acesso, correção, eliminação ou portabilidade
--   2. Retirar o aviso por WhatsApp também cancela o que já estava na fila de envio automático (a rotina de envio não confere de novo).
--   3. Pedido de titular feito pelo cliente avisa o restaurante (sino do painel) e o aviso some quando o pedido é fechado.
--   4. Todo aviso automático por WhatsApp leva, no fim, o caminho para parar de receber.
--   5. O texto do aviso de privacidade mudou: nova versão (app.policy_version).
--
-- O que NÃO muda (limites, ver docs/AUDITORIA.md): o token do pedido prova que a pessoa tem o link, não quem ela é. Por isso a vitrine
-- só ABRE o pedido; quem entrega os dados ou apaga é o restaurante, depois de confirmar quem pede. E o texto do aviso ainda precisa
-- de revisão jurídica antes de valer.

-- ───────────── versão do aviso ─────────────
create or replace function app.policy_version() returns text language sql immutable set search_path = '' as $$ select '2026-12-19.2' $$;

-- ───────────── aviso interno de pedido de titular ─────────────
alter table public.notifications drop constraint notifications_type_check;
alter table public.notifications add constraint notifications_type_check
  check (type in ('accept_pending','delivery_problem','refund_failed','late_payment','message_failed','low_stock','data_request'));
alter table public.notifications drop constraint notifications_ref_type_check;
alter table public.notifications add constraint notifications_ref_type_check
  check (ref_type in ('order','delivery','payment','refund','message','inventory_item','data_request'));

-- O aviso se resolve sozinho quando o pedido é fechado, por qualquer caminho (concluir, recusar, exportar, anonimizar).
create function app.resolve_data_request_notice() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.status in ('done', 'rejected') and new.status is distinct from old.status then
    perform app.resolve_notifications(new.tenant_id, 'data_request', new.id);
  end if;
  return new;
end $$;
create trigger data_subject_requests_resolve_notice after update on public.data_subject_requests
  for each row execute function app.resolve_data_request_notice();

-- ───────────── retirar o aviso: cancela o que já está na fila ─────────────
-- A rotina de envio não confere o consentimento na hora de mandar; quem retira o aviso não pode receber o que já tinha sido enfileirado.
create function app.skip_queued_messages(p_tenant uuid, p_customer uuid) returns void
language sql security definer set search_path = '' as $$
  update public.message_logs set status = 'skipped', skip_reason = 'no_consent'
   where tenant_id = p_tenant and customer_id = p_customer and status = 'queued' and mode = 'api'
$$;

-- A retirada feita por quem atende (0019) passa a cancelar a fila também.
create or replace function public.revoke_consent(p_tenant uuid, p_customer uuid, p_purpose text) returns boolean
language plpgsql security definer set search_path = '' as $$
declare v_n int;
begin
  if not app.can_write(p_tenant, null, 'customers.write') then perform app.fail('forbidden'); end if;
  update public.customer_consents set revoked_at = now()
   where tenant_id = p_tenant and customer_id = p_customer and purpose = p_purpose and revoked_at is null;
  get diagnostics v_n = row_count;
  if v_n > 0 and p_purpose = 'whatsapp' then perform app.skip_queued_messages(p_tenant, p_customer); end if;
  return v_n > 0;
end $$;

-- ───────────── aviso automático leva o caminho para parar de receber ─────────────
create or replace function app.enqueue_message(p_tenant uuid, p_order uuid, p_event text, p_dedupe text) returns void
language plpgsql security definer set search_path = '' as $$
declare o public.orders; c public.whatsapp_connections; t public.message_templates; d app.default_templates;
        v_tpl text; v_phone text; v_status text := 'queued'; v_reason text; s public.tenant_settings; v_body text;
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
  v_body := app.render_message(v_tpl, p_order);
  if c.mode = 'api' and s.public_base_url is not null then                            -- M5: o aviso automático sempre diz como parar de receber
    v_body := v_body || E'\n\nPara não receber mais estes avisos: ' || s.public_base_url || '/'
              || (select x.slug from public.tenants x where x.id = p_tenant) || '/pedido/' || o.public_token || '/privacidade';
  end if;
  insert into public.message_logs (tenant_id, branch_id, order_id, customer_id, event, mode, to_phone, body, status, skip_reason, dedupe_key)
  values (p_tenant, o.branch_id, p_order, o.customer_id, p_event, c.mode, v_phone, v_body, v_status, v_reason, p_dedupe)
  on conflict (tenant_id, dedupe_key) do nothing;
end $$;

-- ───────────── funções do cliente (visitante, pelo token do pedido) ─────────────

-- Aviso de privacidade da loja: quem responde pelos dados e por quanto tempo guarda. O nome e o telefone vêm de store_info.
create function public.privacy_notice(p_slug text) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare v_t uuid := app.tenant_by_slug(p_slug);
begin
  if v_t is null or not app.store_visible(v_t) then return null; end if;
  return (select jsonb_build_object('policy_version', app.policy_version(), 'name', t.name, 'legal_name', t.legal_name,
                                    'phone', s.contact_phone, 'retention_months', s.retention_months)
            from public.tenants t join public.tenant_settings s on s.tenant_id = t.id where t.id = v_t);
end $$;

-- O que a loja guarda daquela pessoa: avisos aceitos e pedidos de titular. Não devolve nome, e-mail, endereço nem as notas do restaurante.
create function public.my_privacy(p_public_token text) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare o public.orders; c public.customers;
begin
  select * into o from public.orders where public_token = p_public_token;
  if not found then perform app.fail('order_not_found'); end if;
  select * into c from public.customers where tenant_id = o.tenant_id and id = o.customer_id;
  return jsonb_build_object(
    'policy_version', app.policy_version(),
    'anonymized', c.anonymized_at is not null,
    'phone_hint', app.mask_phone(c.phone),
    'store', (select jsonb_build_object('name', t.name, 'slug', t.slug, 'legal_name', t.legal_name, 'phone', s.contact_phone, 'retention_months', s.retention_months)
                from public.tenants t join public.tenant_settings s on s.tenant_id = t.id where t.id = o.tenant_id),
    'consents', (select jsonb_object_agg(p.purpose, jsonb_build_object('active', k.id is not null and k.revoked_at is null, 'at', coalesce(k.revoked_at, k.granted_at)))
                   from (values ('whatsapp'), ('marketing')) p(purpose)
                   left join lateral (select x.* from public.customer_consents x
                                       where x.tenant_id = o.tenant_id and x.customer_id = o.customer_id and x.purpose = p.purpose
                                       order by x.granted_at desc limit 1) k on true),
    'requests', (select coalesce(jsonb_agg(jsonb_build_object('type', r.type, 'status', r.status, 'opened_at', r.opened_at, 'closed_at', r.closed_at)
                                           order by r.opened_at desc), '[]'::jsonb)
                   from (select * from public.data_subject_requests q where q.tenant_id = o.tenant_id and q.customer_id = o.customer_id
                          order by q.opened_at desc limit 20) r));
end $$;

-- Dar ou retirar o aviso por WhatsApp e as promoções. Só estes dois: o tratamento para fazer o pedido não é uma escolha da vitrine
-- (quem não quer mais pede a eliminação). A mudança fica registrada com data e versão do aviso, como qualquer consentimento.
create function public.my_set_consent(p_public_token text, p_purpose text, p_granted boolean) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare o public.orders; v_anon timestamptz;
begin
  select * into o from public.orders where public_token = p_public_token;
  if not found then perform app.fail('order_not_found'); end if;
  if p_purpose is null or p_purpose not in ('whatsapp', 'marketing') then perform app.fail('invalid_purpose'); end if;
  if p_granted is null then perform app.fail('invalid_value'); end if;
  select c.anonymized_at into v_anon from public.customers c where c.tenant_id = o.tenant_id and c.id = o.customer_id;
  if v_anon is not null then perform app.fail('customer_anonymized'); end if;
  if p_granted then
    if not exists (select 1 from public.customer_consents k where k.tenant_id = o.tenant_id and k.customer_id = o.customer_id
                      and k.purpose = p_purpose and k.revoked_at is null) then
      -- trava contra enchente de registros (o histórico do aceite é só de inclusão). Vale só para dar: retirar nunca é barrado.
      if (select count(*) from public.customer_consents k where k.tenant_id = o.tenant_id and k.customer_id = o.customer_id
             and k.purpose = p_purpose and k.granted_at > now() - interval '1 hour') >= 10 then
        perform app.fail('too_many_changes');
      end if;
      insert into public.customer_consents (tenant_id, customer_id, purpose, source)
      values (o.tenant_id, o.customer_id, p_purpose, 'storefront')
      on conflict (customer_id, purpose) where revoked_at is null do nothing;
    end if;
  else
    update public.customer_consents set revoked_at = now()
     where tenant_id = o.tenant_id and customer_id = o.customer_id and purpose = p_purpose and revoked_at is null;
    if p_purpose = 'whatsapp' then perform app.skip_queued_messages(o.tenant_id, o.customer_id); end if;
  end if;
  return public.my_privacy(p_public_token);
end $$;

-- Pedir acesso, correção, eliminação ou portabilidade. O pedido nasce aberto e o restaurante é avisado; quem atende confere quem pede,
-- entrega ou corrige e fecha. Pedir de novo enquanto há um do mesmo tipo em aberto devolve o que já existe.
create function public.my_open_request(p_public_token text, p_type text, p_note text default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare o public.orders; v_anon timestamptz; v_note text := nullif(btrim(p_note), ''); v_id uuid; v_label text;
begin
  select * into o from public.orders where public_token = p_public_token;
  if not found then perform app.fail('order_not_found'); end if;
  if p_type is null or p_type not in ('access', 'correction', 'deletion', 'portability') then perform app.fail('invalid_type'); end if;
  if v_note is not null and length(v_note) > 500 then perform app.fail('invalid_note'); end if;
  select c.anonymized_at into v_anon from public.customers c where c.tenant_id = o.tenant_id and c.id = o.customer_id;
  if v_anon is not null then perform app.fail('customer_anonymized'); end if;
  select r.id into v_id from public.data_subject_requests r
   where r.tenant_id = o.tenant_id and r.customer_id = o.customer_id and r.type = p_type and r.status in ('open', 'in_progress');
  if found then return jsonb_build_object('id', v_id, 'type', p_type, 'already_open', true); end if;
  if (select count(*) from public.data_subject_requests r
       where r.tenant_id = o.tenant_id and r.customer_id = o.customer_id and r.opened_at > now() - interval '1 day') >= 5 then
    perform app.fail('too_many_requests');
  end if;
  insert into public.data_subject_requests (tenant_id, customer_id, type, note)
  values (o.tenant_id, o.customer_id, p_type, 'Pedido feito pelo próprio cliente na vitrine.' || coalesce(E'\n' || v_note, ''))
  returning id into v_id;
  v_label := case p_type when 'access' then 'acesso aos dados' when 'correction' then 'correção de dados'
                         when 'deletion' then 'eliminação de dados' else 'portabilidade dos dados' end;
  perform app.notify(o.tenant_id, null, 'data_request', 'customers.write', 'Pedido do cliente: ' || v_label || '. Veja em Clientes.',
                     'data_request', v_id, 'dsr:' || v_id::text, 'warn');
  return jsonb_build_object('id', v_id, 'type', p_type, 'already_open', false);
end $$;

grant execute on function public.privacy_notice(text), public.my_privacy(text), public.my_set_consent(text, text, boolean),
  public.my_open_request(text, text, text) to anon, authenticated;
