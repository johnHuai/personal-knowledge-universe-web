import type { DomainTemplate } from './types';

export interface DomainModule { id: string; label: string; types?: string[] }
export interface DomainTemplateDef { id: DomainTemplate; label: string; description: string; modules: DomainModule[] }
const overview = { id: 'overview', label: '总览' };
const concept = { id: 'concept', label: '概念', types: ['concept'] };
const definition = { id: 'definition', label: '定义', types: ['definition'] };
const theorem = { id: 'theorem', label: '定理', types: ['theorem', 'lemma', 'proposition', 'conjecture'] };
const note = { id: 'note', label: '笔记', types: ['note', 'article'] };
const resource = { id: 'resource', label: '资源', types: ['resource', 'book', 'paper', 'course'] };
const project = { id: 'project', label: '项目', types: ['project'] };
const roadmap = { id: 'roadmap', label: '学习路线' };
const graph = { id: 'graph', label: '知识图谱' };
export const domainTemplates: DomainTemplateDef[] = [
  { id: 'standard', label: '标准', description: '从概念、笔记与资源开始，适合任何新的兴趣。', modules: [overview, concept, definition, theorem, note, resource, project, roadmap, graph] },
  { id: 'research', label: '研究', description: '围绕理论、问题与文献组织长期研究。', modules: [overview, concept, theorem, { id: 'problem', label: '问题', types: ['problem'] }, note, { id: 'paper', label: '论文', types: ['paper'] }, resource, roadmap, graph] },
  { id: 'project', label: '实践', description: '以项目为入口，连接实现笔记与参考资源。', modules: [overview, project, note, concept, resource, roadmap, graph] },
  { id: 'mathematics', label: '数学', description: '建立从定义与定理到习题、文献的数学知识库。', modules: [overview, concept, definition, theorem, { id: 'problem', label: '问题与习题', types: ['problem', 'exercise'] }, note, { id: 'book', label: '书籍', types: ['book'] }, { id: 'paper', label: '论文', types: ['paper'] }, roadmap, project, graph] },
  { id: 'physics', label: '物理', description: '连接理论概念、方程、观测与实验。', modules: [overview, { id: 'theory', label: '理论与概念', types: ['concept', 'theorem', 'definition', 'theory'] }, { id: 'equation', label: '方程', types: ['equation'] }, { id: 'experiment', label: '实验与观测', types: ['experiment', 'observation'] }, note, resource, roadmap, project, graph] },
  { id: 'computing', label: '计算机', description: '从概念走向代码、工具与可运行的项目。', modules: [overview, concept, { id: 'code', label: '代码与工具', types: ['code', 'library'] }, project, note, resource, roadmap, graph] },
];
export const getDomainTemplate = (id: string, custom: DomainTemplateDef[] = []) => custom.find(template => template.id === id) || domainTemplates.find(template => template.id === id) || domainTemplates[0];
