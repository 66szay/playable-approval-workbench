"""Compare standalone Chrome, the live sandbox and both timeline paths at device resolution."""

import io
import json

from PIL import Image, ImageChops
from playwright.sync_api import expect, sync_playwright
from review_test_support import WORKBENCH, live_frame

WIDTH, HEIGHT = 360, 680
LITE = WORKBENCH.with_name("playable-workbench-lite.html")

# Draw once per resize. The WebGL back buffer is discarded before the timeline
# samples it again, so the saved surface must retain every physical pixel.
GAME = """<!doctype html><style>
body{margin:0}canvas{position:fixed;inset:0;width:100%;height:100%}
</style><canvas id="scene"></canvas><canvas id="hud"></canvas>
<script>
const gl = scene.getContext('webgl2', {antialias:false, preserveDrawingBuffer:false});
const program = gl.createProgram();
function shader(type, source) {
  const s = gl.createShader(type);
  gl.shaderSource(s, '#version 300 es\\n' + source);
  gl.compileShader(s);
  if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw Error(gl.getShaderInfoLog(s));
  gl.attachShader(program, s);
}
shader(gl.VERTEX_SHADER, `
  void main(){
    vec2 p = vec2(gl_VertexID == 1 ? 3. : -1., gl_VertexID == 2 ? 3. : -1.);
    gl_Position = vec4(p, 0., 1.);
  }`);
shader(gl.FRAGMENT_SHADER, `
  precision highp float;
  out vec4 color;
  void main(){
    vec2 p = floor(gl_FragCoord.xy);
    float a = mod(p.x, 2.), b = mod(p.y, 2.);
    color = vec4(mod(p.x, 96.) < 48. ? vec3(a) : vec3(b, a, 1.-b), 1.);
  }`);
gl.linkProgram(program);
gl.useProgram(program);
const g = hud.getContext('2d');
function paint(){
  const w = scene.width = hud.width = Math.round(innerWidth * devicePixelRatio);
  const h = scene.height = hud.height = Math.round(innerHeight * devicePixelRatio);
  gl.viewport(0, 0, w, h);
  gl.drawArrays(gl.TRIANGLES, 0, 3);
  g.scale(devicePixelRatio, devicePixelRatio);
  g.fillStyle = '#12284d';
  g.fillRect(18, 32, 192, 24);
  g.font = 'bold 12px Arial';
  g.fillStyle = '#e5be24';
  g.fillText('SCORE: 50    TIME: 03:19', 26, 48);
}
addEventListener('resize', paint);
paint();
</script>"""


def screenshot(page, dpr, selector=None):
    x = y = 0
    if selector:
        box = page.locator(selector).bounding_box()
        assert abs(box["width"] - WIDTH) < 0.01 and abs(box["height"] - HEIGHT) < 0.01, box
        x, y = (int(box[k] * dpr + 0.5) for k in ("x", "y"))
    # Leave the workbench's resize grips outside the comparison.
    pixels = Image.open(io.BytesIO(page.screenshot(scale="device"))).convert("RGB")
    return pixels.crop((x + 8 * dpr, y + 8 * dpr, x + (WIDTH - 8) * dpr, y + (HEIGHT - 8) * dpr))


def verify(browser, dpr, reference, html, legacy):
    page = browser.new_page(offline=True, no_viewport=True)
    errors = []
    page.on("pageerror", lambda exc: errors.append(str(exc)))
    page.goto(html.as_uri() + ("#image-replay" if legacy else ""))
    loc = page.locator
    page.evaluate("""() => {
      window.samples = [];
      addEventListener('message', ({data}) => {
        if (data?.type !== 'recordedFrame') return;
        const {metrics, viewport, blob, localState} = data.payload;
        if (blob || localState) samples.push([viewport.width, viewport.height, metrics.elapsedMs]);
      });
    }""")
    loc("#file-input").set_input_files(
        {"name": "pixels.html", "mimeType": "text/html", "buffer": GAME.encode()}
    )
    expect(loc("#pause-button")).to_be_enabled()
    loc("#aspect-ratio").select_option("custom")
    for axis, value in [("width", WIDTH), ("height", HEIGHT)]:
        field = loc("#viewport-" + axis)
        field.fill(str(value))
        field.press("Enter")
    game = live_frame(page)
    args = [WIDTH, HEIGHT, dpr]
    game.wait_for_function(
        """([w,h,d]) => innerWidth===w && innerHeight===h && devicePixelRatio===d &&
        scene.width===w*d && scene.height===h*d && !gl.getContextAttributes().preserveDrawingBuffer""",
        arg=args,
    )
    page.wait_for_function("""([w,h]) => samples.filter(([x,y]) => x===w && y===h).length>=4""", arg=args)
    live = screenshot(page, dpr, "#game-frame")
    target = page.evaluate("samples.at(-2)[2]")
    # A missing or transparent historical image must not pass by exposing the
    # unchanged original canvas below the timeline.
    game.evaluate("g.fillStyle='#24cb94';g.fillRect(0,0,innerWidth,innerHeight)")
    loc("#pause-button").click()
    page.evaluate(
        """ms => {
      const slider = document.querySelector('#timeline-seek');
      slider.value = ms;
      slider.dispatchEvent(new Event('input', {bubbles:true}));
    }""",
        arg=target,
    )
    if legacy:
        expect(loc("#timeline-image")).to_be_visible()
        size = loc("#timeline-image").evaluate(
            "async i=>{await i.decode();return [i.naturalWidth,i.naturalHeight]}"
        )
    else:
        expect(loc("#timeline-picture")).to_be_visible()
        size = loc("#timeline-picture").evaluate("c=>[c.width,c.height]")
    replay = screenshot(page, dpr, "#timeline-image")
    if dpr == 1:
        # Native view must remain available when the live controls are inert.
        page.set_viewport_size({"width": 1250, "height": 740})
        native = loc("#viewport-native")
        expect(native).to_be_enabled()
        assert loc("#timeline-image").bounding_box()["height"] < HEIGHT
        native.click()
        expect(loc("#viewport-scale")).to_have_text("100%")
        assert loc("#timeline-image").bounding_box()["height"] == HEIGHT
        well = loc("#stage-well")
        well.evaluate("w => w.scrollTo(0, 96)")
        assert well.evaluate("w => w.scrollTop === 96")
        native.click()
        assert loc("#timeline-image").bounding_box()["height"] < HEIGHT
        assert well.evaluate("w => !w.scrollTop")
        loc("#timeline-live").click()
        assert game.evaluate("[innerWidth, innerHeight]") == [WIDTH, HEIGHT]
    page.close()
    assert not errors, errors
    report = {
        "edition": html.name,
        "dpr": dpr,
        "mode": "image" if legacy else "state",
        "bitmap": size,
        "liveDiff": ImageChops.difference(reference, live).getbbox(),
        "replayDiff": ImageChops.difference(reference, replay).getbbox(),
    }
    assert size == [WIDTH * dpr, HEIGHT * dpr] and not report["liveDiff"] and not report["replayDiff"], report
    return report


def check(pw, dpr):
    # Device emulation alone can scale an opaque srcdoc iframe's CSS viewport.
    # Set Chrome's native window scale for the workbench and check both sizes.
    browser = pw.chromium.launch(
        channel="chrome",
        args=["--enable-unsafe-swiftshader", "--window-size=1560,1280", f"--force-device-scale-factor={dpr}"],
    )
    try:
        direct = browser.new_page(
            offline=True, viewport={"width": WIDTH, "height": HEIGHT}, device_scale_factor=dpr
        )
        direct.set_content(GAME)
        reference = screenshot(direct, dpr)
        assert reference.getpixel((0, 100)) != reference.getpixel((1, 100))
        direct.close()
        return [
            verify(browser, dpr, reference, html, legacy)
            for html in (WORKBENCH, LITE)
            for legacy in (False, True)
        ]
    finally:
        browser.close()


if __name__ == "__main__":
    with sync_playwright() as pw:
        print(json.dumps([check(pw, d) for d in (1, 1.25, 1.5, 2)]))
