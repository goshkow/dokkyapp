"""Инструменты исследования без запуска команд, внешних расширений и записи в проект."""

EXPLORE_TOOLS = frozenset({
    "file.read", "file.read_many", "file.read_range", "file.read_chunk", "file.metadata",
    "directory.list", "directory.tree", "search.text", "search.files", "symbol.search",
    "code.outline", "code.references", "code.definition", "code.impact", "context.retrieve",
    "git.status", "git.diff", "git.log", "attachment.read", "attachment.view", "tool.output_read", "project.instructions",
    "chat.search", "chat.read", "ignore.rules_read", "system.info", "skill.load", "web.fetch", "web.search",
})
RESEARCH_TOOLS = (EXPLORE_TOOLS - {"skill.load"}) | {"project.map"}
