from __future__ import annotations

import uvicorn

from koddi.api import app
from koddi.config import migrate_legacy_data, settings
from koddi.logs import configure_logging
from koddi.storage import init_db


def main() -> None:
    migrate_legacy_data()
    configure_logging()
    init_db()
    from koddi.desktop.transport import desktop_access

    desktop_access.loopback_only = True
    uvicorn.run(app, host="127.0.0.1", port=settings.port, reload=False, proxy_headers=False)


if __name__ == "__main__":
    main()
