((web) => {
  'use strict';
  const deref = (table, ref) => table[ref?.__id__];
  const builtins = new Set(['Camera','UITransform','DirectionalLight']);
  function prefabTable(config, table, instance) {
    const source = config.prefabs[instance.asset.__uuid__];
    const data = structuredClone(source);
    const info = deref(table,instance.instance);
    const owners = new Map();
    for (const record of data) {
      const id = deref(data, record._prefab ?? record.__prefab)?.fileId;
      if (id) owners.set(id,record);
    }
    for (const row of info.propertyOverrides || []) {
      const override = deref(table,row), path = override.propertyPath;
      const local = deref(table,override.targetInfo).localID;
      let owner = owners.get(local.at(-1));
      if (!owner || !path.length || path.some(k => ['constructor','prototype','__proto__'].includes(k)))
        throw Error('无法定位预制件覆盖项 '+local.join('/'));
      for (const part of path.slice(0,-1)) owner=owner[part];
      owner[path.at(-1)] = override.value;
    }
    return data;
  }
  web.deserializeScene = function(cc, config, ctx) {
    const table = config.scene;
    const root = new cc.Scene(deref(table,table[0].scene)._name || 'Main');
    const templates = new Map(), scripts = [];
    let prefabInstances = 0;
    function transform(node, obj) {
      node.name=obj._name;
      if (obj._layer != null) node.layer=obj._layer;
      if (obj._lpos) node.setPosition(new cc.Vec3(obj._lpos.x,obj._lpos.y,obj._lpos.z));
      if (obj._lrot) {
        const q = obj._lrot;
        node.setRotation(new cc.Quat(q.x,q.y,q.z,q.w));
      }
      if (obj._lscale) node.setScale(obj._lscale.x,obj._lscale.y,obj._lscale.z);
      node.active=obj._active !== false;
    }
    function skeleton(data, ref) {
      const raw = deref(data,ref);
      const n = new cc.Node(raw._name);
      for (const child of raw._children || []) n.addChild(skeleton(data,child));
      return n;
    }
    function mount(data, ref, parent, map, clone, ancestry) {
      const raw = deref(data,ref);
      const link = deref(data,raw._prefab);
      if (link?.instance) {
        const id=link.asset.__uuid__;
        if (ancestry.includes(id)) throw Error('循环预制件引用 ' + id);
        const expanded = prefabTable(config,data,link);
        const base = expanded[0].data;
        if (!templates.has(id)) {
          const asset = new cc.Prefab();
          asset.name=expanded[0]._name;
          asset._uuid=id;
          asset.data=skeleton(expanded,base);
          templates.set(id,asset);
        }
        if (clone) { clone.removeFromParent(); clone.destroy(); }
        const instance = cc.instantiate(templates.get(id));
        prefabInstances++;
        map.set(ref.__id__,instance);
        parent.addChild(instance);
        mount(expanded,base,parent,new Map(),instance,[...ancestry,id]);
        return;
      }
      const node = clone ?? new cc.Node(raw._name);
      map.set(ref.__id__,node);
      if (node !== root) {
        if (!clone) parent.addChild(node);
        transform(node,raw);
      }
      const children = clone && node !== root ? [...node.children] : [];
      for (const component of raw._components || []) {
        const obj = deref(data,component);
        const key = obj.__type__, kind = key.replace(/^cc\./,'');
        const ctor = ctx.classes.get(key) || ctx.local[kind] || (builtins.has(kind) && cc[kind]);
        if (!ctor) throw Error('本地 TS 构建未支持组件 '+key+' · '+node.name);
        const c = node.addComponent(ctor);
        c.enabled=obj._enabled !== false;
        map.set(component.__id__,c);
        if (ctx.classes.has(key)) scripts.push({component:c,spec:obj,map});
        else if (kind === 'UITransform') {
          const s = obj._contentSize, a = obj._anchorPoint;
          if (s) c.setContentSize(s.width,s.height);
          if (a) c.setAnchorPoint(a.x,a.y);
        } else if (kind === 'Camera') {
          c.projection = obj._projection;
          for (const field of ['orthoHeight','near','far','fov','priority','visibility','clearFlags'])
            if (obj['_'+field] != null) c[field] = obj['_'+field];
          ctx.cameras.push({c,raw:obj});
        } else if (kind === 'DirectionalLight') {
          ctx.sun = c.node;
        } else c.bindSource(obj,data);
      }
      (raw._children||[]).forEach((child,i) => mount(data,child,node,map,children[i],ancestry));
    }
    mount(table,table[0].scene,null,new Map(),root,[]);
    function unpack(value,map) {
      if (Array.isArray(value)) return value.map(v=>unpack(v,map));
      if (!value || typeof value!=='object') return value;
      if (value.__id__!=null) {
        if (!map.has(value.__id__)) throw Error('未绑定的组件引用 '+value.__id__);
        return map.get(value.__id__);
      }
      if (value.__uuid__) {
        const asset = ctx.material(value.__uuid__) || templates.get(value.__uuid__);
        if (!asset) throw Error('未支持的序列化资源 '+value.__uuid__);
        return asset;
      }
      const name=value.__type__?.replace(/^cc\./,'');
      if (['Vec2','Vec3','Vec4','Color','Quat','Size','Rect'].includes(name)) {
        const obj=new cc[name]();
        for (const [k,v] of Object.entries(value)) if (k!=='__type__') obj[k]=v;
        return obj;
      }
      return Object.fromEntries(Object.entries(value).map(([k,v])=>[k,unpack(v,map)]));
    }
    for (const {component,spec,map} of scripts) {
      for (const [key,value] of Object.entries(spec)) {
        if (['node','__type__','__prefab','__editorExtras__','_name','_objFlags','_enabled','_id',
             '__proto__','prototype','constructor'].includes(key)) continue;
        component[key]=unpack(value,map);
      }
    }
    const cameras = ctx.cameras.sort((a,b)=>a.c.priority-b.c.priority);
    if (!cameras.length) throw Error('场景缺少相机');
    const {c:camera,raw}=cameras[0];
    ctx.uiCamera = cameras.find(row=>row.c.node.parent===ctx.canvasRoot)?.c;
    const p = camera.node.worldPosition, forward = camera.node.forward;
    const len=Math.abs(forward.y)>.001 ? Math.abs(p.y/forward.y) || 8 : 8;
    config.camera={projection:raw._projection===0?'orthographic':'perspective',
      position:[p.x,p.y,p.z],target:[p.x+len*forward.x,p.y+len*forward.y,p.z+len*forward.z],
      orthoHeight:camera.orthoHeight,near:camera.near,far:camera.far,fov:camera.fov};
    if (ctx.sun) {
      const d=ctx.sun.forward;
      config.render.light=[-d.x,-d.y,-d.z];
    }
    if (raw._color) config.render.background=web.hex(raw._color);
    return {scene:root,camera,prefabInstances,templates};
  };
})(window.CocosWeb);
