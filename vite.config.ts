import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig(({ command }) => ({
  plugins: [react(), { name: 'development-csp', transformIndexHtml: { order: 'pre', handler: html => html.replace('%DEV_SCRIPT_POLICY%', command === 'serve' ? "'unsafe-inline'" : '') } }],
  base: './', server: { host: '127.0.0.1', port: 5173, strictPort: true },
}));
