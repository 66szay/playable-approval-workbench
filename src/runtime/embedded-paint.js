// Serialized into a sandboxed srcdoc. Keep this function self-contained.
// Read only already painted local layers. In particular, a hidden atlas must
// never be serialized or decoded a second time for every recorded frame.
export function paintEmbeddedPage(width, height) {
  if (!innerWidth || !innerHeight || !document.body) return null;
  const output = new OffscreenCanvas(width, height);
  const ctx = output.getContext('2d');
  ctx.scale(width / innerWidth, height / innerHeight);
  let count = 0;
  function draw(element, opacity) {
    if (++count > 512) throw Error('嵌入页面过大');
    if (
      element.matches(
        'head,script,style,template,iframe,object,embed,input,textarea,select,datalist,[contenteditable],[role=textbox],[role=searchbox]',
      )
    )
      return;
    const style = getComputedStyle(element);
    opacity *= Number(style.opacity);
    if (style.display === 'none' || !opacity) return;
    const box = element.getBoundingClientRect();
    let { left, top, width: w, height: h } = box;
    if (element === document.documentElement) {
      left = top = 0;
      w = innerWidth;
      h = innerHeight;
    }
    if (style.visibility === 'visible' && w > 0 && h > 0) {
      ctx.globalAlpha = opacity;
      ctx.fillStyle = style.backgroundColor;
      ctx.fillRect(left, top, w, h);
      if (element.localName === 'canvas' && element.width && element.height) {
        ctx.drawImage(element, left, top, w, h);
      } else if (element.localName === 'img' && element.complete && element.naturalWidth) {
        if (style.objectFit === 'contain') {
          const k = Math.min(w / element.naturalWidth, h / element.naturalHeight);
          left += (w - element.naturalWidth * k) / 2;
          top += (h - element.naturalHeight * k) / 2;
          w = element.naturalWidth * k;
          h = element.naturalHeight * k;
        }
        ctx.drawImage(element, left, top, w, h);
      } else if (!element.childElementCount && !element.isContentEditable) {
        const text = element.textContent.trim().slice(0, 256);
        if (text) {
          const scale = h / (element.offsetHeight || h);
          ctx.font = style.fontWeight + ' ' + parseFloat(style.fontSize) * scale + 'px ' + style.fontFamily;
          ctx.textBaseline = 'middle';
          ctx.textAlign = 'center';
          ctx.fillStyle = style.color;
          ctx.fillText(text, left + w / 2, top + h / 2, w);
        }
      }
    }
    for (const child of element.children) draw(child, opacity);
  }
  draw(document.documentElement, 1);
  return output.transferToImageBitmap();
}
