import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    port: 5173,
    proxy: {
      '/api': 'http://localhost:8787',
    },
    watch: {
      // The server writes 271 fixtures at runtime; without this, every live
      // eligibility call triggers a full page reload mid-demo.
      ignored: ['**/fixtures/**', '**/scripts/**', '**/src/server/**', '**/medplum-link/**'],
    },
  },
});
