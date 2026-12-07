export const SERVER_DISPATCH_IN_CONTAINER =
  'export BAKERY_APP_DATABASE_URL="postgres://bakery_app:$BAKERY_LOCAL_APP_PASSWORD@postgres:5432/bakery"; exec node --permission --allow-fs-read=/workspace --disable-warning=MODULE_TYPELESS_PACKAGE_JSON apps/server/src/dispatch.ts';
