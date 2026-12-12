-- прежние личные навыки не имели владельца: сохраняем их прежнюю видимость без присвоения аккаунту
CREATE TABLE skills_owned (
  id INTEGER PRIMARY KEY AUTOINCREMENT, owner_id TEXT NOT NULL, name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '', workflow_json TEXT NOT NULL DEFAULT '{}',
  created_from_task_id INTEGER, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE(owner_id, name)
);
INSERT INTO skills_owned(id, owner_id, name, description, workflow_json, created_from_task_id, created_at)
SELECT id, CASE WHEN json_valid(workflow_json) AND json_extract(workflow_json, '$.builtin') = 1
                THEN '' ELSE '__legacy__' END,
       name, description, workflow_json, created_from_task_id, created_at FROM skills;
DROP TABLE skills;
ALTER TABLE skills_owned RENAME TO skills;
