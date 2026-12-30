import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// Backend ka address env variable se aata hai; na ho to local dev server (4000).
// Docker wale backend ke liye: API_TARGET=http://localhost:5001 npm run dev
const target = process.env.API_TARGET || 'http://localhost:4000';

// /api se shuru hone wali requests backend ko jaati hain
export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: {
      '/api': {
        target,
        changeOrigin: true,
        rewrite: (path) => path.replace(/^\/api/, ''),
      },
    },
  },
});
