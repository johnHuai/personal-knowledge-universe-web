import { createApp } from '../server/index.mjs';
import express from 'express';
import { resolve } from 'node:path';
import { handler } from '../apps/web/dist/server/entry.mjs';
const { app, store } = createApp();
app.use(express.static(resolve('apps/web/dist/client'), { maxAge: '1h', index: false }));
app.use(handler);
const host=process.env.HOST || '127.0.0.1';
const port=Number(process.env.PORT || 3001);
const server=app.listen(port,host,()=>console.log(`Knowledge Universe: http://${host}:${port}`));
function stop(){server.close(()=>{store.close();process.exit(0);});}
process.on('SIGINT',stop);process.on('SIGTERM',stop);
