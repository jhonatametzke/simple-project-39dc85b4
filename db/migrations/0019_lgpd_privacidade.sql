-- 0019 · LGPD: consentimentos que servem de prova e contato do cliente só para quem precisa (auditoria M3 e M4)
--
-- M3. Quem tinha `customers.write` podia editar qualquer coluna de `customer_consents` e de `data_subject_requests`
--     (data do aceite, origem, versão da política, reabrir ou fechar pedido de titular) sem deixar rastro, e a versão
--     da política vinha do navegador do cliente. O ônus de provar o consentimento é de quem trata o dado (LGPD, art. 8º, §2º).
--     Agora: ninguém grava direto nas duas tabelas; só funções com permissão; o servidor define data e versão do aceite;
--     o consentimento só pode ser revogado (uma vez); o pedido de titular só anda para frente; tudo vai para a auditoria.
-- M4. O financeiro recebia `orders.read` e com ele lia telefone, e-mail e endereço de todo cliente. Ele precisa de valores
--     e forma de pagamento, não de contato. As duas colunas com contato saem do SELECT da tabela e passam a ser lidas pela
--     visão `orders_visible`, que entrega o contato inteiro só a quem atende ou entrega (customers.read, deliveries.read ou deliveries.operate)
--     e, aos demais, nome, final do telefone e região.
--
-- Atenção: coluna nova em `orders` nasce sem leitura. Ela precisa de GRANT na tabela e de entrar na visão (refazer a visão).

-- ───────────── M3 · consentimentos e pedidos de titulares ─────────────

-- Versão do texto de privacidade em vigor. Fica no banco (não no navegador): trocar o texto = nova migração que troca este valor.
create function app.policy_version() returns text language sql immutable set search_path = '' as $$ select '2026-12-19' $$;

-- Consentimento: nasce com data e versão do servidor e só admite uma mudança, a revogação (uma vez).
create function app.guard_consents() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'DELETE' then perform app.fail('consent_immutable'); end if;
  if tg_op = 'INSERT' then
    new.granted_at := now();
    new.revoked_at := null;
    new.policy_version := app.policy_version();
    return new;
  end if;
  if (new.tenant_id, new.id, new.customer_id, new.purpose, new.granted_at, new.source, new.policy_version)
       is distinct from (old.tenant_id, old.id, old.customer_id, old.purpose, old.granted_at, old.source, old.policy_version) then
    perform app.fail('consent_immutable');
  end if;
  if old.revoked_at is not null and new.revoked_at is distinct from old.revoked_at then perform app.fail('consent_immutable'); end if;
  return new;
end $$;
create trigger customer_consents_guard before insert or update or delete on public.customer_consents
  for each row execute function app.guard_consents();

-- Pedido de titular: nasce aberto; identidade imutável; status só avança (aberto → em andamento → concluído/recusado); fechado é final.
create function app.guard_data_requests() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'DELETE' then perform app.fail('request_immutable'); end if;
  if tg_op = 'INSERT' then
    new.status := 'open'; new.opened_at := now(); new.closed_at := null; new.handled_by := null;
    return new;
  end if;
  if (new.tenant_id, new.id, new.customer_id, new.type, new.opened_at) is distinct from (old.tenant_id, old.id, old.customer_id, old.type, old.opened_at) then
    perform app.fail('request_immutable');
  end if;
  if old.status in ('done', 'rejected') and (new.status, new.closed_at, new.handled_by, new.note) is distinct from (old.status, old.closed_at, old.handled_by, old.note) then
    perform app.fail('request_closed');
  end if;
  if old.status = 'in_progress' and new.status = 'open' then perform app.fail('request_status_backwards'); end if;
  return new;
end $$;
create trigger data_subject_requests_guard before insert or update or delete on public.data_subject_requests
  for each row execute function app.guard_data_requests();

-- Rastro: quem fez, quando e quais campos mudaram (sem os valores).
create trigger customer_consents_audit after insert or update on public.customer_consents for each row execute function app.audit_row_masked();
create trigger data_subject_requests_audit after insert or update on public.data_subject_requests for each row execute function app.audit_row_masked();

-- Ninguém grava direto: só pelas funções abaixo (e pelas rotinas do servidor que já existiam).
drop policy customer_consents_insert on public.customer_consents;
drop policy customer_consents_update on public.customer_consents;
drop policy data_subject_requests_insert on public.data_subject_requests;
drop policy data_subject_requests_update on public.data_subject_requests;
revoke insert, update on public.customer_consents, public.data_subject_requests from authenticated;

-- Registrar consentimento dado pelo cliente a quem atende (balcão, WhatsApp, importação). «storefront» só a vitrine registra.
create function public.record_consent(p_tenant uuid, p_customer uuid, p_purpose text, p_source text default 'staff') returns uuid
language plpgsql security definer set search_path = '' as $$
declare v_id uuid;
begin
  if not app.can_write(p_tenant, null, 'customers.write') then perform app.fail('forbidden'); end if;
  if p_purpose is null or p_purpose not in ('order_processing', 'marketing', 'whatsapp') then perform app.fail('invalid_purpose'); end if;
  if p_source is null or p_source not in ('staff', 'whatsapp', 'import') then perform app.fail('invalid_source'); end if;
  if not exists (select 1 from public.customers c where c.tenant_id = p_tenant and c.id = p_customer and c.anonymized_at is null) then
    perform app.fail('customer_not_found');
  end if;
  insert into public.customer_consents (tenant_id, customer_id, purpose, source)
  values (p_tenant, p_customer, p_purpose, p_source)
  on conflict (customer_id, purpose) where revoked_at is null do nothing
  returning id into v_id;
  if v_id is null then
    select k.id into v_id from public.customer_consents k
     where k.tenant_id = p_tenant and k.customer_id = p_customer and k.purpose = p_purpose and k.revoked_at is null;
  end if;
  return v_id;
end $$;

-- Revogar: grava a data na própria linha (o histórico do aceite fica). Devolve false se não havia consentimento ativo.
create function public.revoke_consent(p_tenant uuid, p_customer uuid, p_purpose text) returns boolean
language plpgsql security definer set search_path = '' as $$
declare v_n int;
begin
  if not app.can_write(p_tenant, null, 'customers.write') then perform app.fail('forbidden'); end if;
  update public.customer_consents set revoked_at = now()
   where tenant_id = p_tenant and customer_id = p_customer and purpose = p_purpose and revoked_at is null;
  get diagnostics v_n = row_count;
  return v_n > 0;
end $$;

-- Abrir um pedido do titular (acesso, correção, eliminação, portabilidade).
create function public.open_data_request(p_tenant uuid, p_customer uuid, p_type text, p_note text default null) returns uuid
language plpgsql security definer set search_path = '' as $$
declare v_id uuid;
begin
  if not app.can_write(p_tenant, null, 'customers.write') then perform app.fail('forbidden'); end if;
  if p_type is null or p_type not in ('access', 'correction', 'deletion', 'portability') then perform app.fail('invalid_type'); end if;
  if not exists (select 1 from public.customers c where c.tenant_id = p_tenant and c.id = p_customer) then perform app.fail('customer_not_found'); end if;
  insert into public.data_subject_requests (tenant_id, customer_id, type, note)
  values (p_tenant, p_customer, p_type, nullif(btrim(p_note), '')) returning id into v_id;
  return v_id;
end $$;

-- Andar com o pedido: em andamento, concluído ou recusado (recusa exige justificativa). Eliminação só se conclui anonimizando o cliente.
create function public.update_data_request(p_tenant uuid, p_request uuid, p_status text, p_note text default null) returns void
language plpgsql security definer set search_path = '' as $$
declare r public.data_subject_requests; v_new text;
begin
  if not app.can_write(p_tenant, null, 'customers.write') then perform app.fail('forbidden'); end if;
  if p_status is null or p_status not in ('in_progress', 'done', 'rejected') then perform app.fail('invalid_status'); end if;
  select * into r from public.data_subject_requests where tenant_id = p_tenant and id = p_request for update;
  if not found then perform app.fail('request_not_found'); end if;
  if r.status in ('done', 'rejected') then perform app.fail('request_closed'); end if;
  if p_status = 'done' and r.type = 'deletion' then perform app.fail('use_anonymize'); end if;
  v_new := nullif(btrim(p_note), '');
  if p_status = 'rejected' and v_new is null then perform app.fail('note_required'); end if;     -- a justificativa é dada na hora da recusa
  update public.data_subject_requests                                                          -- a nota nova entra depois da anterior: o texto do pedido não se perde
     set status = p_status, handled_by = auth.uid(),
         note = case when v_new is null then r.note when r.note is null then v_new else r.note || E'\n' || v_new end,
         closed_at = case when p_status in ('done', 'rejected') then now() else null end
   where tenant_id = p_tenant and id = p_request;
end $$;

grant execute on function public.record_consent(uuid, uuid, text, text), public.revoke_consent(uuid, uuid, text),
  public.open_data_request(uuid, uuid, text, text), public.update_data_request(uuid, uuid, text, text) to authenticated;

-- ───────────── M4 · contato do cliente só para quem atende ou entrega ─────────────

create function app.can_see_contact(p_tenant uuid, p_branch uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select app.has_permission(p_tenant, p_branch, 'customers.read') or app.has_permission(p_tenant, p_branch, 'deliveries.read')
      or app.has_permission(p_tenant, p_branch, 'deliveries.operate')
$$;

create function app.mask_phone(p text) returns text language sql immutable set search_path = '' as $$
  select case when nullif(regexp_replace(coalesce(p, ''), '\D', '', 'g'), '') is null then null
              else '•••• ' || right(regexp_replace(p, '\D', '', 'g'), 4) end
$$;

-- Quem consulta uma visão precisa poder executar as funções que ela chama (só as funções são checadas como o usuário; as tabelas, como o dono).
grant execute on function app.can_see_contact(uuid, uuid), app.mask_phone(text) to authenticated;

do $$
declare v_base text; v_view text;
begin
  -- na tabela: sem contato nenhum (só a visão devolve nome/telefone/endereço, conforme o papel)
  select string_agg(format('%I', a.attname), ', ' order by a.attnum) into v_base
    from pg_attribute a where a.attrelid = 'public.orders'::regclass and a.attnum > 0 and not a.attisdropped
     and a.attname not in ('public_token', 'checkout_token', 'customer_snapshot', 'address_snapshot');
  -- na visão: as mesmas colunas, com as duas de contato trocadas pela versão conforme o papel
  select string_agg(case a.attname
           when 'customer_snapshot' then
             'case when app.can_see_contact(o.tenant_id, o.branch_id) or o.customer_snapshot is null then o.customer_snapshot
                   else jsonb_strip_nulls(jsonb_build_object(''name'', o.customer_snapshot -> ''name'', ''phone'', app.mask_phone(o.customer_snapshot ->> ''phone''), ''masked'', true)) end as customer_snapshot'
           when 'address_snapshot' then
             'case when app.can_see_contact(o.tenant_id, o.branch_id) or o.address_snapshot is null then o.address_snapshot
                   else jsonb_strip_nulls(jsonb_build_object(''zone'', o.address_snapshot -> ''zone'', ''masked'', true)) end as address_snapshot'
           else format('o.%I', a.attname) end, ', ' order by a.attnum) into v_view
    from pg_attribute a where a.attrelid = 'public.orders'::regclass and a.attnum > 0 and not a.attisdropped
     and a.attname not in ('public_token', 'checkout_token');

  execute 'revoke select on public.orders from authenticated';
  execute format('grant select (%s) on public.orders to authenticated', v_base);
  -- A visão pertence ao dono do esquema (não vê RLS), então repete a regra de leitura de orders (orders_read) aqui, linha a linha.
  execute format('create view public.orders_visible with (security_barrier = true) as select %s from public.orders o where app.has_permission(o.tenant_id, o.branch_id, ''orders.read'')', v_view);
  execute 'revoke all on public.orders_visible from public';
  execute 'grant select on public.orders_visible to authenticated';
end $$;
