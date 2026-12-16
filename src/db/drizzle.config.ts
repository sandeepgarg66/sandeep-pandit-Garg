import { defineConfig } from 'drizzle-kit';

const runtimeProcess = (globalThis as unknown as {
  process?: { env?: Record<string, string | undefined>; loadEnvFile?: (path?: string) => void };
}).process;

try {
  runtimeProcess?.loadEnvFile?.();
} catch {
  // Environment variables may already be injected by platform runtime
}

const env = runtimeProcess?.env ?? {};
const sqlHost = env.SQL_HOST;
const sqlDbName = env.SQL_DB_NAME;
const user = env.SQL_ADMIN_USER;
const password = env.SQL_ADMIN_PASSWORD;

if (!sqlHost) {
  throw new Error('SQL_HOST must be set in environment variables.');
}
if (!sqlDbName) {
  throw new Error('SQL_DB_NAME must be set in environment variables.');
}
if (!user) {
  throw new Error('SQL_ADMIN_USER must be set in environment variables.');
}
if (!password) {
  throw new Error('SQL_ADMIN_PASSWORD must be set in environment variables.');
}

export default defineConfig({
  schema: './src/db/schema.ts',
  out: './drizzle',
  dialect: 'postgresql',
  schemaFilter: ['public'],
  dbCredentials: {
    host: sqlHost,
    user,
    password,
    database: sqlDbName,
    ssl: false,
  },
  verbose: true,
});
