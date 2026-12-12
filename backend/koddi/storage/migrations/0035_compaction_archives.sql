CREATE TABLE compaction_archives (
 output_id TEXT PRIMARY KEY,
 chat_id INTEGER NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
 turn_id INTEGER NOT NULL REFERENCES turns(id) ON DELETE CASCADE,
 message_id INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
 content TEXT NOT NULL,
 size_bytes INTEGER NOT NULL
);
CREATE INDEX compaction_archives_chat ON compaction_archives(chat_id);
CREATE INDEX compaction_archives_turn ON compaction_archives(turn_id);
CREATE INDEX compaction_archives_message ON compaction_archives(message_id);
