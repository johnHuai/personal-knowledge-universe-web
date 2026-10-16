import type { UniverseData, Session } from '@universe/knowledge';
export async function request<T = unknown>(path: string, options: RequestInit = {}): Promise<T> {
  const response = await fetch(`/api${path}`, { credentials: 'same-origin', ...options, headers: { 'Content-Type': 'application/json', ...options.headers } });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw Object.assign(new Error(payload.error || `请求失败（${response.status}）`), { status: response.status });
  return payload as T;
}
export async function getUniverse(admin=false):Promise<UniverseData>{
  if(!admin)return request<UniverseData>('/state');
  return readStudioState(await request<StudioState>('/admin/state?format=chunks&view=studio'));
}
type StudioState = UniverseData | {chunked:true;parts:number;totalBytes:number;revision:string};
async function readStudioState(result: StudioState): Promise<UniverseData> {
  if(!('chunked' in result))return result;
  const buffer=new Uint8Array(result.totalBytes);let offset=0;
  // Bound concurrency; preserve ordering and the server revision check.
  for(let i=0;i<result.parts;i+=3){
    const parts=await Promise.all(Array.from({length:Math.min(3,result.parts-i)},(_,j)=>request<{base64:string}>(`/admin/state-chunks/${i+j}?revision=${result.revision}&view=studio`)));
    for(const part of parts){const bytes=Uint8Array.from(atob(part.base64),c=>c.charCodeAt(0));buffer.set(bytes,offset);offset+=bytes.length;}
  }
  if(offset!==result.totalBytes)throw new Error('知识数据加载不完整，请刷新重试。');
  return JSON.parse(new TextDecoder().decode(buffer)) as UniverseData;
}
export async function getStudioBootstrap() {
  const result=await request<{session:Session & {mfaRequired?:boolean};state:StudioState|null}>('/studio/bootstrap?format=chunks');
  return {...result,state:result.state ? await readStudioState(result.state) : null};
}
export const getSession = () => request<Session>('/session');
export const mutate = <T = unknown>(path: string, method: string, body?: unknown) => request<T>(path, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
