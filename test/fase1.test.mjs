// Fase 1 · contas, acesso e isolamento entre restaurantes (testes obrigatórios 1, 2 e 3 do Documento Mestre)
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { newDb } from './helpers.mjs';

let db, ana, bob, carol, dave, erin, suporte, admin;
let tA, tB, brA, brB;

const code = re => new RegExp(re);

before(async () => {
  db = await newDb();
  [ana, bob, carol, dave, erin, suporte, admin] = await Promise.all(
    ['ana', 'bob', 'carol', 'dave', 'erin', 'suporte', 'admin'].map(n => db.user(n)));
  tA = await db.scalar(ana, `select public.create_tenant('Marmitas da Ana','marmitas-ana')`);
  tB = await db.scalar(bob, `select public.create_tenant('Sabor do Bob','sabor-do-bob')`);
  brA = await db.scalar(null, `select id from public.branches where tenant_id = $1`, [tA]);
  brB = await db.scalar(null, `select id from public.branches where tenant_id = $1`, [tB]);
  await db.sql(`insert into public.platform_admins (user_id, level) values ($1,'support'), ($2,'admin')`, [suporte, admin]);
});
after(() => db.close());

test('criar restaurante gera matriz, dono, assinatura de teste e configurações padrão', async () => {
  const t = (await db.as(ana, `select * from public.tenants`)).rows;
  assert.equal(t.length, 1);
  assert.equal(t[0].status, 'onboarding');
  const b = (await db.as(ana, `select * from public.branches`)).rows;
  assert.equal(b.length, 1);
  assert.equal(b[0].is_default, true);
  assert.equal(await db.scalar(ana, `select status from public.subscriptions`), 'trialing');
  const s = (await db.as(ana, `select * from public.tenant_settings`)).rows[0];
  assert.equal(s.accept_mode, 'manual');                    // sem pagamento online, a loja confirma cada pedido
  assert.equal(s.accept_timeout_minutes, 5);
  assert.equal(s.confirm_expire_minutes, 60);
  assert.equal(await db.scalar(ana, `select r.key from public.tenant_memberships m join public.roles r on r.id = m.role_id`), 'owner');
});

test('endereço do slug: formato, nomes reservados e duplicidade', async () => {
  await assert.rejects(db.as(carol, `select public.create_tenant('Loja Teste','admin')`), code('invalid_tenant_data'));
  await assert.rejects(db.as(carol, `select public.create_tenant('Loja Teste','tem espaço')`), code('invalid_tenant_data'));
  await assert.rejects(db.as(carol, `select public.create_tenant('Loja Teste','a')`), code('invalid_tenant_data'));
  await assert.rejects(db.as(carol, `select public.create_tenant('Loja Teste','Marmitas-Ana')`), code('slug_taken'));
  await assert.rejects(db.anon(`select public.create_tenant('Loja Teste','qualquer-um')`), code('permission denied'));
});

test('ISOLAMENTO: a Ana não enxerga nada do restaurante do Bob, em nenhuma tabela', async () => {
  const tables = ['tenants', 'branches', 'tenant_memberships', 'tenant_settings', 'subscriptions', 'audit_logs', 'business_hours', 'roles', 'support_access_grants'];
  for (const t of tables) {
    const col = t === 'tenants' ? 'id' : 'tenant_id';
    const dB = await db.scalar(null, `select count(*)::int from public.${t} where ${col} = $1`, [tB]);
    if (t === 'business_hours') continue;                       // vazio por padrão; coberto abaixo
    if (t === 'support_access_grants' || t === 'roles') continue; // coberto nos testes próprios
    assert.ok(dB > 0, `${t} deveria ter linhas do Bob para o teste valer`);
    const seen = await db.scalar(ana, `select count(*)::int from public.${t} where ${col} = $1`, [tB]);
    assert.equal(seen, 0, `${t}: a Ana viu linhas do Bob`);
  }
});

test('ISOLAMENTO: escrita direta no restaurante do Bob falha ou não afeta nada', async () => {
  await assert.rejects(db.as(ana, `insert into public.branches (tenant_id, name) values ($1,'Invasora')`, [tB]), code('row-level security'));
  await assert.rejects(db.as(ana, `insert into public.business_hours (tenant_id, branch_id, weekday, opens_min, closes_min) values ($1,$2,1,600,900)`, [tB, brB]), code('row-level security'));
  assert.equal((await db.as(ana, `update public.branches set name = 'Hackeada' where tenant_id = $1`, [tB])).affectedRows, 0);
  assert.equal((await db.as(ana, `update public.tenant_settings set min_order_cents = 1 where tenant_id = $1`, [tB])).affectedRows, 0);
  assert.equal(await db.scalar(null, `select name from public.branches where id = $1`, [brB]), 'Matriz');
  // misturar: unidade do Bob com restaurante da Ana
  await assert.rejects(db.as(ana, `insert into public.business_hours (tenant_id, branch_id, weekday, opens_min, closes_min) values ($1,$2,1,600,900)`, [tA, brB]), code('row-level security|foreign key'));
  // funções públicas também respeitam o restaurante
  await assert.rejects(db.as(ana, `select public.add_member($1,$2,'attendant')`, [tB, carol]), code('forbidden'));
  await assert.rejects(db.as(ana, `select public.grant_support_access($1,$2,'quero ajuda',4)`, [tB, suporte]), code('forbidden'));
  await assert.rejects(db.as(ana, `select public.activate_tenant($1)`, [tB]), code('forbidden'));
  await assert.rejects(db.as(ana, `select public.create_custom_role($1,'invasor','Invasor',array['orders.read'])`, [tB]), code('forbidden'));
});

test('ISOLAMENTO: usuário sem vínculo não vê restaurante nenhum', async () => {
  for (const t of ['tenants', 'branches', 'tenant_memberships', 'tenant_settings', 'subscriptions', 'audit_logs']) {
    assert.equal(await db.scalar(carol, `select count(*)::int from public.${t}`), 0, t);
  }
});

test('ISOLAMENTO: papel de um restaurante não pode ser usado em outro (nem direto no banco)', async () => {
  const role = await db.scalar(bob, `select public.create_custom_role($1,'caixa','Caixa',array['orders.read','finance.read'])`, [tB]);
  await assert.rejects(db.sql(`insert into public.tenant_memberships (tenant_id, user_id, role_id) values ($1,$2,$3)`, [tA, carol, role]), code('role_not_in_tenant'));
  // unidade de outro restaurante também não passa (chave composta)
  const sysRole = await db.scalar(null, `select id from public.roles where key = 'attendant' and tenant_id is null`);
  await assert.rejects(db.sql(`insert into public.tenant_memberships (tenant_id, user_id, role_id, branch_id) values ($1,$2,$3,$4)`, [tA, carol, sysRole, brB]), code('foreign key'));
});

test('permissões: atendente lê a unidade mas não edita nem gere equipe; sem auditoria', async () => {
  await db.as(ana, `select public.add_member($1,$2,'attendant')`, [tA, dave]);
  assert.equal(await db.scalar(dave, `select count(*)::int from public.branches`), 1);
  await assert.rejects(db.as(dave, `insert into public.branches (tenant_id, name) values ($1,'Outra')`, [tA]), code('row-level security'));
  assert.equal((await db.as(dave, `update public.tenant_settings set store_paused = true where tenant_id = $1`, [tA])).affectedRows, 0);
  await assert.rejects(db.as(dave, `select public.add_member($1,$2,'kitchen')`, [tA, carol]), code('forbidden'));
  assert.equal(await db.scalar(dave, `select count(*)::int from public.audit_logs`), 0);
  assert.equal(await db.scalar(dave, `select count(*)::int from public.subscriptions`), 0);
  assert.equal(await db.scalar(dave, `select count(*)::int from public.tenant_memberships`), 1, 'vê só o próprio vínculo');
  assert.ok(await db.scalar(ana, `select count(*)::int from public.tenant_memberships`) >= 2);
});

test('papéis: gerente não cria dono, nem papel com permissões sensíveis; papel próprio não usa nome reservado', async () => {
  await db.as(ana, `select public.add_member($1,$2,'manager')`, [tA, erin]);
  await assert.rejects(db.as(erin, `select public.add_member($1,$2,'owner')`, [tA, carol]), code('forbidden_role'));
  await assert.rejects(db.as(erin, `select public.create_custom_role($1,'espiao','Espião',array['billing.read'])`, [tA]), code('forbidden_permission'));
  await assert.rejects(db.as(ana, `select public.create_custom_role($1,'owner','Dono falso',array['orders.read'])`, [tA]), code('role_key_reserved'));
  await assert.rejects(db.as(ana, `select public.create_custom_role($1,'x','X',array['permissao.inexistente'])`, [tA]), code('permission_not_found'));
  const r = await db.as(erin, `select public.create_custom_role($1,'garcom','Garçom',array['orders.read','orders.create'])`, [tA]);
  assert.ok(r.rows[0].create_custom_role);
});

test('o último dono não pode ser desativado', async () => {
  await assert.rejects(db.as(ana, `select public.set_member_status($1,$2,'disabled')`, [tA, ana]), code('last_owner'));
  await assert.rejects(db.as(erin, `select public.set_member_status($1,$2,'disabled')`, [tA, ana]), code('forbidden_role'));
});

test('perfil: vê quem divide o restaurante, não vê estranhos, não edita o de outro', async () => {
  assert.equal(await db.scalar(ana, `select count(*)::int from public.users where id = $1`, [dave]), 1);
  assert.equal(await db.scalar(ana, `select count(*)::int from public.users where id = $1`, [bob]), 0);
  assert.equal((await db.as(ana, `update public.users set name = 'Fulano' where id = $1`, [dave])).affectedRows, 0);
  assert.equal((await db.as(dave, `update public.users set name = 'Dave Novo' where id = $1`, [dave])).affectedRows, 1);
});

test('acesso do administrador do SaaS: sem concessão não vê nada; com concessão só lê, e fica registrado', async () => {
  assert.equal(await db.scalar(suporte, `select count(*)::int from public.branches where tenant_id = $1`, [tA]), 0);
  assert.equal(await db.scalar(suporte, `select count(*)::int from public.tenant_memberships where tenant_id = $1`, [tA]), 0);
  await assert.rejects(db.as(suporte, `select public.admin_open_support_grant($1,'ab','motivo valido')`, [tA]).then(() => db.as(suporte, `select public.admin_open_support_grant($1,'CH-1','x',4)`, [tA])), code('check|invalid|reason|violates'));
  const g = await db.scalar(suporte, `select public.admin_open_support_grant($1,'CH-1042','Cliente pediu ajuda com o cardápio',4)`, [tA]);
  assert.ok(g);
  assert.ok(await db.scalar(suporte, `select count(*)::int from public.branches where tenant_id = $1`, [tA]) >= 1);
  assert.ok(await db.scalar(suporte, `select count(*)::int from public.audit_logs where tenant_id = $1`, [tA]) >= 1);
  // continua sem ver o outro restaurante
  assert.equal(await db.scalar(suporte, `select count(*)::int from public.branches where tenant_id = $1`, [tB]), 0);
  // não escreve
  await assert.rejects(db.as(suporte, `insert into public.branches (tenant_id, name) values ($1,'X')`, [tA]), code('row-level security'));
  assert.equal((await db.as(suporte, `update public.tenant_settings set store_paused = true where tenant_id = $1`, [tA])).affectedRows, 0);
  await assert.rejects(db.as(suporte, `select public.add_member($1,$2,'attendant')`, [tA, carol]), code('forbidden'));
  // registro de leitura
  await db.as(suporte, `select public.support_log_access($1,'cardapio','conferindo categorias')`, [g]);
  const log = (await db.sql(`select * from public.audit_logs where tenant_id = $1 and action = 'support_read'`, [tA])).rows;
  assert.equal(log.length, 1);
  assert.equal(log[0].support_grant_id, g);
  // a loja revoga: acesso some na hora
  await db.as(ana, `select public.revoke_support_access($1)`, [g]);
  assert.equal(await db.scalar(suporte, `select count(*)::int from public.branches where tenant_id = $1`, [tA]), 0);
});

test('concessão vencida não dá acesso; duração e motivo são validados; só o dono concede', async () => {
  const g = await db.scalar(ana, `select public.grant_support_access($1,$2,'Ajuda com a configuração',24)`, [tA, suporte]);
  assert.ok(await db.scalar(suporte, `select count(*)::int from public.branches where tenant_id = $1`, [tA]) >= 1);
  await db.sql(`update public.support_access_grants set starts_at = now() - interval '3 hours', expires_at = now() - interval '1 hour' where id = $1`, [g]);
  assert.equal(await db.scalar(suporte, `select count(*)::int from public.branches where tenant_id = $1`, [tA]), 0);
  await assert.rejects(db.as(ana, `select public.grant_support_access($1,$2,'Ajuda',500)`, [tA, suporte]), code('invalid_duration'));
  await assert.rejects(db.as(ana, `select public.grant_support_access($1,$2,'Ajuda',4)`, [tA, carol]), code('not_platform_admin'));
  await assert.rejects(db.as(dave, `select public.grant_support_access($1,$2,'Ajuda',4)`, [tA, suporte]), code('forbidden'));
  await assert.rejects(db.as(ana, `select public.grant_support_access($1,$2,'oi',4)`, [tA, suporte]), code('support_access_grants_reason_check|check'));
  // quem não é administrador não abre concessão por conta própria
  await assert.rejects(db.as(ana, `select public.admin_open_support_grant($1,'CH-9','Quero entrar',4)`, [tA]), code('forbidden'));
});

test('suspensão: só administrador pleno; leitura continua, escrita para; reativar volta ao normal', async () => {
  await assert.rejects(db.as(suporte, `select public.admin_set_tenant_status($1,'suspended','inadimplência')`, [tA]), code('forbidden'));
  await assert.rejects(db.as(ana, `select public.admin_set_tenant_status($1,'suspended','inadimplência')`, [tA]), code('forbidden'));
  await assert.rejects(db.as(admin, `select public.admin_set_tenant_status($1,'suspended','')`, [tA]), code('reason_required'));
  await db.as(admin, `select public.admin_set_tenant_status($1,'suspended','Cobrança em atraso há 30 dias')`, [tA]);
  assert.equal(await db.scalar(ana, `select status from public.tenants`), 'suspended');
  await assert.rejects(db.as(ana, `insert into public.business_hours (tenant_id, branch_id, weekday, opens_min, closes_min) values ($1,$2,1,600,900)`, [tA, brA]), code('row-level security'));
  assert.equal((await db.as(ana, `update public.tenant_settings set store_paused = true where tenant_id = $1`, [tA])).affectedRows, 0);
  await assert.rejects(db.as(ana, `select public.add_member($1,$2,'kitchen')`, [tA, carol]), code('forbidden'));
  await db.as(admin, `select public.admin_set_tenant_status($1,'active')`, [tA]);
  assert.equal(await db.scalar(ana, `select status from public.tenants`), 'onboarding', 'nunca foi ativado: volta à implantação, não pula a exigência de endereço');
  assert.equal((await db.as(ana, `update public.tenant_settings set store_paused = false where tenant_id = $1`, [tA])).affectedRows, 1);
  // o outro restaurante nunca foi afetado
  assert.equal(await db.scalar(null, `select status from public.tenants where id = $1`, [tB]), 'onboarding');
  // arquivado é definitivo
  const tmp = await db.scalar(carol, `select public.create_tenant('Temporária','loja-temporaria')`);
  await db.as(admin, `select public.admin_set_tenant_status($1,'archived')`, [tmp]);
  await assert.rejects(db.as(admin, `select public.admin_set_tenant_status($1,'active')`, [tmp]), code('archived_is_final'));
});

test('assinatura cancelada bloqueia escrita; limites do plano valem e sobem com o plano', async () => {
  // plano de teste: 1 unidade
  await assert.rejects(db.as(ana, `insert into public.branches (tenant_id, name) values ($1,'Filial')`, [tA]), code('plan_limit_branches'));
  await db.as(admin, `select public.admin_set_subscription($1,'active','pro')`, [tA]);
  await db.as(ana, `insert into public.branches (tenant_id, name) values ($1,'Filial')`, [tA]);
  assert.equal(await db.scalar(ana, `select count(*)::int from public.branches`), 2);
  // limite de usuários no teste: 3 (ana, dave, erin já ocupam). Bob tem a loja dele.
  await db.as(admin, `select public.admin_set_subscription($1,'trialing','trial')`, [tA]);
  await db.sql(`update public.branches set is_active = false where tenant_id = $1 and not is_default`, [tA]);
  await assert.rejects(db.as(ana, `select public.add_member($1,$2,'kitchen')`, [tA, carol]), code('plan_limit_users'));
  await db.as(admin, `select public.admin_set_subscription($1,'cancelled')`, [tA]);
  assert.equal((await db.as(ana, `update public.tenant_settings set store_paused = true where tenant_id = $1`, [tA])).affectedRows, 0);
  await db.as(admin, `select public.admin_set_subscription($1,'active','start')`, [tA]);
  assert.equal((await db.as(ana, `update public.tenant_settings set store_paused = true where tenant_id = $1`, [tA])).affectedRows, 1);
  await db.as(ana, `select public.add_member($1,$2,'kitchen')`, [tA, carol]);
});

test('horários: intervalos não podem se sobrepor nem inverter; só quem edita configurações grava', async () => {
  await db.as(ana, `insert into public.business_hours (tenant_id, branch_id, weekday, opens_min, closes_min) values ($1,$2,1,660,840)`, [tA, brA]);
  await db.as(ana, `insert into public.business_hours (tenant_id, branch_id, weekday, opens_min, closes_min) values ($1,$2,1,1080,1320)`, [tA, brA]);
  await assert.rejects(db.as(ana, `insert into public.business_hours (tenant_id, branch_id, weekday, opens_min, closes_min) values ($1,$2,1,800,900)`, [tA, brA]), code('exclusion|conflict'));
  await assert.rejects(db.as(ana, `insert into public.business_hours (tenant_id, branch_id, weekday, opens_min, closes_min) values ($1,$2,2,900,600)`, [tA, brA]), code('check'));
  await assert.rejects(db.as(dave, `insert into public.business_hours (tenant_id, branch_id, weekday, opens_min, closes_min) values ($1,$2,3,600,900)`, [tA, brA]), code('row-level security'));
  assert.equal(await db.scalar(dave, `select count(*)::int from public.business_hours`), 2, 'atendente lê os horários');
});

test('ativar restaurante exige endereço da unidade principal', async () => {
  await assert.rejects(db.as(ana, `select public.activate_tenant($1)`, [tA]), code('branch_address_required'));
  await db.as(ana, `update public.branches set street='Rua das Flores, 10', city='Curitiba', state='PR' where tenant_id = $1 and is_default`, [tA]);
  await db.as(ana, `select public.activate_tenant($1)`, [tA]);
  assert.equal(await db.scalar(ana, `select status from public.tenants`), 'active');
  await assert.rejects(db.as(ana, `select public.activate_tenant($1)`, [tA]), code('not_onboarding'));
  await assert.rejects(db.as(ana, `update public.branches set is_default = false, is_active = false where tenant_id = $1 and is_default`, [tA]), code('default_branch_required'));
});

test('auditoria: grava quem fez o quê, é só de inclusão e ninguém escreve direto', async () => {
  const rows = (await db.as(ana, `select action, entity_type, actor_id from public.audit_logs where entity_type = 'tenants' and tenant_id = $1 order by at`, [tA])).rows;
  assert.ok(rows.length >= 2);
  assert.ok(rows.some(r => r.actor_id === admin), 'suspensão do administrador aparece');
  await assert.rejects(db.sql(`update public.audit_logs set action = 'x'`), code('append_only'));
  await assert.rejects(db.sql(`delete from public.audit_logs`), code('append_only'));
  await assert.rejects(db.sql(`truncate public.audit_logs`), code('append_only'));
  await assert.rejects(db.as(ana, `insert into public.audit_logs (tenant_id, actor_type, action) values ($1,'user','forjado')`, [tA]), code('permission denied'));
  await assert.rejects(db.anon(`select * from public.audit_logs`), code('permission denied'));
});

test('visitante sem login não acessa tabela alguma', async () => {
  for (const t of ['tenants', 'branches', 'tenant_memberships', 'users', 'tenant_settings', 'subscriptions', 'roles']) {
    await assert.rejects(db.anon(`select * from public.${t}`), code('permission denied'), t);
  }
});
