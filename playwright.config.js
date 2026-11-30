// Pruebas E2E locales: nunca contra producción ni previews.
import { defineConfig } from '@playwright/test';

const baseURL = process.env.E2E_BASE_URL || 'http://127.0.0.1:4173';
if (!/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(baseURL)) {
  throw new Error(`E2E solo corre en local; baseURL no permitido: ${baseURL}`);
}
for (const k of Object.keys(process.env)) {
  if (/^SUPABASE_|SERVICE_ROLE|SHEETS_WEBHOOK/.test(k)) throw new Error(`Variable ${k} definida: las pruebas no usan credenciales reales`);
}

export default defineConfig({
  testDir: 'tests/e2e',
  testMatch: /.*\.spec\.js/,
  fullyParallel: false,
  workers: 2,
  retries: 0,
  reporter: [['list']],
  use: { baseURL, locale: 'es-CR', timezoneId: 'America/Costa_Rica', trace: 'off', serviceWorkers: 'block' },
  webServer: { command: 'node tests/e2e/servidor.mjs', url: baseURL, reuseExistingServer: false, timeout: 20000 },
});
