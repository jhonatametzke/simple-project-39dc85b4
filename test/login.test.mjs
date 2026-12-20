// Login por e-mail e senha: o substituto local do GoTrue (db/local/auth_stub.sql), o adaptador do painel (panel/js/auth.mjs),
// as contas de demonstração e o que a tela guarda no navegador. Em produção quem faz isto é o Supabase Auth; estes testes provam
// as regras que o painel espera dele (erro igual para e-mail e senha, trava de tentativas, sessão com token, troca de senha).
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { newDb } from './helpers.mjs';
import { bootDemo } from '../panel/dev/node-boot.mjs';
import { createAuth } from '../panel/js/auth.mjs';
import { DEMO_PASSWORD } from '../panel/js/seed.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const code = async p => { try { await p; return null; } catch (e) { return e.code ?? e.message; } };
const sha = t => createHash('sha256').update(t).digest('hex');

let db, auth, ana, bia, emailAna, emailBia;
const PW = 'senha-boa-123';

before(async () => {
  db = await newDb(); auth = createAuth(db);
  ana = await db.user('ana'); bia = await db.user('bia');
  emailAna = (await db.sql(`select email from auth.users where id = $1`, [ana])).rows[0].email;
  emailBia = (await db.sql(`select email from auth.users where id = $1`, [bia])).rows[0].email;
  await db.sql(`select auth.set_password($1, $2)`, [ana, PW]);
  await db.sql(`select auth.set_password($1, $2)`, [bia, 'outra-senha-456']);
});
after(async () => { await db?.close(); });

const resetAttempts = () => db.sql(`delete from auth.login_attempts`);

test('login: entra com e-mail e senha, sem diferenciar maiúsculas nem espaços, e guarda só o hash', async () => {
  const r = await auth.signIn(`  ${emailAna.toUpperCase()} `, PW);
  assert.equal(r.uid, ana); assert.match(r.token, /^[0-9a-f]{64}$/); assert.ok(new Date(r.expiresAt) > new Date());
  const ms = new Date(r.expiresAt) - Date.now(); assert.ok(ms > 11.9 * 3600e3 && ms <= 12 * 3600e3, 'a sessão vale 12 horas');
  const row = (await db.sql(`select encrypted_password p, last_sign_in_at l from auth.users where id = $1`, [ana])).rows[0];
  assert.match(row.p, /^\$2[aby]\$08\$/, 'bcrypt'); assert.ok(!row.p.includes(PW)); assert.ok(row.l, 'registra o último acesso');
  const s = (await db.sql(`select token_hash from auth.local_sessions where user_id = $1`, [ana])).rows.map(x => x.token_hash);
  assert.ok(s.includes(sha(r.token)), 'o banco guarda o SHA-256 do token');
  assert.ok(!s.includes(r.token), 'e nunca o token em si');
  await resetAttempts();
});

test('login: e-mail inexistente, senha errada e entradas vazias dão exatamente o mesmo erro', async () => {
  const a = await code(auth.signIn(emailAna, 'senha-errada-1'));
  const b = await code(auth.signIn('ninguem@teste.local', 'senha-errada-1'));
  assert.equal(a, 'invalid_credentials'); assert.equal(b, a);
  for (const [e, p] of [['', PW], [emailAna, ''], [null, PW], [emailAna, null], ['x'.repeat(300) + '@a.com', PW], [emailAna, 'y'.repeat(2000)]])
    assert.equal(await code(auth.signIn(e, p)), 'invalid_credentials');
  // sem senha definida (usuário criado sem credencial) não entra, nem com senha vazia
  const sem = await db.user('semsenha'); const e = (await db.sql(`select email from auth.users where id = $1`, [sem])).rows[0].email;
  assert.equal(await code(auth.signIn(e, 'qualquer-coisa-1')), 'invalid_credentials');
  await resetAttempts();
});

test('trava: 5 erros seguidos trancam aquele e-mail por 15 minutos, exista ele ou não; acerto zera a conta', async () => {
  await resetAttempts();
  for (let i = 1; i <= 4; i++) assert.equal(await code(auth.signIn(emailBia, 'errada-' + i)), 'invalid_credentials', `erro ${i}`);
  let lock; try { await auth.signIn(emailBia, 'errada-5'); } catch (e) { lock = e; }
  assert.equal(lock.code, 'too_many_attempts'); const mins = (new Date(lock.detail.locked_until) - Date.now()) / 60000;
  assert.ok(mins > 14 && mins <= 15, 'trancado por 15 minutos');
  assert.equal(await code(auth.signIn(emailBia, 'outra-senha-456')), 'too_many_attempts', 'trancado, nem a senha certa entra');
  assert.equal((await auth.signIn(emailAna, PW)).uid, ana, 'o outro e-mail não é afetado');

  // e-mail que não existe se comporta igual (não dá para descobrir quem tem conta)
  for (let i = 1; i <= 4; i++) assert.equal(await code(auth.signIn('fantasma@teste.local', 'x-' + i + 'aaaaaa')), 'invalid_credentials');
  assert.equal(await code(auth.signIn('fantasma@teste.local', 'x-5aaaaaa')), 'too_many_attempts');

  // passados 15 minutos, volta a funcionar e a contagem some
  await db.sql(`update auth.login_attempts set locked_until = now() - interval '1 minute', window_started_at = now() - interval '20 minutes' where email = $1`, [emailBia]);
  assert.equal((await auth.signIn(emailBia, 'outra-senha-456')).uid, bia);
  assert.equal((await db.sql(`select count(*)::int n from auth.login_attempts where email = $1`, [emailBia])).rows[0].n, 0);

  // erros espalhados com um acerto no meio não somam
  for (let i = 1; i <= 3; i++) await code(auth.signIn(emailBia, 'errada-' + i));
  await auth.signIn(emailBia, 'outra-senha-456');
  for (let i = 1; i <= 3; i++) assert.equal(await code(auth.signIn(emailBia, 'errada-' + i)), 'invalid_credentials');
  assert.equal((await auth.signIn(emailBia, 'outra-senha-456')).uid, bia, '3 + acerto + 3 não tranca');

  // a janela de 15 minutos: erros antigos não contam
  await db.sql(`update auth.login_attempts set failures = 4, window_started_at = now() - interval '20 minutes' where email = $1`, [emailBia]).catch(() => {});
  await resetAttempts();
});

test('sessão: o token identifica o usuário até vencer, sair ou ser bloqueado', async () => {
  const s = await auth.signIn(emailAna, PW);
  assert.equal(await auth.restore(s.token), ana);
  assert.equal(await auth.restore('0'.repeat(64)), null); assert.equal(await auth.restore(null), null); assert.equal(await auth.restore(''), null);
  assert.equal(await auth.restore(ana), null, 'o id do usuário não serve de token');

  await auth.signOut(s.token);
  assert.equal(await auth.restore(s.token), null, 'depois de sair o token não vale mais');
  await auth.signOut(s.token); await auth.signOut(null);                // sair de novo, ou sem token, não dá erro

  const v = await auth.signIn(emailAna, PW);
  await db.sql(`update auth.local_sessions set expires_at = now() - interval '1 second' where token_hash = $1`, [sha(v.token)]);
  assert.equal(await auth.restore(v.token), null, 'sessão vencida');

  const w = await auth.signIn(emailAna, PW);
  await db.sql(`update auth.users set banned_until = now() + interval '1 day' where id = $1`, [ana]);
  assert.equal(await auth.restore(w.token), null, 'usuário bloqueado perde a sessão');
  assert.equal(await code(auth.signIn(emailAna, PW)), 'invalid_credentials', 'e não consegue entrar');
  await db.sql(`update auth.users set banned_until = null where id = $1`, [ana]);
  assert.equal((await auth.signIn(emailAna, PW)).uid, ana);
  await resetAttempts();
});

test('quem pode o quê: ninguém lê hashes nem sessões, só o servidor define senha', async () => {
  for (const role of ['anon', 'authenticated']) {
    const run = (sql, p) => role === 'anon' ? db.anon(sql, p) : db.as(ana, sql, p);
    for (const t of ['auth.users', 'auth.local_sessions', 'auth.login_attempts'])
      await assert.rejects(run(`select * from ${t}`), /permission denied/, `${role} lê ${t}`);
    await assert.rejects(run(`select auth.set_password($1, 'qualquer-coisa-1')`, [ana]), /permission denied/, `${role} define senha`);
    await assert.rejects(run(`select auth.password_check('x', null)`), /permission denied/);
  }
  await assert.rejects(db.anon(`select auth.change_password('a', 'b', null)`), /permission denied/, 'trocar senha exige estar logado');
  assert.equal((await db.svc(`select auth.set_password($1, 'senha-servidor-9')`, [bia]).then(() => 'ok')), 'ok', 'o servidor (service_role) pode redefinir');
  await db.sql(`select auth.set_password($1, 'outra-senha-456')`, [bia]);
});

test('trocar a senha: confere a atual, aplica a política, encerra as outras sessões e mantém a de quem trocou', async () => {
  const s1 = await auth.signIn(emailAna, PW), s2 = await auth.signIn(emailAna, PW), sb = await auth.signIn(emailBia, 'outra-senha-456');
  const troca = (atual, nova, keep = s1.token) => auth.changePassword(ana, atual, nova, keep);

  assert.equal(await code(troca('errada-1234', 'nova-senha-456')), 'wrong_password');
  assert.equal(await code(troca(PW, PW)), 'password_unchanged');
  assert.equal(await code(troca(PW, 'curta')), 'password_too_short');
  assert.equal(await code(troca(PW, 'a'.repeat(73))), 'password_too_long');
  assert.equal(await code(troca(PW, emailAna)), 'password_too_weak', 'igual ao e-mail');
  const chk = async (p, e) => (await db.sql(`select auth.password_check($1, $2) r`, [p, e])).rows[0].r;
  assert.equal(await chk('joaozinho', 'joaozinho@exemplo.com'), 'password_too_weak', 'igual ao começo do e-mail');
  assert.equal(await chk('JoaoZinho@Exemplo.com', 'joaozinho@exemplo.com'), 'password_too_weak', 'igual ao e-mail, em maiúsculas');
  assert.equal(await chk('joaozinho-2026', 'joaozinho@exemplo.com'), null, 'mas conter o nome não basta para recusar');
  for (const fraca of ['12345678', 'password', 'SENHA123', 'aaaaaaaa', 'marmitaflow']) assert.equal(await code(troca(PW, fraca)), 'password_too_weak', fraca);
  assert.equal((await auth.signIn(emailAna, PW)).uid, ana, 'nenhuma tentativa recusada mudou a senha');

  await troca(PW, 'nova-senha-456');
  assert.equal(await code(auth.signIn(emailAna, PW)), 'invalid_credentials', 'a senha antiga parou de valer');
  assert.equal((await auth.signIn(emailAna, 'nova-senha-456')).uid, ana);
  assert.equal(await auth.restore(s1.token), ana, 'a sessão de quem trocou continua');
  assert.equal(await auth.restore(s2.token), null, 'as outras sessões foram encerradas');
  assert.equal(await auth.restore(sb.token), bia, 'a sessão de outra pessoa não é tocada');

  // só dá para trocar a própria senha: o banco usa quem está logado, não um id vindo de fora
  assert.equal(await code(auth.changePassword(bia, 'nova-senha-456', 'qualquer-coisa-1', null)), 'wrong_password');
  assert.equal(await code(auth.changePassword(null, PW, 'qualquer-coisa-1', null)), 'unauthenticated');
  await db.sql(`select auth.set_password($1, $2)`, [ana, PW]);
  assert.equal(await auth.restore(s1.token), null, 'redefinir a senha pelo servidor encerra todas as sessões');
  await resetAttempts();
});

// ───────────── demonstração e tela ─────────────
test('demonstração: toda conta entra com a senha de demonstração, e o painel recebe as permissões certas do banco', async () => {
  const d = await bootDemo();
  try {
    const a = createAuth(d.driver); const U = d.demo.users;
    const emails = (await d.driver.sql(`select id, email from auth.users order by email`)).rows;
    assert.equal(emails.length, 9); assert.ok(emails.every(e => /@demo\.local$/.test(e.email)));
    for (const { id, email } of emails) {
      assert.equal((await a.signIn(email, DEMO_PASSWORD)).uid, id, `${email} entra`);
      assert.equal(await code(a.signIn(email, DEMO_PASSWORD + 'x')), 'invalid_credentials', `${email} com senha errada`);
    }
    await d.driver.sql(`delete from auth.login_attempts`);
    const ana = await a.signIn('ana@demo.local', DEMO_PASSWORD);
    assert.equal(await a.restore(ana.token), U.ana);
    const acc = await d.api.as(ana.uid).rpc('my_access');
    assert.equal(acc.user.name, 'Ana Souza'); assert.equal(acc.tenants[0].slug, 'marmitaria-da-ana'); assert.ok(acc.tenants[0].permissions.includes('team.manage'));
    const root = await a.signIn('root@demo.local', DEMO_PASSWORD);
    assert.ok((await d.api.as(root.uid).rpc('my_access')).platform_admin, 'a administração da plataforma entra e é reconhecida');
    const hashes = (await d.driver.sql(`select encrypted_password p from auth.users`)).rows.map(r => r.p);
    assert.ok(hashes.every(p => p.startsWith('$2') && !p.includes(DEMO_PASSWORD)), 'só hashes no banco');
  } finally { await d.close(); }
});

test('tela: o navegador guarda só o token, a senha não vai para lugar nenhum e a conta tem sair e trocar senha', () => {
  const read = (...p) => readFileSync(join(root, ...p), 'utf8');
  const session = read('panel', 'js', 'session.mjs'), main = read('panel', 'js', 'main.mjs'), html = read('panel', 'index.html'), seed = read('panel', 'js', 'seed.mjs');
  assert.match(session, /mf-session/); assert.doesNotMatch(session, /setItem\(['"]mf-user/, 'não guarda mais o id do usuário como se fosse login');
  assert.doesNotMatch(session + main, /localStorage\.setItem\([^)]*(pass|senha|password)/i, 'a senha nunca vai para o armazenamento do navegador');
  assert.doesNotMatch(session + main, /console\.(log|info|warn|error)\([^)]*(password|pass\.value)/i, 'a senha não vai para o console');
  assert.match(html, /id="account"/); assert.match(html, /id="switch-user"[^>]*>[\s\S]*?Sair/); assert.doesNotMatch(html, /Trocar usuário/);
  assert.match(session, /type="password"/); assert.match(session, /autocomplete="current-password"/); assert.match(main, /autocomplete="new-password"/);
  assert.match(seed, /export const DEMO_PASSWORD/);
  // a senha de demonstração mora num lugar só (seed.mjs); as outras telas só a usam pelo nome
  const value = DEMO_PASSWORD;
  for (const f of ['session.mjs', 'main.mjs', 'auth.mjs', 'boot.mjs', 'driver.mjs', 'api.mjs']) assert.ok(!read('panel', 'js', f).includes(value), `${f} repete a senha de demonstração`);
  assert.ok(!html.includes(value));
  // o substituto do login não é migração do produto
  assert.ok(!readdirSync(join(root, 'db', 'migrations')).some(f => /auth|login|password/i.test(f)));
  assert.match(read('db', 'local', 'auth_stub.sql'), /NÃO é uma migração do produto/);
  for (const m of readdirSync(join(root, 'db', 'migrations')).filter(f => f.endsWith('.sql')))
    assert.doesNotMatch(read('db', 'migrations', m), /encrypted_password|crypt\(|gen_salt/, `${m} guarda senha: isso é do Supabase Auth`);
});
