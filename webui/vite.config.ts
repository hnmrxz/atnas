import { sveltekit } from '@sveltejs/kit/vite';
import adapter from '@sveltejs/adapter-static';
import tailwindcss from '@tailwindcss/vite';
import { defineConfig } from 'vite';
import { fileURLToPath } from 'node:url';

export default defineConfig({
	plugins: [tailwindcss(), sveltekit({
		adapter: adapter({ fallback: 'index.html' }),
		// Kit would otherwise inject its own registration into every page,
		// including `vite dev`, which serves the worker from source too — a
		// cache in front of a dev server makes every reload impossible to
		// trust. The shell registers by hand in +layout.svelte, gated on
		// `import.meta.env.PROD` (see src/lib/pwa/register.ts).
		serviceWorker: { register: false }
	})],
	resolve: {
		// Kit 3 no longer supplies $lib; preserve our existing imports explicitly.
		alias: { $lib: fileURLToPath(new URL('./src/lib', import.meta.url)) }
	}
});
