((web) => {
  'use strict';
  // A rendering backend for Creator-authored components. All scripts run on Cocos' director.
  // Project-local subclasses keep the public Cocos component types and avoid the editor
  // import database, built-in material passes and GPU particle buffers in the Web player.
  web.componentTypes = function(cc, config) {
    const register = (name, klass) => cc._decorator.ccclass('PlayableLocal' + name)(klass);
    const context = {meshes:[], emitters:[], elements:[], buttons:[], widgets:[], cameras:[],
                     materials:new Map(), renderer:null};
    const material = uid => {
      if (!uid || !Object.hasOwn(config.materials,uid)) return null;
      if (!context.materials.has(uid)) context.materials.set(uid, web.localMaterial(cc,uid,config));
      return context.materials.get(uid);
    };
    const MeshRenderer = register('MeshRenderer', class extends cc.MeshRenderer {
      __preload() {}
      onLoad() {}
      onEnable() { if (this.handle) this.handle.enabled = true; }
      onDisable() { if (this.handle) this.handle.enabled = false; }
      onDestroy() { context.renderer?.detach(this.node); }
      get model() { return this.handle; }
      getSharedMaterial(slot) { return this.slots?.[slot] ?? null; }
      setSharedMaterial(value, slot) {
        this.slots[slot] = value;
        if (this.handle) context.renderer.setMaterial(this.node, this.slots);
      }
      bindSource(spec) {
        this.spec = spec;
        this.slots = (spec._materials || []).map(ref => material(ref?.__uuid__));
        context.meshes.push(this);
      }
      attach() {
        const mesh = config.meshes[this.spec._mesh.__uuid__];
        this.handle = context.renderer.attach(this.node, {...mesh, material:this.slots,
          castShadow:!!this.spec._shadowCastingMode});
        this.handle.enabled = this.enabled && this.node.activeInHierarchy;
      }
    });
    // The particle draw call is shared by all emitters and runs in the floating-point pass.
    const ParticleSystem = register('ParticleSystem', class extends cc.Component {
      bindSource(obj, table) {
        const curve = ref => {
          const value = table[ref?.__id__] || {};
          return value.mode === 3 ? value.constantMax : value.constant;
        };
        const color = table[obj.startColor?.__id__]?.color;
        const burst = table[obj.bursts?.[0]?.__id__];
        if (!burst) throw Error('粒子须配置单次 Burst · '+this.node.name);
        const count = curve(burst.count);
        this.capacity = obj._capacity;
        this.preset = 'p'+context.emitters.length;
        this.epoch = this.live = 0;
        this.params = {color:web.hex(color),count:Math.min(count,this.capacity),
          lifetime:curve(obj.startLifetime),size:curve(obj.startSize ?? obj.startSizeX)*.5,
          speed:curve(obj.startSpeed),gravity:curve(obj.gravityModifier)*9.81};
        if (!Number.isInteger(this.params.count) || this.params.count < 0 || this.params.count > 4096 ||
            !['lifetime','size','speed','gravity'].every(k => Number.isFinite(this.params[k])))
          throw Error('不支持的粒子曲线或数量 · ' + this.node.name);
        config.effects[this.preset] = this.params;
        this.auto = obj.playOnAwake;
        context.emitters.push(this);
      }
      start() { if (this.auto) this.play(); }
      getParticleCount() { return this.live; }
      play() {
        if (!this.enabledInHierarchy) return;
        this.epoch++; this.live = this.params.count;
        const p = this.node.worldPosition;
        context.renderer.emit(this.preset,[p.x,p.y,p.z],this);
      }
      stop() { this.epoch++; this.live = 0; }
      onDisable() { this.stop(); }
    });
    const Label = register('Label', class extends cc.Component {
      bindSource(raw) {
        this.spec = raw;
        this.string = raw._string || '';
        this.fontSize = raw._fontSize;
        context.elements.push(this);
      }
    });
    const Sprite = register('Sprite', class extends cc.Component {
      bindSource(raw) { this.spec = raw; context.elements.push(this); }
    });
    const Button = register('Button', class extends cc.Button {
      __preload() {}
      onEnable() {}
      onDisable() {}
      onDestroy() {}
      bindSource(raw) {
        this.spec = raw;
        this.interactable = raw._interactable !== false;
        context.buttons.push(this);
      }
    });
    const Canvas = register('Canvas', class extends cc.Component {
      bindSource(raw) { context.canvasRoot = this.node; }
    });
    // Widget alignment is evaluated in the coordinate system of the saved UI camera.
    const Widget = register('Widget', class extends cc.Component {
      bindSource(raw) { this.spec = raw; context.widgets.push(this); }
      updateAlignment() {
        const s = this.spec, n = this.node, parent = n.parent?.getComponent(cc.UITransform);
        if (!parent || !s) return;
        const flags = s._alignFlags, t = n.getComponent(cc.UITransform);
        const w = t.width * n.scale.x, h = t.height * n.scale.y;
        let {x,y,z} = n.position;
        if (flags & 1) y = parent.height * (1 - parent.anchorY) - (s._top || 0) - (1-t.anchorY)*h;
        else if (flags & 4) y = -parent.height * parent.anchorY + (s._bottom || 0) + t.anchorY*h;
        if (flags & 16) x = (s._horizontalCenter || 0) + (.5-parent.anchorX)*parent.width;
        else if (flags & 8) x = -parent.width*parent.anchorX + (s._left||0) + t.anchorX*w;
        else if (flags & 32) x = (1-parent.anchorX)*parent.width - (s._right||0) - (1-t.anchorX)*w;
        n.setPosition(x,y,z);
      }
    });
    const local = {MeshRenderer, ParticleSystem, Label, Sprite, Button, Widget, Canvas};
    const api = Object.create(cc);
    for (const [key,value] of Object.entries(local)) Object.defineProperty(api,key,{value});
    Object.assign(context,{api,local,material,classes:window.installProjectScripts(api)});
    return context;
  };
  web.hex = c => c ? '#'+[c.r,c.g,c.b].map(v => v.toString(16).padStart(2,'0')).join('') : '#ffffff';
})(window.CocosWeb);
