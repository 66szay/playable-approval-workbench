/*
MIT License

Copyright (c) 2026 66szay

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
*/
(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const channel = 'playable-review-v1';
  const storageKey = 'playable-review.workspace.v1';
  const fields = {position:'位置',rotation:'旋转 °',scale:'缩放'};
  const axes = ['X','Y','Z'];
  const limits = {metrics:120,events:240,screenshots:12,buckets:120};
  const pack = window.reviewPackage;
  const uid = () => globalThis.crypto?.randomUUID?.() || Date.now().toString(36) + '-' + Math.random().toString(36).slice(2);
  const iso = () => new Date().toISOString();
  const bytesFromBase64 = value => Uint8Array.from(atob(value), char => char.charCodeAt(0));
  const clone = obj => obj == null ? obj : JSON.parse(JSON.stringify(obj));
  const finite = value => typeof value === 'number' && Number.isFinite(value);
  const element = (type, cls, value) => {
    const el = document.createElement(type);
    if (cls) el.className = cls;
    if (value !== undefined) el.textContent = value;
    return el;
  };
  const vectors = node => Object.fromEntries(Object.keys(fields).map(key => [key, node[key].slice()]));
  const editable = node => node && Object.keys(fields).every(key => Array.isArray(node[key]) && node[key].length === 3 && node[key].every(finite));
  const objectRef = node => node ? {id:node.id,name:node.name,path:node.path,components:clone(node.components || []),
    scripts:clone(node.scripts || []),roles:Array.from(window.reviewHierarchyIcons.roles(node,active?.adapter).keys())} : null;
  const sameVectors = (a,b) => Object.keys(fields).every(k => a[k].every((v,i) => Math.abs(v-b[k][i]) <= 1e-7));
  const fmtTime = value => {
    if (!finite(value)) return '—';
    const s = Math.max(0,value)/1000;
    return Math.floor(s/60).toString().padStart(2,'0') + ':' + (s%60).toFixed(1).padStart(4,'0');
  };
  const shortTime = value => new Date(value).toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit',second:'2-digit',hour12:false});
  const kindLabel = {annotation:'批注',transform:'变换',lens:'镜头',visibility:'显隐',undo:'撤销',pause:'暂停',resume:'继续',error:'错误',load:'载入'};
  let sessions = [], active = null, browseId = null;
  let iframe = null, ready = false, paused = false, picking = false, capabilities = {}, metric = {};
  let nodeList = [], nodeIndex = new Map(), children = new Map(), expanded = new Set(), selectedId = null, selected = null;
  let selectedIds = new Set(), inspected = new Map(), rangeAnchor = null, treeOrder = [], multiSelect = false;
  let dirtyInputs = false, busy = false, filter = 'review', epoch = 0, timer = 0, toastTimer = 0;
  let captureTimers = new Map(), pending = new Map(), undoStack = [], runtimeCode = '';
  let brush=null, workbench=null, fileDrop=null, loadTicket=0;
  const chartState = () => sessions.find(s => s.id === browseId) || active;
  const toolKeys = {KeyQ:'hand', KeyW:'move', KeyE:'rotate', KeyR:'scale'};
  let transformTool = 'move', gizmo = null, gesture = null;
  let worldControls = null, slide = null;

  function canTransformSelection() {
    return editable(selected) && [...selectedIds].every(id => editable(inspected.get(id)));
  }
  function gestureMembers() {
    return [...selectedIds].map(id => {
      const node=inspected.get(id);
      return {target:objectRef(node),before:vectors(node)};
    });
  }
  // Inspector vectors are local. Preserve each member's offset, and scale about its own origin.
  function groupPatch(members,primaryBefore,patch) {
    return members.map(({target,before}) => {
      const result={id:target.id};
      for (const [field,axisValues] of Object.entries(patch)) {
        result[field]=axisValues.map((next,i) => {
          const base=primaryBefore[field][i], value=before[field][i];
          if (field==='scale' && base!==0) return value*(next/base);
          return value+(next-base);
        });
      }
      return result;
    });
  }
  function gesturePayload(edit,patch,cancelled=false) {
    if (!edit.members) return {id:edit.id,...(cancelled ? edit.before : patch)};
    const targets=edit.roots ? edit.members.filter(m=>edit.roots.has(m.target.id)) : edit.members;
    const entries=cancelled ? targets.map(m=>({id:m.target.id,...m.before})) : groupPatch(targets,edit.before,patch);
    return {id:edit.id,ids:edit.members.map(m=>m.target.id),entries};
  }
  function topLevelSelected() {
    return new Set([...selectedIds].filter(id=>{
      const seen=new Set([id]);
      let parent=nodeIndex.get(id)?.parentId;
      while (parent!=null && !seen.has(parent)) {
        if (selectedIds.has(parent)) return false;
        seen.add(parent); parent=nodeIndex.get(parent)?.parentId;
      }
      return true;
    }));
  }
  function groupChanges(members,nodes) {
    const byId=new Map(nodes.map(n => [n.id,n]));
    return members.map(m => ({...m,after:vectors(byId.get(m.target.id))}));
  }

  function syncGizmo() {
    const drawing = $('brush-button')?.getAttribute('aria-pressed') === 'true';
    for (const button of document.querySelectorAll('button[data-tool]')) {
      button.disabled = !ready || busy || capabilities.transform === false;
      button.setAttribute('aria-pressed', String(!drawing && transformTool === button.dataset.tool));
    }
    gizmo?.update({node:selected, tool:transformTool, enabled:Boolean(paused && ready && canTransformSelection() &&
      !picking && !drawing && (!busy || gesture?.input === 'gizmo') && capabilities.transform !== false && selected.visible !== false)});
  }
  function chooseTool(tool) {
    if (!ready || busy || capabilities.transform === false) return;
    exitBrush();
    transformTool = tool;
    if (tool === 'hand' || !selected) changeMode(true,true);
    else if (!paused || picking) changeMode(true,false);
    syncGizmo();
  }
  function shortcut(code) {
    if (!ready || document.querySelector('dialog[open]')) return false;
    if (code === 'Undo') {
      if (busy) return false;
      if (brush?.active) { brush.undoStroke(); return true; }
      if (!undoStack.length || dirtyInputs) return false;
      editTransform(true);
      return true;
    }
    if (!paused) return false;
    if (code === 'Escape') {
      if (gizmo?.dragging) gizmo.cancel();
      else if ($('brush-button')?.getAttribute('aria-pressed') === 'true') exitBrush();
      else if (!busy) { transformTool = 'hand'; changeMode(true,false); syncGizmo(); }
      return true;
    }
    if (!Object.hasOwn(toolKeys,code) || busy) return false;
    chooseTool(toolKeys[code]);
    return true;
  }
  function beginGesture(node,tool,axis) {
    if (busy || !paused || !canTransformSelection() || selectedId !== node.id) return false;
    gesture = {id:node.id, epoch, before:vectors(node), tool, axis, input:'gizmo'};
    if (selectedIds.size>1) {gesture.members=gestureMembers();gesture.roots=topLevelSelected();}
    busy = true; syncControls();
    return true;
  }
  function previewGesture(node,patch) {
    if (gesture?.epoch === epoch && gesture.id === node.id && paused) {
      gesture.previewed = true;
      post('transform',gesturePayload(gesture,patch));
    }
  }
  async function finishGesture(node,patch,cancelled) {
    const edit = gesture;
    if (!edit || edit.epoch !== epoch || edit.id !== node.id || edit.ending) return;
    edit.ending = true;
    try {
      if (cancelled && !edit.previewed) return;
      // All previews and the final write go through the same ordered frame message queue.
      const response = await request('transform',gesturePayload(edit,patch,cancelled));
      const result = response.node;
      if (epoch !== edit.epoch || !result || result.id !== edit.id) return;
      const after = vectors(result);
      const changes=edit.members && groupChanges(edit.members,response.nodes);
      if (!cancelled && (changes ? changes.some(c=>!sameVectors(c.before,c.after)) : !sameVectors(edit.before,after))) {
        const record = addRecord('transform',{target:objectRef(result),before:edit.before,after,
          input:edit.input,tool:edit.tool,axis:edit.axis,...(edit.step!==undefined ? {step:edit.step} : {}),
          ...(changes ? {changes} : {})});
        undoStack.push(record); saveNow();
      }
      inspectResponse(response,true);
    } catch (err) {
      if (epoch === edit.epoch) {
        if (edit.members && edit.previewed) {
          try { inspectResponse(await request('transform',gesturePayload(edit,null,true)),true); } catch { /* The scene may have unloaded. */ }
        }
        toast(err.message);
      }
    }
    finally {
      if (epoch === edit.epoch) { gesture=null; busy=false; syncControls(); }
    }
  }

  function toast(message) {
    $('toast').textContent = message;
    $('toast').hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { $('toast').hidden = true; },3600);
  }
  function restore() {
    try {
      const data = JSON.parse(localStorage.getItem(storageKey) || 'null');
      if (data?.version === 1 && Array.isArray(data.sessions)) {
        sessions = data.sessions.filter(s => s && s.id && s.source && Array.isArray(s.records) && Array.isArray(s.events) && Array.isArray(s.performance));
      }
    } catch { $('save-state').textContent = '本地草稿不可用，请导出'; }
  }
  function saveNow() {
    clearTimeout(timer); timer = 0;
    try {
      localStorage.setItem(storageKey,JSON.stringify({version:1,sessions}));
      $('save-state').textContent = '草稿已保存到本机';
    } catch {
      $('save-state').textContent = '本地存储已满或不可用，请导出';
    }
  }
  function scheduleSave() {
    if (!timer) timer = setTimeout(saveNow,1000);
  }
  function stamp() {
    return {at:iso(),elapsedMs:finite(metric.elapsedMs) ? metric.elapsedMs : null,
      frame:finite(metric.frame) ? metric.frame : null,paused,metrics:clone(metric)};
  }
  function addRecord(kind, extra = {}) {
    if (!active) return;
    const record = {id:uid(),kind,...stamp(),...extra};
    active.records.push(record);
    if (browseId === active.id && filter === 'review') renderJournal();
    scheduleSave();
    return record;
  }
  function pushBounded(session, key, row, limit) {
    session[key].push(row);
    if (session[key].length > limit) {
      session.dropped[key] += session[key].length-limit;
      session[key].splice(0,session[key].length-limit);
    }
  }
  function newStats() { return {samples:0,fps:null,drawCalls:null}; }
  function mergeStats(total, part) {
    total.samples+=part.samples;
    for (const key of ['fps','drawCalls']) {
      const src=part[key];
      if (!src) continue;
      if (!total[key]) { total[key]={...src}; continue; }
      const dst=total[key], n=dst.count+src.count;
      dst.min=Math.min(dst.min,src.min); dst.max=Math.max(dst.max,src.max);
      dst.mean+=(src.mean-dst.mean)*src.count/n; dst.count=n;
    }
  }
  function trackPerformance(session, row) {
    const previous=session.performance.at(-1);
    if (previous?.frame===row.frame && previous.elapsedMs===row.elapsedMs && previous.source===row.source) return;
    pushBounded(session,'performance',row,limits.metrics);
    if (!finite(row.elapsedMs)) return;
    const history=session.performanceHistory, sample=newStats(); sample.samples=1;
    for (const key of ['fps','drawCalls']) if (finite(row[key])) sample[key]={min:row[key],max:row[key],mean:row[key],count:1};
    mergeStats(history.overall,sample);
    const start=Math.floor(row.elapsedMs/history.bucketMs)*history.bucketMs;
    let bucket=history.buckets.at(-1);
    if (!bucket || bucket.startMs!==start) { bucket={startMs:start,...newStats()}; history.buckets.push(bucket); }
    mergeStats(bucket,sample);
    if (history.buckets.length<=limits.buckets) return;
    history.bucketMs*=2;
    const merged=new Map();
    for (const old of history.buckets) {
      const t=Math.floor(old.startMs/history.bucketMs)*history.bucketMs;
      if (!merged.has(t)) merged.set(t,{startMs:t,...newStats()});
      mergeStats(merged.get(t),old);
    }
    history.buckets=Array.from(merged.values());
  }
  function post(type,payload = {}) {
    iframe?.contentWindow?.postMessage({channel,session:active.id,type,payload},'*');
  }
  function request(type,payload = {}) {
    const requestId = uid();
    return new Promise((resolve,reject) => {
      const timeout = setTimeout(() => { pending.delete(requestId); reject(new Error('试玩未及时返回对象信息')); },3500);
      pending.set(requestId,{resolve,reject,timeout});
      post(type,{...payload,requestId});
    });
  }
  function clearPending() {
    for (const p of pending.values()) { clearTimeout(p.timeout); p.reject(new Error('试玩会话已切换')); }
    pending.clear();
    for (const t of captureTimers.values()) clearTimeout(t);
    captureTimers.clear();
  }
  function setStatus(text,state) { $('status-label').textContent=text; $('status-dot').dataset.state=state || ''; }
  function syncControls() {
    syncGizmo();
    if ($('multi-select')) {
      $('multi-select').disabled=!ready || busy;
      $('multi-select').setAttribute('aria-pressed',String(multiSelect));
    }
    worldControls?.sync(ready && capabilities.worldCamera, busy, picking);
    for (const slider of document.querySelectorAll('.axis input[type=range]')) {
      slider.disabled = !ready || !canTransformSelection() || capabilities.transform === false || dirtyInputs || (busy && slide?.control !== slider);
    }
    for (const input of document.querySelectorAll('.axis input[type=number]')) input.readOnly=busy;
    $('camera-lens').querySelector('button').disabled = busy;
    $('pause-button').disabled = !ready || capabilities.pause === false || busy;
    $('pick-button').disabled = !ready || capabilities.pick === false || busy;
    $('pick-button').setAttribute('aria-pressed',String(picking));
    $('pause-label').textContent = paused ? '继续' : '暂停';
    $('pause-button').firstElementChild.textContent = paused ? '▶' : 'Ⅱ';
    $('refresh-tree').disabled = !ready || capabilities.tree === false || busy;
    $('clear-selection').disabled = !selectedId || busy;
    $('attach-object').disabled = !selected;
    brush?.sync(ready && !busy && capabilities.pause!==false,paused,picking);
    $('add-note').disabled = !active || (!brush?.hasInk && !$('note-text').value.trim());
    $('apply-transform').disabled = !ready || !canTransformSelection() || capabilities.transform === false || busy;
    $('undo-transform').disabled = !ready || !undoStack.length || busy;
    $('note-context').textContent = selected && $('attach-object').checked ? selectedIds.size>1 ? '已选 '+selectedIds.size+' 个对象' : '当前对象' : '当前画面';
    if (ready) setStatus(picking ? '点选中' : paused ? '已暂停' : '运行中',paused ? 'paused' : 'on');
  }
  let inspectAfterResize = 0;
  const viewport = window.createReviewViewport(() => {
    clearTimeout(inspectAfterResize);
    if (!paused || !selectedId) return;
    // Bounds measured at the old game resolution can point at a different object.
    // A change of visual scale alone keeps all of the logical bounds valid.
    showBounds(null);
    inspectAfterResize = setTimeout(() => {
      if (paused && selectedId) post('inspect',{id:selectedId,ids:[...selectedIds]});
    }, 80);
  });
  function sizeFrame() { viewport.render(); }
  function resetModel() {
    if (slide) clearSlide(slide);
    slide = null; worldControls?.update({active:false});
    gesture = null; transformTool = 'move'; gizmo?.cancel();
    brush?.close();
    ready = paused = picking = dirtyInputs = busy = false;
    capabilities={}; metric={}; nodeList=[]; nodeIndex.clear(); children.clear(); expanded.clear();
    undoStack=[]; selectedId=null; selected=null; selectedIds.clear(); inspected.clear(); rangeAnchor=null; multiSelect=false; clearPending();
    for (const key of ['fps-value','draw-value','frame-value']) $(key).textContent='—';
    $('adapter-label').textContent='等待连接'; $('tree-search').value=''; $('note-text').value='';
    $('transform-status').textContent=''; renderTree(); showInspection(null); syncControls();
  }
  function newSession(name,kind,size) {
    return {id:uid(),startedAt:iso(),endedAt:null,source:{name,kind,sizeBytes:size},
      adapter:null,capabilities:{},draft:'',records:[],events:[],performance:[],dropped:{events:0,performance:0},metricsSource:null,
      performanceHistory:{bucketMs:5000,overall:newStats(),buckets:[]}};
  }
  function fingerprint(bytes,session) {
    if (!globalThis.crypto?.subtle) return;
    crypto.subtle.digest('SHA-256',bytes).then(buf => {
      session.source.sha256=Array.from(new Uint8Array(buf), b => b.toString(16).padStart(2,'0')).join('');
      scheduleSave();
    }).catch(() => {});
  }
  async function loadSource(bytes,name,kind,assetWorkspace=null) {
    let session = newSession(name,kind,bytes.byteLength), doc, html;
    try {
      html=new TextDecoder().decode(bytes);
      if (!/<[a-z][\s\S]*>/i.test(html)) throw new Error('请选择包含 HTML 标记的单文件试玩');
      runtimeCode ||= new TextDecoder().decode(bytesFromBase64(pack.runtimeBase64));
      doc = window.reviewSource.prepare(html,session.id,runtimeCode);
    } catch (err) { toast('载入失败 · '+err.message); return; }
    const ticket=++loadTicket;
    if (active) {
      exitBrush();
      if (captureTimers.size) await settleAttachments(active);
      if (ticket!==loadTicket) return;
      active.endedAt=iso(); active.draft=$('note-text').value;
    }
    ++epoch;
    fileDrop.reset(); iframe?.remove(); iframe=null; active=session; sessions.push(session); browseId=active.id;
    resetModel(); filter='review'; renderSessions(); renderJournal();
    workbench.open(html,name,assetWorkspace);
    $('file-name').textContent=name; $('file-name').title=name; setStatus('正在载入');
    iframe=document.createElement('iframe');
    iframe.id='game-frame'; iframe.title=name+' · 试玩画面';
    iframe.setAttribute('sandbox','allow-scripts allow-pointer-lock'); iframe.setAttribute('allow','autoplay');
    iframe.srcdoc=doc; $('frame-wrap').insertBefore(iframe,$('selection-box'));
    $('stage-empty').hidden=true; $('frame-wrap').hidden=false;
    sizeFrame(); fingerprint(bytes,session); addRecord('load',{text:'载入 '+name}); scheduleSave();
  }
  const importFile = window.createPlayableImporter(loadSource,toast);
  function indexTree(list) {
    const first = !nodeList.length;
    nodeList=list.filter(node => node && node.id != null);
    nodeIndex=new Map(nodeList.map(n => [n.id,n])); children=new Map();
    for (const node of nodeList) {
      const key=node.parentId !== node.id && nodeIndex.has(node.parentId) ? node.parentId : null;
      if (!children.has(key)) children.set(key,[]);
      children.get(key).push(node);
    }
    if (first) for (const root of children.get(null) || []) {
      expanded.add(root.id);
      for (const child of children.get(root.id) || []) expanded.add(child.id);
    }
    if ([...selectedIds].some(id=>!nodeIndex.has(id))) {
      applySelection([...selectedIds].filter(id=>nodeIndex.has(id)));
      return;
    }
    renderTree();
  }
  function expandAncestors(id) {
    const seen=new Set();
    for (let n=nodeIndex.get(id); n && nodeIndex.has(n.parentId) && !seen.has(n.id); n=nodeIndex.get(n.parentId)) {
      seen.add(n.id); expanded.add(n.parentId);
    }
  }
  const visibleTreeRows = new Set(), eyeButtons = new Map();
  let treeObserver;
  function refreshVisibleRows() {
    if (!ready || !iframe || document.hidden) return;
    const ids = new Set(selectedIds);
    for (const id of visibleTreeRows) { if (ids.size >= 256) break; ids.add(id); }
    if (ids.size) post('visibilityState', {ids:[...ids]});
  }
  function paintEye(button, node) {
    const local=node.localVisible !== false, inherited=node.hiddenByParent===true, supported=capabilities.visibility===true;
    const state=inherited ? '父级隐藏' : local ? '显示' : '隐藏';
    button.disabled=!supported;
    button.setAttribute('aria-pressed', String(local));
    button.setAttribute('aria-label', (local?'隐藏 ':'显示 ')+node.name+'，当前'+state);
    button.title=supported ? (local?'隐藏':'显示')+'此对象 · '+state : '此试玩未提供对象显隐接口';
    button.dataset.visibility=inherited && local ? 'inherited' : local ? 'shown' : 'hidden';
    button.parentElement?.classList.toggle('tree-object-hidden',node.visible===false);
    button.querySelector('.visibility-origin').textContent=inherited ? '父隐' : '';
  }
  function applyVisibilityState(rows) {
    let selectionChanged=false;
    for (const value of rows) {
      const node=nodeIndex.get(value.id);
      if (!node || (node.localVisible===value.localVisible && node.visible===value.visible && node.hiddenByParent===value.hiddenByParent)) continue;
      Object.assign(node,value);
      const button=eyeButtons.get(node.id);
      if (button) paintEye(button,node);
      if (selectedIds.has(node.id)) selectionChanged=true;
    }
    if (selectionChanged) post('inspect',{id:selectedId,ids:[...selectedIds]});
  }
  function visibilityLabel(state) {
    return (state.localVisible?'自身开启':'自身关闭')+' / '+(state.visible?'画面显示':state.hiddenByParent?'父级隐藏':'画面隐藏');
  }
  async function editVisibility(id, undoRecord=null) {
    if (!active || busy || !capabilities.visibility) return;
    exitBrush();
    const token=epoch;
    busy=true; syncControls();
    try {
      const response=await request('visibility',undoRecord ? {id,visible:undoRecord.before.localVisible} : {id});
      if (epoch!==token) return;
      const {node,before,after,metrics:snapshot}=response;
      const record=addRecord(undoRecord?'undo':'visibility',{target:objectRef(node),before,after,
        frame:snapshot.frame,elapsedMs:snapshot.elapsedMs,metrics:snapshot,paused:response.paused,
        text:visibilityLabel(before)+' → '+visibilityLabel(after),...(undoRecord ? {undoOf:undoRecord.id} : {})});
      if (undoRecord) undoStack.pop(); else undoStack.push(record);
      applyVisibilityState([{id,...after}]); refreshVisibleRows();
      if (selectedId===id) showInspection(node);
      saveNow();
    } catch (err) { if (epoch===token) toast(err.message); }
    finally { if (epoch===token) { busy=false; syncControls(); } }
  }
  function renderTree() {
    const container=$('tree-list'), query=$('tree-search').value.trim().toLowerCase(), fragment=document.createDocumentFragment();
    visibleTreeRows.clear(); eyeButtons.clear();
    treeObserver?.disconnect();
    treeObserver ||= new IntersectionObserver(entries=>{
      for (const entry of entries) {
        const id=entry.target.dataset.nodeId;
        if (eyeButtons.get(id)!==entry.target) continue;
        if (entry.isIntersecting) visibleTreeRows.add(id); else visibleTreeRows.delete(id);
      }
      refreshVisibleRows();
    }, {root:container});
    const matches = query ? nodeList.filter(n => [n.name,n.path,...(n.components || [])].some(v => String(v??'').toLowerCase().includes(query))) : null;
    $('node-count').textContent = (matches ? matches.length+' / ' : '')+nodeList.length+' 个对象'+(selectedIds.size?' · 已选 '+selectedIds.size:'');
    treeOrder=[];
    function add(node,depth) {
      treeOrder.push(node.id);
      const row=element('div','tree-row'+(selectedIds.has(node.id) ? ' selected' : ''));
      if (node.id===selectedId) row.classList.add('primary-selection');
      row.style.paddingLeft=Math.min(depth,12)*11+'px';
      if (children.has(node.id) && !query) {
        const expander=element('button','tree-expander',expanded.has(node.id) ? '▾' : '▸');
        expander.type='button'; expander.setAttribute('aria-label',(expanded.has(node.id)?'折叠 ':'展开 ')+node.name);
        expander.addEventListener('click',() => { if (!expanded.delete(node.id)) expanded.add(node.id); renderTree(); });
        row.append(expander);
      } else row.append(element('span','tree-spacer'));
      const item=element('button','tree-item'); item.type='button'; item.dataset.nodeId=String(node.id);
      item.title=node.path || node.name; item.setAttribute('aria-pressed',String(selectedIds.has(node.id)));
      item.append(window.reviewHierarchyIcons.render(node,active?.adapter),element('span','',node.name || '(未命名)'));
      item.addEventListener('click',e => selectObject(node.id,e,true)); row.append(item);
      const eye=element('button','tree-visibility');
      eye.type='button'; eye.dataset.nodeId=String(node.id);
      const icon=element('span','visibility-icon'); icon.setAttribute('aria-hidden','true');
      eye.append(element('span','visibility-origin'),icon); row.append(eye);
      paintEye(eye,node); eyeButtons.set(node.id,eye); treeObserver.observe(eye);
      eye.addEventListener('click',()=>editVisibility(node.id)); fragment.append(row);
    }
    if (matches) for (const node of matches) add(node,0);
    else {
      const stack=(children.get(null)||[]).slice().reverse().map(n=>[n,0]), visited=new Set();
      while (stack.length) {
        const [node,depth]=stack.pop(); if (visited.has(node.id)) continue; visited.add(node.id); add(node,depth);
        if (expanded.has(node.id)) for (const child of (children.get(node.id)||[]).slice().reverse()) stack.push([child,depth+1]);
      }
    }
    if (!fragment.childNodes.length) fragment.append(element('p','void',query ? '没有匹配的对象' : ready ? '暂无可检查的对象' : '正在等待试玩对象…'));
    container.replaceChildren(fragment);
  }
  function buildTransformFields() {
    const host=$('transform-fields');
    for (const [key,title] of Object.entries(fields)) {
      const group=element('div','vector'); group.append(element('span','vector-title',title));
      for (const axis of axes) {
        const label=element('label','axis-name',axis), input=element('input');
        input.type='number'; input.step='any'; input.required=true;
        input.id='transform-'+key+'-'+axis.toLowerCase();
        input.dataset.field=key; input.dataset.axis=axis;
        input.title='单击输入，按住数字向左或向右拖动调节';
        input.setAttribute('aria-label',title+' '+axis);
        input.addEventListener('input',() => {
          dirtyInputs=Object.keys(fields).some(k=>axes.some((a,i)=>$('transform-'+k+'-'+a.toLowerCase()).valueAsNumber!==selected?.[k]?.[i]));
          $('transform-status').textContent=dirtyInputs?'有待应用的变更':'';
          syncControls();
        });
        const slider=element('input');
        slider.type='range'; slider.min=-10; slider.max=10; slider.step=1; slider.value=0;
        slider.dataset.field=key; slider.dataset.axis=axis.toLowerCase();
        slider.setAttribute('aria-label','滑动调节'+title+' '+axis);
        slider.title='从当前数值增减，松开提交，Esc 取消';
        let pressed=false, cancelled=false;
        slider.onpointerdown=()=>{pressed=true;cancelled=false;};
        slider.oninput=()=>{if(cancelled)slider.value=0;else slideInput(slider,key,axis);};
        slider.onchange=()=>{if(!pressed)endSlide(slider,false);};
        slider.onpointerup=()=>{pressed=false;cancelled=false;endSlide(slider,false);};
        slider.onpointercancel=()=>{pressed=false;cancelled=false;endSlide(slider,true);};
        slider.onkeydown=e=>{
          if(e.key==='Escape'){e.preventDefault();cancelled=pressed;endSlide(slider,true);}
        };
        const cell=element('div','axis');
        label.htmlFor=input.id;
        cell.append(label,input,slider); group.append(cell);
      }
      host.append(group);
    }
    bindNumberDrag(host);
  }
  function bindNumberDrag(host) {
    let pointer=null;
    host.addEventListener('pointerdown',e=>{
      const input=e.target;
      if (pointer || !e.isPrimary || e.button!==0 || !input.matches('.axis input[type=number]') ||
          input.disabled || input.readOnly || !editable(selected)) return;
      pointer={input,id:e.pointerId,x:e.clientX,y:e.clientY,epoch,nodeId:selectedId,
        draft:dirtyInputs,startValue:input.value,step:$('transform-step').valueAsNumber,offset:0};
      input.setPointerCapture(e.pointerId);
    });
    function move(e) {
      const p=pointer;
      if (!p || p.id!==e.pointerId) return;
      if (p.epoch!==epoch || p.nodeId!==selectedId) { finish(true); return; }
      const dx=e.clientX-p.x;
      // Leave clicks, small hand movements and vertical touch scrolling to the browser.
      if (!p.dragging && (Math.abs(dx)<8 || Math.abs(dx)<Math.abs(e.clientY-p.y))) return;
      e.preventDefault();
      const offset=Math.trunc(dx/8);
      if (offset===p.offset) return;
      p.dragging=true; p.offset=offset;
      if (!(p.step>0 && finite(p.step))) { toast('请输入大于 0 的滑动步长'); finish(true); return; }
      p.input.classList.add('number-dragging');
      if (p.draft) {
        if (p.startValue==='' || !finite(Number(p.startValue))) return;
        p.input.value=Number((Number(p.startValue)+offset*p.step).toPrecision(14));
        p.input.dispatchEvent(new Event('input',{bubbles:true}));
      } else {
        slideInput(p.input,p.input.dataset.field,p.input.dataset.axis,offset);
      }
    }
    function finish(cancelled) {
      const p=pointer;
      if (!p) return;
      pointer=null;
      if (p.input.hasPointerCapture(p.id)) p.input.releasePointerCapture(p.id);
      p.input.classList.remove('number-dragging');
      if (!p.dragging || p.epoch!==epoch || p.nodeId!==selectedId) return;
      if (!p.draft) endSlide(p.input,cancelled);
      else if (cancelled) {
        p.input.value=p.startValue;
        p.input.dispatchEvent(new Event('input',{bubbles:true}));
      }
    }
    host.addEventListener('pointermove',move);
    host.addEventListener('pointerup',e=>{if (e.pointerId===pointer?.id) {move(e); finish(false);}});
    for (const type of ['pointercancel','lostpointercapture']) {
      host.addEventListener(type,e=>{if (e.pointerId===pointer?.id) finish(true);});
    }
    window.addEventListener('keydown',e=>{
      if (e.key==='Escape' && pointer?.dragging) {e.preventDefault();e.stopPropagation();finish(true);}
    },true);
    window.addEventListener('blur',()=>finish(true));
  }
  function slidePatch(s) {
    const values=s.node[s.key].slice(), i=axes.indexOf(s.axis);
    values[i]=Number((values[i]+s.offset*s.step).toPrecision(14));
    return {[s.key]:values};
  }
  async function slideInput(control,key,axis,offset=control.valueAsNumber) {
    if (slide?.control===control) {
      if (slide.ending) return;
      slide.offset=offset;
      if (slide.node && !slide.raf) {
        const s=slide;
        s.raf=requestAnimationFrame(()=>{s.raf=0;if(slide===s)previewGesture(s.node,slidePatch(s));});
      }
      return;
    }
    const step=$('transform-step').valueAsNumber;
    if (busy || !canTransformSelection() || dirtyInputs || !finite(step) || step<=0) {
      if (control.type==='range') control.value=0;
      if (!(step>0)) toast('请输入大于 0 的滑动步长');
      return;
    }
    const s={control,key,axis,step,offset,id:selectedId,epoch};
    slide=s; busy=true; syncControls();
    try {
      await pauseForEdit();
      if (slide!==s) return;
      const response=await request('inspect',{id:s.id,ids:[...selectedIds]});
      if (slide!==s) return;
      const node=response.node;
      inspectResponse(response);
      if (!editable(node) || node.id!==s.id) throw Error('对象已离开当前场景');
      s.node=node;
      gesture={id:s.id,epoch,before:vectors(node),input:control.type==='range'?'slider':'number-drag',tool:key,axis:axis.toLowerCase(),step};
      if (selectedIds.size>1) gesture.members=gestureMembers();
      if (s.ending) completeSlide(s);
      else previewGesture(node,slidePatch(s));
    } catch (err) {
      if (slide===s) { clearSlide(s); slide=null; busy=false; syncControls(); toast(err.message); }
    }
  }
  function endSlide(control,cancelled) {
    const s=slide;
    if (!s || s.control!==control || s.ending) return;
    s.ending=true; s.cancelled=cancelled;
    if (s.node) completeSlide(s);
  }
  function clearSlide(s) {
    cancelAnimationFrame(s.raf);
    if (s.control.type==='range') s.control.value=0;
  }
  function completeSlide(s) {
    clearSlide(s);
    slide=null;
    finishGesture(s.node,slidePatch(s),s.cancelled);
  }
  function showBounds(node) {
    const box=$('selection-box'), frame=$('frame-wrap');
    for (const peer of frame.querySelectorAll('.selection-peer')) peer.remove();
    box.hidden=true;
    if (!node || !paused) return;
    for (const id of selectedIds) {
      const member=id===node.id ? node : inspected.get(id), b=member?.bounds;
      if (!b || member.visible===false || ![b.x,b.y,b.w,b.h].every(finite) || b.w<=0 || b.h<=0) continue;
      const outline=id===node.id ? box : element('div','selection-peer');
      outline.style.left=b.x+'px'; outline.style.top=b.y+'px'; outline.style.width=b.w+'px'; outline.style.height=b.h+'px';
      if (outline===box) { $('selection-label').textContent=node.name; box.hidden=false; }
      else frame.insertBefore(outline,box);
    }
  }
  function showInspection(node,force = false) {
    const previous=selected;
    selected=node;
    const multiple=selectedIds.size>1;
    if (node) inspected.set(node.id,node);
    $('camera-lens').hidden=multiple || !node?.lens;
    if (node?.lens) {
      $('lens-label').textContent=node.lens.key==='fov'?'视野角（°）':'正交半高';
      if (force || previous?.id!==node.id || document.activeElement!==$('lens-value')) $('lens-value').value=node.lens.value;
    }
    if(previous?.id!==node?.id)workbench?.selectNode(node);
    $('edit-object-material').hidden=multiple || !node || active?.adapter!=='cocos' && !node.materialTarget;
    $('inspect-empty').hidden=!!node; $('inspect-content').hidden=!node;
    if (node) {
      $('object-name').textContent=multiple ? '已选 '+selectedIds.size+' 个对象' : node.name || '(未命名)';
      $('object-path').textContent=(multiple?'主选 · ':'')+(node.path || node.name || '');
      $('object-components').replaceChildren(...(node.components || []).map(c => element('span','',c)));
      const canvas = node.kind==='dom' && node.components?.includes('canvas');
      $('canvas-scope').hidden = multiple || !canvas;
      if (canvas) $('canvas-scope').textContent = node.hasCanvasLayers
        ? '已选中整张画布。可在层级中选择沙画区域、输送机或候桶架中的沙桶。'
        : '已选中整张画布。内部对象需由试玩提供 playableReviewScene 接口才能单独编辑。';
      if (force || previous?.id !== node.id || !dirtyInputs) {
        dirtyInputs=false;
        for (const key of Object.keys(fields)) axes.forEach((axis,i) => {
          const input=$('transform-'+key+'-'+axis.toLowerCase()), value=node[key]?.[i];
          input.value=finite(value) ? value : ''; input.disabled=!canTransformSelection() || capabilities.transform===false;
        });
        $('transform-status').textContent=canTransformSelection() && capabilities.transform!==false ?
          multiple ? '数值调节作用于各对象的局部变换。拖动画面手柄时，已选子节点随父节点一起变换。' : '' : '选区包含无法编辑局部变换的对象';
      }
    } else { dirtyInputs=false; $('object-components').replaceChildren(); }
    showBounds(node); syncControls();
  }
  function inspectResponse(response,force=false) {
    if (response.id!==selectedId || response.ids?.length!==selectedIds.size ||
        !response.ids.every(id=>selectedIds.has(id))) return;
    inspected=new Map(response.nodes.map(node=>[node.id,node]));
    if (inspected.size!==selectedIds.size) {
      applySelection([...selectedIds].filter(id=>inspected.has(id)));
      return;
    }
    showInspection(response.node,force);
  }
  function applySelection(ids,response=null) {
    selectedIds=new Set(ids);
    selectedId=ids.at(-1) ?? null;
    dirtyInputs=false;
    if (selectedId!=null) expandAncestors(selectedId);
    renderTree();
    if (response) { inspectResponse(response,true); return; }
    inspected.clear(); showInspection(null);
    if (selectedId==null) { rangeAnchor=null; post('clearSelection'); }
    else post('inspect',{id:selectedId,ids});
  }
  function selectObject(id,event=null,fromTree=false) {
    if (!ready || busy) return;
    const additive=!!event && (event.ctrlKey || event.metaKey || multiSelect);
    if (id==null) {
      if (!additive && !event?.shiftKey) applySelection([]);
      return;
    }
    const ids=new Set(additive || (!fromTree && event?.shiftKey) ? selectedIds : []);
    const anchorIndex=treeOrder.indexOf(rangeAnchor), index=treeOrder.indexOf(id);
    if (fromTree && event?.shiftKey && anchorIndex>=0 && index>=0) {
      for (const member of treeOrder.slice(Math.min(anchorIndex,index),Math.max(anchorIndex,index)+1)) ids.add(member);
      ids.delete(id); ids.add(id);
    } else {
      if (!additive || !ids.delete(id)) ids.add(id);
      rangeAnchor=id;
    }
    applySelection([...ids]);
  }
  function changeMode(nextPause,nextPick,openWorld=false) {
    if (!ready || busy) return;
    if ((!nextPause || nextPick) && brush?.active) exitBrush();
    post('mode',{paused:nextPause,picking:nextPick,openWorld});
  }
  async function pauseForEdit() {
    if (paused || capabilities.pause===false) return;
    post('mode',{paused:true,picking:false});
    for (let i=0; i<60; i++) {
      await new Promise(r=>setTimeout(r,25));
      if (paused) return;
    }
    throw new Error('等待暂停超时，请重试');
  }
  async function editTransform(undo) {
    if (busy || !active || (!undo && !canTransformSelection())) return;
    const last=undoStack.at(-1);
    if (undo && !last) return;
    if (undo && last.kind==='visibility') return editVisibility(last.target.id,last);
    if (undo && last.kind==='lens') return editLens(last);
    if (undo ? last.changes?.length : selectedIds.size>1) return editGroupTransform(undo ? last : null);
    const id=undo ? last.target.id : selected.id, token=epoch;
    const base=undo ? last.after : vectors(selected);
    const intent=undo ? last.before : Object.fromEntries(Object.keys(fields).map(key =>
      [key,axes.map(axis=>$('transform-'+key+'-'+axis.toLowerCase()).valueAsNumber)]));
    if (!Object.values(intent).flat().every(finite)) { toast('各轴必须填写有效数值'); return; }
    if (sameVectors(base,intent)) { toast('变换数值没有变化'); return; }
    exitBrush();
    busy=true; syncControls();
    try {
      await pauseForEdit(); if (token!==epoch) return;
      const current=(await request('inspect',{id,ids:[id]})).node;
      if (current?.id!==id || !editable(current)) throw new Error('该对象已离开当前场景');
      const before=vectors(current), patch=vectors(current);
      for (const key of Object.keys(fields)) for (let i=0;i<3;i++) if (intent[key][i]!==base[key][i]) patch[key][i]=intent[key][i];
      const result=(await request('transform',{id,...patch})).node;
      if (token!==epoch) return;
      if (result?.id!==id || !editable(result)) throw new Error('未取得更新后的变换');
      const after=vectors(result);
      if (sameVectors(before,after) && !sameVectors(before,patch)) throw new Error('对象未接受这些变换值');
      const record=addRecord(undo?'undo':'transform',{target:objectRef(result),before,after,...(undo ? {undoOf:last.id} : {})});
      if (undo) undoStack.pop(); else undoStack.push(record);
      applySelection([id],{id,ids:[id],nodes:[result],node:result});
      $('transform-status').textContent=undo ? '已撤销，上一次变换已恢复' : '已应用并记录实际变换值';
      saveNow();
    } catch (err) { if (token===epoch) { $('transform-status').textContent=err.message; toast(err.message); } }
    finally { if (token===epoch) { busy=false; syncControls(); } }
  }
  async function editGroupTransform(undoRecord) {
    const token=epoch, id=undoRecord?.target.id ?? selectedId;
    const ids=undoRecord ? undoRecord.changes.map(item=>item.target.id) : [...selectedIds];
    const edited=undoRecord ? null : Object.fromEntries(Object.keys(fields).map(key=>[key,
      axes.map(axis=>$('transform-'+key+'-'+axis.toLowerCase()).valueAsNumber)]));
    if (edited && !Object.values(edited).flat().every(finite)) {toast('各轴必须填写有效数值');return;}
    const displayed=edited && vectors(selected);
    if (edited && sameVectors(displayed,edited)) {toast('变换数值没有变化');return;}
    exitBrush(); busy=true; syncControls();
    try {
      await pauseForEdit(); if (token!==epoch) return;
      const current=await request('inspect',{id,ids});
      if (token!==epoch) return;
      if (current.nodes.length!==ids.length || !current.nodes.every(editable)) throw Error('选区中的对象已离开场景或无法编辑');
      const members=current.nodes.map(node=>({target:objectRef(node),before:vectors(node)}));
      const primary=vectors(current.node);
      let entries;
      if (undoRecord) {
        // Preserve unrelated axes changed since this group edit.
        const changes=new Map(undoRecord.changes.map(change=>[change.target.id,change]));
        entries=members.map(({target,before})=>{
          const change=changes.get(target.id), entry={id:target.id};
          for (const key of Object.keys(fields)) entry[key]=before[key].map((value,i)=>
            change.before[key][i]!==change.after[key][i] ? change.before[key][i] : value);
          return entry;
        });
      } else {
        const patch={};
        for (const key of Object.keys(fields)) if (edited[key].some((v,i)=>v!==displayed[key][i]))
          patch[key]=edited[key].map((v,i)=>v===displayed[key][i] ? primary[key][i] : v);
        entries=groupPatch(members,primary,patch);
      }
      const result=await request('transform',{id,entries});
      if (token!==epoch) return;
      const record=addRecord(undoRecord?'undo':'transform',{target:objectRef(result.node),before:primary,after:vectors(result.node),
        changes:groupChanges(members,result.nodes),...(undoRecord ? {undoOf:undoRecord.id} : {})});
      if (undoRecord) undoStack.pop(); else undoStack.push(record);
      applySelection(ids,result);
      $('transform-status').textContent=(undoRecord?'已撤销 ':'已应用 ')+ids.length+' 个对象的局部变换';
      saveNow();
    } catch (err) {
      if (epoch===token) {toast(err.message);post('inspect',{id:selectedId,ids:[...selectedIds]});}
    } finally {if (epoch===token) {busy=false;syncControls();}}
  }
  async function editLens(undo=null) {
    const id=undo?.target.id || selectedId, key=undo?.before.key || selected?.lens?.key;
    const value=undo ? undo.before.value : $('lens-value').valueAsNumber, token=epoch;
    if (busy || !id || !key) return;
    busy=true; syncControls();
    try {
      await pauseForEdit();
      if (epoch!==token) return;
      const {node,before}=await request('cameraLens',{id,key,value});
      if (epoch!==token) return;
      const after=node.lens;
      if (undo || before.value!==after.value) {
        const label=key==='fov'?'视野角':'正交半高';
        const record=addRecord(undo?'undo':'lens',{target:objectRef(node),before,after,
          text:label+' '+before.value+' → '+after.value,...(undo?{undoOf:undo.id}:{})});
        if (undo) undoStack.pop(); else undoStack.push(record);
      }
      applySelection([id],{id,ids:[id],node,nodes:[node]}); post('inspect',{id,ids:[id]});
    } catch (err) { if(epoch===token) toast(err.message); }
    finally { if(epoch===token) {busy=false; syncControls();} }
  }
  function renderSessions() {
    const ctrl=$('history-select'); ctrl.replaceChildren();
    for (const s of sessions.slice().reverse()) {
      const option=element('option','',(s.id===active?.id ? '当前 · ' : '')+shortTime(s.startedAt)+' · '+s.source.name);
      option.value=s.id; ctrl.append(option);
    }
    ctrl.value=browseId || '';
    ctrl.disabled=!sessions.length;
    $('export-button').disabled=$('copy-summary').disabled=!chartState();
  }
  function formatEdit(row) {
    const changes=[];
    for (const [key,title] of Object.entries(fields)) for (let i=0;i<3;i++) {
      if (row.before[key][i]!==row.after[key][i]) changes.push(title+' '+axes[i]+' '+Number(row.before[key][i].toFixed(4))+' → '+Number(row.after[key][i].toFixed(4)));
    }
    return changes.join('，') || '数值相同';
  }
  function eventDetail(row) {
    if (row.detail==null || row.detail==='') return row.name || row.kind;
    return (row.name || row.kind)+' · '+(typeof row.detail==='string' ? row.detail : JSON.stringify(row.detail));
  }
  function describe(row) {
    if (row.kind==='annotation') return [row.text,row.drawing ? '画笔标记（'+row.drawing.strokes.length+' 笔）' : ''].filter(Boolean).join(' · ');
    if (row.text) return row.text;
    if (row.kind==='transform' || row.kind==='undo') {
      const first=row.changes?.find(change=>!sameVectors(change.before,change.after));
      return first ? row.changes.length+' 个对象 · '+first.target.name+' '+formatEdit(first) : formatEdit(row);
    }
    return kindLabel[row.kind] || row.name || row.kind;
  }
  function renderJournal() {
    const s=chartState(), host=$('journal-rows');
    document.querySelectorAll('[data-filter]').forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.filter===filter)));
    const entries = !s ? [] : filter==='events' ? s.events : filter==='performance' ? s.performance : s.records;
    $('record-count').textContent=entries.length;
    const body=document.createDocumentFragment();
    const totals=s?.performanceHistory?.overall;
    if (filter==='performance' && totals?.samples) {
      const summary=['全程 '+totals.samples+' 个样本'];
      if (totals.fps) summary.push('FPS 最低 '+totals.fps.min+' / 均值 '+totals.fps.mean.toFixed(1));
      if (totals.drawCalls) summary.push('Draw calls 峰值 '+totals.drawCalls.max);
      body.append(element('p','performance-summary',summary.join('　·　')));
    }
    if (s?.draft && s!==active && filter==='review') {
      const draft=element('div','journal-row');
      draft.append(element('time','','—'),element('span','tag','未提交草稿'),element('div','journal-detail',s.draft)); body.append(draft);
    }
    if (!entries.length) body.append(element('div','void',filter==='events' ? '暂无运行事件' : filter==='performance' ? '等待性能采样…' : '暂无批注与变更'));
    // Keep recent entries immediately visible; exports always include the entire retained history.
    for (const row of entries.slice().reverse()) {
      const item=element('div','journal-row'), time=element('time','',fmtTime(row.elapsedMs));
      time.title=row.at||''; item.append(time);
      const type=filter==='performance'?'性能':filter==='events'?row.kind:kindLabel[row.kind]||row.kind;
      item.append(element('span','tag',type));
      const desc=element('div','journal-detail');
      if (filter==='performance') desc.textContent='FPS '+(row.fps??'—')+'  ·  Draw calls '+(row.drawCalls??'—');
      else desc.textContent=filter==='events'?eventDetail(row):describe(row);
      const context=[row.frame==null?'':'帧 '+row.frame,row.target?.path || row.target?.name || '',filter==='performance'?row.source||'':''].filter(Boolean);
      if (context.length) desc.append(element('small','',context.join(' · ')));
      if (row.screenshot?.dataUrl || row.drawing) {
        const details=element('details'), summary=element('summary','',row.drawing ? '查看画笔标记' : '查看画面截取');
        details.append(summary); details.addEventListener('toggle',() => {
          if (!details.open || details.children.length>1) return;
          if (row.screenshot?.dataUrl) {
            const img=element('img'); img.alt='批注时的试玩画布'; img.src=row.screenshot.dataUrl; details.append(img);
          } else if (row.drawing) details.append(window.reviewBrush.preview(row.drawing));
        });
        desc.append(details);
      }
      item.append(desc); body.append(item);
    }
    host.replaceChildren(body);
  }
  function annotate() {
    const text=$('note-text').value.trim(), drawing=brush?.snapshot();
    if ((!text && !drawing) || !active) return;
    const target=$('attach-object').checked ? objectRef(selected) : null;
    if (target) {
      target.transform=editable(selected) ? vectors(selected) : null;
      target.bounds=clone(selected.bounds) || null;
    }
    const session=active, recentEvents=session.events.slice(-8).map(e=>({
      kind:e.kind,name:e.name,detail:clone(e.detail),elapsedMs:e.elapsedMs,frame:e.frame
    }));
    const targets=target && selectedIds.size>1 ? [...inspected.values()].map(node=>({...objectRef(node),
      transform:editable(node)?vectors(node):null,bounds:clone(node.bounds)||null})) : null;
    const record=addRecord('annotation',{text,target,...(targets?{targets}:{}),recentEvents,viewport:{width:iframe.clientWidth,height:iframe.clientHeight},
      frameSource:'latest-sample',...(drawing ? {drawing} : {})});
    if (ready) {
      request('context',{id:target?.id}).then(context=>{
        record.frame=context.frame; record.elapsedMs=context.elapsedMs; record.paused=context.paused;
        record.frameSource='runtime'; record.metrics=clone(context.metrics);
        if (target && context.node?.id===target.id) {
          target.transform=editable(context.node) ? vectors(context.node) : null;
          target.bounds=clone(context.node.bounds) || null;
        }
        if (browseId===session.id && filter==='review') renderJournal();
        scheduleSave();
      }).catch(()=>{}); // The nearest completed sample stays available after a frame unload.
      const timeout=setTimeout(()=>captureTimers.delete(record.id),6000);
      captureTimers.set(record.id,timeout); post('capture',{requestId:record.id});
    }
    brush?.clear(); $('note-text').value=''; active.draft=''; browseId=active.id; filter='review'; renderSessions(); renderJournal(); syncControls(); saveNow();
    toast(drawing ? '画笔标记已记录' : '批注已记录');
  }
  function exitBrush() {
    if (!brush?.active) return;
    if (brush.hasInk) annotate();
    brush.close(); syncControls();
  }
  async function settleAttachments(session) {
    const end=Date.now()+2400;
    while (session===active && (captureTimers.size || pending.size) && Date.now()<end) await new Promise(r=>setTimeout(r,25));
  }
  async function attachCapture(p) {
    if (!captureTimers.has(p.requestId)) return;
    const session=active, row=session.records.find(r=>r.id===p.requestId);
    try {
      if (!row || typeof p.image!=='string' || p.image.length>400000 || !/^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(p.image)) return;
      row.screenshot=row.drawing ? await window.reviewBrush.composite(p,row.drawing) : {scope:'canvas',dataUrl:p.image,width:p.width,height:p.height};
    } catch { return; } finally {
      clearTimeout(captureTimers.get(p.requestId)); captureTimers.delete(p.requestId);
    }
    const captured=sessions.flatMap(s=>s.records.filter(r=>r.screenshot));
    for (const old of captured.slice(0,Math.max(0,captured.length-limits.screenshots))) {
      delete old.screenshot; old.screenshotOmitted='capture-limit';
    }
    if (browseId===session.id && filter==='review') renderJournal();
    scheduleSave();
  }
  function receive(event) {
    const m=event.data;
    if (!iframe || event.source!==iframe.contentWindow || !m || m.channel!==channel || m.session!==active.id) return;
    const p=m.payload || {};
    if (['inspection','visibility','context','material','params','cameraLens','error'].includes(m.type) && p.requestId && pending.has(p.requestId)) {
      const req=pending.get(p.requestId); clearTimeout(req.timeout); pending.delete(p.requestId);
      if (m.type==='error') req.reject(new Error(p.message||'无法完成操作')); else req.resolve(p);
      return;
    }
    switch (m.type) {
      case 'fileDropPort': fileDrop.connect(event.ports[0]); break;
      case 'paramsChanged': workbench.paramsChanged(); break;
      case 'worldView': worldControls.update(p); syncControls(); break;
      case 'toolShortcut': shortcut(p.code); break;
      case 'ready':
        if (active.adapter && active.adapter!==p.adapter) {
          selectedIds.clear(); inspected.clear(); rangeAnchor=null; selectedId=null; showInspection(null); nodeList=[]; expanded.clear();
        }
        ready=true; capabilities=p.capabilities || {}; active.adapter=p.adapter; active.capabilities=clone(capabilities);
        $('adapter-label').textContent=String(p.adapter || '已连接');
        post('tree'); syncControls(); workbench.ready(p.adapter); scheduleSave(); break;
      case 'mode': {
        const wasPaused=paused; paused=!!p.paused; picking=!!p.picking; syncControls();
        if (paused!==wasPaused) {
          if (finite(p.frame)) metric.frame=p.frame;
          if (finite(p.elapsedMs)) metric.elapsedMs=p.elapsedMs;
          addRecord(paused?'pause':'resume');
          if (paused && selectedId && !busy) post('inspect',{id:selectedId});
          if (!paused) showBounds(null);
        }
        break;
      }
      case 'tree':
        if (p.canvasLayers) $('adapter-label').textContent='DOM + Canvas 2D';
        if (Array.isArray(p.nodes)) indexTree(p.nodes);
        break;
      case 'visibilityState': if (Array.isArray(p.rows)) applyVisibilityState(p.rows); break;
      case 'selected':
        if (!busy && (p.id!=null || p.world)) {
          selectObject(p.id,p);
          if (picking && !multiSelect && !p.ctrlKey && !p.metaKey && !p.shiftKey) changeMode(paused,false);
        }
        break;
      case 'inspection':
        inspectResponse(p);
        break;
      case 'metrics': {
        metric={fps:finite(p.fps)?p.fps:null,drawCalls:finite(p.drawCalls)?p.drawCalls:null,
          frame:finite(p.frame)?p.frame:null,elapsedMs:finite(p.elapsedMs)?p.elapsedMs:null,source:p.source||null};
        for (const [id,val] of [['fps-value',metric.fps],['draw-value',metric.drawCalls],['frame-value',metric.frame]]) {
          $(id).textContent=val==null?'—':String(id==='fps-value'?Math.round(val*10)/10:val);
        }
        active.metricsSource=metric.source;
        trackPerformance(active,{at:iso(),paused,...metric});
        if (browseId===active.id && filter==='performance') renderJournal();
        break;
      }
      case 'capture': attachCapture(p); break;
      case 'event':
        pushBounded(active,'events',{...stamp(),...p},limits.events);
        if (browseId===active.id && filter==='events') renderJournal();
        scheduleSave(); break;
      case 'error':
        toast(p.message||'试玩发生错误');
        pushBounded(active,'events',{...stamp(),kind:'error',name:p.message||'试玩发生错误'},limits.events);
        if (browseId===active.id && filter==='events') renderJournal();
        scheduleSave(); break;
    }
  }
  function exportBundle(session) {
    return {schemaVersion:1,exportedAt:iso(),activeSessionId:session.id,
      units:{elapsedMs:'ms',rotation:'degrees',bounds:'iframe CSS pixels',transforms:'local'},
      limits:{eventsPerSession:limits.events,recentPerformanceSamples:limits.metrics,performanceBuckets:limits.buckets,canvasSnapshotsAcrossSessions:limits.screenshots},
      sessions:[session]};
  }
  async function download() {
    const session=chartState();
    if (!session) return;
    if (session===active && brush?.hasInk) annotate();
    await settleAttachments(session);
    const data=exportBundle(session), json=JSON.stringify(data,null,2);
    const url=URL.createObjectURL(new Blob([json],{type:'application/json;charset=utf-8'}));
    const link=element('a'); link.href=url;
    const base=session.source.name.replace(/\.html?$/i,'').replace(/[<>:"/\\|?*\x00-\x1f]/g,'_');
    link.download=base+'-审阅记录-'+iso().slice(0,19).replace(/[:T]/g,'-')+'.json';
    document.body.append(link); link.click(); link.remove(); setTimeout(()=>URL.revokeObjectURL(url),15000);
    saveNow(); toast('已导出 '+session.source.name+' 的审阅记录');
  }
  function makeSummary(s) {
    if (!s) return '';
    const lines=['试玩审阅摘要','输入 HTML · '+s.source.name,'会话 · '+s.id+' · '+s.startedAt,
      '运行适配器 · '+(s.adapter || '未知')];
    if (s.source.sha256) lines.push('源文件 SHA-256 · '+s.source.sha256);
    for (const r of s.records) {
      if (!['annotation','transform','lens','visibility','undo'].includes(r.kind)) continue;
      const context=[fmtTime(r.elapsedMs),r.frame==null?'':'帧 '+r.frame,r.target?.path || '当前画面'].filter(Boolean).join(' · ');
      lines.push('',(kindLabel[r.kind] || r.kind)+' ['+context+'] '+describe(r));
      if (r.targets) lines.push('关联对象 '+r.targets.map(t=>t.path||t.name).join('、'));
      if (r.changes) for (const change of r.changes) lines.push((change.target.path||change.target.name)+' · '+formatEdit(change));
      if (r.target?.transform) lines.push('局部变换 '+JSON.stringify(r.target.transform));
      if (r.screenshot) lines.push('附画布截图，见导出 JSON 中 ID 为 '+r.id+' 的批注');
    }
    const last=s.performance.at(-1);
    const overall=s.performanceHistory?.overall;
    if (overall?.fps) lines.push('','整局 FPS · 最低 '+overall.fps.min+' / 采样均值 '+overall.fps.mean.toFixed(1)+' / 最高 '+overall.fps.max);
    if (overall?.drawCalls) lines.push('整局 Draw calls 峰值 · '+overall.drawCalls.max);
    if (last) lines.push('','最近性能样本 · '+fmtTime(last.elapsedMs)+' · FPS '+(last.fps??'—')+' · Draw calls '+(last.drawCalls??'—')+' · '+(last.source||'未知来源'));
    if (s.events.length) {
      lines.push('','最近运行事件');
      for (const event of s.events.slice(-8)) lines.push('['+fmtTime(event.elapsedMs)+'] '+eventDetail(event));
    }
    if (s.draft) lines.push('','未提交草稿 · '+s.draft);
    return lines.join('\n');
  }
  async function copySummary() {
    if (chartState()===active && brush?.hasInk) annotate();
    const text=makeSummary(chartState());
    if (!text) return;
    try {
      if (!navigator.clipboard?.writeText) throw new Error('clipboard');
      await navigator.clipboard.writeText(text); toast('已复制所选会话的 AI 摘要');
    } catch {
      const field=element('textarea'); field.value=text; field.style.cssText='position:fixed;left:-9999px;top:0';
      document.body.append(field); field.focus(); field.select();
      let ok=false; try { ok=document.execCommand('copy'); } catch { /* Download remains available. */ }
      field.remove(); $('copy-summary').focus(); toast(ok ? '已复制所选会话的 AI 摘要' : '浏览器未允许复制，可用导出 JSON 获取审阅内容');
    }
  }
  function wire() {
    fileDrop = window.mountReviewFileDrop(importFile,toast);
    worldControls=window.createReviewWorldControls({post,select:selectObject,selectedId:()=>selectedId,
      toggle:action=>{
        if (busy || !ready || !capabilities.worldCamera) return;
        exitBrush();
        changeMode(true,false);
        post('worldCamera',{action});
      }});
    window.addEventListener('blur',()=>{if(slide) endSlide(slide.control,true);});
    $('camera-lens').onsubmit=e=>{e.preventDefault();editLens();};
    workbench=window.reviewWorkbench({request,toast,record:addRecord,chooseNode:selectObject,
      reload:(html,name,workspace)=>loadSource(new TextEncoder().encode(html),name,'variant',workspace)});
    window.reviewHierarchyIcons.legend($('type-legend'));
    setInterval(refreshVisibleRows,700);
    gizmo = window.reviewGizmo.mount($('frame-wrap'),{
      onBegin:beginGesture, onPreview:previewGesture,
      onCommit:(node,patch)=>finishGesture(node,patch,false), onCancel:node=>finishGesture(node,null,true),
    });
    document.querySelectorAll('button[data-tool]').forEach(button => {
      button.addEventListener('click',()=>chooseTool(button.dataset.tool));
    });
    window.addEventListener('keydown',event => {
      if (event.defaultPrevented || event.isComposing || event.repeat || event.altKey || event.shiftKey) return;
      const modified = event.ctrlKey || event.metaKey;
      const undo = modified && (event.code === 'KeyZ' || event.key?.toLowerCase() === 'z');
      if (modified && !undo) return;
      const target = event.target;
      if (target?.isContentEditable || target?.closest?.('textarea, input:not([type=checkbox],[type=range],[type=color])')) return;
      if (!undo && target?.closest?.('input,select')) return;
      if (shortcut(undo ? 'Undo' : event.code) || (undo && ready)) {
        event.preventDefault(); event.stopPropagation();
      }
    });
    brush=window.reviewBrush.create({enter:()=>changeMode(true,false),leave:exitBrush,save:annotate,change:syncControls});
    window.addEventListener('message',receive);
    $('skill-guide-button').addEventListener('click',()=>$('skill-guide').showModal());
    $('stage-import').addEventListener('click',()=>$('file-input').click());
    $('import-button').addEventListener('click',()=>$('file-input').click());
    $('file-input').addEventListener('change',e=>{ const file=e.target.files[0]; e.target.value=''; importFile(file); });
    $('pause-button').addEventListener('click',()=>changeMode(!paused,false,!paused));
    $('pick-button').addEventListener('click',()=>changeMode(picking ? paused : true,!picking));
    $('refresh-tree').addEventListener('click',()=>post('tree'));
    $('multi-select').addEventListener('click',()=>{multiSelect=!multiSelect;syncControls();});
    $('tree-search').addEventListener('input',renderTree);
    $('clear-selection').addEventListener('click',() => {
      applySelection([]);
    });
    $('attach-object').addEventListener('change',syncControls);
    $('note-text').addEventListener('input',() => {
      if (active) active.draft=$('note-text').value;
      syncControls(); scheduleSave();
    });
    $('note-text').addEventListener('keydown',e => { if ((e.ctrlKey || e.metaKey) && e.key==='Enter') { e.preventDefault(); annotate(); } });
    $('transform-form').addEventListener('submit',e => { e.preventDefault(); editTransform(false); });
    $('undo-transform').addEventListener('click',()=>editTransform(true));
    $('add-note').addEventListener('click',annotate);
    $('history-select').addEventListener('change',e=>{ browseId=e.target.value; renderJournal(); });
    document.querySelectorAll('[data-filter]').forEach(button=>button.addEventListener('click',()=>{ filter=button.dataset.filter; renderJournal(); }));
    $('copy-summary').addEventListener('click',copySummary);
    $('export-button').addEventListener('click',download);
    window.addEventListener('pagehide',()=>{ if (brush?.hasInk) annotate(); saveNow(); });
    document.addEventListener('visibilitychange',()=>{ if(document.visibilityState==='hidden') saveNow(); });
    new ResizeObserver(sizeFrame).observe($('stage-well'));
  }
  restore(); browseId=sessions.at(-1)?.id || null;
  buildTransformFields(); wire(); renderSessions(); renderJournal(); syncControls();
})();
