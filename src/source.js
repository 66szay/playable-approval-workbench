// Prepare an in-memory copy. The selected file and its script order stay intact.
window.reviewSource = (() => {
  const virtualBase = 'https://playable.invalid/';
  const manifestBase = "const base = new URL('.', location.href).href;";
  const withBase = "const base = new URL('.', document.baseURI).href;";
  const prologue = /^\uFEFF?(?:(?:\s+)|(?:<!--[\s\S]*?-->)|(?:<!doctype\b[^>]*>))*(?:<html(?:\s[^>]*)?>\s*)?(?:(?:<!--[\s\S]*?-->)\s*)*(?:<head(?:\s[^>]*)?>)?/i;

  function withParams(html, overrides) {
    if (!overrides || !Object.keys(overrides).length) return html;
    // The two adjacent, generated tags hold only edits. An imported game's
    // existing configuration and the serialized defaults in its code stay intact.
    const tags = /<script id="review-params-values" type="application\/json">([^<]*)<\/script><script id="review-params-loader">[\s\S]*?<\/script>/;
    const found = html.match(tags);
    const values = {...(found ? JSON.parse(found[1]) : {}),...overrides};
    const data = JSON.stringify(values).replace(/</g,'\\u003c');
    const code = '('+installReviewParams.toString()+')(JSON.parse(document.getElementById("review-params-values").textContent));';
    const pair = '<script id="review-params-values" type="application/json">'+data+'</'+'script>'+
      '<script id="review-params-loader">'+code.replace(/<\/script/gi,'<\\/script')+'</'+'script>';
    if (found) return html.replace(tags,()=>pair);
    return html.replace(prologue,prefix=>prefix+pair);
  }

  // Some protocol-2 playables report exclusively to top.__PARAMS_BRIDGE__.
  // Redirect that one member access in preview scripts to the frame-local
  // receiver. Keep all other uses of top/parent and the exported source intact.
  function localizeParamReports(html) {
    if (!html.includes('__PARAMS_BRIDGE__')) return html;
    const property = node => node.computed ? node.property?.value : node.property?.name;
    const host = node => node?.type==='Identifier' && ['top','parent'].includes(node.name) ||
      node?.type==='MemberExpression' && ['window','globalThis','self'].includes(node.object?.name) && ['top','parent'].includes(property(node));
    return html.replace(/<!--[\s\S]*?-->|(<script\b(?:[^>"']|"[^"]*"|'[^']*')*>)([\s\S]*?)(<\/script\s*>)/gi,(all,start,code,end)=>{
      if (!start || !code.includes('__PARAMS_BRIDGE__') || !/\b(top|parent)\b/.test(code) ||
          /\btype\s*=\s*["'](?:application\/json|importmap|application\/ld\+json)/i.test(start)) return all;
      let ast;
      try {ast=acorn.parse(code,{ecmaVersion:'latest',sourceType:'script',allowReturnOutsideFunction:true});}
      catch {try {ast=acorn.parse(code,{ecmaVersion:'latest',sourceType:'module'});} catch {return all;}}
      const aliases=new Set(), access=[], stack=[ast];
      const picksHost = node => host(node) || node?.type==='ConditionalExpression' && (host(node.consequent)||host(node.alternate)) ||
        node?.type==='LogicalExpression' && (host(node.left)||host(node.right));
      while (stack.length) {
        const node=stack.pop();
        if(node.type==='VariableDeclarator' && node.id?.type==='Identifier' && picksHost(node.init)) aliases.add(node.id.name);
        if(node.type==='AssignmentExpression' && node.left?.type==='Identifier' && picksHost(node.right)) aliases.add(node.left.name);
        if(node.type==='MemberExpression' && property(node)==='__PARAMS_BRIDGE__') access.push(node.object);
        for (const value of Object.values(node)) {
          if (Array.isArray(value)) {for(const child of value) if(child?.type) stack.push(child);}
          else if (value?.type) stack.push(value);
        }
      }
      for(const receiver of access.filter(n=>host(n)||n.type==='Identifier'&&aliases.has(n.name)).sort((a,b)=>b.start-a.start)) {
        code=code.slice(0,receiver.start)+'window'+code.slice(receiver.end);
      }
      return start+code+end;
    });
  }

  function bootSettings(config) {
    const driver=config.engine==='webgl'
      ? (window.__reviewShaderMaterials ||= createReviewMaterials(window.__reviewShaderCapture ||= captureReviewShaders(),true))
      : (window.__reviewMaterials ||= createReviewMaterials(null));
    if(config.engine==='webgl')driver.prime(config.overrides);
    let timer=0,delay=100,director=null,applied=new Set();
    function applyAvailable() {
      clearTimeout(timer);
      if(config.engine==='cocos' && !director && window.cc?.director){
        director=cc.director;director.on(cc.Director.EVENT_AFTER_SCENE_LAUNCH,()=>{
          applied.clear();delay=100;clearTimeout(timer);timer=setTimeout(applyAvailable,0);
        });
      }
      const list=driver.scan();
      if(config.材质){
        if(list.engine==='project'){driver.apply(config);return;}
      }else{
        for(const [i,r] of config.overrides.entries())if(!applied.has(i) && driver.hasGroup(r.group)){
          driver.set(r.group,r.key,r.value);applied.add(i);
        }
        if(applied.size===config.overrides.length)return;
      }
      delay=Math.min(delay*1.5,4000);timer=setTimeout(applyAvailable,delay);
    }
    window.addEventListener('load',applyAvailable,{once:true});
  }
  function withMaterials(html,config) {
    if(!config)return html;
    if(config.version===2 && config.material && config.shader)return withMaterials(withMaterials(html,config.material),config.shader);
    const safe=JSON.stringify(config).replace(/</g,'\\u003c');
    const preset=/(<script\b[^>]*\bid=["']material-preset["'][^>]*>)[\s\S]*?(<\/script>)/i;
    if(config.材质 && preset.test(html))return html.replace(preset,(_,open,close)=>open+safe+close);
    const gpu=config.engine==='webgl';
    html=html.replace(gpu?/<script id="review-shader-loader">[\s\S]*?<\/script>/i:/<script id="review-material-loader">[\s\S]*?<\/script>/i,'');
    if(!config.材质 && !config.overrides?.length)return html;
    const code=[config.engine==='webgl'?captureReviewShaders.toString():'',createReviewMaterials.toString(),
      '('+bootSettings.toString()+')('+safe+');'].join('\n');
    const tag='<script id="'+(gpu?'review-shader-loader':'review-material-loader')+'">'+code.replace(/<\/script/gi,'<\\/script')+'<'+ '/script>';
    const head=/<head(?:\s[^>]*)?>/i;
    if(head.test(html))return html.replace(head,match=>match+tag);
    return html.replace(/^(\uFEFF?\s*(?:<!doctype\b[^>]*>)?)/i,match=>match+tag);
  }

  // Opaque-origin preview frames cannot use browser storage. Some otherwise
  // offline playables read settings during boot. Give each run its own store.
  function sessionStorageFallback() {
    for (const key of ['localStorage', 'sessionStorage']) {
      try { if (window[key]) continue; } catch { /* sandboxed origin */ }
      const values = new Map();
      const api = {
        get length() { return values.size; },
        key: index => Array.from(values.keys())[Number(index) >>> 0] ?? null,
        getItem: name => values.get(String(name)) ?? null,
        setItem: (name, value) => { values.set(String(name), String(value)); },
        removeItem: name => { values.delete(String(name)); },
        clear: () => values.clear(),
      };
      const store = new Proxy(api, {
        get: (obj, name) => name in obj ? obj[name] : values.get(String(name)),
        set: (obj, name, value) => { values.set(String(name), String(value)); return true; },
        deleteProperty: (obj, name) => { values.delete(String(name)); return true; },
        ownKeys: () => Array.from(values.keys()),
        getOwnPropertyDescriptor: (obj, name) => values.has(name) ? {enumerable: true, configurable: true} : undefined,
      });
      try { Object.defineProperty(window, key, {value: store, configurable: true}); } catch {}
    }
  }

  // Native file drags can enter the sandbox before ever crossing the host page.
  function receivePreviewDrops(session) {
    const {port1, port2} = new MessageChannel();
    const send = port1.postMessage.bind(port1);
    parent.postMessage({channel:'playable-review-v1', session, type:'fileDropPort'}, '*', [port2]);
    for (const type of ['dragenter', 'dragover', 'dragleave', 'drop']) {
      window.addEventListener(type, event => {
        if (!event.isTrusted || !event.dataTransfer?.types.includes('Files')) return;
        event.preventDefault();
        event.stopImmediatePropagation();
        if (type === 'dragenter' || type === 'dragover') {
          event.dataTransfer.dropEffect = 'copy';
          if (type === 'dragenter') send({type:'enter'});
        } else if (type === 'drop') {
          send({type:'drop', files:Array.from(event.dataTransfer.files)});
        } else if (!event.relatedTarget) send({type:'leave'});
      }, true);
    }
  }

  function prepare(html, session, runtime) {
    if (window.prepareSandPreview) html = window.prepareSandPreview(html);
    html = localizeParamReports(html);
    // Our single-file Cocos packer resolves its embedded resource map against a
    // directory. An about:srcdoc URL has no directory, so use the injected base.
    if (html.includes('function localURL(input)') && html.includes('const manifest =')) {
      html = html.replace(manifestBase, withBase);
    }
    const code = '(' + receivePreviewDrops.toString() + ')(' + JSON.stringify(session) + ');\n(' + sessionStorageFallback.toString() + ')();\nwindow.__reviewSession=' +
      JSON.stringify(session) + ';\n' + runtime;
    const policy = "default-src data: blob:; script-src 'unsafe-inline' 'unsafe-eval' blob: data:; " +
      "style-src 'unsafe-inline' blob: data:; connect-src blob: data:; form-action 'none'";
    const tag = '<meta http-equiv="Content-Security-Policy" content="' + policy + '">' +
      '<base href="' + virtualBase + '"><script>' +
      code.replace(/<\/script/gi, '<\\/script') + '<' + '/script>';
    // Only match document prologue markup. Text in JS, comments or templates
    // later in a headless HTML fragment must never determine the insertion point.
    return html.replace(prologue, prefix => prefix + tag);
  }
  return {prepare,withMaterials,withParams};
})();
