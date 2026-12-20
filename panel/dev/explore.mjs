// Ferramenta de desenvolvimento: sobe a demonstração no Node e imprime o formato das respostas que o painel usa.
//   node panel/dev/explore.mjs
import { bootDemo } from './node-boot.mjs';

const t0 = Date.now();
const { api, demo, close } = await bootDemo();
console.log(`demonstração pronta em ${Date.now() - t0} ms`);
const { users: U, tenantA: tA, branchA: br } = demo;
const ana = api.as(U.ana), erin = api.as(U.erin);
const show = (label, v) => console.log(`\n── ${label}\n${JSON.stringify(v).slice(0, 900)}`);

show('my_access (ana)', await ana.rpc('my_access'));
const orders = await ana.select('orders', { order: [['created_at', 'desc']], limit: 2 });
show('orders[0]', orders[0]);
show('order_alerts', await ana.rpc('order_alerts', { tenant: tA }));
show('kitchen_queue[0]', (await api.as(U.kai).rpc('kitchen_queue', { tenant: tA }))[0]);
show('my_deliveries (lia)', await api.as(U.lia).rpc('my_deliveries', { tenant: tA }));
show('deliveries', (await ana.select('deliveries', { limit: 1 }))[0]);
show('finance_summary', await api.as(U.fin).rpc('finance_summary', { tenant: tA, from: new Date().toISOString().slice(0, 10), to: new Date().toISOString().slice(0, 10) }));
show('sales_report', await api.as(U.fin).rpc('sales_report', { tenant: tA, from: new Date().toISOString().slice(0, 10), to: new Date().toISOString().slice(0, 10) }));
show('finance_reconciliation', await api.as(U.fin).rpc('finance_reconciliation', { tenant: tA }));
show('stock_overview', await erin.rpc('stock_overview', { tenant: tA, branch: br }));
show('list_message_templates[0]', (await erin.rpc('list_message_templates', { tenant: tA }))[0]);
show('pending_messages[0]', (await api.as(U.dave).rpc('pending_messages', { tenant: tA }))[0]);
show('my_notifications', await erin.rpc('my_notifications', { tenant: tA, only_open: true, limit: 5 }));
show('tenant_plan_usage', await ana.rpc('tenant_plan_usage', { tenant: tA }));
show('platform_health', await api.as(U.root).rpc('platform_health'));
for (const t of ['products', 'order_items', 'payments', 'refunds', 'order_notes', 'order_status_history', 'customers', 'inventory_items', 'coupons', 'tenant_settings', 'financial_transactions', 'cash_closings', 'whatsapp_connections']) {
  const r = await ana.select(t, { limit: 1 }).catch(e => [`erro: ${e.code}`]);
  show(`${t} (colunas)`, r[0] && typeof r[0] === 'object' ? Object.keys(r[0]) : r);
}
await close();
