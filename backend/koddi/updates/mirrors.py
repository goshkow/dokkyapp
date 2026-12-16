"""Выбор входа только для публичных файлов обновлений."""

import asyncio

import httpx

SAMPLE = 512 * 1024
LARGE = 16 * 1024 * 1024


async def fastest(
    client: httpx.AsyncClient, url: str, names: list[str], start: int, total: int
) -> tuple[str, bytes] | None:
    if len(names) < 2 or total - start < LARGE:
        return None
    end = start + SAMPLE - 1

    async def probe(name: str) -> tuple[str, bytes] | None:
        try:
            async with asyncio.timeout(7), client.stream(
                "GET",
                url,
                headers={"Range": f"bytes={start}-{end}", "Accept-Encoding": "identity"},
                extensions={"dokky_entry": name},
            ) as response:
                if (
                    response.status_code != 206
                    or response.headers.get("content-range") != f"bytes {start}-{end}/{total}"
                    or response.headers.get("content-encoding", "identity") != "identity"
                ):
                    return None
                data = bytearray()
                async for part in response.aiter_bytes():
                    if len(data) + len(part) > SAMPLE:
                        return None
                    data.extend(part)
                return (name, bytes(data)) if len(data) == SAMPLE else None
        except (httpx.TransportError, TimeoutError):
            return None

    tasks = [asyncio.create_task(probe(name)) for name in names]
    try:
        # результат годится только после загрузки всего фрагмента, пинг не измеряет скорость
        for future in asyncio.as_completed(tasks):
            result = await future
            if result is not None:
                return result
    finally:
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)
    return None
