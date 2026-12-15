"""Exercise WebGL2 capture paths independently from the editor's camera and picking tests."""

import json
from pathlib import Path

from playwright.sync_api import sync_playwright

MODULE = Path(__file__).resolve().parents[2] / 'src/runtime/adapters/instance-capture.js'
SETUP = """async code => {
    const url = URL.createObjectURL(new Blob([code], {type:'text/javascript'}));
    try {
        const {observeInstances} = await import(url);
        window.observed = observeInstances();
    } finally {
        URL.revokeObjectURL(url);
    }
}"""

# Reuse a single streaming buffer for two consecutive draws, updating the
# subrange between them. Distinct values must survive through every compositor.
DRAW = """kind => {
    const target = document.querySelector('canvas');
    const source = kind === 'direct' ? target
      : kind === 'detached' ? document.createElement('canvas') : new OffscreenCanvas(230,345);
    if (kind === 'detached') { source.width = 230; source.height = 345; }
    const gl = source.getContext('webgl2');
    let reads = 0;
    const read = gl.getBufferSubData.bind(gl);
    gl.getBufferSubData = (...args) => { reads++; return read(...args); };
    const program = gl.createProgram();
    function make(type, src) {
        const shader = gl.createShader(type);
        gl.shaderSource(shader,src);
        gl.compileShader(shader);
        gl.attachShader(program,shader);
        gl.deleteShader(shader);
    }
    make(gl.VERTEX_SHADER,`#version 300 es
        layout(location=3) in vec3 vert;
        layout(location=5) in vec4 pixel;
        uniform mat4 proj;
        void main(){gl_Position=proj*vec4(vert+pixel.xyz,1.);}`);
    make(gl.FRAGMENT_SHADER,`#version 300 es
        precision mediump float;
        uniform float ink;
        out vec4 color;
        void main(){color=vec4(ink,1,1,1);}`);
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program,gl.LINK_STATUS)) throw Error(gl.getProgramInfoLog(program));
    gl.useProgram(program);
    gl.uniformMatrix4fv(gl.getUniformLocation(program,'proj'),false,[1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1]);
    gl.enable(gl.DEPTH_TEST);
    const orig = gl.createBuffer();
    gl.bindBuffer(gl.COPY_READ_BUFFER,orig);
    const vao = gl.createVertexArray();
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER,gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER,new Float32Array([-.2,-.2,0,.2,-.2,0,0,.2,0]),gl.STATIC_DRAW);
    gl.vertexAttribPointer(3,3,gl.FLOAT,false,0,0);
    gl.enableVertexAttribArray(3);
    gl.bindBuffer(gl.ARRAY_BUFFER,gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER,32,gl.DYNAMIC_DRAW);
    gl.vertexAttribPointer(5,4,gl.FLOAT,false,0,0);
    gl.enableVertexAttribArray(5);
    gl.vertexAttribDivisor(5,1);
    gl.clear(gl.COLOR_BUFFER_BIT|gl.DEPTH_BUFFER_BIT);
    const ink = gl.getUniformLocation(program,'ink');
    for (let i=0; i<2; i++) {
        gl.uniform1f(ink,i);
        gl.bufferSubData(gl.ARRAY_BUFFER,0,new Float32Array([999,i,0,0,1,i+1,0,0,1,999]),1,8);
        gl.drawArraysInstanced(gl.TRIANGLES,0,3,2);
    }
    if (kind === 'bitmaprenderer') {
        target.getContext('bitmaprenderer').transferFromImageBitmap(source.transferToImageBitmap());
    } else if (kind !== 'direct') {
        const two = target.getContext('2d');
        two.setTransform(1.25,0,0,.75,5,8);
        if (kind === 'nested') {
            const mid = new OffscreenCanvas(source.width*2,source.height*2);
            mid.getContext('2d').drawImage(source,0,0,source.width*2,source.height*2);
            two.drawImage(mid,20,30,200,200,40,95,150,200);
        } else {
            const image = kind === 'bitmap' ? source.transferToImageBitmap() : source;
            two.drawImage(image,10,15,100,100,40,95,150,200);
            if (kind === 'bitmap') image.close();
        }
    }
    window.verify = () => {
        const observedCanvas = observed();
        if (observedCanvas?.canvas !== target) throw Error('Missing final display canvas');
        const before = reads;
        const snap = observedCanvas.snapshot();
        const {a,b,c,d,e,f} = snap.matrix;
        return {
            size:[snap.width,snap.height], matrix:[a,b,c,d,e,f], readsBeforePause:before,
            restored:gl.getParameter(gl.COPY_READ_BUFFER_BINDING)===orig
              && gl.getParameter(gl.VERTEX_ARRAY_BINDING)===vao,
            error:gl.getError(),
            values:snap.batches.map(batch => [
                new Float32Array(batch.attributes.find(attr => attr.location === 5).data.buffer)[0],
                batch.uniforms.find(u => u.name === 'ink').value,
                batch.instances,
            ])
        };
    };
}"""


def verify(browser, code, kind):
    page = browser.new_page(offline=True, viewport={'width': 430, 'height': 690})
    try:
        page.goto('data:text/html,<canvas width=430 height=690></canvas>')
        page.evaluate(SETUP, code)
        page.evaluate(DRAW, kind)
        result = page.evaluate('verify()')
        assert result['values'] == [[0, 0, 2], [1, 1, 2]], (kind, result)
        assert result['error'] == 0 and result['restored'], (kind, result)
        assert result['readsBeforePause'] == 0, (kind, result)
        assert result['size'] == ([430, 690] if kind == 'direct' else [230, 345])
        expected = {
            'direct': [1, 0, 0, 1, 0, 0],
            'bitmaprenderer': [430/230, 0, 0, 2, 0, 0],
        }.get(kind, [1.875, 0, 0, 1.5, 36.25, 56.75])
        assert all(abs(a-b) < 1e-5 for a, b in zip(result['matrix'], expected)), (kind, result)
        return result
    finally:
        page.close()


if __name__ == '__main__':
    with sync_playwright() as pw:
        browser = pw.chromium.launch(channel='chrome', args=['--enable-unsafe-swiftshader'])
        try:
            module = MODULE.read_text(encoding='utf8')
            modes = ['direct', 'detached', 'offscreen', 'nested', 'bitmap', 'bitmaprenderer']
            print(json.dumps({kind: verify(browser, module, kind) for kind in modes}))
        finally:
            browser.close()
