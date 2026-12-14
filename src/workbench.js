window.reviewWorkbench = ({request,toast,record,reload,chooseNode}) => {
  const $=id=>document.getElementById(id);
  const lite = window.reviewPackage.edition === 'lite';
  const panes = lite ? ['params','assets'] : ['review','materials','params','assets'];
  let state=null, pane='review', listVersion=0,fieldVersion=0,refreshTimer=0;
  const call=async(action,args={})=>(await request('material',{action,layer:$('mat-layer').value,...args})).value;
  const select=$('material-group');
  function say(id,msg){$(id).textContent=msg;}
  function download(name,data,type) {
    const a=document.createElement('a'), url=URL.createObjectURL(new Blob([data],{type}));
    a.download=name;a.href=url;document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),15000);
  }
  const title=s=>s.name.replace(/\.html?$/i,'');
  function queue(fn,where) {
    const s=state;if(!s)return;
    // Serialize commits, imports, reloads and exports for this source file.
    const sequence=s.sequence;
    sequence.tail=sequence.tail.then(async()=>{if(state?.sequence===sequence)await fn(state);}).catch(e=>{
      if(state?.sequence!==sequence || e.name==='AbortError')return;
      toast(e.message);if(where)say(where,e.message);
    });
    return sequence.tail;
  }
  function action(id,fn,where){$(id).onclick=()=>queue(fn,where);}
  function renderedGame(s,assets=s.workspace.applied) {
    const html=window.reviewSource.withMaterials(s.workspace.render(assets),s.config);
    return window.reviewSource.withParams(html,s.params);
  }
  function restart(s) {
    return reload(renderedGame(s),s.name,{workspace:s.workspace,config:s.config,params:s.params,sequence:s.sequence});
  }
  const parameters=window.createReviewParamPanel({current:()=>state,visible:()=>pane==='params',request,queue,restart});
  function setPane(p){
    if(!panes.includes(p))return;
    pane=p;
    document.body.dataset.workspace=p;
    for(const b of document.querySelectorAll('[data-work]'))b.setAttribute('aria-pressed',String(b.dataset.work===p));
    for(const k of panes)$(k+'-pane').hidden=k!==p;
    document.querySelector('.inspector').scrollTop=0;
    if(p==='materials')refresh();
    if(p==='params')parameters.schedule();
    if(p==='assets' && state){renderAssets();discoverModels(state);}
  }
  document.querySelectorAll('[data-work]').forEach(b=>b.onclick=()=>setPane(b.dataset.work));
  $('asset-search').onclick=e=>e.stopPropagation();
  $('model-search').oninput=()=>renderAssets();
  setPane(panes[0]);
  if(!lite){
    $('material-refresh').onclick=()=>refresh();
    $('mat-layer').onchange=()=>{if(state)state.scope=$('mat-layer').value==='shader'?'':state.selectedNode;refresh();};
  }
  function configureMaterials(s,groups){
    const object=$('material-object'),previous=select.value,allOwners=groups.flatMap(g=>g.owners);
    const objects=new Map(allOwners.map(o=>[o.node,o.path]));
    if(s.engine==='project' && !objects.size)s.scope='';
    const scope=s.scope;
    if(scope && !objects.has(scope) && scope===s.selectedNode)objects.set(scope,s.selectedPath||'所选对象');
    if(scope && !objects.has(scope))s.scope='';
    object.replaceChildren(new Option('全部场景材质',''),...Array.from(objects,([id,path])=>new Option(path,id)));
    object.value=s.scope||'';object.title=object.selectedOptions[0]?.textContent||'';
    $('material-object-label').hidden=!objects.size;
    s.choices=[];
    for(const group of groups){
      if(!s.scope){s.choices.push(group);continue;}
      const matches=group.owners.filter(o=>o.node===s.scope || (s.scope===s.selectedNode && o.selected));
      if(s.engine==='cocos'){
        for(const owner of matches)s.choices.push({...group,id:owner.target,owner,
          label:group.label+' · '+owner.path.split('/').at(-1)+' / '+owner.type+' ['+owner.slot+']'});
      }else if(matches.length)s.choices.push(group);
    }
    select.replaceChildren(...s.choices.map(g=>new Option(g.label,g.id)));
    select.value=s.choices.find(g=>g.id===s.nextTarget)?.id || s.choices.find(g=>g.id===previous)?.id ||
      s.choices[0]?.id||'';
    select.title=select.selectedOptions[0]?.textContent||'';
    delete s.nextTarget;
    return s.choices.length;
  }
  function renderUsage(s,g){
    const box=$('material-usage'),list=$('material-users');list.replaceChildren();
    box.hidden=!g;if(!g)return;
    const owners=g.owners;
    const summary=box.querySelector('summary');
    summary.textContent=s.engine==='webgl'?'使用此程序的画布':'使用此材质的场景对象（'+new Set(owners.map(o=>o.node)).size+'）';
    if(!owners.length)summary.textContent='材质作用范围';
    if(box.dataset.group!==g.id){box.open=true;box.dataset.group=g.id;}
    for(const owner of owners){
      const b=document.createElement('button');b.type='button';
      b.textContent=owner.path+(s.engine==='cocos'?' · '+owner.type+' #'+(owner.index+1)+' · 槽 '+owner.slot:'');
      if(owner.target===g.owner?.target)b.setAttribute('aria-current','true');
      b.title=b.textContent;b.onclick=()=>focusMaterialOwner(owner);list.append(b);
    }
    if(g.usage){const p=document.createElement('p');p.textContent=g.usage;list.append(p);}
  }
  function focusMaterialOwner(owner){
    const s=state;if(!s)return;
    s.scope=owner.node;
    if(s.engine==='cocos'){
      s.nextTarget=owner.target;
      if(s.selectedNode!==owner.node)chooseNode(owner.node);
    }
    refresh();
  }
  if(!lite)$('material-object').onchange=e=>{
    const s=state;if(!s)return;
    s.scope=e.target.value;
    if(s.scope && s.engine==='cocos' && s.selectedNode!==s.scope)chooseNode(s.scope);
    refresh();
  };
  if(!lite)$('edit-object-material').onclick=()=>{
    if(!state?.selectedNode)return;
    state.scope=state.selectedNode;$('mat-layer').value='material';setPane('materials');
  };
  async function refresh(retries=0) {
    clearTimeout(refreshTimer);
    const s=state,version=++listVersion;
    if(!s?.ready || pane!=='materials')return;
    try {
      const found=await call('list',{node:s.selectedNode});
      if(state!==s || version!==listVersion || pane!=='materials')return;
      s.groups=found.groups; s.engine=found.engine;
      $('mat-layer-label').hidden=!found.advanced;
      const count=configureMaterials(s,found.groups);
      for(const id of materialInputs)$(id).disabled=!count;
      say('material-status',count?({project:'项目材质',cocos:'Cocos 渲染材质',webgl:'WebGL 程序'}[found.engine])+' · '+count+' 组':s.scope?'所选对象及其子节点没有可编辑材质。':'当前画面未检测到可编辑材质。');
      await showFields();
      if(!s.scope && !count && retries<3)refreshTimer=setTimeout(()=>{if(s===state)refresh(retries+1);},700);
    }catch(e){if(state===s)say('material-status',e.message);}
  }
  function input(type,label){const n=document.createElement('input');n.type=type;n.setAttribute('aria-label',label);return n;}
  function renderField(s,id,f) {
    const layer=$('mat-layer').value;
    const row=document.createElement('div');row.className='mat-field';row.dataset.key=f.key;
    const head=document.createElement('strong');head.textContent=f.label;row.append(head);
    const info=document.createElement('small');info.textContent=f.info || '';row.append(info);
    const controls=document.createElement('div');controls.className='mat-values';row.append(controls);
    let current=f.value;
    function commit(value){
      if(state!==s)return;
      current=value;
      queue(async()=>{
        try{
          const isolated=await call('set',{group:id,key:f.key,value,layer});
          if(isolated && state===s && pane==='materials' && $('mat-layer').value===layer){
            const version=listVersion,updated=await call('list',{node:s.selectedNode,layer});
            if(state===s && version===listVersion && select.value===id){
              s.groups=updated.groups;configureMaterials(s,s.groups);renderUsage(s,s.choices.find(g=>g.id===id));
            }
          }
        }
        catch(e){if(state===s && id===select.value)await showFields();throw e;}
        if(state!==s)return;
        s.config=await call('config');
        if(state===s)say('material-status','已应用 · '+f.label);
      },'material-status');
    }
    if(f.kind==='readonly'){controls.textContent=f.value;return row;}
    if(f.kind==='select'){
      const sel=document.createElement('select');sel.setAttribute('aria-label',f.label);
      for(const [k,v] of f.options)sel.add(new Option(v,k));
      sel.value=f.value;sel.onchange=()=>commit(sel.value);controls.append(sel);return row;
    }
    if(f.kind==='color'){
      const tile=input('color',f.label),code=input('text',f.label+'颜色值');
      tile.value=code.value=f.value;code.maxLength=7;
      tile.oninput=()=>{code.value=tile.value;commit(tile.value);};
      code.onchange=()=>{if(/^#[0-9a-f]{6}$/i.test(code.value))tile.value=code.value;commit(code.value);};
      controls.append(tile,code);return row;
    }
    const values=f.kind==='vector'?f.value:[f.value],numbers=[];
    let range=null,picker=null;
    const hex=v=>'#'+v.slice(0,3).map(n=>{
      const clamped=Math.max(0,Math.min(1,n));
      return Math.round((f.linear?Math.sqrt(clamped):clamped)*255).toString(16).padStart(2,'0');
    }).join('');
    for(const [index,v] of values.entries()){
      const n=input('number',f.label+(values.length>1?' '+(index+1):''));n.value=String(v);
      n.step=f.integer?'1':String(f.range?.[2] || 'any');
      if(f.range){n.min=f.range[0];n.max=f.range[1];}
      n.onchange=()=>{
        if(!n.checkValidity() || !Number.isFinite(n.valueAsNumber)){n.reportValidity();return;}
        const value=values.length>1?numbers.map(x=>x.valueAsNumber):n.valueAsNumber;
        if(range)range.value=n.value;if(picker)picker.value=hex(value);commit(value);
      };
      numbers.push(n);controls.append(n);
    }
    if(f.color){
      picker=input('color',f.label+' RGB');picker.value=hex(values);
      picker.oninput=()=>{const rgb=picker.value.match(/\w\w/g).map(h=>{const n=parseInt(h,16)/255;return f.linear?n*n:n;});
        rgb.forEach((v,i)=>numbers[i].value=String(v));commit([...rgb,...current.slice(3)]);};controls.prepend(picker);
    }
    if(f.range && f.kind==='number' && f.range[1]-f.range[0]<=10000){
      range=input('range',f.label+' 滑杆');range.min=f.range[0];range.max=f.range[1];
      range.step=f.range[2] || (f.integer?1:.01);range.value=f.value;
      range.oninput=()=>{numbers[0].value=range.value;commit(range.valueAsNumber);};row.append(range);
    }
    return row;
  }
  async function showFields(){
    const id=select.value,s=state,version=++fieldVersion;
    const host=$('material-fields');host.replaceChildren();
    const choice=s?.choices?.find(g=>g.id===id);select.title=choice?.label||'';
    say('material-info',choice?choice.info+(choice.owner?' · 仅修改此对象的此材质槽':''):'');
    renderUsage(s,choice);
    if(!id)return;
    try {
      const fields=await call('fields',{group:id});
      if(state!==s || version!==fieldVersion)return;
      if(s.engine==='cocos'){
        const passes=new Map();
        for(const f of fields){
          if(!passes.has(f.i)){
            const section=document.createElement('details'),summary=document.createElement('summary');
            summary.textContent='Pass '+(f.i+1);section.open=!passes.size;
            section.append(summary);passes.set(f.i,section);host.append(section);
          }
          passes.get(f.i).append(renderField(s,id,f));
        }
      } else host.replaceChildren(...fields.map(f=>renderField(s,id,f)));
    }catch(e){if(state===s)say('material-status',e.message);}
  }
  if(!lite){
    select.onchange=showFields;
    for(const [button,one] of [['mat-reset',true],['mat-reset-all',false]])$(button).onclick=()=>{
      const group=one?select.value:undefined;
      queue(async s=>{await call('reset',{group});s.config=await call('config');if(s===state){await refresh();say('material-status','已恢复材质');}},'material-status');
    };
  }
  const storageKey=s=>'review.materials.v1/'+s.name+'/'+s.engine;
  async function importConfig(s,config){
    await call('import',{config});s.config=await call('config');
    if(s===state){await refresh();say('material-status','已载入材质配置');}
  }
  if(!lite){
    action('mat-save',async s=>{const config=await call('config');localStorage.setItem(storageKey(s),JSON.stringify(config));say('material-status','材质配置已保存到本机');},'material-status');
    action('mat-load',async s=>{const data=localStorage.getItem(storageKey(s));if(!data)throw Error('本机尚未保存此试玩的材质配置');await importConfig(s,JSON.parse(data));},'material-status');
    action('mat-export',async s=>download(title(s)+'-材质.json',JSON.stringify(await call('config'),null,2),'application/json'),'material-status');
    $('mat-import').onclick=()=>$('mat-file').click();
  }
  function fileChange(id,fn,where){
    $(id).onchange=e=>{const file=e.target.files[0];e.target.value='';if(file)queue(s=>fn(s,file),where);};
  }
  if(!lite)fileChange('mat-file',async(s,f)=>importConfig(s,JSON.parse(await f.text())),'material-status');
  const payload=url=>Uint8Array.from(atob(url.split(',')[1]),c=>c.charCodeAt(0));
  function clipboardBlob(source,mime){
    return createImageBitmap(source).then(bitmap=>{const canvas=document.createElement('canvas');
      canvas.width=bitmap.width;canvas.height=bitmap.height;canvas.getContext('2d').drawImage(bitmap,0,0);bitmap.close();
      return new Promise((ok,fail)=>canvas.toBlob(b=>b?.type===mime?ok(b):fail(Error('浏览器无法编码 '+mime)),mime));});
  }
  async function discoverModels(s){
    if(lite || !s.ready || s.adapter!=='cocos' || s.workspace.models.length || pane!=='assets')return;
    const serial=++s.modelRequest;
    try{
      const models=await call('sceneModels');
      if(state===s && serial===s.modelRequest){s.sceneModels=models;renderAssets();}
    }catch(e){if(state===s && serial===s.modelRequest && pane==='assets')say('asset-status',e.message);}
  }
  function renderAssets(msg) {
    if(!state)return;
    const s=state,w=s.workspace;
    say('asset-status',msg || (w.items.length?'已读取 '+w.items.length+' 项 · 已替换 '+w.staged.size+' 项 · '+(w.pending()?'等待应用':'与预览一致'):'此 HTML 没有可识别的内嵌图片或音频。'));
    $('asset-apply').disabled=!w.pending();$('asset-reset').disabled=!w.staged.size;
    $('asset-write').hidden=!w.directory;
    for(const id of ['asset-bind','asset-import','asset-zip'])$(id).disabled=!w.items.length;
    if(pane!=='assets')return;
    showResourceCards(w,$('asset-search').value,{
      models:w.models.length?w.models:s.sceneModels,
      editModel(owner){
        if(lite)return;
        s.scope=owner.node;chooseNode(owner.node);$('mat-layer').value='material';setPane('materials');
      },
      replace(a){const f=$('asset-file');f.accept=a.mime;f.dataset.index=a.i;f.click();},
      drop(a,file){queue(async()=>{await w.stageFile(a.i,new Uint8Array(await file.arrayBuffer()));if(state===s)renderAssets();},'asset-status');},
      restore(a){queue(()=>{w.restore(a.i);renderAssets();},'asset-status');},
      save(a){download(a.path.at(-1),payload(w.current(a.i)),a.mime);},
      copy(a){queue(async()=>{const blob=new Blob([payload(w.current(a.i))],{type:a.mime});
        await navigator.clipboard.write([new ClipboardItem({'image/png':clipboardBlob(blob,'image/png')})]);say('asset-status','已复制 '+a.name);},'asset-status');},
      paste(a){queue(async()=>{for(const item of await navigator.clipboard.read()){
        const type=item.types.find(t=>t===a.mime)||item.types.find(t=>t.startsWith('image/'));if(!type)continue;
        const source=await item.getType(type),blob=type===a.mime?source:await clipboardBlob(source,a.mime);
        await w.stageFile(a.i,new Uint8Array(await blob.arrayBuffer()));renderAssets();return;
      }throw Error('剪贴板中没有可用图片');},'asset-status');}
    });
  }
  $('workspace-name').onchange=e=>state?.workspace.setName(e.target.value);
  $('asset-search').oninput=()=>renderAssets();
  action('asset-reset',s=>{s.workspace.staged.clear();renderAssets();},'asset-status');
  action('shell-reload',restart);
  fileChange('asset-file',async(s,f)=>{await s.workspace.stageFile(+$('asset-file').dataset.index,new Uint8Array(await f.arrayBuffer()));if(state===s)renderAssets();},'asset-status');
  action('asset-zip',async s=>download(s.workspace.folder+'.zip',await s.workspace.zip(),'application/zip'),'asset-status');
  $('asset-import').onclick=()=>$('workspace-file').click();
  fileChange('workspace-file',async(s,f)=>{
    const result=await s.workspace.importZip(new Uint8Array(await f.arrayBuffer()));
    if(state===s)renderAssets(result.missing?'已替换 '+result.replaced+' 项 · ZIP 未包含 '+result.missing+' 个文件，已保留对应资源':undefined);
  },'asset-status');
  action('asset-bind',async s=>{await s.workspace.bind();if(state===s)renderAssets('已绑定 '+s.workspace.directory.name+' · 已替换 '+s.workspace.staged.size+' 项');},'asset-status');
  action('asset-refresh',async s=>{if(s.workspace.directory)await s.workspace.refresh();else await s.workspace.ready;if(state===s){renderAssets();await discoverModels(s);}},'asset-status');
  action('asset-write',async s=>{const count=await s.workspace.writeDir();if(state===s)renderAssets('已写回 '+count+' 个文件 · '+s.workspace.directory.name);},'asset-status');
  action('asset-apply',async s=>{
    const w=s.workspace,changes=new Map(w.staged);
    const html=renderedGame(s,changes);
    if(!lite)record('asset',{text:'应用换皮资产 · '+changes.size+' 项'});
    w.commit(changes);
    await reload(html,s.name,{workspace:w,config:s.config,params:s.params,sequence:s.sequence});
  },'asset-status');
  action('export-game',async s=>{
    if(s.workspace.pending())throw Error('请先在换皮资产页应用待预览的修改');
    const html=renderedGame(s);
    download(title(s)+'-已调节.html',html,'text/html;charset=utf-8');
  });
  const materialInputs=lite?[]:['material-refresh','mat-reset','mat-reset-all','mat-save','mat-load','mat-export','mat-import','material-group'];
  const sourceInputs=['export-game','workspace-name','shell-reload','asset-refresh','asset-search','model-search'];
  for(const id of [...materialInputs,...sourceInputs,'asset-bind','asset-zip','asset-import'])$(id).disabled=true;
  if(!lite)say('material-status','请先导入试玩');
  say('asset-status','请先导入试玩');
  return {
    selectNode(node){
      if(!state)return;
      const old=state.selectedNode;state.selectedNode=node?.id;state.selectedPath=node?.path;
      if(!node && state.scope===old)state.scope='';
      if(node && $('mat-layer').value!=='shader')state.scope=node.id;
      if(pane==='materials')refresh();
    },
    open(html,name,existing){
      clearTimeout(refreshTimer);++listVersion;++fieldVersion;
      state={name,workspace:existing?.workspace || window.reviewAssets.create(html,name,existing?.entry),config:existing?.config || null,
        params:existing?.params || Object.create(null),sequence:existing?.sequence || {tail:Promise.resolve()},
        ready:false,groups:[],sceneModels:[],modelRequest:0};
      parameters.reset(Boolean(existing?.workspace));
      for(const id of sourceInputs)$(id).disabled=false;
      if(!lite){
        $('mat-layer').value='material';$('mat-layer-label').hidden=true;
        for(const id of materialInputs)$(id).disabled=true;
        select.replaceChildren();$('material-fields').replaceChildren();
        $('material-usage').hidden=true;$('material-object-label').hidden=true;
        say('material-info','');say('material-status','等待试玩载入');
      }
      $('model-search').value='';$('asset-search').value='';
      const opened=state;$('workspace-name').value=state.workspace.folder.replace(/-assets$/,'');renderAssets();state.workspace.ready.then(()=>{if(state===opened)renderAssets();});
    },
    paramsChanged(){parameters.schedule();},
    ready(adapter){
      if(!state)return;
      state.ready=true;state.adapter=adapter;
      if(!lite)$('material-refresh').disabled=false;
      if(pane==='materials')refresh();
      if(pane==='params')parameters.schedule();
      if(pane==='assets')discoverModels(state);
    }
  };
};
