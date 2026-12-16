import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  // Relative base so the same build works at a domain root and under a
  // GitHub Pages project subpath (/aztec-boundary-leak/).
  base: './',
});
