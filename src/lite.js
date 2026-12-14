// The lite host collects only annotations deliberately made by the reviewer.
(() => {
  'use strict';
  const $=id=>document.getElementById(id);
  const pack=window.reviewPackage, channel='playable-review-v1';
  const runtime=new TextDecoder().decode(Uint8Array.from(atob(pack.runtimeBase64),c=>c.charCodeAt(0)));
  const viewport=window.createReviewViewport(()=>{});
  const uid=()=>crypto.randomUUID?.() || Date.now().toString(36)+'-'+Math.random().toString(36).slice(2);
  const pending=new Map();
  let iframe,session,paused=false,timer;
  function toast(text) {
    clearTimeout(timer);
    $('toast').textContent=text;
    $('toast').hidden=false;
    timer=setTimeout(()=>{$('toast').hidden=true;},3800);
  }
  function post(type,payload) {
    iframe?.contentWindow?.postMessage({channel,session,type,payload},'*');
  }
  function request(type,data) {
    const requestId=uid();
    return new Promise((resolve,reject)=>{
      const timeout=setTimeout(()=>{
        pending.delete(requestId);
        reject(Error('读取参数超时，请重新读取'));
      },5000);
      pending.set(requestId,{resolve,reject,timeout});
      post(type,{...data,requestId});
    });
  }
  const review=window.createLiteReview({uid,toast,request,pause:()=>post('mode',{paused:true})});
  const workbench=window.reviewWorkbench({request,toast,reload:(html,name,existing)=>open(html,name,existing)});
  function setPlayback(stopped,ms) {
    paused=stopped;
    $('status-label').textContent=paused?'已暂停':'运行中';
    $('status-dot').dataset.state=paused?'paused':'on';
    $('pause-button').disabled=false;
    $('pause-button').firstElementChild.textContent=paused?'▶':'Ⅱ';
    $('pause-label').textContent=paused?'继续':'暂停';
    iframe.inert=paused;
    review.playback(paused,ms);
  }
  let loadTicket=0;
  async function open(html,name,existing) {
    if(!/<[a-z][\s\S]*>/i.test(html))throw Error('请选择包含 HTML 标记的单文件试玩');
    const id=uid(),doc=window.reviewSource.prepare(html,id,runtime);
    const reload=!!existing?.workspace;
    if(!review.beforeLoad(reload))return;
    const ticket=++loadTicket;
    await review.settle();
    if(ticket!==loadTicket)return;
    for(const req of pending.values()) {
      clearTimeout(req.timeout);
      req.reject(Error('已切换试玩'));
    }
    pending.clear();
    drop.reset();
    iframe?.remove();
    session=id;
    review.open(id,name,html,reload);
    workbench.open(html,name,existing);
    $('file-name').textContent=name;
    $('file-name').title=name;
    $('status-label').textContent='正在载入';
    $('status-dot').removeAttribute('data-state');
    $('pause-button').disabled=true;
    $('pause-label').textContent='暂停';
    $('pause-button').firstElementChild.textContent='Ⅱ';
    $('stage-empty').hidden=true;
    $('frame-wrap').hidden=false;
    viewport.render();
    iframe=document.createElement('iframe');
    iframe.id='game-frame';
    iframe.title=name+' · 试玩画面';
    iframe.setAttribute('sandbox','allow-scripts allow-pointer-lock');
    iframe.setAttribute('allow','autoplay');
    iframe.srcdoc=doc;
    $('frame-wrap').insertBefore(iframe,$('brush-layer'));
  }
  const importFile=window.createPlayableImporter((bytes,name,kind,existing)=>{
    return open(new TextDecoder().decode(bytes),name,existing);
  },toast);
  const drop=window.mountReviewFileDrop(importFile,toast);
  window.addEventListener('message',event=>{
    const m=event.data;
    if(!iframe || event.source!==iframe.contentWindow || m?.channel!==channel || m.session!==session)return;
    const p=m.payload || {};
    switch(m.type) {
      case 'fileDropPort': drop.connect(event.ports[0]);break;
      case 'ready': setPlayback(false);workbench.ready('dom');break;
      case 'mode': setPlayback(!!p.paused,p.elapsedMs);break;
      case 'paramsChanged': workbench.paramsChanged();break;
      case 'capture':
      case 'params':
      case 'error': {
        const req=pending.get(p.requestId);
        if(!req)return;
        pending.delete(p.requestId);clearTimeout(req.timeout);
        if(m.type==='error')req.reject(Error(p.message));
        else req.resolve(p);
      }
    }
  });
  $('skill-guide-button').onclick=()=>$('skill-guide').showModal();
  $('params-title').firstChild.textContent='可调参数 ';
  $('import-button').onclick=$('stage-import').onclick=()=>$('file-input').click();
  $('file-input').onchange=e=>{
    const file=e.target.files[0];
    e.target.value='';
    importFile(file);
  };
  $('try-example').onclick=()=>{
    const game=Uint8Array.from(atob('{{PRACTICE_HTML}}'),c=>c.charCodeAt(0));
    importFile(new File([game],'补给练习.html',{type:'text/html'}));
  };
  $('pause-button').onclick=()=>{
    if(paused)review.close();
    post('mode',{paused:!paused});
  };
  $('group-image').open=true;
  new ResizeObserver(viewport.render).observe($('stage-well'));
})();
