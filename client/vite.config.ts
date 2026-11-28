import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

const SERVER = 'http://localhost:8080';

export default defineConfig({
  plugins: [react()],
  server: {
    host: true,
    proxy: {
      '/api': SERVER,
      '/photos': SERVER,
      '/ws': { target: SERVER, ws: true },
    },
  },
  test: {
    environment: 'jsdom',
    setupFiles: ['./test/setup.ts'],
  },
});
