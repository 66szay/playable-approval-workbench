// The DOM adapter and the command recorder observe the same elements / calls.
// Bridge by identity, never by a CSS path, draw order or a matching rectangle.
// Only the small value records are copied into the inert presentation.
export const elementIds = new WeakMap();
export const lastDraw = new WeakMap();
