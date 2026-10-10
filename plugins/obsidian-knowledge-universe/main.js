const { Plugin, PluginSettingTab, Setting, Modal, Notice, requestUrl, TFile, normalizePath, parseYaml, stringifyYaml } = require('obsidian');
const { safePath, classifyPull, siteOrigin, ignoreRules, ignored, inScope, cleanError } = require('./sync-core.cjs');
const hash = async text => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', typeof text === 'string' ? new TextEncoder().encode(text) : text)), b=>b.toString(16).padStart(2,'0')).join('');
function frontmatter(content) { const match=/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(content); const data=match?(parseYaml(match[1])||{}):{}; if(!data || Array.isArray(data)||typeof data!=='object')throw new Error('Frontmatter 必须是键值对象。'); return { data, body:match?content.slice(match[0].length):content }; }
function withIdentity(content,id) { const {data,body}=frontmatter(content); return `---\n${stringifyYaml({...data,universe_id:id})}---\n${body}`; }
function encode(bytes) { const array=new Uint8Array(bytes); let text='';for(let i=0;i<array.length;i+=8192)text+=String.fromCharCode(...array.subarray(i,i+8192));return btoa(text); }
function decode(value) { return Uint8Array.from(atob(value),ch=>ch.charCodeAt(0)).buffer; }
function errorMessage(error) { return cleanError(error); }

class ReviewModal extends Modal {
  constructor(app,title,rows,onConfirm) { super(app);this.title=title;this.rows=rows;this.onConfirm=onConfirm; }
  onOpen() {
    this.titleEl.setText(this.title);this.contentEl.createEl('p',{text:'核对差异后再执行。跳过的笔记保持原样；推送只保存网站草稿。'});
    const decisions={};
    for(const row of this.rows){
      const section=this.contentEl.createDiv({cls:'ku-sync-row'});section.createEl('strong',{text:row.title||row.name});section.createEl('p',{text:`${row.name} · ${row.reason}`});
      if(row.action==='conflict'||row.action==='update'||row.action==='create') {
        const select=section.createEl('select');select.createEl('option',{value:'skip',text:'跳过，保持现状'});select.createEl('option',{value:'replace',text:row.direction==='pull'?'采用网站版本写入本地':'采用本地版本写入草稿'});
        if(row.action!=='conflict')select.value='replace';decisions[row.name]=select.value;select.onchange=()=>{decisions[row.name]=select.value;};
      } else decisions[row.name]='skip';
      if(row.before!==undefined&&row.before!==row.after){const details=section.createEl('details');details.createEl('summary',{text:'展开正文对比'});const columns=details.createDiv({cls:'ku-sync-diff'});for(const [title,text]of [['当前版本',row.before],['将写入版本',row.after]]){const part=columns.createDiv();part.createEl('h4',{text:title});part.createEl('pre',{text:text||'（空）'});}}
    }
    const status=this.contentEl.createEl('p');const button=this.contentEl.createEl('button',{text:'确认执行所选更改',cls:'mod-cta'});
    button.onclick=async()=>{button.disabled=true;try{status.setText('正在同步，请保持窗口打开…');await this.onConfirm(decisions);this.close();new Notice('同步完成。');}catch(e){status.setText(errorMessage(e));button.disabled=false;}};
  }
  onClose(){this.contentEl.empty();}
}
class LoginModal extends Modal {
  constructor(plugin){super(plugin.app);this.plugin=plugin;}
  onOpen(){this.titleEl.setText('连接 Knowledge Universe');this.render();}
  render(){
    const p=this.plugin,c=this.contentEl;c.empty();
    c.createEl('p',{text:`登录 ${p.origin()}。密码、验证码和会话仅保留在本次运行内存中。`});
    if(p.pendingMfa){
      let code='';const status=c.createEl('p',{text:'输入认证器中的 6 位验证码。'});
      new Setting(c).setName('双因素验证码').addText(t=>{t.inputEl.inputMode='numeric';t.inputEl.autocomplete='one-time-code';t.inputEl.maxLength=6;t.onChange(v=>code=v.trim());});
      new Setting(c).addButton(b=>b.setButtonText('验证并连接').setCta().onClick(async()=>{b.setDisabled(true);try{await p.verifyMfa(code);code='';this.close();new Notice('管理员连接成功。');}catch(e){status.setText(errorMessage(e));b.setDisabled(false);}})).addButton(b=>b.setButtonText('返回密码登录').onClick(()=>{p.pendingMfa=null;this.render();}));
      return;
    }
    let email=p.settings.email||'',password='';
    new Setting(c).setName('管理员邮箱').addText(t=>t.setValue(email).onChange(v=>email=v));
    new Setting(c).setName('密码').addText(t=>{t.inputEl.type='password';t.inputEl.autocomplete='current-password';t.onChange(v=>password=v);});
    const status=c.createEl('p');new Setting(c).addButton(b=>b.setButtonText('登录并验证管理员').setCta().onClick(async()=>{b.setDisabled(true);try{const result=await p.login(email,password);password='';if(result.mfaRequired)this.render();else{this.close();new Notice('管理员连接成功。');}}catch(e){status.setText(errorMessage(e));b.setDisabled(false);}}));
  }
  onClose(){this.plugin.pendingMfa=null;this.contentEl.empty();}
}
class SyncStatusModal extends Modal {
  constructor(plugin){super(plugin.app);this.plugin=plugin;}
  onOpen(){this.titleEl.setText('同步状态与日志');void this.render();}
  async render(){
    const p=this.plugin,c=this.contentEl;c.empty();const last=p.settings.lastSync;
    c.createEl('p',{text:last?`上次成功同步：${new Date(last.at).toLocaleString()} · ${last.direction==='push'?'推送':'拉取'} · ${last.count} 篇`:'尚无成功同步记录。'});
    const status=c.createEl('p',{text:'正在检查本地待同步笔记…'});
    try{
      const pending=await p.pendingFiles();status.setText(`本地待推送 ${pending.length} 篇。此列表比较本地同步指纹；网站改动请使用「预览拉取」。`);
      for(const row of pending.slice(0,100))c.createEl('p',{text:`${row.path} · ${row.reason}`});
      if(pending.length>100)c.createEl('p',{text:'仅显示前 100 篇，请按文件夹分批同步。'});
    }catch(e){status.setText(errorMessage(e));}
    new Setting(c).addButton(b=>b.setButtonText('预览待推送笔记').onClick(()=>{this.close();void p.guarded(()=>p.push(false));})).addButton(b=>b.setButtonText('刷新').onClick(()=>void this.render()));
    c.createEl('h3',{text:'最近同步记录'});
    if(!p.settings.logs.length)c.createEl('p',{text:'执行同步后会逐文件记录结果，最多保留 200 条。'});
    for(const row of [...p.settings.logs].reverse().slice(0,100)){
      const section=c.createDiv({cls:'ku-sync-row'});
      section.createEl('strong',{text:`${row.status==='success'?'成功':row.status==='failed'?'失败':'跳过'} · ${row.path}`});
      section.createEl('p',{text:`${new Date(row.at).toLocaleString()} · ${row.direction==='push'?'推送':'拉取'} · ${row.message}`});
      if(row.status==='failed')new Setting(section).addButton(b=>b.setButtonText('重新预览并重试').onClick(()=>{this.close();void p.guarded(()=>p.retry(row));}));
    }
    new Setting(c).addButton(b=>b.setButtonText('清空日志').onClick(async()=>{p.settings.logs=[];await p.saveSettings();await this.render();}));
  }
  onClose(){this.contentEl.empty();}
}
class UniverseSettings extends PluginSettingTab {
  constructor(app,plugin){super(app,plugin);this.plugin=plugin;}
  display(){const p=this.plugin,c=this.containerEl;c.empty();c.createEl('h2',{text:'Knowledge Universe'});
    for(const [key,label,description] of [['site','网站地址','你的 HTTPS 网站地址'],['sourceId','知识库名称','与网页导入保持同名，用于匹配文件和领域映射'],['folder','同步文件夹','留空表示整个知识库；推送和拉取均遵循此范围']])new Setting(c).setName(label).setDesc(description).addText(t=>t.setValue(p.settings[key]||'').onChange(async value=>{if(key==='site'&&value!==p.settings.site){p.session=null;p.pendingMfa=null;p.config=null;p.settings.sync={};p.settings.logs=[];p.settings.lastSync=null;}if(key==='sourceId'&&value!==p.settings.sourceId){p.settings.sync={};p.settings.logs=[];p.settings.lastSync=null;}p.settings[key]=value;await p.saveSettings();}));
    new Setting(c).setName('忽略文件或文件夹').setDesc('每行一条知识库相对路径，例如 Private、Templates、**/Drafts、**/*.tmp.md；支持 * 和 **。以 # 开头的行为注释。被忽略的笔记和附件均不传输。').addTextArea(t=>t.setValue(p.settings.ignore||'').onChange(async value=>{p.settings.ignore=value;await p.saveSettings();}));
    new Setting(c).setName('管理员连接').setDesc(p.session?'本次运行已连接':'尚未登录；重启 Obsidian 后需要重新登录').addButton(b=>b.setButtonText('登录').onClick(()=>{try{new LoginModal(p).open();}catch(e){new Notice(errorMessage(e));}})).addButton(b=>b.setButtonText('断开').onClick(async()=>{await p.disconnect();this.display();}));
    new Setting(c).setName('默认领域').setDesc('先连接并加载领域；文件夹映射以网站后台保存的映射为准。').addDropdown(d=>{d.addOption('','选择领域');for(const domain of p.domains||[])d.addOption(domain.id,domain.name);d.setValue(p.settings.domainId||'').onChange(async id=>{p.settings.domainId=id;await p.saveSettings();});}).addButton(b=>b.setButtonText('加载领域').onClick(async()=>{try{p.domains=(await p.api('/index')).domains;this.display();}catch(e){new Notice(errorMessage(e));}}));
    new Setting(c).setName('同步状态').setDesc(p.settings.lastSync?`上次成功：${new Date(p.settings.lastSync.at).toLocaleString()}`:'尚无成功同步记录').addButton(b=>b.setButtonText('待同步笔记与日志').onClick(()=>new SyncStatusModal(p).open()));
    c.createEl('p',{text:'使用命令面板预览推送或拉取；失败文件可在日志里重新预览。附件随笔记传输，不自动删除或发布。网站地址改变会清除连接和同步记录。'});
  }
}
module.exports=class KnowledgeUniverse extends Plugin {
  async onload(){const saved=(await this.loadData())||{};this.settings={site:saved.site||'https://personal-knowledge-universe-seven.vercel.app',sourceId:saved.sourceId||this.app.vault.getName(),domainId:saved.domainId||'',folder:saved.folder||'',email:saved.email||'',ignore:saved.ignore||'',sync:saved.sync||{},logs:Array.isArray(saved.logs)?saved.logs.slice(-200):[],lastSync:saved.lastSync||null};this.session=null;this.pendingMfa=null;this.config=null;this.addSettingTab(new UniverseSettings(this.app,this));
    for(const [id,name,action]of [['push-active','预览并推送当前笔记',()=>this.push(true)],['push-folder','预览并推送文件夹',()=>this.push(false)],['pull','预览并拉取网站笔记',()=>this.pull()],['sync-status','查看待同步笔记与日志',()=>new SyncStatusModal(this).open()]])this.addCommand({id,name,callback:()=>void this.guarded(action)});
  }
  onunload(){this.session=null;this.pendingMfa=null;this.config=null;}
  async saveSettings(){const {site,sourceId,domainId,folder,email,ignore,sync,logs,lastSync}=this.settings;await this.saveData({site,sourceId,domainId,folder,email,ignore,sync,logs:logs.slice(-200),lastSync});}
  origin(){return siteOrigin(this.settings.site);}
  async guarded(action){if(this.running||this.transferring){new Notice('已有同步操作进行中。');return;}this.running=true;try{await action();}catch(e){new Notice(errorMessage(e),8000);}finally{this.running=false;}}
  async transfer(action){if(this.transferring)throw new Error('已有同步操作进行中，请稍后重新预览。');this.transferring=true;try{return await action();}finally{this.transferring=false;}}
  async http(url,options={}){const response=await requestUrl({url,method:options.method||'GET',headers:options.headers||{},...(options.body!==undefined?{body:JSON.stringify(options.body)}:{}),throw:false});let value;try{value=response.json;}catch{value=null;}if(response.status<200||response.status>=300)throw new Error(value?.error_description||value?.error||value?.msg||`请求失败 (${response.status})`);return value;}
  async configuration(){if(!this.config)this.config=await this.http(this.origin()+'/api/obsidian/config');if(this.config.mode!=='supabase')throw new Error('原生插件需要已连接 Supabase 的网站。');const url=new URL(this.config.supabaseUrl);if(url.protocol!=='https:')throw new Error('认证地址必须使用 HTTPS。');return this.config;}
  async login(email,password){
    this.session=null;this.pendingMfa=null;const c=await this.configuration();
    const session=await this.http(c.supabaseUrl+'/auth/v1/token?grant_type=password',{method:'POST',headers:{apikey:c.publishableKey,'Content-Type':'application/json'},body:{email,password}});
    const user=await this.http(c.supabaseUrl+'/auth/v1/user',{headers:{apikey:c.publishableKey,Authorization:`Bearer ${session.access_token}`}});
    const factor=user.factors?.find(item=>item.factor_type==='totp'&&item.status==='verified');
    if(factor){this.pendingMfa={session,email,factorId:factor.id};return {mfaRequired:true};}
    await this.finishLogin(session,email);return {mfaRequired:false};
  }
  async finishLogin(session,email){this.session={...session,expiresAt:Date.now()+(session.expires_in||3600)*1000};try{await this.api('/session');this.settings.email=email;await this.saveSettings();this.pendingMfa=null;}catch(e){this.session=null;throw e;}}
  async verifyMfa(code){
    if(!this.pendingMfa)throw new Error('请先完成密码登录。');if(!/^\d{6}$/.test(code))throw new Error('请输入 6 位验证码。');
    const c=await this.configuration(),pending=this.pendingMfa,headers={apikey:c.publishableKey,Authorization:`Bearer ${pending.session.access_token}`,'Content-Type':'application/json'};
    const url=c.supabaseUrl+'/auth/v1/factors/'+encodeURIComponent(pending.factorId);
    const challenge=await this.http(url+'/challenge',{method:'POST',headers,body:{}});
    const session=await this.http(url+'/verify',{method:'POST',headers,body:{challenge_id:challenge.id,code}});
    await this.finishLogin(session,pending.email);
  }
  async disconnect(){const session=this.session||this.pendingMfa?.session;if(session&&this.config)await this.http(this.config.supabaseUrl+'/auth/v1/logout?scope=local',{method:'POST',headers:{apikey:this.config.publishableKey,Authorization:`Bearer ${session.access_token}`}}).catch(()=>{});this.session=null;this.pendingMfa=null;new Notice('已断开连接。');}
  async api(path,body){if(!this.session)throw new Error('请先在插件设置中登录管理员。');if(Date.now()>this.session.expiresAt-60000){const c=await this.configuration();const s=await this.http(c.supabaseUrl+'/auth/v1/token?grant_type=refresh_token',{method:'POST',headers:{apikey:c.publishableKey,'Content-Type':'application/json'},body:{refresh_token:this.session.refresh_token}});this.session={...s,expiresAt:Date.now()+s.expires_in*1000};}return this.http(this.origin()+'/api/obsidian'+path,{method:body===undefined?'GET':'POST',headers:{Authorization:`Bearer ${this.session.access_token}`,'Content-Type':'application/json'},body});}
  allows(path){if(ignored(path,this.settings.ignore))return false;return inScope(path,this.settings.folder,this.settings.ignore);}
  files(){ignoreRules(this.settings.ignore);safePath(this.settings.folder||'',true);return this.app.vault.getMarkdownFiles().filter(file=>this.allows(file.path));}
  async pendingFiles(){const rows=[];for(const file of this.files()){const content=await this.app.vault.read(file),id=frontmatter(content).data.universe_id,base=id&&this.settings.sync[id];if(!base||base.localHash!==await hash(content)||base.path!==file.path)rows.push({path:file.path,reason:!base?'尚未同步':base.path!==file.path?'本地路径已改变':'本地内容已修改'});}return rows;}
  async log(direction,path,status,message,remoteId){this.settings.logs.push({at:new Date().toISOString(),direction,path,status,message:cleanError(message),...(remoteId?{remoteId}:{})});this.settings.logs=this.settings.logs.slice(-200);await this.saveSettings();}
  async synced(direction,count){if(!count)return;this.settings.lastSync={at:new Date().toISOString(),direction,count};await this.saveSettings();}
  async retry(row){if(row.direction==='pull')return this.pull(row.remoteId||row.path);const file=this.app.vault.getAbstractFileByPath(row.path);if(!(file instanceof TFile)||file.extension!=='md')throw new Error('原笔记已移动或删除，请重新预览同步文件夹。');return this.push(false,[file]);}
  async push(active,only){
    if(!this.settings.domainId)throw new Error('请在插件设置中选择默认领域。');
    const file=active?this.app.workspace.getActiveFile():null;const list=only||(active?(file&&file.extension==='md'?[file]:[]):this.files());if(!list.length)throw new Error('没有找到 Markdown 笔记。');if(list.some(item=>!this.allows(item.path)))throw new Error('该笔记不在同步文件夹内或被忽略规则排除。');if(list.length>100)throw new Error('每次最多 100 篇，请缩小同步文件夹。');
    const index=await this.api('/index'), originals=new Map(), pending=[];
    for(const item of list){const content=await this.app.vault.read(item),{data}=frontmatter(content);const identity=data.universe_id||crypto.randomUUID();const enriched=withIdentity(content,identity);originals.set(item.path,{file:item,content,hash:await hash(content),identity});pending.push({name:safePath(item.path),content:enriched});}
    if(new TextEncoder().encode(JSON.stringify(pending)).length>3_000_000)throw new Error('本次文本超过 3 MB，请分批同步。');
    const pictures=new Map();for(const item of list){
      const cache=this.app.metadataCache.getFileCache(item),metadata=frontmatter(originals.get(item.path).content).data;
      const links=[...cache?.embeds||[],...cache?.links||[],...(typeof metadata.pdfUrl==='string'?[{link:metadata.pdfUrl}]:[])];
      for(const link of links){
        let path=link.link.replace(/^\[\[([^|\]]+)(?:\|[^\]]*)?\]\]$/,'$1').split('#')[0];
        if(/^(?:[a-z]+:|\/)/i.test(path))continue;
        try{path=decodeURIComponent(path);}catch{throw new Error(`附件路径编码无效：${path}`);}
        const parts=item.path.split('/').slice(0,-1);for(const part of path.replace(/\\/g,'/').split('/')){if(part==='..')parts.pop();else if(part&&part!=='.')parts.push(part);}
        const asset=this.app.metadataCache.getFirstLinkpathDest(path,item.path)||this.app.vault.getAbstractFileByPath(parts.join('/'))||this.app.vault.getAbstractFileByPath(path);
        if(asset instanceof TFile&&/^(png|jpe?g|webp|pdf)$/i.test(asset.extension)){if(ignored(asset.path,this.settings.ignore)){new Notice(`已跳过忽略的附件：${asset.path}`);continue;}if(asset.stat.size>3_000_000)throw new Error(`附件 ${asset.path} 超过 3 MB。`);const previous=pictures.get(asset.path);if(previous){previous.owners.add(item.path);continue;}const bytes=await this.app.vault.readBinary(asset);pictures.set(asset.path,{name:safePath(asset.path),bytes,hash:await hash(bytes),owners:new Set([item.path])});}
      }
    }
    if(pictures.size>50)throw new Error('每次最多同步 50 个附件。');
    const payload={sourceId:this.settings.sourceId,domainId:this.settings.domainId,mappings:index.mappings?.[this.settings.sourceId]||[],files:pending,assets:[...pictures.values()].map(({name,hash})=>({name,hash}))};
    let preview;try{preview=await this.api('/preview',payload);}catch(e){for(const item of list)await this.log('push',item.path,'failed',errorMessage(e));throw e;}new ReviewModal(this.app,'预览推送到网站',preview.files,async decisions=>this.transfer(async()=>{
      const selected=preview.files.filter(row=>decisions[row.name]==='replace'&&row.action!=='unchanged');
      for(const row of preview.files.filter(row=>!selected.includes(row)))await this.log('push',row.name,'skipped',row.action==='unchanged'?'网站版本无变化':'已按选择跳过');
      if(!selected.length)return;
      const completed=new Set();try{
      for(const row of selected){const original=originals.get(row.name);if(await hash(await this.app.vault.read(original.file))!==original.hash||original.file.path!==row.name)throw new Error(`${row.name} 在预览后改变，请重新预览。`);}
      const chosenPictures=[...pictures.values()].filter(image=>selected.some(row=>image.owners.has(row.name)));
      const media=[];for(const image of chosenPictures){const saved=await this.api('/media',{name:image.name,base64:encode(image.bytes)});media.push({name:image.name,id:saved.id});}
      // Explicit skip applies to every non-conflicting row too: omitted files must not be silently imported.
      const chosenPayload={...payload,files:payload.files.filter(row=>decisions[row.name]==='replace'),assets:chosenPictures.map(({name,hash})=>({name,hash}))};
      const fresh=await this.api('/preview',chosenPayload);for(const row of fresh.files){const prior=preview.files.find(old=>old.name===row.name);if(prior?.before!==row.before||prior?.beforeHash!==row.beforeHash)throw new Error('网站在预览后改变，请重新预览。');}
      const result=await this.api('/push',{...chosenPayload,revision:fresh.revision,decisions:Object.fromEntries(fresh.files.filter(row=>row.action==='conflict').map(row=>[row.name,'replace'])),media});
      const after=await this.api('/index');for(const row of selected){const original=originals.get(row.name),remote=after.entries.find(entry=>entry.identity===original.identity&&entry.sourceId===this.settings.sourceId);if(!remote)throw new Error(`${row.name} 尚未确认网站保存结果，请重新预览。`);
        if(await hash(await this.app.vault.read(original.file))!==original.hash)throw new Error('网站草稿已保存，但本地笔记在上传期间改变；稳定标识未写回，请重新预览。');
        await this.app.fileManager.processFrontMatter(original.file,data=>{data.universe_id=original.identity;});this.settings.sync[original.identity]={localHash:await hash(await this.app.vault.read(original.file)),remoteHash:remote.hash,path:original.file.path,remotePath:remote.path};
        completed.add(row.name);await this.log('push',row.name,'success','已保存网站草稿并记录共同版本',remote.id);
      }await this.synced('push',completed.size);if(result.warnings?.length)new Notice(result.warnings.join('\n'),12000);
      }catch(e){await this.synced('push',completed.size);for(const row of selected.filter(item=>!completed.has(item.name)))await this.log('push',row.name,'failed',errorMessage(e));throw e;}
    })).open();
  }
  async ensureFolder(path){const parts=path.split('/');parts.pop();let parent='';for(const part of parts){parent=parent?parent+'/'+part:part;if(!this.app.vault.getAbstractFileByPath(parent))await this.app.vault.createFolder(parent);}}
  async pull(only){
    const index=await this.api('/index'),local=new Map();for(const file of this.files()){const content=await this.app.vault.read(file),id=frontmatter(content).data.universe_id;if(id){if(local.has(id))throw new Error(`重复 universe_id：${id}，请先在本地修正。`);local.set(id,{file,content});}}
    const rows=[];for(const remote of index.entries.filter(row=>row.sourceId===this.settings.sourceId&&(!only||row.id===only||row.path===only))){
      if(remote.path&&!this.allows(remote.path))continue;
      let exported;try{exported=await this.api('/pull/'+encodeURIComponent(remote.id));}catch(e){await this.log('pull',remote.path||remote.title,'failed',errorMessage(e),remote.id);throw e;}
      const path=safePath(exported.path);if(!this.allows(path))continue;let item=local.get(exported.identity);if(!item){const named=this.app.vault.getAbstractFileByPath(path);if(named instanceof TFile)item={file:named,content:await this.app.vault.read(named)};}
      const localHash=item?await hash(item.content):null;const result=classifyPull({localHash,remoteHash:exported.hash,base:this.settings.sync[exported.identity],path:item?.file.path,remotePath:path});
      rows.push({...result,name:path,title:remote.title,before:item?.content,after:exported.content,direction:'pull',item,exported,localHash});
    }
    if(!rows.length)throw new Error('同步范围内没有网站笔记；请检查知识库名称、文件夹与忽略规则。');
    new ReviewModal(this.app,'预览拉取网站工作版本',rows,async decisions=>this.transfer(async()=>{
      let completed=0;const failures=[];
      for(const row of rows.filter(item=>decisions[item.name]!=='replace'))await this.log('pull',row.name,'skipped',row.reason,row.exported.id);
      for(const row of rows.filter(item=>decisions[item.name]==='replace')){try{
        const latest=await this.api('/pull/'+encodeURIComponent(row.exported.id));if(latest.hash!==row.exported.hash)throw new Error(`${row.name} 网站版本已改变，请重新预览。`);
        if(row.item&&(row.localHash!==await hash(await this.app.vault.read(row.item.file))))throw new Error(`${row.name} 本地内容已改变，请重新预览。`);
        const occupied=this.app.vault.getAbstractFileByPath(row.name);if(occupied&&occupied!==row.item?.file)throw new Error(`${row.name} 已被其他文件占用。`);
        let content=latest.content;for(const id of latest.mediaIds){const image=await this.api('/media/'+id);const extension={'image/jpeg':'jpg','image/png':'png','image/webp':'webp','application/pdf':'pdf'}[image.mime];if(!extension)throw new Error('网站附件类型不受支持。');const attachment=safePath(`Knowledge Universe Assets/${id}.${extension}`);if(ignored(attachment,this.settings.ignore))throw new Error(`附件目录被忽略规则排除：${attachment}`);const bytes=decode(image.base64);await this.ensureFolder(attachment);const existing=this.app.vault.getAbstractFileByPath(attachment);if(existing instanceof TFile){if(await hash(await this.app.vault.readBinary(existing))!==await hash(bytes))throw new Error(`附件 ${attachment} 已被本地修改，未覆盖。`);}else if(existing)throw new Error('附件路径被文件夹占用。');else await this.app.vault.createBinary(attachment,bytes);const relative='../'.repeat(row.name.split('/').length-1)+attachment;content=content.replaceAll(`/api/media/${id}`,encodeURI(relative));}
        await this.ensureFolder(row.name);if(row.item){if(row.item.file.path!==row.name)await this.app.fileManager.renameFile(row.item.file,normalizePath(row.name));await this.app.vault.process(row.item.file,current=>{if(current!==row.item.content)throw new Error('写入前本地内容改变，操作已停止。');return content;});}else await this.app.vault.create(normalizePath(row.name),content);
        this.settings.sync[latest.identity]={localHash:await hash(content),remoteHash:latest.hash,path:row.name,remotePath:row.name};completed++;await this.log('pull',row.name,'success','已写入本地并记录共同版本',row.exported.id);
      }catch(e){failures.push(row.name);await this.log('pull',row.name,'failed',errorMessage(e),row.exported.id);}}
      await this.synced('pull',completed);if(failures.length)throw new Error(`${completed} 篇成功，${failures.length} 篇失败。请到「同步状态与日志」重新预览失败文件。`);
    })).open();
  }
};
