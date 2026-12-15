"""Exercise WebGL material edits and asset directory writes in offline Chrome."""
import base64
import io
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import zipfile

from PIL import Image
from playwright.sync_api import expect, sync_playwright

from review_test_support import WORKBENCH, live_frame


# The game sets the same uniforms on every frame. The workbench must apply
# overrides at draw time without destroying the values restored by reset.
GPU = r"""<!doctype html>
<canvas id="canvas" width="32" height="32"></canvas>
<script>
const gl = document.querySelector('canvas').getContext('webgl2', {preserveDrawingBuffer:true});
if (!gl) throw Error('WebGL 2 is required');
const p = gl.createProgram();
function attach(type, src) {
  const shader = gl.createShader(type);
  gl.shaderSource(shader, '#version 300 es\n' + src);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw Error(gl.getShaderInfoLog(shader));
  gl.attachShader(p, shader);
}
attach(gl.VERTEX_SHADER, `
  void main() {
    vec2 v = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
    gl_Position = vec4(v * 2. - 1., 0., 1.);
  }`);
attach(gl.FRAGMENT_SHADER, `
  precision highp float;
  uniform vec4 tint;
  uniform mat2 uv;
  uniform int mode;
  uniform float channel[2];
  layout(std140) uniform Palette { float gloss; };
  out vec4 col;
  void main() {
    col = vec4(tint.r * uv[0][0], gloss * float(mode), channel[0] + channel[1], 1.);
  }`);
gl.linkProgram(p);
if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw Error(gl.getProgramInfoLog(p));
gl.useProgram(p);
const buf = gl.createBuffer();
gl.bindBuffer(gl.UNIFORM_BUFFER, buf);
gl.bufferData(gl.UNIFORM_BUFFER, new Float32Array([.7,0,0,0]), gl.STATIC_DRAW);
gl.bindBufferBase(gl.UNIFORM_BUFFER, 0, buf);
gl.uniformBlockBinding(p, gl.getUniformBlockIndex(p, 'Palette'), 0);
function draw() {
  gl.uniform4f(gl.getUniformLocation(p, 'tint'), .5, 1., 1., 1.);
  gl.uniform1i(gl.getUniformLocation(p, 'mode'), 1);
  gl.uniform1fv(gl.getUniformLocation(p, 'channel[0]'), [.03, .07]);
  gl.uniformMatrix2fv(gl.getUniformLocation(p, 'uv'), false, [1.,0.,0.,1.]);
  gl.drawArrays(gl.TRIANGLES, 0, 3);
  requestAnimationFrame(draw);
}
window.pixel = () => {
  const rgba = new Uint8Array(4);
  gl.readPixels(1, 1, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, rgba);
  return Array.from(rgba);
};
draw();
</script>"""


def read_pixel(frame, expected, tolerance=0):
    frame.wait_for_function("""([expected, tolerance]) =>
        window.pixel && pixel().every((c,i) => Math.abs(c - expected[i]) <= tolerance)""",
        arg=[expected, tolerance])
    return frame.evaluate('pixel()')


def download(page, selector, path):
    with page.expect_download() as info:
        page.locator(selector).click()
    info.value.save_as(path)
    return path


def shaders(page, tmp):
    game = tmp / 'gpu.zip'
    with zipfile.ZipFile(game, 'w', compression=zipfile.ZIP_DEFLATED) as archive:
        archive.writestr('playable/gpu.html', GPU)
    page.locator('#file-input').set_input_files(game)
    expect(page.locator('#file-name')).to_have_text('gpu.html')
    frame = live_frame(page)
    before = read_pixel(frame, [128, 179, 26, 255], tolerance=1)
    page.locator('[data-work=materials]').click()
    expect(page.locator('#material-status')).to_contain_text('WebGL')

    def edit(name, count, value, rgba):
        inputs = page.locator(f'.mat-field[data-key="{name}"] input[type=number]')
        expect(inputs).to_have_count(count)
        inputs.first.fill(str(value))
        inputs.first.press('Tab')
        return read_pixel(frame, rgba, tolerance=1)

    edit('tint', 4, .8, [204, 179, 26, 255])
    edit('gloss', 1, 0, [204, 0, 26, 255])
    edit('uv', 4, .5, [102, 0, 26, 255])
    after = edit('channel[1]', 1, .4, [102, 0, 110, 255])

    config = download(page, '#mat-export', tmp / 'materials.json')
    settings = json.loads(config.read_text(encoding='utf-8-sig'))
    assert settings['engine'] == 'webgl'
    assert {row['key'] for row in settings['overrides']} == {'tint', 'gloss', 'uv', 'channel[1]'}

    exported = download(page, '#export-game', tmp / 'gpu-adjusted.html')
    standalone = page.context.new_page()
    try:
        standalone.goto(exported.as_uri())
        reopened = read_pixel(standalone, after)
    finally:
        standalone.close()

    page.locator('#mat-reset-all').click()
    reset = read_pixel(frame, before)
    page.locator('#mat-file').set_input_files(config)
    restored = read_pixel(frame, after)
    return {'before': before, 'after': after, 'exportPixel': reopened,
            'resetPixel': reset, 'importPixel': restored}


def directories(page, tmp):
    def png(color):
        stream = io.BytesIO()
        Image.new('RGB', (20, 20), color).save(stream, 'PNG')
        return stream.getvalue()

    def data_uri(data):
        return 'data:image/png;base64,' + base64.b64encode(data).decode()

    original = data_uri(png('#606060'))
    replacement = png('#219b34')
    external = png('#2349dc')
    game = tmp / '资源样例.html'
    game.write_text(f'<img id="tile" src="{original}">', encoding='utf8')
    page.locator('#file-input').set_input_files(game)
    expect(page.locator('#file-name')).to_have_text(game.name)
    page.locator('[data-work=assets]').click()

    # Only the native picker is stubbed. All reads and writes use a real
    # FileSystemDirectoryHandle within this temporary browser context.
    page.evaluate("""async () => {
        const root = await navigator.storage.getDirectory();
        window.testRoot = await root.getDirectoryHandle('qa', {create:true});
        window.showDirectoryPicker = async () => window.testRoot;
    }""")
    status = page.locator('#asset-status')
    page.locator('#asset-bind').click()
    expect(status).to_contain_text('已绑定')
    page.locator('#group-image summary').click(position={'x': 12, 'y': 12})
    with page.expect_file_chooser() as choose:
        page.locator('#image-cards').get_by_role('button', name='替换', exact=True).click()
    choose.value.set_files({'name': '替换.png', 'mimeType': 'image/png', 'buffer': replacement})
    expect(status).to_contain_text('等待应用')
    page.locator('#asset-write').click()
    expect(status).to_contain_text('已写回 1')
    page.evaluate("""async () => {
        const dir = await testRoot.getDirectoryHandle('资源样例-assets');
        const manifest = await dir.getFileHandle('html-shell-resources.json');
        const [folder, name] = JSON.parse(await (await manifest.getFile()).text()).文件[0].文件路径;
        window.testFile = await (await dir.getDirectoryHandle(folder)).getFileHandle(name);
    }""")

    def read_asset():
        return bytes(page.evaluate("""async () =>
            Array.from(new Uint8Array(await (await testFile.getFile()).arrayBuffer()))"""))

    assert read_asset() == replacement
    page.evaluate("""async bytes => {
        const stream = await testFile.createWritable();
        await stream.write(Uint8Array.from(bytes));
        await stream.close();
    }""", list(external))
    page.locator('#asset-write').click()
    expect(status).to_contain_text('已在磁盘修改')
    assert read_asset() == external
    page.locator('#asset-refresh').click()
    expect(page.locator('#image-cards img')).to_have_attribute('src', data_uri(external))
    page.locator('#asset-apply').click()
    expect(page.frame_locator('#game-frame').locator('#tile')).to_have_attribute('src', data_uri(external))
    return {'handles': 'browser OPFS', 'writeBack': True, 'conflictPreserved': True, 'refreshAndApply': True}


if __name__ == '__main__':
    with TemporaryDirectory() as directory, sync_playwright() as pw:
        browser = pw.chromium.launch(channel='chrome', args=['--enable-unsafe-swiftshader'])
        try:
            ctx = browser.new_context(offline=True, viewport={'width': 1440, 'height': 960})
            errors = []
            ctx.on('weberror', lambda e: errors.append(str(e.error)))
            page = ctx.new_page()
            page.goto(WORKBENCH.as_uri(), wait_until='domcontentloaded')
            report = {'webgl': shaders(page, Path(directory))}
            # OPFS needs a secure origin. Serve the same HTML bytes via an
            # in-process route without a server or any network access.
            url = 'http://127.0.0.1/workbench.html'
            page.route(url, lambda route: route.fulfill(body=WORKBENCH.read_bytes(), content_type='text/html'))
            page.goto(url, wait_until='domcontentloaded')
            report['directory'] = directories(page, Path(directory))
            assert not errors, errors
            report['pageErrors'] = errors
            print(json.dumps(report, ensure_ascii=False))
        finally:
            browser.close()
