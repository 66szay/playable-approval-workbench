"""Creator 3.8.8 scene, prefab, component and linked-instance serialization."""
import base64
import json
import math
from pathlib import Path
import uuid

WORLD = 1 << 30
UI = 1 << 25


def read(path: Path):
    return json.loads(path.read_text(encoding="utf-8-sig"))


def encode(data) -> bytes:
    return (json.dumps(data, ensure_ascii=False, allow_nan=False, indent=2) + "\n").encode()


def script(asset: Path) -> str:
    """Creator's 23-character component class ID, derived from this import."""
    uid = uuid.UUID(read(asset)["uuid"]).hex
    alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/"
    chunks = (int(uid[i:i + 3], 16) for i in range(5, 32, 3))
    return uid[:5] + "".join(alphabet[n >> 6] + alphabet[n & 63] for n in chunks)


def resource(uid, kind):
    return {"__uuid__": uid, "__expectedType__": "cc." + kind}


def ref(index):
    return {"__id__": index}


def vec(x, y, z):
    return dict(__type__="cc.Vec3", x=x, y=y, z=z)


def color(value, alpha=255):
    r, g, b = bytes.fromhex(value.removeprefix("#"))
    return dict(__type__="cc.Color", r=r, g=g, b=b, a=alpha)


def pose(position=(0, 0, 0), rotation=(0, 0, 0), scale=(1, 1, 1)):
    # Quat.fromEuler uses YZX.
    angles = [math.radians(a) * 0.5 for a in rotation]
    sx, sy, sz = map(math.sin, angles)
    cx, cy, cz = map(math.cos, angles)
    quat = dict(__type__="cc.Quat", x=sx*cy*cz + cx*sy*sz, y=cx*sy*cz + sx*cy*sz,
                z=cx*cy*sz - sx*sy*cz, w=cx*cy*cz - sx*sy*sz)
    return dict(_lpos=vec(*position), _euler=vec(*rotation), _lrot=quat, _lscale=vec(*scale))


class Graph:
    def __init__(self, uid, table=None):
        self.ns = uuid.UUID(uid)
        self.prefab = table is None
        self.items = table if table is not None else [
            dict(__type__="cc.Prefab", _name="Prefab", _objFlags=0, _native="", data=ref(1),
                 optimizationPolicy=0, persistent=False)]
        self.root = 1 if self.prefab else table[0]["scene"]["__id__"]

    def identity(self, key):
        return base64.b64encode(uuid.uuid5(self.ns, key).bytes).decode().rstrip("=")

    def add(self, kind, **fields):
        self.items.append({"__type__": kind, **fields})
        return ref(len(self.items) - 1)

    def get(self, obj):
        return self.items[obj["__id__"]]

    def node(self, parent, name, *args, active=True, ui=False):
        local_id = self.identity(f"{parent}/{name}")
        node = self.add("cc.Node", _name=name, _objFlags=0, _parent=parent, _children=[], _components=[],
                        _active=active, _prefab=None, _mobility=0, _layer=UI if ui else WORLD,
                        _id="" if self.prefab else local_id, **pose(*args))
        if parent:
            self.get(parent)["_children"].append(node)
        if self.prefab:
            self.get(node)["_prefab"] = self.add("cc.PrefabInfo", root=ref(self.root), asset=ref(0),
                                                  fileId=local_id, instance=None, targetOverrides=None,
                                                  nestedPrefabInstanceRoots=None)
        return node

    def component(self, node, kind, **fields):
        local_id = self.identity(f"{node}/{kind}")
        link = self.add("cc.CompPrefabInfo", fileId=local_id) if self.prefab else None
        component = self.add(kind, node=node, _name="", _objFlags=0, _enabled=True,
                             _id="" if self.prefab else local_id, **{"__prefab": link}, **fields)
        self.get(node)["_components"].append(component)
        return component

    def instance(self, parent, prefab, name, location):
        """A native linked instance. Only the level's name and position override prefab defaults."""
        root = self.add("cc.Node", _objFlags=512, _parent=parent)
        self.get(parent)["_children"].append(root)
        source = prefab.get(prefab.items[prefab.root]["_prefab"])["fileId"]
        overrides = []
        for prop, value in (("_name", name), ("_lpos", vec(*location))):
            target = self.add("cc.TargetInfo", localID=[source])
            overrides.append(self.add("CCPropertyOverrideInfo", targetInfo=target, propertyPath=[prop], value=value))
        inst = self.add("cc.PrefabInstance", fileId=self.identity(f"{parent}/{name}"), prefabRootNode=None,
                        mountedChildren=[], mountedComponents=[], propertyOverrides=overrides, removedComponents=[])
        self.get(root)["_prefab"] = self.add("cc.PrefabInfo", root=root, asset=resource(str(prefab.ns), "Prefab"),
                                              fileId=source, instance=inst, targetOverrides=None,
                                              nestedPrefabInstanceRoots=None)
        self.get(self.items[self.root]["_prefab"])["nestedPrefabInstanceRoots"].append(root)

    def validate(self):
        def check(value):
            if isinstance(value, list):
                for item in value:
                    check(item)
            elif isinstance(value, dict):
                if "__id__" in value and not 0 <= value["__id__"] < len(self.items):
                    raise ValueError(f"引用越界 {value}")
                for item in value.values():
                    check(item)

        check(self.items)
        for i, row in enumerate(self.items):
            for child in row.get("_children", []):
                if self.get(child)["_parent"] != ref(i):
                    raise ValueError(f"父子关系错误 {i}")
            for component in row.get("_components", []):
                if self.get(component)["node"] != ref(i):
                    raise ValueError(f"组件归属错误 {i}")
