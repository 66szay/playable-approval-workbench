"""Identify explicitly embedded, decodable media without evaluating any source code."""

import base64
import binascii
import re
from .pack import MAX_FILE

MEDIA = {
    "image/png": "png",
    "image/jpeg": "jpg",
    "image/jpg": "jpg",
    "image/webp": "webp",
    "image/avif": "avif",
    "image/gif": "gif",
    "image/bmp": "bmp",
    "video/mp4": "mp4",
    "video/webm": "webm",
    "audio/mpeg": "mp3",
    "audio/mp3": "mp3",
    "audio/wav": "wav",
    "audio/x-wav": "wav",
    "audio/ogg": "ogg",
    "audio/aac": "aac",
    "audio/mp4": "m4a",
    "model/gltf-binary": "glb",
    "application/octet-stream": "bin",
    "application/json": "json",
    "text/plain": "txt",
}
PREFIX = re.compile(rb"data:([a-zA-Z0-9+./-]{3,48})(?:;charset=[\w.-]+)?;base64,([A-Za-z0-9+/=]+)", re.I)
ALIAS = re.compile(rb"""["']([^'"\r\n]{1,120})["']\s*:\s*["']([a-f0-9]{32,64})["']""", re.I)
NAME = re.compile(rb"""["']([^'"\r\n]{1,120})["']\s*:\s*["']$""")


def local_name(label, ext, idx):
    title = re.sub(r'[\\/:*?"<>|\x00-\x1f]', "_", label.strip()).strip(" .")[:110] or "resource-" + str(idx)
    if ext == "txt" and re.search(r"[._-]atlas$", title, re.I):
        ext = "atlas"
    title = re.sub(r"[._-]" + ext + "$", "", title, flags=re.I)
    return title + "." + ext


def inline_sources(data):
    aliases = {key.decode("ascii"): name.decode("utf8", "replace") for name, key in ALIAS.findall(data)}
    seen = set()
    for idx, m in enumerate(PREFIX.finditer(data), 1):
        ext = MEDIA.get(m[1].decode("ascii").lower())
        if not ext or m.end(2) - m.start(2) > MAX_FILE * 4 // 3 + 4:
            continue
        try:
            raw = base64.b64decode(m[2], validate=True)
        except binascii.Error:
            continue
        if not raw or len(raw) > MAX_FILE:
            continue
        if raw.startswith(b"glTF\x02\x00\x00\x00"):
            ext = "glb"
        elif ext == "bin":
            continue
        before = NAME.search(data[max(0, m.start() - 148) : m.start()])
        key = before[1].decode("utf8", "replace") if before else ""
        label = aliases.get(key, key)
        if ext in ("txt", "json") and not label:
            continue
        name = local_name(label, ext, idx)
        if name.casefold() in seen:
            name = str(idx) + "-" + name
        seen.add(name.casefold())
        yield name, raw, m.start()
