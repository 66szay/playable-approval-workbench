((web) => {
  'use strict';

  // Instanced billboards, advanced only by the controller's simulation time.
  web.createEffects = function ({config}, gpu) {
    const {gl, pipeline, make, buffer, attribute, begin, report} = gpu;
    const presets = new Map(Object.entries(config.effects || {}).map(([id, data]) =>
      [id, {...data, rgb:web.linearColor(data.color || '#ffffff')}]));
    const sparks = pipeline(`
      layout(location=0) in vec4 center;
      layout(location=1) in vec4 tint;
      uniform mat4 camera;
      uniform vec3 right,up;
      out vec2 uv;
      flat out vec4 dye;
      void main(){
        uv=vec2((gl_VertexID<<1)&2,gl_VertexID&2)*2.-1.;
        vec3 p=center.xyz+(right*uv.x+up*uv.y)*center.w;
        gl_Position=camera*vec4(p,1.);
        dye=tint;
      }`,`
      in vec2 uv;
      flat in vec4 dye;
      out vec4 color;
      void main(){
        vec2 q=abs(uv);
        float r=dot(q,q);
        if(r>1.) discard;
        float star=1.-smoothstep(.48,.98,q.x+q.y+q.x*q.y*8.);
        float glow=(1.-r)*(1.-r);
        color=vec4((dye.rgb*(star*3.+glow*.68)+vec3(.65)*pow(glow,12.))*dye.a,0.);
      }`);
    const particles = [];
    let data = new Float32Array(8 * 128);
    const vao = make('VertexArray');
    gl.bindVertexArray(vao);
    const stream = buffer(gl.ARRAY_BUFFER, data.byteLength, gl.DYNAMIC_DRAW);
    for (let i = 0; i < 2; ++i) {
      attribute(i, 4, gl.FLOAT, false, 32, i * 16);
      gl.vertexAttribDivisor(i, 1);
    }
    gl.bindVertexArray(null);

    function emit(id, [x, y, z], owner) {
      if (!presets.has(id)) throw Error('未定义粒子特效 ' + id);
      const {count = 24, speed = 3, lifetime = 1, size = 0.1, gravity = 3, rgb} = presets.get(id);
      for (let i = 0; i < count; i++) {
        const angle = i * 2.399963, lift = 0.15 + 0.84 * (i + 0.5) / count;
        const v = speed * (0.55 + ((i * 13) % 19) / 40);
        const horizontal = v * Math.sqrt(1 - lift * lift);
        particles.push({owner, epoch:owner?.epoch, x, y, z, age:0, lifetime, size, gravity, rgb,
          vx:Math.cos(angle) * horizontal, vy:v * lift, vz:Math.sin(angle) * horizontal});
      }
    }

    function draw(camera, target, dt) {
      if (particles.length * 8 > data.length) {
        data = new Float32Array(particles.length * 16);
        gl.bindBuffer(gl.ARRAY_BUFFER, stream);
        gl.bufferData(gl.ARRAY_BUFFER, data.byteLength, gl.DYNAMIC_DRAW);
      }
      let n = 0;
      for (const p of particles) {
        const t = p.age += dt;
        if (p.owner && (p.owner.epoch !== p.epoch || !p.owner.enabledInHierarchy)) continue;
        if (t >= p.lifetime) {
          if (p.owner) p.owner.live--;
          continue;
        }
        const fade = 1 - t / p.lifetime, base = n * 8;
        particles[n++] = p;
        data[base] = p.x + p.vx * t;
        data[base + 1] = p.y + p.vy * t - p.gravity * t * t * 0.5;
        data[base + 2] = p.z + p.vz * t;
        data[base + 3] = p.size * Math.sqrt(fade);
        data.set(p.rgb, base + 4);
        data[base + 7] = fade;
      }
      particles.length = report.particles = n;
      if (n === 0) return;
      const u = begin(sparks, target);
      gl.uniformMatrix4fv(u.camera, false, camera.vp);
      gl.uniform3fv(u.up, camera.up);
      gl.uniform3fv(u.right, camera.right);
      gl.bindVertexArray(vao);
      gl.bindBuffer(gl.ARRAY_BUFFER, stream);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, data, 0, n * 8);
      gl.depthMask(false);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE);
      gl.drawArraysInstanced(gl.TRIANGLES, 0, 3, n);
      gl.disable(gl.BLEND);
      gl.depthMask(true);
      report.draws++;
      report.triangles += n;
    }
    return {emit, draw, clear() { particles.length = report.particles = 0; }};
  };
})(window.CocosWeb);
