import { $ } from '../ui/dom.js';

// Reuse the actual controls so disabled states, user-activation requirements
// and existing keyboard/automation hooks still belong to a single element.
export function mountEditorBar() {
  const header = document.querySelector('.masthead'),
    actions = header.querySelector('.header-actions');
  const original = [...actions.childNodes];
  const bar = $('pj-bar'),
    tools = $('pj-tools');
  header.prepend(bar);
  header.append(tools);
  let mounted = false;
  const fold = (except) => {
    for (const menu of tools.querySelectorAll('details[open]')) if (menu !== except) menu.open = false;
  };
  document.addEventListener('click', (event) => {
    if (!mounted) return;
    const control = event.target.closest('summary');
    fold(control?.parentElement);
  });
  document.addEventListener(
    'keydown',
    (event) => {
      if (event.key !== 'Escape' || !mounted) return;
      const menu = tools.querySelector('details[open]');
      if (menu) {
        menu.open = false;
        menu.querySelector('summary').focus();
        event.preventDefault();
      }
    },
    true,
  );
  window.addEventListener('blur', () => fold());
  return (enabled) => {
    if (enabled === mounted) return;
    mounted = enabled;
    bar.hidden = tools.hidden = !enabled;
    fold();
    if (enabled) {
      $('pj-export-options').prepend($('export-game'), $('export-button'));
      $('pj-tool-options').prepend(
        ...['library-open', 'location-open', 'theme-button', 'update-button', 'skill-guide-button']
          .map($)
          .filter(Boolean),
      );
    } else actions.replaceChildren(...original);
  };
}
