((web)=>{
  'use strict';
  web.uiLayer = function(cc, ctx, canvas) {
    if (!ctx.canvasRoot) return {frame() {}};
    const camera=ctx.uiCamera, root=ctx.canvasRoot;
    if (!camera) throw Error('Canvas 缺少界面相机');
    const surface=document.createElement('canvas');
    surface.id='floating-ui';
    document.getElementById('hud').appendChild(surface);
    const g=surface.getContext('2d');
    const boxes=new Map();
    let scale=1, pressed=null;
    const color = c => c ? 'rgba('+[c.r,c.g,c.b,c.a/255].join(',')+')' : 'white';
    function dimensions(node) {
      const t=node.getComponent(cc.UITransform);
      const p=camera.worldToScreen(node.worldPosition), s=node.worldScale;
      const w=t.width*s.x*scale,h=t.height*s.y*scale;
      return {x:p.x-w*t.anchorX,y:surface.height-p.y-h*(1-t.anchorY),w,h};
    }
    function button(e) {
      if (cc.director.isPaused()) return null;
      const p=e.getLocation();
      for (const [b,rect] of boxes) {
        const {x,y,w,h}=rect;
        if (b.enabledInHierarchy && b.interactable && p.x>=x && p.x<=x+w &&
            surface.height-p.y>=y && surface.height-p.y<=y+h) return b;
      }
      return null;
    }
    const events=cc.Input.EventType;
    cc.input.on(events.TOUCH_START,e=>{
      const b=button(e);
      if (b) pressed={key:e.getID(),b};
    });
    cc.input.on(events.TOUCH_CANCEL,()=>{pressed=null;});
    cc.input.on(events.TOUCH_END,e=>{
      if (!pressed || pressed.key!==e.getID()) return;
      const b=pressed.b;
      pressed=null;
      if (button(e)===b) b.node.emit(cc.Button.EventType.CLICK,b);
    });
    function frame() {
      const w=canvas.width,h=canvas.height;
      if (surface.width!==w || surface.height!==h) { surface.width=w;surface.height=h; }
      const size=cc.view.getVisibleSize();
      if (!size.width || !size.height) return;
      const t=root.getComponent(cc.UITransform);
      t.setContentSize(size.width,size.height);
      root.setPosition(size.width/2,size.height/2,0);
      for (const widget of ctx.widgets) if(widget.enabledInHierarchy) widget.updateAlignment();
      camera.orthoHeight=size.height/2;
      if (camera.camera.width!==w || camera.camera.height!==h) camera.camera.resize(w,h);
      camera.camera.update(true);
      scale=h/size.height;
      boxes.clear();
      for (const b of ctx.buttons) if (b.enabledInHierarchy) boxes.set(b,dimensions(b.node));
      g.clearRect(0,0,w,h);
      for (const element of ctx.elements) {
        if (!element.enabledInHierarchy) continue;
        const node=element.node, {x,y,w,h}=dimensions(node);
        const spec=element.spec;
        g.save();
        g.translate(x+w/2,y+h/2);
        const r=node.worldRotation;
        g.rotate(-Math.atan2(2*(r.w*r.z+r.x*r.y),1-2*(r.y*r.y+r.z*r.z)));
        const btn=node.getComponent(ctx.local.Button);
        if (btn && !btn.interactable) g.globalAlpha=.58;
        if (btn && pressed?.b===btn) g.scale(spec._zoomScale||.95,spec._zoomScale||.95);
        g.fillStyle=color(spec._color);
        if (element instanceof ctx.local.Label) {
          const font=element.fontSize*node.worldScale.y*scale;
          g.font=(spec._isBold?'700 ':'')+font+'px "'+(spec._fontFamily||'Arial')+'","Microsoft YaHei",sans-serif';
          const align=spec._horizontalAlign??1;
          g.textAlign=['left','center','right'][align];
          g.textBaseline='middle';
          g.fillText(element.string,(align-1)*w/2,0,w);
        } else {
          g.beginPath();
          if(g.roundRect) g.roundRect(-w/2,-h/2,w,h,Math.min(h*.3,14*scale));
          else g.rect(-w/2,-h/2,w,h);
          g.fill();
        }
        g.restore();
      }
    }
    return {frame};
  };
})(window.CocosWeb);
