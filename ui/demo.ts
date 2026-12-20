import type {Result,Entity} from '../shared/api'
export const engines = {
  postgres: { name: 'PostgreSQL', short: 'PG', sample: 'postgresql://user:password@localhost:5432/mydb' },
  mysql: { name: 'MySQL', short: 'MY', sample: 'user:password@tcp(localhost:3306)/mydb' },
  mongo: { name: 'MongoDB', short: 'MDB', sample: 'mongodb://localhost:27017' },
};
export const sampleQuery = `-- Customer revenue by subscription plan
SELECT c.id, c.name, c.email, s.plan,
       COUNT(o.id) AS orders,
       SUM(o.total) AS revenue,
       MAX(o.created_at) AS last_order
FROM customers c
LEFT JOIN subscriptions s ON s.customer_id = c.id
LEFT JOIN orders o ON o.customer_id = c.id
WHERE o.status = 'paid'
GROUP BY c.id, s.plan
ORDER BY revenue DESC;`;
const demoRows = [
  ['1048', 'Olivia Chen', 'olivia@northstar.io', 'Team', 'active', '2025-06-18 09:42:16'],
  ['1047', 'Mateo Rivera', 'mateo@madeby.studio', 'Pro', 'active', '2025-06-18 08:23:51'],
  ['1046', 'Amara Okafor', 'amara@fieldwork.co', 'Free', 'pending', '2025-06-17 17:58:04'],
  ['1045', 'Noah Williams', 'noah@papertrail.io', 'Team', 'active', '2025-06-17 15:30:22'],
  ['1044', 'Sofia Nguyen', 'sofia@offgrid.design', 'Pro', 'active', '2025-06-17 12:16:38'],
  ['1043', 'Isabella Rossi', 'isabella@arcandline.com', 'Free', 'archived', '2025-06-16 21:40:12'],
  ['1042', 'Jayden Patel', 'jayden@parallel.dev', 'Pro', 'active', '2025-06-16 18:05:44'],
  ['1041', 'Mina Park', 'mina@daybreak.so', 'Team', 'pending', '2025-06-16 14:54:09'],
  ['1040', 'Theo Martin', 'theo@formless.io', 'Free', 'active', '2025-06-16 11:06:23'],
  ['1039', 'Aisha Hassan', 'aisha@commonroom.co', 'Pro', 'active', '2025-06-15 12:15:33'],
];
const demoResults = { columns: ['id', 'name', 'email', 'plan', 'status', 'created_at'], rows: demoRows };
export const revenueResults = {
  columns: ['id', 'name', 'email', 'plan', 'orders', 'revenue', 'last_order'],
  types: ['int4', 'text', 'text', 'varchar', 'int8', 'numeric', 'timestamp'],
  rows: demoRows.map(([id, name, email, plan, , date], i) => [
    id,
    name,
    email,
    plan,
    [48, 37, 32, 29, 25, 23, 21, 18, 17, 16][i],
    [
      '12840.00',
      '9620.50',
      '8415.00',
      '7920.75',
      '6480.00',
      '5810.20',
      '4975.00',
      '4620.80',
      '4210.00',
      '3875.50',
    ][i],
    date,
  ]),
};
export const demoObjects:Entity[] = ['customers', 'orders', 'products', 'subscriptions', 'invoices', 'customer_activity'].map(
  (name) => ({ name, schema: 'public', kind: name === 'customer_activity' ? 'VIEW' : 'BASE TABLE' }),
);
export const demoData:Record<string,Result> = {
  customers: demoResults,
  orders: {
    columns: ['id', 'customer_id', 'total', 'status'],
    rows: [
      [312, 1048, 128, 'active'],
      [311, 1044, 52, 'pending'],
    ],
  },
  products: {
    columns: ['id', 'name', 'price'],
    rows: [
      [1, 'Team', 49],
      [2, 'Pro', 19],
    ],
  },
  subscriptions: {
    columns: ['id', 'customer_id', 'plan'],
    rows: [
      [51, 1048, 'Team'],
      [50, 1047, 'Pro'],
    ],
  },
  invoices: {
    columns: ['id', 'order_id', 'total'],
    rows: [
      [21, 312, 128],
      [20, 311, 52],
    ],
  },
  customer_activity: {
    columns: ['customer_id', 'event'],
    rows: [
      [1048, 'signed_up'],
      [1047, 'upgraded'],
    ],
  },
};
