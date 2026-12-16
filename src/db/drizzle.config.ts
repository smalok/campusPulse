import { defineConfig } from 'drizzle-kit';
import * as dotenv from 'dotenv';

dotenv.config();

const databaseUrl = process.env['DATABASE_URL'];
const useSsl = process.env['DATABASE_SSL'] === 'true';
const sqlHost = process.env['SQL_HOST'];
const sqlDbName = process.env['SQL_DB_NAME'];
const user = process.env['SQL_ADMIN_USER'] || process.env['SQL_USER'];
const password = process.env['SQL_ADMIN_PASSWORD'] || process.env['SQL_PASSWORD'];

const isOfflineGenerate = process.argv.includes('generate');

if (!isOfflineGenerate && !databaseUrl && (!sqlHost || !sqlDbName || !user || !password)) {
  throw new Error(
    'Set DATABASE_URL or Cloud SQL variables (SQL_HOST, SQL_DB_NAME, SQL_ADMIN_USER, SQL_ADMIN_PASSWORD) before running Drizzle CLI.',
  );
}

function resolveDbCredentials() {
  if (databaseUrl) {
    if (useSsl && !isOfflineGenerate) {
      try {
        const parsed = new URL(databaseUrl);
        return {
          host: parsed.hostname,
          port: parsed.port ? Number(parsed.port) : 5432,
          user: decodeURIComponent(parsed.username),
          password: decodeURIComponent(parsed.password),
          database: parsed.pathname.replace(/^\//, '') || 'postgres',
          ssl: { rejectUnauthorized: false },
        };
      } catch {
        // Fallback to URL string so Drizzle throws clear connection parse error
      }
    }
    return { url: databaseUrl };
  }
  return {
    host: sqlHost || 'localhost',
    user: user || 'postgres',
    password: password || 'postgres',
    database: sqlDbName || 'campuspulse',
    ssl: false as const,
  };
}

export default defineConfig({
  schema: './src/db/schema.ts',
  out: './drizzle',
  dialect: 'postgresql',
  schemaFilter: ['public'],
  dbCredentials: resolveDbCredentials(),
  verbose: true,
});
