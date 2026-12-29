import { defineConfig } from 'vite';

export default defineConfig({
  base: '/giwa-pump/',
  build: {
    outDir: 'dist',
    emptyOutDir: true
  }
});
