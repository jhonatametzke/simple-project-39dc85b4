-- MarmitaFlow · 0005 · clientes, endereços, consentimentos e pedidos de titulares (Fase 2)
-- Cliente é identificado pelo telefone, sem senha. A auditoria de clientes NUNCA guarda os valores
-- (só quais campos mudaram): o log é só de inclusão e não poderia ser anonimizado depois.

create function app.norm_array(a text[]) returns text[] language sql immutable as $$
  select coalesce(array_agg(distinct app.norm_text(d)) filter (where btrim(d) <> ''), '{}'::text[]) from unnest(a) d
$$;
grant execute on function app.norm_array(text[]) to anon, authenticated;

-- Auditoria sem valores: id da linha e nomes dos campos alterados.
create function app.audit_row_masked() returns trigger language plpgsql security definer set search_path = '' as $$
declare j jsonb := to_jsonb(coalesce(new, old)); v_changed jsonb;
begin
  if tg_op = 'UPDATE' then
    select coalesce(jsonb_agg(k.key order by k.key), '[]'::jsonb) into v_changed
      from jsonb_each(to_jsonb(new)) k where to_jsonb(old) -> k.key is distinct from k.value and k.key not in ('updated_at');
  end if;
  perform app.audit((j->>'tenant_id')::uuid, lower(tg_op), tg_table_name, j->>'id', null,
                    case when tg_op = 'UPDATE' then jsonb_build_object('changed_fields', v_changed) else null end);
  return null;
end $$;

create table public.customers (
  tenant_id uuid not null references public.tenants(id) on delete restrict,
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(btrim(name)) between 1 and 120),
  phone text,
  email text check (email is null or email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
  anonymized_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (tenant_id, id),
  check (phone is null or phone ~ '^\d{10,15}$'),
  check (anonymized_at is null or (phone is null and email is null))
);
create unique index customers_phone_uq on public.customers (tenant_id, phone) where phone is not null;
create trigger customers_updated before update on public.customers for each row execute function app.set_updated_at();

create function app.normalize_customer() returns trigger language plpgsql as $$
begin
  new.phone := app.normalize_phone(new.phone);
  new.email := nullif(lower(btrim(new.email)), '');
  new.name := btrim(new.name);
  return new;
end $$;
create trigger customers_normalize before insert or update on public.customers for each row execute function app.normalize_customer();

create table public.customer_addresses (
  tenant_id uuid not null references public.tenants(id) on delete restrict,
  id uuid primary key default gen_random_uuid(),
  customer_id uuid not null,
  label text,
  street text not null, number text, complement text,
  district text not null, city text not null,
  state text not null check (state ~ '^[A-Z]{2}$'),
  postal_code text check (postal_code is null or postal_code ~ '^\d{8}$'),
  reference text,
  delivery_zone_id uuid,
  is_default boolean not null default false,
  archived_at timestamptz,
  created_at timestamptz not null default now(),
  unique (tenant_id, id),
  foreign key (tenant_id, customer_id) references public.customers (tenant_id, id)
);
create unique index customer_addresses_one_default on public.customer_addresses (customer_id) where is_default and archived_at is null;
create index customer_addresses_customer on public.customer_addresses (tenant_id, customer_id);

create table public.customer_preferences (
  tenant_id uuid not null references public.tenants(id) on delete restrict,
  customer_id uuid not null,
  key text not null check (length(btrim(key)) between 1 and 60),
  value text not null check (length(value) <= 300),
  primary key (customer_id, key),
  foreign key (tenant_id, customer_id) references public.customers (tenant_id, id)
);

create table public.customer_consents (
  tenant_id uuid not null references public.tenants(id) on delete restrict,
  id uuid primary key default gen_random_uuid(),
  customer_id uuid not null,
  purpose text not null check (purpose in ('order_processing','marketing','whatsapp')),
  granted_at timestamptz not null default now(),
  revoked_at timestamptz,
  source text not null default 'staff' check (source in ('storefront','staff','whatsapp','import')),
  policy_version text,
  foreign key (tenant_id, customer_id) references public.customers (tenant_id, id),
  check (revoked_at is null or revoked_at >= granted_at)
);
create unique index customer_consents_active on public.customer_consents (customer_id, purpose) where revoked_at is null;

create table public.data_subject_requests (
  tenant_id uuid not null references public.tenants(id) on delete restrict,
  id uuid primary key default gen_random_uuid(),
  customer_id uuid not null,
  type text not null check (type in ('access','correction','deletion','portability')),
  status text not null default 'open' check (status in ('open','in_progress','done','rejected')),
  opened_at timestamptz not null default now(),
  closed_at timestamptz,
  handled_by uuid references public.users(id) on delete restrict,
  note text,
  unique (tenant_id, id),
  foreign key (tenant_id, customer_id) references public.customers (tenant_id, id),
  check ((status in ('done','rejected')) = (closed_at is not null))
);

-- Eliminação: mantém os registros que a lei exige, remove o que identifica a pessoa.
-- (A migração 0007 amplia esta função para também limpar os dados copiados nos pedidos.)
create function public.anonymize_customer(p_tenant uuid, p_customer uuid, p_request uuid default null) returns void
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
  update public.data_subject_requests
     set status = 'done', closed_at = now(), handled_by = auth.uid()
   where tenant_id = p_tenant and customer_id = p_customer and type = 'deletion' and status in ('open','in_progress')
     and (p_request is null or id = p_request);
  perform app.audit(p_tenant, 'customer_anonymized', 'customers', p_customer::text);
end $$;

create trigger customers_audit after insert or update on public.customers for each row execute function app.audit_row_masked();
create trigger customer_addresses_audit after insert or update on public.customer_addresses for each row execute function app.audit_row_masked();

alter table public.customers enable row level security;
alter table public.customer_addresses enable row level security;
alter table public.customer_preferences enable row level security;
alter table public.customer_consents enable row level security;
alter table public.data_subject_requests enable row level security;

do $$
declare t text;
begin
  foreach t in array array['customers','customer_addresses','customer_preferences','customer_consents','data_subject_requests'] loop
    execute format('create policy %I on public.%I for select to authenticated using (app.has_permission(tenant_id, null, %L))', t || '_read', t, 'customers.read');
    execute format('create policy %I on public.%I for insert to authenticated with check (app.can_write(tenant_id, null, %L))', t || '_insert', t, 'customers.write');
    execute format('create policy %I on public.%I for update to authenticated using (app.can_write(tenant_id, null, %L)) with check (app.can_write(tenant_id, null, %L))', t || '_update', t, 'customers.write', 'customers.write');
  end loop;
  foreach t in array array['customer_addresses','customer_preferences'] loop
    execute format('create policy %I on public.%I for delete to authenticated using (app.can_write(tenant_id, null, %L))', t || '_delete', t, 'customers.write');
  end loop;
end $$;

grant select on public.customers, public.customer_addresses, public.customer_preferences,
  public.customer_consents, public.data_subject_requests to authenticated;
grant insert, update on public.customers, public.customer_addresses, public.customer_preferences,
  public.customer_consents, public.data_subject_requests to authenticated;
grant delete on public.customer_addresses, public.customer_preferences to authenticated;
grant execute on function public.anonymize_customer(uuid, uuid, uuid) to authenticated;
