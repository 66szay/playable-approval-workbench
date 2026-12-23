(async web => {
  const cc=web.engine, config=web.data.project;
  const canvas=document.getElementById('GameCanvas');
  const asset=id=>{
    const [key,body]=web.data.assets[id].split(',');
    return {mime:key.slice(5,-7),bytes:Uint8Array.from(atob(body), c=>c.charCodeAt(0))};
  };
  config.effects={};
  let active=false, renderer, ui, calls=0;
  cc.rendering.setCustomPipeline('CocosWeb',{
    setup(cameras) {
      if (!active || !cameras.length) return;
      renderer.frame(cc.director.isPaused()?0:Math.min(.08,cc.game.deltaTime));
      ui.frame();
      if (++calls===2) {
        document.body.dataset.ready='true';
        document.getElementById('loading')?.remove();
      }
    }
  });
  cc.game.onPostInfrastructureInitDelegate.add(()=>{
    cc.builtinResMgr.addAsset('default-physics-material',new cc.PhysicsMaterial());
  });
  await cc.game.init({settingsPath:'src/settings.json'});
  const ctx=web.componentTypes(cc,config);
  const {scene,camera,prefabInstances,templates}=web.deserializeScene(cc,config,ctx);
  renderer=ctx.renderer=await web.createRenderer({cc,scene,canvas,camera,config,asset});
  function resize() {
    renderer.resize();
    cc.director.root.resize(canvas.width,canvas.height);
  }
  cc.game.run(()=>{
    cc.director.runSceneImmediate(scene);
    for (const mesh of ctx.meshes) mesh.attach();
    ui=web.uiLayer(cc,ctx,canvas);
    resize();
    window.addEventListener('resize',()=>requestAnimationFrame(resize));
    new ResizeObserver(resize).observe(canvas);
    window.localCocosStatus=()=>({frames:calls,engine:cc.VERSION,pipeline:cc.macro.CUSTOM_PIPELINE_NAME,
      scene:scene.name,classes:ctx.classes.size,prefabs:templates.size,instances:prefabInstances,
      meshes:ctx.meshes.length,emitters:ctx.emitters.length,render:renderer.stats()});
    active=true;
  });
})(window.CocosWeb).catch(e=>{
  console.error(e.stack||e.message);
  const cover=document.getElementById('loading');
  if(cover)cover.textContent='初始化失败 · '+e.message;
  document.body.dataset.failure=String(e);
});
