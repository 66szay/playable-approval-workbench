import { prologue } from './prologue.js';
import { installReviewParams } from '../parameters/runtime.js';
export function withParams(html, overrides) {
  if (!overrides || !Object.keys(overrides).length) return html;
  // The two adjacent, generated tags hold only edits. An imported game's
  // existing configuration and the serialized defaults in its code stay intact.
  const tags =
    /<script id="review-params-values" type="application\/json">([^<]*)<\/script><script id="review-params-loader">[\s\S]*?<\/script>/;
  const found = html.match(tags);
  const values = { ...(found ? JSON.parse(found[1]) : {}), ...overrides };
  const data = JSON.stringify(values).replace(/</g, '\\u003c');
  const code =
    '(' +
    installReviewParams.toString() +
    ')(JSON.parse(document.getElementById("review-params-values").textContent));';
  const pair =
    '<script id="review-params-values" type="application/json">' +
    data +
    '</' +
    'script>' +
    '<script id="review-params-loader">' +
    code.replace(/<\/script/gi, '<\\/script') +
    '</' +
    'script>';
  if (found) return html.replace(tags, () => pair);
  return html.replace(prologue, (prefix) => prefix + pair);
}

// Some protocol-2 playables report exclusively to top.__PARAMS_BRIDGE__.
// Redirect that one member access in preview scripts to the frame-local
// receiver. Keep all other uses of top/parent and the exported source intact.
export function localizeParamReports(html) {
  if (!html.includes('__PARAMS_BRIDGE__')) return html;
  const property = (node) => (node.computed ? node.property?.value : node.property?.name);
  const host = (node) =>
    (node?.type === 'Identifier' && ['top', 'parent'].includes(node.name)) ||
    (node?.type === 'MemberExpression' &&
      ['window', 'globalThis', 'self'].includes(node.object?.name) &&
      ['top', 'parent'].includes(property(node)));
  return html.replace(
    /<!--[\s\S]*?-->|(<script\b(?:[^>"']|"[^"]*"|'[^']*')*>)([\s\S]*?)(<\/script\s*>)/gi,
    (all, start, code, end) => {
      if (
        !start ||
        !code.includes('__PARAMS_BRIDGE__') ||
        !/\b(top|parent)\b/.test(code) ||
        /\btype\s*=\s*["'](?:application\/json|importmap|application\/ld\+json)/i.test(start)
      )
        return all;
      let ast;
      try {
        ast = acorn.parse(code, {
          ecmaVersion: 'latest',
          sourceType: 'script',
          allowReturnOutsideFunction: true,
        });
      } catch {
        try {
          ast = acorn.parse(code, { ecmaVersion: 'latest', sourceType: 'module' });
        } catch {
          return all;
        }
      }
      const aliases = new Set(),
        access = [],
        stack = [ast];
      const picksHost = (node) =>
        host(node) ||
        (node?.type === 'ConditionalExpression' && (host(node.consequent) || host(node.alternate))) ||
        (node?.type === 'LogicalExpression' && (host(node.left) || host(node.right)));
      while (stack.length) {
        const node = stack.pop();
        if (node.type === 'VariableDeclarator' && node.id?.type === 'Identifier' && picksHost(node.init))
          aliases.add(node.id.name);
        if (node.type === 'AssignmentExpression' && node.left?.type === 'Identifier' && picksHost(node.right))
          aliases.add(node.left.name);
        if (node.type === 'MemberExpression' && property(node) === '__PARAMS_BRIDGE__')
          access.push(node.object);
        for (const value of Object.values(node)) {
          if (Array.isArray(value)) {
            for (const child of value) if (child?.type) stack.push(child);
          } else if (value?.type) stack.push(value);
        }
      }
      for (const receiver of access
        .filter((n) => host(n) || (n.type === 'Identifier' && aliases.has(n.name)))
        .sort((a, b) => b.start - a.start)) {
        code = code.slice(0, receiver.start) + 'window' + code.slice(receiver.end);
      }
      return start + code + end;
    },
  );
}
