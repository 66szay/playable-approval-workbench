// The standalone v1.1 game closes over its simulation queues, render clock and
// pointer capture. Patch only a recognised build in the sandbox preview copy.
// A different minification or game version stays on the ordinary video path.
export function prepareRvRewind(html) {
  const prefix = '(()=>{var Ke=Object.defineProperty;var Bs=Object.getOwnPropertyDescriptor;';
  const suffix = 'Lo().catch(Hs);})();';
  const start = html.indexOf(prefix);
  if (start < 0) return html;
  const end = html.indexOf(suffix, start);
  if (end < 0) return html;
  let code = html.slice(start, end);
  const input = 'window.addEventListener("blur",e)';
  const state =
    'let C=window.rv={version:"1.1.0",scene:h,flow:t,drive:e,step:v,draw:x,paused:!1,mediaReady:S};';
  const resolve = 'return u?.isValid||(u=o.getChildByPath(g)),u';
  const signatures = [
    input,
    state,
    resolve,
    'function Ni(h){let s=null',
    'function v(M){m+=M,Ui(M)}',
    'ti=[],Di=new Set,Ie=new Set,oe=new Set,he=new Set,Ue=new Set',
    'ze=new Set',
    'ns.release()',
    'for(let o of Oe.bindings)Qs(o,this.motion.matrices,i*Oe.stride)',
  ];
  if (!signatures.every((marker) => code.includes(marker))) return html;
  // Seed a local Mulberry32 stream from the browser for this playthrough.
  // The full future sequence fits in one word, even when recording is off.
  code = code
    .replaceAll('Math.random()', '__rvRandom()')
    .replace(
      prefix,
      () =>
        prefix +
        `
      let __rvPointer, __rvSeed=Math.random()*4294967296>>>0;
      function __rvRandom(){
        let z=__rvSeed=(__rvSeed+0x6d2b79f5)>>>0;
        z=Math.imul(z^(z>>>15),z|1);
        z^=z+Math.imul(z^(z>>>7),z|61);
        return ((z^(z>>>14))>>>0)/4294967296;
      }`,
    )
    .replace(
      input,
      () =>
        `
      __rvPointer={read:()=>s&&{...s},set:value=>{s=value&&{...value}},cancel:e};
      ` + input,
    )
    // A pooled widget from a discarded future can still be a valid object.
    // Always resolve the path against the currently restored hierarchy.
    .replace(resolve, 'return o.getChildByPath(g)')
    .replace(
      state,
      () =>
        state +
        `
      Object.defineProperty(C,'__reviewRewind',{value:{
        roots:[h,G,dt,$,Di,Ie,oe,he,Ue,ze],
        read:()=>({time:m,random:__rvSeed,pointer:__rvPointer.read()}),
        cancel:()=>__rvPointer.cancel(),
        restore(snapshot){
          m=snapshot.time;g=0;w=false;
          __rvSeed=snapshot.random;
          __rvPointer.set(snapshot.pointer);
          ti.length=0;
          ns.release();
          const motion=t.player.skeleton?.playing;
          if(motion?.frame>=0)for(const binding of Oe.bindings)
            Qs(binding,motion.motion.matrices,motion.frame*Oe.stride);
          l.removeEventListener('mouseleave',e.mouseLeave);
          if(e._awake)l.addEventListener('mouseleave',e.mouseLeave);
          x();
        }
      }});
    `,
    );
  return html.slice(0, start) + code + html.slice(end);
}

// Each object has one current row, shared by all frames until one of its fields
// changes. Backward/forward patches preserve object identity, including closure
// targets held by the game's event, animation and timer queues.
const derived = new Set([
  '_lastMesh',
  '_lastRevision',
  '_center',
  '_radius',
  '_lastNode',
  '_lastAspect',
  '_lastProjection',
  '_lastHeight',
  '_lastNear',
  '_lastFar',
  'keys',
]);
const resources = new Set(['Prefab', 'Texture2D', 'SpriteFrame', 'AudioClip', 'AnimationClip']);

function createGraph(root) {
  const NodeType = root.scene.constructor;
  const rows = new Map();
  let generation = 0,
    changes;

  function update(row, values) {
    if (changes) changes.push(row, row.values, values);
    row.values = values;
  }

  function node(row, target) {
    const p = target._localP,
      q = target._localQ,
      s = target._localS;
    const old = row.values;
    if (
      !old ||
      old[0] !== p.x ||
      old[1] !== p.y ||
      old[2] !== p.z ||
      old[3] !== q.x ||
      old[4] !== q.y ||
      old[5] !== q.z ||
      old[6] !== q.w ||
      old[7] !== s.x ||
      old[8] !== s.y ||
      old[9] !== s.z ||
      old[10] !== target._parent ||
      old[11] !== target._active ||
      old[12] !== target.activeInHierarchy ||
      old[13] !== target.isValid ||
      old[14] !== target.name ||
      old[15] !== target.layer
    ) {
      update(row, [
        p.x,
        p.y,
        p.z,
        q.x,
        q.y,
        q.z,
        q.w,
        s.x,
        s.y,
        s.z,
        target._parent,
        target._active,
        target.activeInHierarchy,
        target.isValid,
        target.name,
        target.layer,
      ]);
    }
    visit(target._children);
    visit(target.components);
    visit(target.events.listeners);
  }

  function visit(target) {
    if (!target || typeof target !== 'object') return;
    let row = rows.get(target);
    if (row?.seen === generation) return;
    if (!row) {
      if (
        target.subMeshes ||
        resources.has(target.kind) ||
        target instanceof Element ||
        ArrayBuffer.isView(target) ||
        target instanceof Promise ||
        target instanceof Path2D ||
        Object.isFrozen(target)
      )
        return;
      const type =
        target instanceof NodeType
          ? 'node'
          : Array.isArray(target)
            ? 'array'
            : target instanceof Set
              ? 'set'
              : target instanceof Map
                ? 'map'
                : 'object';
      row = { target, type, seen: 0, values: null };
      rows.set(target, row);
    }
    row.seen = generation;
    const old = row.values;
    if (row.type === 'node') return node(row, target);
    if (row.type === 'array') {
      let different = !old || target.length !== old.length;
      for (let i = 0; i < target.length; ++i) {
        const item = target[i];
        if (!different && item !== old[i]) different = true;
        visit(item);
      }
      if (different) update(row, target.slice());
      return;
    }
    if (row.type === 'map' || row.type === 'set') {
      if (!target.size && !old?.length && old) return;
      const values = [];
      if (row.type === 'map') {
        for (const [key, value] of target) {
          values.push(key, value);
          visit(key);
          visit(value);
        }
      } else {
        for (const item of target) {
          values.push(item);
          visit(item);
        }
      }
      if (!old || old.length !== values.length || values.some((v, i) => v !== old[i])) update(row, values);
      return;
    }
    let i = 0,
      different = !old;
    const keys = Object.keys(target);
    for (const key of keys) {
      if (derived.has(key)) continue;
      const value = target[key];
      if (!different && (old[i] !== key || old[i + 1] !== value)) different = true;
      i += 2;
      visit(value);
    }
    if (different || old.length !== i) {
      const values = [];
      for (const key of keys) if (!derived.has(key)) values.push(key, target[key]);
      update(row, values);
    }
  }

  function capture(roots) {
    changes = generation++ ? [] : null;
    for (const target of roots) visit(target);
    for (const row of rows.values())
      if (row.seen !== generation) {
        update(row, null);
        rows.delete(row.target);
      }
    const patch = changes;
    changes = null;
    return patch;
  }
  function apply(patch, forward) {
    for (let i = 0; i < patch.length; i += 3) {
      const row = patch[i];
      row.values = patch[i + (forward ? 2 : 1)];
      if (row.values) rows.set(row.target, row);
      else rows.delete(row.target);
    }
  }
  function restore() {
    for (const { target, type, values: v } of rows.values()) {
      if (type === 'node') {
        target._localP.set(v[0], v[1], v[2]);
        target._localQ.set(v[3], v[4], v[5], v[6]);
        target._localS.set(v[7], v[8], v[9]);
        target._parent = v[10];
        target._active = v[11];
        target.activeInHierarchy = v[12];
        target.isValid = v[13];
        target.name = v[14];
        target.layer = v[15];
        target._needsWorld = target._needsScale = target._anglesDirty = true;
      } else if (type === 'array') {
        target.length = v.length;
        for (let i = 0; i < v.length; ++i) target[i] = v[i];
      } else if (type === 'map') {
        target.clear();
        for (let i = 0; i < v.length; i += 2) target.set(v[i], v[i + 1]);
      } else if (type === 'set') {
        target.clear();
        for (const item of v) target.add(item);
      } else {
        for (const key of Object.keys(target)) {
          if (derived.has(key)) continue;
          let i = 0;
          while (i < v.length && key !== v[i]) i += 2;
          if (i === v.length) delete target[key];
        }
        for (let i = 0; i < v.length; i += 2) target[v[i]] = v[i + 1];
        if ('_lastRevision' in target) target._lastRevision = -1;
      }
    }
  }
  return { capture, apply, restore };
}

export function rvRewind() {
  const game = window.rv;
  const runtime = game?.__reviewRewind;
  if (!runtime || game.version !== '1.1.0') return null;
  let graph = createGraph(game);
  let oldest,
    cursor,
    serial = 0,
    held = false;
  function capture() {
    const snapshot = {
      ...runtime.read(),
      serial: ++serial,
      prev: cursor,
      next: null,
      changes: graph.capture(runtime.roots),
      released: false,
    };
    if (cursor) cursor.next = snapshot;
    else oldest = snapshot;
    cursor = snapshot;
    return snapshot;
  }
  function restore(snapshot) {
    if (!snapshot || snapshot.released) throw Error('此帧的房车状态已过期');
    while (cursor.serial > snapshot.serial) {
      graph.apply(cursor.changes, false);
      cursor = cursor.prev;
    }
    while (cursor.serial < snapshot.serial) {
      cursor = cursor.next;
      graph.apply(cursor.changes, true);
    }
    graph.restore();
    runtime.restore(snapshot);
    held = !!snapshot.pointer;
  }
  function release(snapshot) {
    snapshot.released = true;
    // A failed encode should not accumulate an invisible chain. Roll the
    // comparison cache back one row set without touching the running game.
    if (cursor === snapshot && !snapshot.next && snapshot.prev) {
      graph.apply(snapshot.changes, false);
      cursor = snapshot.prev;
      cursor.next = null;
    }
    while (oldest?.released && oldest.next && oldest !== cursor) {
      oldest = oldest.next;
      oldest.prev = oldest.changes = null;
    }
    if (oldest === cursor && cursor?.released && !cursor.next) {
      oldest = cursor = null;
      graph = createGraph(game);
    }
  }
  return {
    capture,
    restore,
    release,
    truncate(snapshot) {
      snapshot.next = null;
    },
    resume() {
      if (held) runtime.cancel();
      held = false;
    },
  };
}
