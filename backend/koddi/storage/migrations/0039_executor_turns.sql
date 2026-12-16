-- связь с конкретным поручением нужна для итоговой проверки общих изменений
ALTER TABLE turns ADD COLUMN parent_turn_id INTEGER REFERENCES turns(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS turns_parent_turn ON turns(parent_turn_id) WHERE parent_turn_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS tasks_by_chat ON tasks(chat_id, id);
