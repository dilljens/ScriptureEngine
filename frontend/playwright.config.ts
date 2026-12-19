import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { defineConfig } from "@playwright/test";

// WebKit on this Arch/CachyOS host needs the Playwright WPE dependency
// bundles (ICU 74, flite, libjxl, wpe backend) unpacked under
// ~/.cache/ms-playwright/webkit-deps. Prepend them when present so
// `npx playwright test --project=webkit` works without a shell wrapper.
const webkitDeps = join(homedir(), ".cache/ms-playwright/webkit-deps/usr/lib");
if (existsSync(webkitDeps)) {
	const dirs = [webkitDeps, join(webkitDeps, "x86_64-linux-gnu")].filter(existsSync);
	process.env.LD_LIBRARY_PATH = [...dirs, process.env.LD_LIBRARY_PATH].filter(Boolean).join(":");
}

// Point a targeted smoke run at an already deployed build without starting dev servers.
const externalBaseURL = process.env.PLAYWRIGHT_BASE_URL;

export default defineConfig({
	testDir: "./e2e",
	timeout: 30000,
	expect: { timeout: 15000 },
	fullyParallel: false,
	workers: 1,
	forbidOnly: !!process.env.CI,
	retries: process.env.CI ? 1 : 0,
	reporter: [["html", { outputFolder: "playwright-report" }], ["list"]],
	use: {
		baseURL: externalBaseURL || "http://127.0.0.1:5176",
		headless: true,
		viewport: { width: 1280, height: 800 },
		trace: "retain-on-failure",
		screenshot: "only-on-failure",
		// NOTE: `retries` is a top-level Playwright option (see above) — a copy
		// previously lived here inside `use`, where it is silently ignored. The
		// deploy gate runs this suite right after a frontend build while the API
		// is still cold-loading its RAM cache; the top-level retry absorbs the
		// resulting first-attempt UI timing flakes.
	},
	projects: [
		{
			name: "chromium",
			use: { browserName: "chromium", viewport: { width: 1280, height: 800 } },
		},
		{
			name: "mobile-chromium",
			use: {
				browserName: "chromium",
				viewport: { width: 375, height: 667 },
				isMobile: true,
				hasTouch: true,
			},
		},
		{
			name: "webkit",
			use: { browserName: "webkit", viewport: { width: 1280, height: 800 } },
		},
		{
			name: "mobile-webkit",
			use: {
				browserName: "webkit",
				viewport: { width: 390, height: 844 },
				isMobile: true,
				hasTouch: true,
			},
		},
	],
	// Playwright manages the Vite dev server + Python API backend
	webServer: externalBaseURL ? undefined : [
		{
			command: "python3 -m uvicorn web.server:app --port 5174 --host 127.0.0.1",
			url: "http://127.0.0.1:5174/api/v1/info",
			reuseExistingServer: !process.env.CI,
			timeout: 120000,
			cwd: "..",
		},
		{
			command: "npx vite --port 5176 --host 127.0.0.1",
			url: "http://127.0.0.1:5176",
			reuseExistingServer: !process.env.CI,
			timeout: 120000,
			cwd: ".",
		},
	],
});
