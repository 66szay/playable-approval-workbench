// Hover and keyboard focus use the workbench tooltip. Tap to keep the full description in view.
export function addFieldHint(label, hint, name) {
  const button = document.createElement('button');
  hint.hidden = true;
  button.type = 'button';
  button.className = 'param-info';
  const text = hint.textContent.trim();
  button.title = text.length > 120 ? text.slice(0, 120) + '… 点击展开' : text;
  button.setAttribute('aria-label', name);
  button.setAttribute('aria-expanded', 'false');
  button.setAttribute('aria-controls', hint.id);
  button.onclick = () => {
    hint.hidden = !hint.hidden;
    button.setAttribute('aria-expanded', String(!hint.hidden));
  };
  label.append(button);
}
