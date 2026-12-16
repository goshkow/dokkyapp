"""Инструменты исследования без запуска команд, внешних расширений и записи в проект."""

EXPLORE_TOOLS = frozenset({
    "file.read", "file.read_many", "file.read_range", "file.read_chunk", "file.metadata",
    "directory.list", "directory.tree", "search.text", "search.files", "symbol.search",
    "code.outline", "code.references", "code.definition", "code.impact", "context.retrieve",
    "git.status", "git.diff", "git.log", "attachment.read", "attachment.view", "tool.output_read", "project.instructions",
    "chat.search", "chat.read", "ignore.rules_read", "system.info", "skill.load", "web.fetch", "web.search",
})
RESEARCH_TOOLS = (EXPLORE_TOOLS - {"skill.load"}) | {"project.map"}

# явный запрет команд не запрещает точечные правки. Новые инструменты по умолчанию сюда не попадают
DIRECT_EDITS = frozenset({
    "file.edit", "file.search_replace", "file.write_patch", "file.create", "file.move",
    "file.copy", "file.delete", "patch.apply", "directory.create",
})
WITHOUT_COMMANDS = (RESEARCH_TOOLS - {"git.status", "git.log", "git.diff", "system.info"}) | DIRECT_EDITS | {
    "task.complete", "task.ask_user", "plan.update", "task.delegate",
}
