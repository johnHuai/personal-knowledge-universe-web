import { defineConfig } from 'astro/config';
import react from '@astrojs/react';
import node from '@astrojs/node';
const backend = `http://127.0.0.1:${process.env.PORT || '3001'}`;
export default defineConfig({
  output: 'server', adapter: node({mode: 'middleware'}), integrations: [react()],
  publicDir: '../../public',
  devToolbar: { enabled: false },
  vite: { ssr: { noExternal: ['react-router-dom','react-router'], resolve: { conditions:['module-sync','module','node'] } }, server: { proxy: { '/api': {target:backend,changeOrigin:false}, '/sitemap.xml':backend, '/feed.xml':backend, '/robots.txt':backend } } },
  server: { port: 5173, host: '127.0.0.1' },
});
