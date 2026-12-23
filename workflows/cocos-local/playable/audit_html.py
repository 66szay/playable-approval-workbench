"""单 HTML 静态包体检查。实际运行需浏览器证据。"""
from __future__ import annotations

import base64
import hashlib
import re
from collections import Counter
from html.parser import HTMLParser
from pathlib import Path
from typing import TypedDict


class EmbeddedResource(TypedDict):
    mime: str
    decoded_bytes: int | None
    sha256: str | None
    occurrences: int
    html_bytes_each: int
    html_bytes_total: int


# HTML srcset candidates split at descriptor commas. A comma inside a data URI is payload.
def candidates(value: str):
    position = 0
    token = re.compile(r"[^\s,]\S*")
    while match := token.search(value, position):
        word = match.group()
        yield word.rstrip(",")
        position = match.end()
        if not word.endswith(","):
            delimiter = value.find(",", position)
            if delimiter < 0:
                return
            position = delimiter + 1


def css_unescape(value: str) -> str:
    def decode(match):
        if match[1]:
            cp = int(match[1], 16)
            return chr(cp if 0 < cp <= 0x10FFFF and not 0xD800 <= cp <= 0xDFFF else 0xFFFD)
        return match[2] or ""
    return re.sub(r"\\(?:([0-9a-fA-F]{1,6})\s?|\r?\n|(.))", decode, value)


# Lex CSS strings and comments before looking for URL tokens.
CSS_TOKEN = re.compile(r"""/\*.*?\*/|"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|@import\b|(?:-webkit-)?image-set\(|\burl\(|[(),;]|\S""", re.IGNORECASE | re.DOTALL)


class ResourceParser(HTMLParser):
    def __init__(self, depth: int = 0):
        super().__init__(convert_charrefs=True)
        self.depth = depth
        self.external: list[dict] = []
        self.dynamic: list[dict] = []
        self.scripts: list[str] = []
        self.styles: list[str] = []
        self.errors: list[str] = []
        self.cta: list[dict] = []
        self.active = None
        self.elements = 0

    def resource(self, url: str | None, context: str):
        url = (url or "").strip()
        if not url or url.startswith("#") or url.lower().startswith("data:"):
            return
        if url.lower().startswith("blob:"):
            self.dynamic.append({"context": context, "reason": "核对 Blob 是否由内嵌数据生成"})
        else:
            self.external.append({"context": "iframe.srcdoc/" * self.depth + context, "url": url[:500]})

    def css(self, text: str):
        stack: list[str] = []
        quoted = False
        start = None
        if "\\" in text:
            text = css_unescape(text)
        for m in CSS_TOKEN.finditer(text):
            token = m.group()
            if token.startswith("/*"):
                continue
            if start is not None:
                if token == ")":
                    self.resource(text[start:m.start()].strip().strip("'\""), "CSS url")
                    start = None
                continue
            word = token.lower()
            if token[0] in "\"'" and (quoted or (stack and stack[-1].endswith("image-set("))):
                self.resource(token[1:-1], "CSS import" if quoted else "CSS image-set")
            quoted = word == "@import"
            if word == "url(":
                start = m.end()
            elif word.endswith("("):
                stack.append(word)
            elif token == ")" and stack:
                stack.pop()

    def handle_starttag(self, tag, attrs):
        self.elements += 1
        # Browsers keep the first instance of a repeated attribute.
        attrs = dict(reversed(attrs))
        if tag in {"script", "style"}:
            self.active = tag
        if tag == "iframe" and "srcdoc" in attrs:
            if self.depth >= 32:
                self.errors.append("nested iframe.srcdoc exceeds depth 32")
            else:
                nested = ResourceParser(self.depth + 1)
                nested.parse(attrs["srcdoc"] or "")
                for key in ("errors", "cta", "external", "dynamic", "scripts", "styles"):
                    getattr(self, key).extend(getattr(nested, key))
        if tag in {"script", "img", "audio", "video", "source", "track", "iframe", "embed", "input", "frame"}:
            self.resource(attrs.get("src"), tag + ".src")
        if tag == "meta" and (attrs.get("http-equiv") or "").strip().lower() == "refresh":
            location = re.search(r"""[;,]\s*(?:url\s*=\s*)?['"]?([^'"]+)""", attrs.get("content") or "", re.IGNORECASE)
            if location:
                self.resource(location[1], "meta.refresh")
        if tag == "video":
            self.resource(attrs.get("poster"), "video.poster")
        if tag == "object":
            self.resource(attrs.get("data"), "object.data")
        if tag == "link" and set((attrs.get("rel") or "").lower().split()) & {
            "stylesheet", "preload", "modulepreload", "icon", "manifest", "prefetch", "preconnect", "dns-prefetch", "apple-touch-icon", "mask-icon"
        }:
            self.resource(attrs.get("href"), "link.href")
        if tag in {"image", "use", "script", "feimage", "mpath", "textpath", "pattern", "lineargradient", "radialgradient"}:
            for key in ("href", "xlink:href"):
                self.resource(attrs.get(key), tag + "." + key)
        if (tag in {"a", "area"} and re.match(r"^(?:https?:)?//", (attrs.get("href") or "").strip(), re.IGNORECASE)
                and ((attrs.get("target") or "").lower() != "_blank" or "noopener" not in (attrs.get("rel") or "").lower().split())):
            self.cta.append({"context": tag, "url": attrs["href"][:500]})
        for attribute in ["srcset"] + (["imagesrcset"] if tag == "link" else []):
            for url in candidates(attrs.get(attribute) or ""):
                self.resource(url, tag + "." + attribute)
        for key in ("style", "fill", "stroke", "filter", "mask", "clip-path", "cursor", "marker-start", "marker-mid", "marker-end"):
            if attrs.get(key):
                self.css(attrs[key])

    def handle_endtag(self, tag):
        if self.active == tag:
            self.active = None

    def handle_data(self, data):
        if self.active == "style":
            self.styles.append(data)
            self.css(data)
        elif self.active == "script":
            self.scripts.append(data)

    def parse(self, text: str):
        self.feed(text)
        self.close()
        if self.active:
            self.errors.append("unclosed " + self.active)


DEFAULT_MAX_HTML_BYTES = 5_000_000


def audit(path: Path | str, max_bytes: int | None = None) -> dict:
    path = Path(path).resolve()
    if path.suffix.lower() not in {".html", ".htm"}:
        raise ValueError("HTML_STRUCTURE: 请提供最终 HTML 文件")
    return inspect_bytes(path.read_bytes(), str(path), max_bytes)


def inspect_bytes(data: bytes, path: str, max_bytes: int | None = None) -> dict:
    max_bytes = DEFAULT_MAX_HTML_BYTES if max_bytes is None else max_bytes
    if type(max_bytes) is not int or max_bytes <= 0:
        raise ValueError("HTML_SIZE: max_bytes 必须是正整数字节数")
    text = data.decode("utf-8-sig")
    parser = ResourceParser()
    parser.parse(text)
    if not parser.elements:
        parser.errors.append("missing HTML elements")
    js = '\n'.join(parser.scripts)
    patterns = {
        'fetch': r'\bfetch\s*\(', 'XHR': r'\bXMLHttpRequest\b',
        'Worker': r'\b(?:SharedWorker|Worker)\s*\(', 'dynamic import': r'\bimport\s*\(',
        'module import': r'\b(?:from\s*|import\s*)[\'"]',
        'resource assignment': r'\.(?:src|href)\s*=', 'WebSocket': r'\bWebSocket\s*\(',
    }
    for name, pattern in patterns.items():
        hits = list(re.finditer(pattern, js))
        if hits:
            parser.dynamic.append({'context': name, 'count': len(hits), 'reason': '静态线索；须通过实际网络请求及调用核实'})
    counts: Counter[tuple[str, str]] = Counter()
    for match in re.finditer(r'data:([^\s\'"<>,]{1,255}?);base64,([A-Za-z0-9+/=]+)', text, re.I | re.ASCII):
        media, sep, params = match[1].partition(";")
        counts[(media.lower() + sep + params, match[2])] += 1
    embedded: list[EmbeddedResource] = []
    for (mime, encoded), occurrences in counts.items():
        try:
            raw = base64.b64decode(encoded, validate=True)
            decoded = len(raw)
            digest = hashlib.sha256(raw).hexdigest()
        except ValueError:
            decoded, digest = None, None
        unit = len(('data:' + mime + ';base64,' + encoded).encode('utf-8'))
        embedded.append({'mime': mime, 'decoded_bytes': decoded, 'sha256': digest,
                         'occurrences': occurrences, 'html_bytes_each': unit,
                         'html_bytes_total': unit * occurrences})
    embedded.sort(key=lambda item: -item['html_bytes_total'])
    budget = 'within-limit' if len(data) < max_bytes else 'exceeded'
    codes = [name for name, failed in (
        ("HTML_SIZE", budget == "exceeded"), ("HTML_STRUCTURE", parser.errors),
        ("HTML_OFFLINE", parser.external), ("HTML_CTA", parser.cta)
    ) if failed]
    return {
        'codes': codes, 'structure_errors': parser.errors, 'unsafe_links': parser.cta,
        'schema_version': 1, 'path': str(path), 'sha256': hashlib.sha256(data).hexdigest(),
        'bytes': len(data), 'mb_decimal': round(len(data) / 1_000_000, 3),
        'mib': round(len(data) / 1024 ** 2, 3), 'max_bytes': max_bytes, 'budget_status': budget,
        'byte_limit_inclusive': False, 'budget_basis': 'raw-html-decimal-bytes',
        'static_status': 'failed' if codes else 'no-blocker-detected',
        'external_resources': parser.external, 'dynamic_load_review': parser.dynamic,
        'embedded_assets': embedded,
        'duplicate_embedded_bytes': sum(x['html_bytes_each'] * (x['occurrences'] - 1) for x in embedded),
        'inline_script_bytes': len(js.encode('utf-8')),
        'inline_style_bytes': len('\n'.join(parser.styles).encode('utf-8')),
        'runtime_status': 'not-tested',
        'limits': '静态词法检查。动态依赖与行为需另测。',
    }
