import { createPool, migrate, seed } from './db.js';

const command = process.argv[2];
if (command !== 'migrate' && command !== 'seed') throw new Error('Expected migrate or seed.');

const pool = createPool(process.env.DATABASE_URL);
try {
  if (command === 'migrate') {
    const applied = await migrate(pool);
    console.log(applied.length ? `Applied: ${applied.join(', ')}` : 'Database schema is up to date.');
  } else {
    await seed(pool);
    console.log('Demo catalog is ready.');
  }
} finally {
  await pool.end();
}
