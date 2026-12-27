import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// /api se shuru hone wali requests backend (port 4000) ko jaati hain
export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: {
      '/api': {
        target: 'http://localhost:4000',
        changeOrigin: true,
        rewrite: (path) => path.replace(/^\/api/, ''),
      },
    },
  },
});
