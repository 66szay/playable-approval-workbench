"""Cocos 3.8.8 Web engine payload and minimal pipeline layout. Shared across project profiles."""
import base64
import struct



def layout() -> str:
    # LayoutGraphData 3.8.8 writes numbers as little-endian doubles. A single default
    # render stage with one empty PER_PASS descriptor set is sufficient for our GLSL backend.
    header = struct.pack("<7d", 1, 0, 1, 0, 0, 0xffffffff, 7)
    body = struct.pack("<18d", 3, 1, 3, *([0] * 15))
    return "data:application/octet-stream;base64," + base64.b64encode(header + b"default" + body).decode()
