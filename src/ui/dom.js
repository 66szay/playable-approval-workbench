export const $ = (id) => document.getElementById(id);
export const element = (type, cls, value) => {
  const el = document.createElement(type);
  if (cls) el.className = cls;
  if (value !== undefined) el.textContent = value;
  return el;
};
export function say(id, msg) {
  $(id).textContent = msg;
}
export function download(name, data, type) {
  const a = document.createElement('a'),
    url = URL.createObjectURL(new Blob([data], { type }));
  a.download = name;
  a.href = url;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 15000);
}
export const title = (s) => s.name.replace(/\.html?$/i, '');
