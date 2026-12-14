// Only the parameter bridge and pausable game clock are needed in this sandbox.
(() => {
  'use strict';
  const session = window.__reviewSession;
  delete window.__reviewSession;
  if (typeof session !== 'string' || parent === window) return;
  document.currentScript?.remove();
  const channel='playable-review-v1';
  const send=(type,payload={})=>parent.postMessage({channel,session,type,payload},'*');
  const params=installReviewParams({},()=>send('paramsChanged'));
  const clock=installPlayableClock();
  window.addEventListener('message',async event=>{
    const m=event.data;
    if (!event.isTrusted || event.source!==parent || m?.channel!==channel || m.session!==session) return;
    event.stopImmediatePropagation();
    const p=m.payload || {};
    try {
      if(m.type==='mode') {
        clock.setPaused(!!p.paused);
        send('mode',{paused:clock.paused});
      } else if(m.type==='params') {
        let value;
        if(p.action==='list') value=params.list();
        else if(p.action==='apply') value=await params.apply(p.values || {});
        else throw Error('未知参数操作');
        send('params',{requestId:p.requestId,value});
      }
    } catch(error) {send('error',{requestId:p.requestId,message:error.message});}
  },true);
  document.addEventListener('DOMContentLoaded',()=>send('ready'),{once:true});
})();
