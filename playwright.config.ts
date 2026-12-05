import {defineConfig} from '@playwright/test';

const PAGE_PORT = Number(process.env.PAGE_PORT || 3000);

export default defineConfig({
	testMatch: 'repro.spec.ts',
	workers: 1,
	reporter: 'list',
	use: {actionTimeout: 30_000},
	webServer: {
		command: 'node serve.mjs',
		env: {PORT: String(PAGE_PORT)},
		url: `http://127.0.0.1:${PAGE_PORT}/`,
		reuseExistingServer: false,
	},
});
