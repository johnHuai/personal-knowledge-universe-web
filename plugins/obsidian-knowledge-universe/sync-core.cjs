'use strict';
function safePath(value, allowEmpty = false) {
  if (typeof value !== 'string' || value.length > 500) throw new Error('文件路径无效。');
  const path = value.replace(/\\/g, '/').replace(/\/$/, '');
  if (!path && allowEmpty) return '';
  if (!path || path.startsWith('/') || /[:\x00-\x1f]/.test(path) || path.split('/').some(p => !p || p === '.' || p === '..' || p.startsWith('.'))) throw new Error('仅允许知识库内的普通相对路径。');
  return path;
}
function classifyPull({ localHash, remoteHash, base, path, remotePath }) {
  if (!localHash) return { action: 'create', reason: '新增到本地' };
  if (!base) return { action: 'conflict', reason: '本地已有同名或同标识笔记，尚无共同同步版本' };
  const localChanged = localHash !== base.localHash || path !== base.path;
  const remoteChanged = remoteHash !== base.remoteHash || remotePath !== base.remotePath;
  if (!remoteChanged) return { action: 'skip', reason: localChanged ? '仅本地有修改，请使用推送' : '两端无变化' };
  if (localChanged) return { action: 'conflict', reason: '本地与网站均有修改，需要选择' };
  return { action: 'update', reason: remotePath !== base.remotePath ? '网站内容或文件路径有更新' : '网站内容有更新' };
}
function siteOrigin(value) {
  const url = new URL(value);
  if (url.username || url.password || (url.protocol !== 'https:' && !(url.protocol === 'http:' && ['localhost','127.0.0.1','[::1]'].includes(url.hostname)))) throw new Error('网站必须使用 HTTPS（本机调试可使用 HTTP）。');
  return url.origin;
}
function ignoreRules(value) {
  const lines = Array.isArray(value) ? value : String(value || '').split(/\r?\n/);
  return lines.map(line => line.trim()).filter(line => line && !line.startsWith('#')).map(line => {
    const rule = line.replace(/\\/g, '/').replace(/\/$/, '');
    if (rule.startsWith('/') || /[:\x00-\x1f]/.test(rule) || rule.split('/').some(part => !part || part === '.' || part === '..')) throw new Error('忽略规则只允许知识库相对路径、* 和 **。');
    return rule;
  });
}
function ignored(path, rules) {
  if (path.replace(/\\/g, '/').split('/').some(part => part.startsWith('.'))) return true;
  return ignoreRules(rules).some(rule => {
    let source = '';
    for (let i = 0; i < rule.length; i++) {
      const char = rule[i];
      if (char === '*' && rule[i + 1] === '*') { i++; if (rule[i + 1] === '/') { i++; source += '(?:.*/)?'; } else source += '.*'; }
      else if (char === '*') source += '[^/]*';
      else source += char.replace(/[.+?^${}()|[\]\\]/g, '\\$&');
    }
    return new RegExp(`^${source}(?:/.*)?$`).test(path.replace(/\\/g, '/'));
  });
}
function inScope(path, folder, rules) {
  const normalized = safePath(path), base = safePath(folder || '', true);
  return (!base || normalized.startsWith(base + '/')) && !ignored(normalized, rules);
}
function cleanError(error) {
  return String(error instanceof Error ? error.message : error || '同步失败，请重试。')
    .replace(/Bearer\s+\S+/gi, 'Bearer [已隐藏]')
    .replace(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g, '[会话已隐藏]')
    .slice(0, 500);
}
module.exports = { safePath, classifyPull, siteOrigin, ignoreRules, ignored, inScope, cleanError };
