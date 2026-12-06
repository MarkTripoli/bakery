import process from "node:process";
import {
  readRuntimeConfig,
  readTestDatabaseConfig,
} from "../../packages/config/src/env.ts";
import { createApp } from "../../apps/server/src/app.ts";
import { createReadyAuthProvider } from "../../apps/server/src/modules/auth/index.ts";
import { createPostgresAuthPersistence } from "../../apps/server/src/modules/auth/adapters/postgres.ts";
import {
  closeDatabase,
  closePgDatabase,
  openDatabase,
  openPgDatabase,
} from "../../apps/server/src/platform/database.ts";
import { authTestOrigin, authTestSecret } from "./auth.ts";
import { serveFetch } from "./fetch-server.ts";

const { appDatabaseUrl } = readTestDatabaseConfig();
const database = openDatabase(appDatabaseUrl);
const pgDatabase = openPgDatabase(appDatabaseUrl);
const config = readRuntimeConfig({
  BAKERY_ENV: "test",
  BAKERY_APP_DATABASE_URL: appDatabaseUrl,
  BAKERY_PUBLIC_BASE_URL: authTestOrigin,
  BETTER_AUTH_SECRET: authTestSecret,
});
const persistence = createPostgresAuthPersistence(pgDatabase);
try {
  const auth = await createReadyAuthProvider({
    pgDatabase,
    config: config.auth!,
    persistence,
  });
  const app = createApp({
    config,
    database,
    pgDatabase,
    auth,
    authPersistence: persistence,
  });
  const server = await serveFetch(
    { hostname: "127.0.0.1", port: 0 },
    (request, info) => app.fetch(request, { remoteAddr: info.remoteAddr }),
  );
  console.log(JSON.stringify({ url: `http://127.0.0.1:${server.port}` }));
  try {
    await new Promise<void>((resolve) => {
      process.stdin.once("data", () => resolve());
      process.stdin.once("end", () => resolve());
      process.stdin.once("close", () => resolve());
      process.stdin.resume();
    });
  } finally {
    await server.shutdown();
  }
} finally {
  await Promise.all([closeDatabase(database), closePgDatabase(pgDatabase)]);
}
