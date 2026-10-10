/** Relational SQLite persistence. Only extensible metadata and field schemas are JSON. */
export function createPersistence(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS content_types (id TEXT PRIMARY KEY, label TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', fields TEXT NOT NULL DEFAULT '[]');
    CREATE TABLE IF NOT EXISTS relation_types (id TEXT PRIMARY KEY, label TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS domains (
      id TEXT PRIMARY KEY, slug TEXT NOT NULL UNIQUE, name TEXT NOT NULL, englishName TEXT NOT NULL,
      description TEXT NOT NULL, color TEXT NOT NULL, icon TEXT NOT NULL,
      parentId TEXT REFERENCES domains(id) DEFERRABLE INITIALLY DEFERRED,
      sortOrder INTEGER NOT NULL DEFAULT 0, visibility TEXT NOT NULL CHECK(visibility IN ('public','private')),
      template TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS entries (
      id TEXT PRIMARY KEY, slug TEXT NOT NULL UNIQUE, title TEXT NOT NULL, summary TEXT NOT NULL, body TEXT NOT NULL,
      type TEXT NOT NULL REFERENCES content_types(id) DEFERRABLE INITIALLY DEFERRED,
      domainId TEXT NOT NULL REFERENCES domains(id) DEFERRABLE INITIALLY DEFERRED,
      maturity TEXT NOT NULL, status TEXT NOT NULL CHECK(status IN ('draft','published')),
      visibility TEXT NOT NULL CHECK(visibility IN ('private','public','unlisted')),
      featured INTEGER NOT NULL DEFAULT 0, createdAt TEXT NOT NULL, updatedAt TEXT NOT NULL,
      url TEXT NOT NULL DEFAULT '', metadata TEXT NOT NULL DEFAULT '{}', level TEXT NOT NULL DEFAULT 'foundation'
    );
    CREATE TABLE IF NOT EXISTS entry_tags (entryId TEXT NOT NULL REFERENCES entries(id) ON DELETE CASCADE, tag TEXT NOT NULL, PRIMARY KEY(entryId,tag));
    CREATE TABLE IF NOT EXISTS relations (
      id TEXT PRIMARY KEY, sourceId TEXT NOT NULL REFERENCES entries(id) ON DELETE CASCADE,
      targetId TEXT NOT NULL REFERENCES entries(id) ON DELETE CASCADE,
      type TEXT NOT NULL REFERENCES relation_types(id) DEFERRABLE INITIALLY DEFERRED,
      UNIQUE(sourceId,targetId,type), CHECK(sourceId <> targetId)
    );
    CREATE TABLE IF NOT EXISTS roadmaps (
      id TEXT PRIMARY KEY, title TEXT NOT NULL, description TEXT NOT NULL,
      domainId TEXT NOT NULL REFERENCES domains(id), visibility TEXT NOT NULL CHECK(visibility IN ('public','private'))
    );
    CREATE TABLE IF NOT EXISTS roadmap_steps (
      roadmapId TEXT NOT NULL REFERENCES roadmaps(id) ON DELETE CASCADE,
      id TEXT NOT NULL, title TEXT NOT NULL, entryId TEXT REFERENCES entries(id) ON DELETE SET NULL,
      completed INTEGER NOT NULL DEFAULT 0, sortOrder INTEGER NOT NULL, PRIMARY KEY(roadmapId,id)
    );
    CREATE INDEX IF NOT EXISTS domain_parent_idx ON domains(parentId,sortOrder);
    CREATE INDEX IF NOT EXISTS entry_visibility_idx ON entries(domainId,status,visibility,type);
    CREATE INDEX IF NOT EXISTS entry_updated_idx ON entries(updatedAt);
    CREATE INDEX IF NOT EXISTS tag_lookup_idx ON entry_tags(tag);
    CREATE INDEX IF NOT EXISTS relation_target_idx ON relations(targetId);
    CREATE TABLE IF NOT EXISTS config (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS sessions (token TEXT PRIMARY KEY, expires INTEGER NOT NULL);
  `);
  const specs = {
    domains: ['domains', ['id','slug','name','englishName','description','color','icon','parentId','sortOrder','visibility','template']],
    entries: ['entries', ['id','slug','title','summary','body','type','domainId','maturity','status','visibility','featured','createdAt','updatedAt','url','metadata','level']],
    relations: ['relations', ['id','sourceId','targetId','type']],
    roadmaps: ['roadmaps', ['id','title','description','domainId','visibility']],
    contentTypes: ['content_types', ['id','label','description','fields']],
    relationTypes: ['relation_types', ['id','label']],
  };
  const queries = Object.fromEntries(Object.entries(specs).map(([key,[table,columns]])=>[key,{
    all:db.prepare(`SELECT * FROM ${table} ORDER BY rowid`), get:db.prepare(`SELECT * FROM ${table} WHERE id=?`),
    put:db.prepare(`INSERT INTO ${table} (${columns.join(',')}) VALUES (${columns.map(()=>'?').join(',')}) ON CONFLICT(id) DO UPDATE SET ${columns.filter(c=>c!=='id').map(c=>`${c}=excluded.${c}`).join(',')}`),
    remove:db.prepare(`DELETE FROM ${table} WHERE id=?`), columns,
  }]));
  const tags=db.prepare('SELECT tag FROM entry_tags WHERE entryId=? ORDER BY rowid');
  const steps=db.prepare('SELECT id,title,entryId,completed FROM roadmap_steps WHERE roadmapId=? ORDER BY sortOrder');
  function hydrate(collection,row) {
    if (!row) return null;
    const value={...row};
    if(collection==='entries'){value.featured=!!value.featured;value.metadata=JSON.parse(value.metadata);value.tags=tags.all(value.id).map(t=>t.tag);}
    if(collection==='contentTypes')value.fields=JSON.parse(value.fields);
    if(collection==='roadmaps')value.steps=steps.all(value.id).map(step=>({...step,completed:!!step.completed}));
    return value;
  }
  function put(collection,value) {
    const q=queries[collection];
    const values=q.columns.map(column=>column==='fields'?JSON.stringify(value.fields??[]):column==='metadata'?JSON.stringify(value.metadata??{}):column==='featured'?Number(!!value.featured):column==='level'?value.level??'foundation':value[column]);
    // SAVEPOINT supports both standalone writes and the import/seed transaction.
    db.exec('SAVEPOINT write_entity');
    try {
      q.put.run(...values);
      if(collection==='entries'){
        db.prepare('DELETE FROM entry_tags WHERE entryId=?').run(value.id);
        const insert=db.prepare('INSERT INTO entry_tags(entryId,tag) VALUES(?,?)');
        for(const tag of value.tags??[])insert.run(value.id,tag);
      }
      if(collection==='roadmaps'){
        db.prepare('DELETE FROM roadmap_steps WHERE roadmapId=?').run(value.id);
        const insert=db.prepare('INSERT INTO roadmap_steps(roadmapId,id,title,entryId,completed,sortOrder) VALUES(?,?,?,?,?,?)');
        for(const [i,step] of (value.steps??[]).entries())insert.run(value.id,step.id,step.title,step.entryId??null,Number(!!step.completed),i);
      }
      db.exec('RELEASE write_entity');
    }catch(error){db.exec('ROLLBACK TO write_entity; RELEASE write_entity');throw error;}
  }
  // Preserve databases made by the initial development scaffold, if present.
  if(db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='entities'").get()) {
    const rows=db.prepare('SELECT collection,data FROM entities ORDER BY rowid').all();
    db.exec('BEGIN IMMEDIATE; PRAGMA defer_foreign_keys=ON;');
    try {
      for(const collection of ['contentTypes','relationTypes','domains','entries','relations','roadmaps'])
        for(const row of rows.filter(r=>r.collection===collection))put(collection,JSON.parse(row.data));
      db.exec('DROP TABLE entities; COMMIT;');
    } catch(error){db.exec('ROLLBACK');throw error;}
  }
  return {
    all:collection=>queries[collection].all.all().map(row=>hydrate(collection,row)),
    get:(collection,id)=>hydrate(collection,queries[collection].get.get(id)),
    put, remove:(collection,id)=>queries[collection].remove.run(id),
  };
}
