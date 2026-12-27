import 'dotenv/config';
import { getDb, closeDb } from '../server/db.ts';
import { isDemoEnabled, seedDemoData } from '../server/seed.ts';

function getArgValue(flag: string): string | undefined {
  const idx = process.argv.indexOf(flag);
  if (idx >= 0 && process.argv[idx + 1]) return process.argv[idx + 1];
  const inline = process.argv.find((a) => a.startsWith(`${flag}=`));
  if (inline) return inline.slice(flag.length + 1);
  return undefined;
}

if (!isDemoEnabled()) {
  console.error('[SevaAngan Reset Demo] REFUSED: DEMO=1 is not set. Run with DEMO=1 (Windows PowerShell: $env:DEMO="1"; npm run reset-demo).');
  process.exit(1);
}

const centreId = getArgValue('--centre');
const db = getDb();
try {
  const result = seedDemoData(db, true, centreId);
  console.log('[SevaAngan Reset Demo]', result.message);
  console.log('[SevaAngan Reset Demo] demoResetAt:', result.demoResetAt);
  console.log('[SevaAngan Reset Demo] Phones will automatically clear old cached data on next reconnect/refresh.');
} catch (err) {
  console.error('[SevaAngan Reset Demo] REFUSED:', err instanceof Error ? err.message : String(err));
  process.exitCode = 1;
} finally {
  closeDb();
}
