CREATE INDEX IF NOT EXISTS messages_chat_page ON messages(chat_id, id);
CREATE INDEX IF NOT EXISTS messages_chat_turn ON messages(
    chat_id, CASE WHEN json_valid(metadata_json) THEN json_extract(metadata_json,'$.turn_id') END, id
);
CREATE INDEX IF NOT EXISTS turns_chat_page ON turns(chat_id, id);
CREATE INDEX IF NOT EXISTS attachments_chat_page ON attachments(chat_id, id);
