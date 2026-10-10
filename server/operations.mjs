import { randomUUID, createHash, timingSafeEqual } from 'node:crypto';
import { mkdir, readFile, writeFile, unlink } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { zip } from 'fflate';
import { exportMarkdown } from './extensions.mjs';
import { backupState, stateDigest } from './backup.mjs';
import { createMediaService } from './media.mjs';
import { fail } from './store.mjs';

const PLAN = { enabled: false, interval: 'weekly', destination: 'cloud' };
const idPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const encodePath = path => path.split('/').map(encodeURIComponent).join('/');
const version = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;
const compress = files => new Promise((accept, reject) => zip(files, {level: 6}, (error, bytes) => error ? reject(error) : accept(Buffer.from(bytes))));

export function validateBackupPlan(input) {
  if (!input || typeof input.enabled !== 'boolean' || !['daily', 'weekly'].includes(input.interval) || !['download', 'cloud'].includes(input.destination)) fail('备份计划格式无效。');
  return {enabled: input.enabled, interval: input.interval, destination: input.destination};
}
export function backupDue(plan, history, now = Date.now()) {
  const latest = history.filter(item => item.status === 'success' && (plan.destination === 'download' || item.kind === 'archive')).sort((a,b) => Date.parse(b.at) - Date.parse(a.at))[0];
  return plan.enabled && (!latest || now - Date.parse(latest.at) >= (plan.interval === 'daily' ? 1 : 7) * 86400000);
}

/** Uses owner JWTs for manual backups; the optional scheduled capability can only
 * read knowledge/media and manage the dedicated private backup bucket. */
export function createOperationsService({store, mediaDirectory, backupDirectory, env = process.env, fetchImpl = fetch, now = () => new Date()} = {}) {
  const cloud = store.mode === 'supabase';
  const dbFile = store.db?.location?.();
  const base = dbFile && dbFile !== ':memory:' ? dirname(dbFile) : resolve('data');
  const directory = resolve(backupDirectory || env.UNIVERSE_BACKUPS || resolve(base, 'backups'));
  const media = createMediaService({store, mediaDirectory: mediaDirectory || resolve(base, 'media')});
  const incidents = [];
  let running = false;
  const timestamp = () => now().toISOString();
  function recordIncident(route, status) {
    if (!Number.isInteger(status) || status < 500) return;
    // Route templates only: never log query strings, content, IDs, or credentials.
    const safeRoute = typeof route === 'string' && /^\/api\/[a-zA-Z/:_-]{1,120}$/.test(route) ? route : '/api/[request]';
    incidents.unshift({at: timestamp(), route: safeRoute, status}); incidents.splice(50);
  }
  const context = token => ({token});
  async function request(path, {token, job = false, method = 'GET', body, binary = false, contentType} = {}) {
    const origin = env.SUPABASE_URL?.replace(/\/$/, '');
    if (!origin || !env.SUPABASE_PUBLISHABLE_KEY || (job && !env.BACKUP_JOB_SECRET)) fail('云备份尚未配置。', 409);
    let response;
    try {
      response = await fetchImpl(`${origin}${path}`, {method, headers: {apikey: env.SUPABASE_PUBLISHABLE_KEY, ...(token ? {Authorization: `Bearer ${token}`} : {}), ...(job ? {'x-universe-backup-secret': env.BACKUP_JOB_SECRET} : {}), ...(body !== undefined ? {'Content-Type': contentType || 'application/json'} : {})}, ...(body !== undefined ? {body: contentType ? body : JSON.stringify(body)} : {}), signal: AbortSignal.timeout(60000)});
    } catch { fail('备份存储暂时无法连接，请稍后重试。', 503); }
    if (!response.ok) { const status = [400, 401, 403, 404, 409].includes(response.status) ? response.status : 502; fail(status === 409 ? '已有备份任务运行，请稍后再试。' : '备份存储操作失败，请检查配置后重试。', status); }
    if (binary) return Buffer.from(await response.arrayBuffer());
    return response.status === 204 ? null : response.json().catch(() => null);
  }
  const rpc = (name, body, ctx) => request(`/rest/v1/rpc/${name}`, {...ctx, method: 'POST', body});
  const work = (ctx, action, write = false) => cloud ? store.withSnapshot(ctx.token, action, {write}) : action(store);
  const localHistory = () => store.getWorkspace('operations:backup-history') || [];
  const history = ctx => cloud ? rpc('backup_history', {}, ctx) : Promise.resolve(localHistory());
  const plan = ctx => work(ctx, memory => ({...PLAN, ...memory.getWorkspace('operations:backup-plan')}));
  async function savePlan(input, token) { const value = validateBackupPlan(input); await work(context(token), memory => memory.setWorkspace('operations:backup-plan', value), true); return value; }
  async function begin(ctx, kind) {
    const id = randomUUID();
    if (cloud) return rpc('backup_begin', {requested_id: id, requested_kind: kind}, ctx);
    const item = {id, at: timestamp(), status: 'running', kind, bytes: 0, downloadable: false, message: '', revision: ''};
    const old = localHistory(); store.setWorkspace('operations:backup-history', [item, ...old.filter(row=>row.downloadable), ...old.filter(row=>!row.downloadable).slice(0,99)]); return item;
  }
  async function finish(ctx, item, patch) {
    if (cloud) return rpc('backup_finish', {requested_id: item.id, result_status: patch.status, byte_count: patch.bytes || 0, content_revision: patch.revision || '', result_message: patch.message || ''}, ctx);
    const result = {...item, ...patch, downloadable: patch.status === 'success' && item.kind === 'archive'};
    store.setWorkspace('operations:backup-history', localHistory().map(row => row.id === item.id ? result : row)); return result;
  }
  async function snapshot(ctx) {
    if (cloud) {
      const result = await rpc('backup_snapshot', {}, ctx);
      if (!result?.state?.entries || !Array.isArray(result.media)) fail('备份快照格式无效。', 502);
      return {...result, state: backupState(result.state), media: result.media.map(row => ({id: row.id, name: row.filename, mime: row.mime_type, size: row.byte_size, storageBucket: row.storage_bucket, objectPath: row.object_path, url: `/api/media/${row.id}`}))};
    }
    return {state: backupState(store.getState(true)), media: await media.list(), plan: await plan(ctx)};
  }
  async function makeArchive(value, ctx) {
    if (Buffer.byteLength(JSON.stringify(value.state)) > 64_000_000) fail('知识数据超过当前 64 MB 备份上限。', 413);
    if (value.media.length > 10000 || value.media.reduce((total,item) => total + Number(item.size), 0) > 185_000_000) fail('附件超过当前完整备份容量，请先下载独立副本。', 413);
    const files = {}, inventory = [];
    for (const item of value.media) {
      if (!idPattern.test(item.id)) fail('附件标识无效，备份已停止。', 409);
      const extension = {'image/png':'png','image/jpeg':'jpg','image/webp':'webp','application/pdf':'pdf'}[item.mime];
      if (!extension) fail('备份包含未支持的附件类型。', 409);
      const bytes = cloud ? await request(`/storage/v1/object/${encodeURIComponent(item.storageBucket)}/${encodePath(item.objectPath)}`, {...ctx, binary: true}) : (await media.read(item.id, ctx.token, true)).bytes;
      if (bytes.length !== Number(item.size)) fail('附件大小不一致，未生成不完整备份。', 409);
      const archivePath = `media/${item.id}.${extension}`; files[archivePath] = bytes;
      inventory.push({id: item.id, name: item.name, mime: item.mime, size: bytes.length, url: item.url, archivePath});
    }
    const archive = {schemaVersion: 2, exportedAt: timestamp(), state: value.state, media: inventory};
    files['universe.json'] = Buffer.from(JSON.stringify(archive));
    if (files['universe.json'].length > 64_000_000) fail('知识与附件索引超过 64 MB，请拆分备份。',413);
    for (const entry of value.state.entries) {
      let content = exportMarkdown(entry); for (const item of inventory) content = content.replaceAll(`/api/media/${item.id}`, `../${item.archivePath}`);
      files[`notes/${entry.slug}.md`] = Buffer.from(content);
    }
    files['README.txt'] = Buffer.from('完整备份含私人内容、草稿、历史、回收站与全部附件。请妥善保存。使用 Knowledge Studio 的导入与备份页面恢复；不包含密码、登录凭据或定时任务密钥。');
    if(Object.keys(files).length>20000 || Object.values(files).reduce((sum,file)=>sum+file.length,0)>250_000_000) fail('备份解压后超过 250 MB 或 20,000 个文件，请拆分备份。',413);
    const bytes = await compress(files); if (bytes.length > 100_000_000) fail('ZIP 超过 100 MB，请下载并拆分保管。', 413);
    return {bytes, revision: stateDigest(value.state)};
  }
  async function erase(ctx, item) {
    if (!idPattern.test(item.id)) fail('备份不存在。', 404);
    if (cloud) {
      if (item.downloadable) await request('/storage/v1/object/knowledge-backups', {...ctx, method:'DELETE', body:{prefixes:[`${item.id}.zip`]}});
      await rpc('backup_forget', {requested_id:item.id}, ctx);
    } else {
      if (item.downloadable) await unlink(resolve(directory, `${item.id}.zip`)).catch(error=>{if(error.code!=='ENOENT')throw error;});
      store.setWorkspace('operations:backup-history', localHistory().filter(row=>row.id!==item.id));
    }
  }
  async function execute(token, {scheduled = false} = {}) {
    const ctx = scheduled ? {job: true} : context(token);
    if (running) fail('已有备份任务运行，请稍后再试。', 409);
    running = true; let item;
    try {
      const value = await snapshot(ctx);
      const currentPlan = value.plan || await plan(ctx);
      if (scheduled && (!currentPlan.enabled || currentPlan.destination !== 'cloud' || !backupDue(currentPlan, await history(ctx), now().getTime()))) return {skipped:true, reason:'备份计划未启用或尚未到期。'};
      item = await begin(ctx, 'archive');
      const archive = await makeArchive(value, ctx);
      if (cloud) await request(`/storage/v1/object/knowledge-backups/${item.id}.zip`, {...ctx, method:'POST', body:archive.bytes, contentType:'application/zip'});
      else { await mkdir(directory, {recursive:true}); await writeFile(resolve(directory, `${item.id}.zip`), archive.bytes, {flag:'wx'}); }
      const result = await finish(ctx, item, {status:'success', bytes:archive.bytes.length, revision:archive.revision, message:cloud?'完整知识与全部附件已保存到项目内私有存储。':'完整知识与全部附件已保存到本机备份目录。'});
      // Retention affects only generated archive copies, never original knowledge/media.
      const old = (await history(ctx).catch(()=>[])).filter(row=>row.downloadable && row.status==='success').sort((a,b)=>Date.parse(b.at)-Date.parse(a.at)).slice(7);
      for (const row of old) await erase(ctx,row).catch(()=>recordIncident('/api/operations/retention',502));
      return result;
    } catch (error) {
      if (item) await finish(ctx,item,{status:'failed',message:'备份未完成，请检查运行状态后重试。'}).catch(()=>{});
      recordIncident('/api/operations/backup',error.status || 500); throw error;
    } finally { running = false; }
  }
  async function recordDownload(input, token) {
    if (!Number.isInteger(input?.bytes) || input.bytes < 1 || input.bytes > 100_000_000 || !/^[a-f0-9]{64}$/.test(input.revision || '')) fail('备份下载记录无效。');
    const ctx = context(token), item = await begin(ctx,'download');
    return finish(ctx,item,{status:'success',bytes:input.bytes,revision:input.revision,message:'浏览器已生成完整下载；请确认文件已保存到你的设备。'});
  }
  async function info(token) {
    const ctx = context(token), start = performance.now(); let state, files = [], healthy = true;
    try { state = await store.getState(true,token); files = await media.list(token); } catch(error) { healthy=false; recordIncident('/api/operations/check',error.status || 500); }
    const currentPlan = state ? {...PLAN, ...state.workspace?.find(row=>row.id==='operations:backup-plan')?.value} : PLAN;
    let records = [], configured = false;
    try { records = (await history(ctx)).sort((a,b)=>Date.parse(b.at)-Date.parse(a.at)); configured = cloud && !!env.BACKUP_JOB_SECRET && !!env.CRON_SECRET && env.BACKUP_CRON_CONFIGURED==='true' && (await rpc('backup_capabilities',{},ctx)).configured; } catch { healthy=false; }
    const status = !currentPlan.enabled ? 'disabled' : currentPlan.destination === 'download' ? 'reminder' : configured ? 'ready' : 'unconfigured';
    const messages = {disabled:'自动备份未启用；可立即生成完整备份。',reminder:'下载提醒已启用；到期后请在备份页面下载，关闭浏览器时不会自动保存文件。',ready:'定时入口与私有存储已配置；按计划执行，最近实际结果见下方记录。',unconfigured:'计划已保存，定时入口或凭据尚未配置，自动备份尚未运行。'};
    return {checkedAt:timestamp(),mode:cloud?'supabase':'local',health:{database:healthy?'ok':'error',latencyMs:Math.round(performance.now()-start)},counts:Object.fromEntries(['domains','entries','relations','roadmaps'].map(name=>[name,state?.[name]?.length || 0])),storage:{files:files.length,bytes:files.reduce((total,item)=>total+Number(item.size),0)},backup:{plan:currentPlan,lastSuccess:records.find(row=>row.status==='success')?.at || null,history:records.slice(0,30),scheduler:{configured,status,message:messages[status]},due:backupDue(currentPlan,records,now().getTime())},release:{version,deploymentUrl:env.VERCEL_URL?`https://${env.VERCEL_URL}`:env.PUBLIC_SITE_URL || '',commit:env.VERCEL_GIT_COMMIT_SHA || '',gitConnected:!!env.VERCEL_GIT_REPO_SLUG},incidents:[...incidents]};
  }
  async function download(id, token) {
    if (!idPattern.test(id)) fail('备份不存在。',404);
    const ctx=context(token), item=(await history(ctx)).find(row=>row.id===id && row.status==='success' && row.downloadable);
    if (!item) fail('该记录没有服务器备份文件；浏览器下载请在自己的设备查找。',404);
    if (!cloud) return {bytes:await readFile(resolve(directory,`${id}.zip`)),name:`knowledge-universe-${item.at.slice(0,10)}.zip`};
    const value=await request(`/storage/v1/object/sign/knowledge-backups/${id}.zip`,{...ctx,method:'POST',body:{expiresIn:60,download:`knowledge-universe-${item.at.slice(0,10)}.zip`}});
    const path=value?.signedURL || value?.signedUrl;
    if (typeof path!=='string') fail('下载地址生成失败。',502);
    const origin=env.SUPABASE_URL.replace(/\/$/,''), url=new URL(/^https:\/\//.test(path)||path.startsWith('/storage/v1/')?path:`/storage/v1${path}`,origin);
    if(url.origin!==new URL(origin).origin)fail('下载地址无效。',502);
    return {url:url.href};
  }
  function cronAuthorized(value) {
    const secret=env.CRON_SECRET;
    if (!secret || secret.length<32 || typeof value!=='string') return false;
    return timingSafeEqual(createHash('sha256').update(value).digest(),createHash('sha256').update(`Bearer ${secret}`).digest());
  }
  return {info,savePlan,execute,recordDownload,download,recordIncident,cronAuthorized,remove:async(id,token)=>{const ctx=context(token),item=(await history(ctx)).find(row=>row.id===id);if(!item || item.status==='running')fail('备份不存在或正在生成。',409);await erase(ctx,item);}};
}

export function mountOperationsRoutes(app, {store,requireAuth,mediaDirectory,backupDirectory,...options}) {
  const operations=createOperationsService({store,mediaDirectory,backupDirectory,...options});
  app.get('/api/operations',requireAuth,async(req,res)=>res.json(await operations.info(req.universeAccessToken)));
  app.post('/api/operations/check',requireAuth,async(req,res)=>res.json(await operations.info(req.universeAccessToken)));
  app.put('/api/operations/backup-plan',requireAuth,async(req,res)=>res.json(await operations.savePlan(req.body,req.universeAccessToken)));
  app.post('/api/operations/backup',requireAuth,async(req,res)=>res.status(201).json(await operations.execute(req.universeAccessToken)));
  app.post('/api/operations/backup-record',requireAuth,async(req,res)=>res.status(201).json(await operations.recordDownload(req.body,req.universeAccessToken)));
  app.get('/api/operations/backups/:id',requireAuth,async(req,res)=>{const value=await operations.download(req.params.id,req.universeAccessToken);res.setHeader('Cache-Control','private, no-store');if(value.url)return res.redirect(302,value.url);res.setHeader('Content-Type','application/zip');res.setHeader('Content-Disposition',`attachment; filename="${value.name}"`);res.send(value.bytes);});
  app.delete('/api/operations/backups/:id',requireAuth,async(req,res)=>{await operations.remove(req.params.id,req.universeAccessToken);res.status(204).end();});
  app.get('/api/operations/cron',async(req,res)=>{if(!operations.cronAuthorized(req.headers.authorization))fail('定时任务认证失败。',401);res.json(await operations.execute(null,{scheduled:true}));});
  return operations;
}
