import { createApp } from '../server/index.mjs';
import { handler } from '../apps/web/dist/server/entry.mjs';

// Vercel has no persistent local filesystem. All content and media live in blog2.
if (process.env.DATABASE_MODE !== 'supabase') throw new Error('Vercel requires DATABASE_MODE=supabase.');
const { app } = createApp({ mode: 'supabase' });
app.use(handler);
export default app;
