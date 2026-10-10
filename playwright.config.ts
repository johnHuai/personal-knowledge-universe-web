import { defineConfig, devices } from '@playwright/test';
export default defineConfig({
  testDir: './tests', testMatch: '**/*.spec.ts', fullyParallel: false, workers: 1,
  timeout: 60000, expect: { timeout: 10000 },
  use: { baseURL:'http://127.0.0.1:5173', actionTimeout:15000, navigationTimeout:30000, trace:'retain-on-failure', screenshot:'only-on-failure' },
  projects: [{name:'chromium', use:{...devices['Desktop Chrome'],channel:process.env.CI?undefined:'chrome'}}],
  // Exercise the production artifact; run npm run build before this suite.
  webServer: {command:'node scripts/start.mjs',url:'http://127.0.0.1:5173',reuseExistingServer:false,timeout:60000,env:{PORT:'5173',HOST:'127.0.0.1',DATABASE_MODE:'local',UNIVERSE_DB:`data/e2e-${Date.now()}.sqlite`}},
});
