((web) => {
  'use strict';

  // Share the context already created by the engine. The pipeline is the only GL submitter.
  function device(canvas, report) {
    const gl = canvas.getContext('webgl2');
    if (!gl) throw Error('三维场景需要 WebGL 2');
    const resources = [];
    function reset() {
      gl.bindVertexArray(null);
      for (const state of [gl.BLEND, gl.CULL_FACE, gl.SCISSOR_TEST, gl.STENCIL_TEST, gl.POLYGON_OFFSET_FILL])
        gl.disable(state);
      gl.depthMask(true);
      gl.depthFunc(gl.LESS);
      gl.depthRange(0, 1);
      gl.clearDepth(1);
      gl.blendEquation(gl.FUNC_ADD);
      gl.colorMask(true, true, true, true);
      for (let i = 0; i < 4; i++) gl.bindSampler(i, null);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
      gl.vertexAttrib3f(1, 0, 0, 0);
      gl.vertexAttrib2f(2, 0, 0);
      gl.vertexAttrib4f(3, 1, 1, 1, 1);
    }
    reset();
    function make(kind, owner = resources) {
      const obj = gl['create' + kind]();
      if (!obj) throw Error('不能创建 WebGL 资源 ' + kind);
      owner.push(() => gl['delete' + kind](obj));
      return obj;
    }
    function pipeline(vertex, fragment) {
      const p = make('Program');
      function attach(type, source) {
        const shader = gl.createShader(type);
        try {
          gl.shaderSource(shader, '#version 300 es\nprecision highp float;\nprecision highp sampler2DShadow;\n' + source);
          gl.compileShader(shader);
          if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw Error(gl.getShaderInfoLog(shader));
          gl.attachShader(p, shader);
        } finally {
          gl.deleteShader(shader);
        }
      }
      attach(gl.VERTEX_SHADER, vertex);
      attach(gl.FRAGMENT_SHADER, fragment);
      gl.linkProgram(p);
      if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw Error(gl.getProgramInfoLog(p));
      const u = {};
      for (let i = 0; i < gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS); i++) {
        const name = gl.getActiveUniform(p, i).name;
        u[name] = gl.getUniformLocation(p, name);
      }
      return {p, u};
    }
    function texture(unit, tex) {
      gl.activeTexture(gl.TEXTURE0 + unit);
      gl.bindTexture(gl.TEXTURE_2D, tex);
    }
    function tex2d(min, owner) {
      const t = make('Texture', owner);
      texture(0, t);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, min);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      return t;
    }
    function attribute(index, size, type, normalized = false, stride = 0, offset = 0) {
      gl.enableVertexAttribArray(index);
      gl.vertexAttribPointer(index, size, type, normalized, stride, offset);
    }
    function buffer(target, data, usage = gl.STATIC_DRAW) {
      const b = make('Buffer');
      gl.bindBuffer(target, b);
      gl.bufferData(target, data, usage);
      return b;
    }
    function begin(pass, target) {
      gl.useProgram(pass.p);
      gl.bindFramebuffer(gl.FRAMEBUFFER, target.fb);
      gl.viewport(0, 0, target.w, target.h);
      return pass.u;
    }
    function dispose() {
      while (resources.length) resources.pop()();
    }
    return {gl, make, pipeline, texture, tex2d, attribute, buffer, begin, reset, report, dispose};
  }

  function targets(gpu, canvas, render) {
    const {gl, make, tex2d, report} = gpu;
    const floatColor = !!(gl.getExtension('EXT_color_buffer_float') || gl.getExtension('EXT_color_buffer_half_float'));
    const sized = [];
    const rt = {};
    function fbo(w, h, depthOnly = false, withDepth = false) {
      const owner = depthOnly ? undefined : sized;
      const fb = make('Framebuffer', owner), t = tex2d(gl.LINEAR, owner);
      gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
      if (depthOnly) {
        gl.texStorage2D(gl.TEXTURE_2D, 1, gl.DEPTH_COMPONENT24, w, h);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_COMPARE_MODE, gl.COMPARE_REF_TO_TEXTURE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_COMPARE_FUNC, gl.LEQUAL);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, t, 0);
        gl.drawBuffers([gl.NONE]);
        gl.readBuffer(gl.NONE);
      } else {
        gl.texStorage2D(gl.TEXTURE_2D, 1, report.hdr ? gl.RGBA16F : gl.RGBA8, w, h);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t, 0);
        if (withDepth) {
          const z = make('Renderbuffer', owner);
          gl.bindRenderbuffer(gl.RENDERBUFFER, z);
          gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT24, w, h);
          gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, z);
        }
      }
      if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE)
        throw Error('离屏帧缓冲不完整');
      return {fb, t, w, h};
    }
    function dispose() {
      while (sized.length) sized.pop()();
    }
    function resize() {
      const cw = canvas.clientWidth || 1, ch = canvas.clientHeight || 1;
      const ratio = Math.min(2, devicePixelRatio || 1, 1080 / Math.max(cw, ch));
      const w = Math.max(2, Math.round(cw * ratio)), h = Math.max(2, Math.round(ch * ratio));
      if (canvas.width !== w) canvas.width = w;
      if (canvas.height !== h) canvas.height = h;
      const hdr = !!render.hdr && floatColor;
      if (rt.scene?.w === w && rt.scene.h === h && report.hdr === hdr) return;
      dispose();
      report.hdr = hdr;
      report.format = hdr ? 'RGBA16F' : 'RGBA8';
      report.size = [w, h];
      rt.display = {w, h, fb:null};
      rt.scene = fbo(w, h, false, true);
      rt.glows = [2, 4, 8].map(d => fbo(Math.max(1, Math.floor(w/d)), Math.max(1, Math.floor(h/d))));
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    }
    rt.light = fbo(768, 768, true);
    resize();
    return Object.assign(rt, {resize, dispose});
  }

  function postProcess(gpu, targets, render) {
    const {gl, pipeline, texture, begin, report} = gpu;
    const screen=`
      out vec2 uv;
      void main(){
        uv=vec2((gl_VertexID<<1)&2,gl_VertexID&2);
        gl_Position=vec4(uv*2.-1.,0.,1.);
      }`;
    const down=pipeline(screen,`
      uniform sampler2D source;
      uniform float threshold;
      in vec2 uv;
      out vec4 color;
      void main(){
        vec2 s=vec2(.68)/vec2(textureSize(source,0));
        vec3 b=(texture(source,uv+s).rgb+texture(source,uv-s).rgb+
                texture(source,uv+vec2(-s.x,s.y)).rgb+texture(source,uv+vec2(s.x,-s.y)).rgb)*.25;
        float br=max(max(b.r,b.g),b.b);
        float soft=clamp(br-threshold+.28,0.,.56);
        float gain=threshold>0.?max(soft*soft/1.12,br-threshold)/max(br,.0001):1.;
        color=vec4(b*gain,1.);
      }`);
    const finish=pipeline(screen,`
      uniform sampler2D source,nearGlow,midGlow,farGlow;
      uniform float exposure,bloom;
      uniform bool fxaa;
      in vec2 uv;
      out vec4 color;
      float luma(vec3 c){return dot(c,vec3(.299,.587,.114));}
      vec3 antialias(){
        vec2 px=1./vec2(textureSize(source,0));
        vec3 center=texture(source,uv).rgb;
        float nw=luma(texture(source,uv+vec2(-1,1)*px).rgb);
        float ne=luma(texture(source,uv+px).rgb);
        float sw=luma(texture(source,uv-px).rgb);
        float se=luma(texture(source,uv+vec2(1,-1)*px).rgb);
        float lo=min(luma(center),min(min(nw,ne),min(sw,se)));
        float hi=max(luma(center),max(max(nw,ne),max(sw,se)));
        if(hi-lo<max(.042,hi*.16)) return center;
        vec2 dir=vec2(sw+se-nw-ne,nw+sw-ne-se);
        float den=min(abs(dir.x),abs(dir.y))+max((nw+ne+sw+se)*.032,.008);
        dir=clamp(dir/den,vec2(-6),vec2(6))*px;
        vec3 a=.5*(texture(source,uv-dir/6.).rgb+texture(source,uv+dir/6.).rgb);
        vec3 b=a*.5+.25*(texture(source,uv-dir*.5).rgb+texture(source,uv+dir*.5).rgb);
        return (luma(b)<lo || luma(b)>hi)?a:b;
      }
      vec3 wide(sampler2D src){
        vec2 s=.95/vec2(textureSize(src,0));
        return (texture(src,uv+s).rgb+texture(src,uv-s).rgb+
          texture(src,uv+vec2(s.x,-s.y)).rgb+texture(src,uv+vec2(-s.x,s.y)).rgb)*.25;
      }
      void main(){
        vec3 glow=texture(nearGlow,uv).rgb*.22+wide(midGlow)*.36+wide(farGlow)*.52;
        vec3 c=((fxaa?antialias():texture(source,uv).rgb)+glow*bloom)*exposure*.8;
        c=clamp(c*(2.51*c+.03)/(c*(2.43*c+.59)+.14),0.,1.);
        c=mix(vec3(luma(c)),c,1.05);

        color=vec4(pow(max(c,vec3(0)),vec3(1./2.2)),1.);
      }`);
    function full() {
      gl.bindVertexArray(null);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      report.draws++;
      report.triangles++;
    }
    return function composite() {
      const {glows, scene, display} = targets;
      if (render.bloom > 0) {
        for (let i = 0; i < glows.length; i++) {
          const u = begin(down, glows[i]);
          gl.uniform1f(u.threshold, i ? 0 : render.threshold);
          texture(0, i ? glows[i - 1].t : scene.t);
          full();
        }
      }
      const out = begin(finish, display);
      texture(0, scene.t);
      for (let i = 0; i < 3; i++) texture(i + 1, glows[i].t);
      gl.uniform1i(out.nearGlow, 1);
      gl.uniform1i(out.midGlow, 2);
      gl.uniform1i(out.farGlow, 3);
      gl.uniform1i(out.fxaa, render.fxaa);
      gl.uniform1f(out.exposure, render.exposure);
      gl.uniform1f(out.bloom, render.bloom);
      full();
    };
  }

  // One model per mesh node for picking. Combine opaque draws sharing geometry,
  // paint and shadow policy. Transparent parts stay in back-to-front order.
  function submissions(cc, geometry, materials, gpu) {
    const {gl, buffer, attribute, report} = gpu;
    const opaque = [], transparent = [];
    const scratch = new Float32Array(16);
    const stream = buffer(gl.ARRAY_BUFFER, 0, gl.DYNAMIC_DRAW);
    let data = new Float32Array(16 * 32);

    function collect(view) {
      const grouped = new Map();
      opaque.length = transparent.length = report.activeModels = 0;
      let dirty = false, count = 0;
      for (const [root, object] of geometry.objects) {
        if (!cc.isValid(root)) {
          geometry.detach(root);
          dirty = true;
          continue;
        }
        for (const surface of object.surfaces) {
          const {component, matrix, parts} = surface;
          const model = component.model;
          const active = !!(model?.enabled && component.enabledInHierarchy);
          if (surface.active !== active) dirty = true;
          surface.active = active;
          if (!active) continue;
          ++report.activeModels;
          cc.Mat4.toArray(scratch, model.transform.worldMatrix);
          for (let i = 0; i < 16; i++) {
            if (scratch[i] === matrix[i]) continue;
            matrix.set(scratch);
            model.updateWorldBound();
            dirty = true;
            break;
          }
          for (let slot = 0; slot < parts.length; slot++) {
            const part = parts[slot];
            const override = Array.isArray(object.override) ? object.override[part.slot ?? slot] : object.override;
            const paint = override ?? part.material;
            const casts = object.castShadow;
            if (paint.blend) {
              const c = model.worldBounds.center;
              const depth = view.m02*c.x + view.m06*c.y + view.m10*c.z;
              transparent.push({part, paint, depth, instances:[matrix]});
            } else {
              if (!grouped.has(part)) grouped.set(part, new Map());
              const variants = grouped.get(part);
              if (!variants.has(paint)) variants.set(paint, []);
              const groups = variants.get(paint);
              const index = Number(casts);
              if (!groups[index]) {
                groups[index] = {part, paint, casts, instances:[]};
                opaque.push(groups[index]);
              }
              groups[index].instances.push(matrix);
            }
            count++;
          }
        }
      }
      transparent.sort((a,b) => a.depth - b.depth);
      if (count * 16 > data.length) data = new Float32Array(count * 32);
      let offset = 0;
      for (const list of [opaque, transparent]) for (const group of list) {
        group.offset = offset * 4;
        for (const matrix of group.instances) {
          data.set(matrix, offset);
          offset += 16;
        }
      }
      if (offset) {
        gl.bindBuffer(gl.ARRAY_BUFFER, stream);
        gl.bufferData(gl.ARRAY_BUFFER, data, gl.DYNAMIC_DRAW, 0, offset);
      }
      report.meshes = count;
      report.batches = opaque.length + transparent.length;
      return dirty;
    }
    function draw(groups, u, shadow = false) {
      const fallback = shadow ? materials.depth : materials.lit;
      let current = fallback;
      gl.bindBuffer(gl.ARRAY_BUFFER, stream);
      for (const {part, paint, instances, offset, casts} of groups) {
        if (shadow && !casts) continue;
        const pass = (shadow ? paint.program?.depth : paint.program?.lit) ?? fallback;
        if (pass !== current) {
          current = pass;
          gl.useProgram(current.p);
          u = current.u;
          if (current !== fallback) materials.bindView(u, shadow);
        }
        gl.bindVertexArray(part.vao);
        for (let i = 0; i < 4; i++) {
          attribute(i + 4, 4, gl.FLOAT, false, 64, offset + i * 16);
          gl.vertexAttribDivisor(i + 4, 1);
        }
        materials.apply(u, paint, shadow);
        if (part.type) gl.drawElementsInstanced(gl.TRIANGLES, part.count, part.type, part.offset, instances.length);
        else gl.drawArraysInstanced(gl.TRIANGLES, 0, part.count, instances.length);
        report.draws++;
        report.triangles += part.count / 3 * instances.length;
      }
      // The next list starts on the same default program as the original pass.
      if (current !== fallback) gl.useProgram(fallback.p);
    }
    return {collect, draw, opaque, transparent};
  }

  web.createRenderer = async function (context) {
    const {cc, canvas, camera, config} = context;
    const render = {hdr:true, bloom:0.7, exposure:1, threshold:1, fxaa:true, shadows:true,
      background:'#b1d9f0', light:[4,9,6], ambient:0.45, ...config.render};
    const report = {frames:0, draws:0, triangles:0, activeModels:0, particles:0, shadowUpdates:0};
    const gpu = device(canvas, report);
    const {gl, begin, texture} = gpu;
    let rt, geometry, effects;
    function dispose() {
      effects?.clear();
      geometry?.dispose();
      rt?.dispose();
      gpu.dispose();
    }
    try {
      const cameraRig = web.createCamera(context);
      const materials = await web.createMaterials(context, gpu);
      geometry = await web.createGeometry(context, gpu, materials);
      effects = web.createEffects(context, gpu);
      rt = targets(gpu, canvas, render);
      const composite = postProcess(gpu, rt, render);
      const batches = submissions(cc, geometry, materials, gpu);
      let shadowDirty = true, background, sun;
      function setRender(patch) {
        Object.assign(render, patch);
        background = web.linearColor(render.background);
        sun = cameraRig.updateLight(render);
        shadowDirty = true;
        rt.resize();
        const {bloom, exposure, fxaa, shadows, threshold} = render;
        Object.assign(report, {bloom, exposure, fxaa, shadows, threshold, passes:[
          ...(shadows ? ['shadowMap'] : []), 'opaque', 'transparent', 'particles',
          ...(bloom > 0 ? ['brightPass', 'bloom4', 'bloom8'] : []), fxaa ? 'FXAA+ACES' : 'ACES'
        ]});
      }
      setRender({});
      function setCamera(patch) {
        cameraRig.setCamera(patch);
        if (patch.target || patch.position) {
          sun = cameraRig.updateLight(render);
          shadowDirty = true;
        }
      }
      function frame(dt = 0) {
        gpu.reset();
        if (canvas.width !== rt.scene.w || canvas.height !== rt.scene.h) rt.resize();
        report.frames++;
        report.draws = report.triangles = 0;
        const view = cameraRig.update(rt.scene.w, rt.scene.h);
        materials.frame?.(view, sun, dt);
        if (batches.collect(camera.camera.matView)) shadowDirty = true;
        gl.enable(gl.DEPTH_TEST);
        if (render.shadows && shadowDirty) {
          const u = begin(materials.depth, rt.light);
          gl.clear(gl.DEPTH_BUFFER_BIT);
          gl.uniformMatrix4fv(u.camera, false, sun.vp);
          batches.draw(batches.opaque, u, true);
          report.shadowUpdates++;
          shadowDirty = false;
        }
        const u = begin(materials.lit, rt.scene);
        gl.clearColor(...background, 1);
        gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
        gl.uniformMatrix4fv(u.camera, false, view.vp);
        gl.uniformMatrix4fv(u.lightVP, false, sun.vp);
        gl.uniform3fv(u.eye, view.eye);
        gl.uniform3fv(u.sun, sun.direction);
        gl.uniform1f(u.ambient, render.ambient);
        gl.uniform1i(u.shadows, render.shadows);
        texture(1, rt.light.t);
        gl.uniform1i(u.shade, 1);
        batches.draw(batches.opaque, u);
        if (batches.transparent.length) {
          gl.enable(gl.BLEND);
          gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
          gl.depthMask(false);
          batches.draw(batches.transparent, u);
          gl.depthMask(true);
          gl.disable(gl.BLEND);
        }
        effects.draw(view, rt.scene, dt);
        gl.disable(gl.DEPTH_TEST);
        composite();
        gl.activeTexture(gl.TEXTURE0);
        gl.useProgram(null);
      }
      return {
        attach(node, options) { shadowDirty = true; return geometry.attach(node, options); },
        detach(node) { geometry.detach(node); shadowDirty = true; },
        setMaterial(node, id) { geometry.setMaterial(node, id); shadowDirty = true; },
        setCamera, setRender, emit:effects.emit, clearEffects:effects.clear,
        frame, resize:rt.resize, stats:() => ({...report}), dispose
      };
    } catch (error) {
      dispose();
      throw error;
    }
  };
})(window.CocosWeb);
