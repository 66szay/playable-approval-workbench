const iso = () => new Date().toISOString();
const clone = (obj) => (obj == null ? obj : JSON.parse(JSON.stringify(obj)));
const finite = (value) => typeof value === 'number' && Number.isFinite(value);

export { iso, clone, finite };
