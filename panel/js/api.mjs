// Camada de dados do painel. As telas só falam com ela: rpc / select / insert / update / remove.
// Hoje ela conversa com o banco local (driver.mjs). Para ligar num Supabase de verdade, troque este arquivo por uma versão que chame o supabase-js
// com a mesma interface; as telas não mudam, porque toda regra e toda permissão já estão no banco.

export class ApiError extends Error {
  constructor(code, detail = {}) { super(code); this.code = code; this.detail = detail; }
}

// Tabelas em que o banco libera só algumas colunas (as sensíveis ficam de fora): "*" vira esta lista, também no returning.
const SAFE = {
  delivery_drivers: 'tenant_id,id,name,phone,is_active,notes,user_id,archived_at,created_at,updated_at',
  whatsapp_connections: 'tenant_id,id,branch_id,mode,phone,provider,status,last_error,verified_at,is_active,created_at,updated_at',
  // Pedidos: tudo menos public_token e checkout_token. O link do cliente só sai por order_customer_link (migração 0018).
  orders: 'tenant_id,id,branch_id,display_number,local_date,channel,modality,status,customer_id,customer_snapshot,address_snapshot,subtotal_cents,discount_cents,delivery_fee_cents,total_cents,coupon_id,payment_reference,attended_by,scheduled_for,promised_at,notes,created_at,updated_at,paid_at,confirmed_at,preparing_at,ready_at,out_for_delivery_at,completed_at,cancelled_at',
};
const q = n => `"${String(n).replace(/"/g, '""')}"`;
const ident = n => { if (!/^[a-z_][a-z0-9_]*$/i.test(n)) throw new Error(`identificador inválido: ${n}`); return q(n); };
const pgArray = a => `{${a.map(v => `"${String(v).replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`).join(',')}}`;
const toArg = v => Array.isArray(v) ? pgArray(v) : (v !== null && typeof v === 'object' && !(v instanceof Date)) ? JSON.stringify(v) : v;

// Leituras que passam por uma visão: a tabela não entrega o contato do cliente (migração 0019); a visão entrega conforme o papel de quem lê.
// Usuários (migração 0022): a tabela não entrega o telefone; a visão entrega só para a própria pessoa e para quem vê a equipe.
const READ_FROM = { orders: 'orders_visible', users: 'users_visible' };
// Em gravações (returning) a lista é a da tabela, sem as colunas de contato.
const SAFE_WRITE = { orders: SAFE.orders.split(',').filter(c => c !== 'customer_snapshot' && c !== 'address_snapshot').join(','), users: 'id,name,avatar_path,created_at,updated_at' };
const ret = (table, write = false) => { const l = (write && SAFE_WRITE[table]) || SAFE[table]; return l ? l.split(',').map(ident).join(', ') : '*'; };

function wrap(e) {
  let detail = {};
  try { detail = e.detail ? JSON.parse(e.detail) : {}; } catch { /* detalhe não é JSON */ }
  const msg = String(e.message ?? e);
  if (/row-level security/i.test(msg)) return new ApiError('forbidden', { raw: msg });
  if (/permission denied/i.test(msg)) return new ApiError('forbidden', { raw: msg });
  if (/violates (check|unique|foreign key)/i.test(msg)) return new ApiError('invalid_data', { raw: msg });
  return new ApiError(msg.replace(/^error:\s*/i, ''), detail);
}

export function createApi(driver) {
  function client(uid, role = 'authenticated') {
    const exec = (sql, params) => role === 'anon' ? driver.anon(sql, params) : role === 'service_role' ? driver.svc(sql, params) : driver.as(uid, sql, params);
    const run = async (sql, params) => { try { return (await exec(sql, params)).rows; } catch (e) { throw wrap(e); } };

    function where(w = {}, params = []) {
      const parts = [];
      for (const [col, cond] of Object.entries(w)) {
        if (cond === null) { parts.push(`${ident(col)} is null`); continue; }
        if (Array.isArray(cond) && typeof cond[0] === 'string' && ['in', 'neq', 'gt', 'gte', 'lt', 'lte', 'like', 'notnull'].includes(cond[0])) {
          const [op, val] = cond;
          if (op === 'notnull') parts.push(`${ident(col)} is not null`);
          else if (op === 'in') { params.push(pgArray(val)); parts.push(`${ident(col)}::text = any($${params.length}::text[])`); }
          else { params.push(val); parts.push(`${ident(col)} ${{ neq: '<>', gt: '>', gte: '>=', lt: '<', lte: '<=', like: 'ilike' }[op]} $${params.length}`); }
          continue;
        }
        params.push(cond); parts.push(`${ident(col)} = $${params.length}`);
      }
      return parts.length ? ` where ${parts.join(' and ')}` : '';
    }

    return {
      uid, role,
      /** Chama uma função do banco. Os nomes dos argumentos vão sem o prefixo p_. */
      async rpc(fn, args = {}) {
        const keys = Object.keys(args).filter(k => args[k] !== undefined);
        const rows = await run(`select public.${ident(fn)}(${keys.map((k, i) => `p_${k} => $${i + 1}`).join(', ')}) as r`, keys.map(k => toArg(args[k])));
        return rows[0]?.r;
      },
      async select(table, { columns = '*', where: w, order = [], limit, offset } = {}) {
        const params = [];
        const cols = columns === '*' ? ret(table) : columns.split(',').map(c => ident(c.trim())).join(', ');
        let sql = `select ${cols} from public.${READ_FROM[table] ?? ident(table)}${where(w, params)}`;
        if (order.length) sql += ` order by ${order.map(o => { const [c, d = 'asc'] = Array.isArray(o) ? o : [o]; return `${ident(c)} ${/^desc$/i.test(d) ? 'desc' : 'asc'}`; }).join(', ')}`;
        if (limit) sql += ` limit ${Number(limit) | 0}`;
        if (offset) sql += ` offset ${Number(offset) | 0}`;
        return run(sql, params);
      },
      async insert(table, row) {
        const keys = Object.keys(row);
        const rows = await run(`insert into public.${ident(table)} (${keys.map(ident).join(', ')}) values (${keys.map((_, i) => `$${i + 1}`).join(', ')}) returning ${ret(table, true)}`, keys.map(k => toArg(row[k])));
        return rows[0];
      },
      /** Atualiza e devolve as linhas. Zero linhas = o registro não existe ou a política do banco não deixou: vira erro `forbidden`. */
      async update(table, patch, w, { allowEmpty = false } = {}) {
        const keys = Object.keys(patch); const params = keys.map(k => toArg(patch[k]));
        const rows = await run(`update public.${ident(table)} set ${keys.map((k, i) => `${ident(k)} = $${i + 1}`).join(', ')}${where(w, params)} returning ${ret(table, true)}`, params);
        if (!rows.length && !allowEmpty) throw new ApiError('forbidden', { table });
        return rows;
      },
      async remove(table, w) {
        const params = [];
        const rows = await run(`delete from public.${ident(table)}${where(w, params)} returning ${ret(table, true)}`, params);
        if (!rows.length) throw new ApiError('forbidden', { table });
        return rows;
      },
    };
  }
  return { as: uid => client(uid), anon: () => client(null, 'anon'), service: () => client(null, 'service_role') };
}
