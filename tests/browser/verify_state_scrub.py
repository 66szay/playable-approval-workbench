"""Verify coalesced rapid scrubbing and playback across multiple pause points."""

import json

from playwright.sync_api import sync_playwright
from review_test_support import WORKBENCH, live_frame
from verify_html_replay import fixture
from verify_state_2d import OBSERVE


def check(browser, path):
    page = browser.new_page(offline=True, viewport={"width": 1440, "height": 940})
    errors = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.goto(path.as_uri())
    page.evaluate(OBSERVE)
    loc = page.locator
    loc("#file-input").set_input_files(fixture("canvas"))
    page.wait_for_function("samples.length>=20")
    loc("#pause-button").click()
    page.wait_for_function("samples.at(-1)?.stop")
    game = live_frame(page)
    frozen = game.evaluate("[performance.now(),board.dataset.state]")
    result = page.evaluate("""async()=>{
      const seek=document.querySelector('#timeline-seek'), screen=document.querySelector('#timeline-screen');
      let requests=0;
      const listener=({data})=>{if(data?.type==='stateView')requests++};
      addEventListener('message',listener);
      const pick=point=>{seek.value=point.ms;seek.dispatchEvent(new Event('input'))};
      for(let i=0;i<100;i++)pick(samples[(i*7)%samples.length]);
      pick(samples[2]);
      await new Promise((resolve,reject)=>{
        const timeout=setTimeout(()=>reject(Error('pending seek')),4000);
        const check=()=>{if(screen.dataset.rendered!=samples[2].serial)return requestAnimationFrame(check);
          clearTimeout(timeout);resolve()};
        check()
      });
      removeEventListener('message',listener);
      return {requests,points:samples.length,serial:+screen.dataset.rendered,expected:samples[2].serial};
    }""")
    assert result["serial"] == result["expected"] and 1 <= result["requests"] <= 2, result
    loc("#timeline-rate").select_option("8")
    loc("#timeline-play").click()
    page.wait_for_function(
        """()=>document.querySelector('#timeline-screen').dataset.rendered==samples.at(-1).serial &&
        document.querySelector('#timeline-play').getAttribute('aria-label')==='回放'""",
        timeout=6000,
    )
    assert game.evaluate("[performance.now(),board.dataset.state]") == frozen
    assert loc("#replay-candidate").count() == 0
    loc("#timeline-live").click()
    assert game.evaluate("[performance.now(),board.dataset.state]") == frozen
    assert not errors, errors
    page.close()
    return result


if __name__ == "__main__":
    with sync_playwright() as pw:
        browser = pw.chromium.launch(channel="chrome")
        print(
            json.dumps(
                {
                    path.name: check(browser, path)
                    for path in [WORKBENCH, WORKBENCH.with_name("playable-workbench-lite.html")]
                }
            )
        )
        browser.close()
