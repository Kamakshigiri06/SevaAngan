import 'dotenv/config';
import { getDb, closeDb } from '../server/db.ts';
import { seedDemoData } from '../server/seed.ts';

const db = getDb();
const force = process.argv.includes('--force');
const result = seedDemoData(db, force);
console.log('[SevaAngan Seed]', result.message);
closeDb();
