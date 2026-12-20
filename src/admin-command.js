import { createPool } from './db.js';

const email = process.argv[2]?.trim().toLowerCase();
if (!email || process.argv.length !== 3) throw new Error('Usage: npm run account:admin -- registered-email');
const pool = createPool(process.env.DATABASE_URL);
try {
  const { rowCount } = await pool.query(`INSERT INTO account_roles (account_id, role_code)
    SELECT id, 'admin' FROM accounts WHERE email = $1
    ON CONFLICT (account_id, role_code) DO UPDATE SET role_code = EXCLUDED.role_code`, [email]);
  if (!rowCount) throw new Error('Account not found. Register the account before assigning the role.');
  console.log('Administrator role assigned. Sign in again to refresh client navigation.');
} finally {
  await pool.end();
}
