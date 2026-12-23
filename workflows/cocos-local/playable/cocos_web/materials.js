((web) => {
  'use strict';

  // Config colors are sRGB. Keep all lighting, particle addition and post processing linear.
  web.linearColor = hex => [1, 3, 5].map(i => {
    const v = parseInt(hex.slice(i, i + 2), 16) / 255;
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  });

  web.createMaterials = async function ({asset, config}, gpu) {
    const {gl, tex2d, texture, pipeline} = gpu;
    const names = new Map(), images = new Map();
    const blank = tex2d(gl.LINEAR);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE,
      new Uint8Array([255, 255, 255, 255]));
    const white = {tex:blank, color:[1,1,1,1], emission:[0,0,0], roughness:0.6,
      metallic:0, cutoff:-1, blend:false, unlit:false};

    async function bitmap({bytes, mime}, sampler = {}) {
      const image = await createImageBitmap(new Blob([bytes], {type:mime}),
        {colorSpaceConversion:'none', premultiplyAlpha:'none'});
      try {
        const tex = tex2d(sampler.minFilter ?? gl.LINEAR_MIPMAP_LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, sampler.magFilter ?? gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, sampler.wrapS ?? gl.REPEAT);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, sampler.wrapT ?? gl.REPEAT);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.SRGB8_ALPHA8, gl.RGBA, gl.UNSIGNED_BYTE, image);
        gl.generateMipmap(gl.TEXTURE_2D);
        return tex;
      } finally {
        image.close();
      }
    }
    for (const [id, data] of Object.entries(config.materials || {})) {
      const {texture:key, roughness = 0.6, emission = 0, unlit = false} = data;
      if (key && !images.has(key)) images.set(key, await bitmap(asset(key)));
      const rgb = web.linearColor(data.color ?? '#ffffff');
      names.set(id, {...white, tex:images.get(key) ?? blank, color:[...rgb, 1], roughness,
        unlit, emission:rgb.map(v => v * emission), cutoff:key ? 0.5 : -1});
    }
    function resolve(id) {
      if (id == null) return null;
      if (!names.has(id)) throw Error('未定义材质 ' + id);
      return names.get(id);
    }

    async function fromGLB(doc, slice) {
      const textures = new Map(), paints = [];
      for (const material of doc.materials || []) {
        const pbr = material.pbrMetallicRoughness || {};
        const key = pbr.baseColorTexture?.index;
        if (key != null && !textures.has(key)) {
          const t = doc.textures[key];
          const image = doc.images[t.extensions?.EXT_texture_webp?.source ?? t.source];
          const source = {bytes:slice(image.bufferView), mime:image.mimeType};
          textures.set(key, await bitmap(source, doc.samplers?.[t.sampler]));
        }
        paints.push({...white, tex:textures.get(key) ?? blank, color:pbr.baseColorFactor ?? white.color,
          roughness:pbr.roughnessFactor ?? 1, metallic:pbr.metallicFactor ?? 1,
          emission:material.emissiveFactor ?? white.emission,
          unlit:!!material.extensions?.KHR_materials_unlit,
          cutoff:material.alphaMode === 'MASK' ? material.alphaCutoff ?? 0.5 : -1,
          blend:material.alphaMode === 'BLEND'});
      }
      return paints;
    }

    const vertex = `
      layout(location=0) in vec3 pos;
      layout(location=1) in vec3 normal;
      layout(location=2) in vec2 tex;
      layout(location=3) in vec4 tint;
      layout(location=4) in mat4 world;
      uniform mat4 camera;
      out vec3 wp, wn;
      out vec2 uv;
      out vec4 dye;
      void main(){
        vec4 p=world*vec4(pos,1.);
        gl_Position=camera*p;
        wp=p.xyz;
        wn=transpose(inverse(mat3(world)))*normal;
        uv=tex;
        dye=tint;
      }`;
    const base = `
      uniform sampler2D base;
      uniform vec4 paint;
      uniform float cutoff;
      in vec2 uv;
      in vec4 dye;
      vec4 albedo(){
        vec4 c=texture(base,uv)*paint*dye;
        if(c.a<cutoff) discard;
        return c;
      }`;
    const depth = pipeline(vertex, base + 'void main(){albedo();}');
    const lit = pipeline(vertex, base + `
      in vec3 wp,wn;
      uniform mat4 lightVP;
      uniform sampler2DShadow shade;
      uniform vec3 eye,sun,emission;
      uniform float ambient,roughness,metallic;
      uniform bool shadows,unlit,blend;
      out vec4 color;
      float shadow(float bias) {
        vec3 t=(lightVP*vec4(wp,1.)).xyz*.5+.5-vec3(0.,0.,bias);
        if(any(greaterThan(abs(t-.5),vec3(.495))))return 1.;
        vec2 r=vec2(1.1)/vec2(textureSize(shade,0));
        return .25*(texture(shade,t+vec3( r.x, r.y,0))+
                    texture(shade,t+vec3( r.x,-r.y,0))+
                    texture(shade,t+vec3(-r.x, r.y,0))+
                    texture(shade,t+vec3(-r.x,-r.y,0)));
      }
      void main(){
        vec4 surface=albedo();
        vec3 c=surface.rgb;
        if(!unlit){
          vec3 n=normalize(dot(wn,wn)>1e-8?wn:cross(dFdx(wp),dFdy(wp)));
          vec3 v=normalize(eye-wp);
          float ndl=dot(n,sun);
          float visibility=shadows?shadow(.00065+.0011*(1.-abs(ndl))):1.;
          float lambert=max(ndl*.88+.12,0.)*visibility;
          vec3 hemisphere=mix(vec3(.83,.67,.56),vec3(.94,1.1,1.34),n.y*.5+.5);
          vec3 illumination=ambient*hemisphere+vec3(1.20,1.08,.94)*lambert;
          float rim=pow(1.-clamp(dot(n,v),0.,1.),3.);
          float gloss=1.-roughness;
          float spec=pow(max(0.,dot(normalize(sun+v),n)),mix(6.,136.,gloss*gloss));
          vec3 reflection=mix(vec3(1.),c,metallic);
          c=c*illumination*(1.-.25*metallic)+reflection*(spec*lambert*(.05+gloss*gloss)+
            vec3(.30,.52,.72)*rim*(.09+gloss*.18));
        }
        color=vec4(c+emission,blend?surface.a:1.);
      }`);

    function apply(u, material, shadow) {
      texture(0, material.tex);
      gl.uniform4fv(u.paint, material.color);
      gl.uniform1f(u.cutoff, material.cutoff);
      if (shadow) return;
      gl.uniform3fv(u.emission, material.emission);
      gl.uniform1f(u.roughness, material.roughness);
      gl.uniform1f(u.metallic, material.metallic);
      gl.uniform1i(u.unlit, material.unlit);
      gl.uniform1i(u.blend, material.blend);
    }
    return {white, resolve, fromGLB, depth, lit, apply};
  };
})(window.CocosWeb);
