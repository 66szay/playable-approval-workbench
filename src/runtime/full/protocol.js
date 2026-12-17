export const clip = (s, limit = 160) => String(s ?? '').slice(0, limit);

// The command table is the allowlist. Never dispatch properties inherited from
// Object.prototype, or process commands from another frame or a prior session.
export function createProtocol(session) {
  const channel = 'playable-review-v1';
  const sendParent = parent.postMessage.bind(parent);
  const send = (type, payload, transfer = []) =>
    sendParent({ channel, session, type, payload }, '*', transfer);

  function listen(commands, beforeCommand) {
    const handlers = new Map(Object.entries(commands));
    window.addEventListener(
      'message',
      async (event) => {
        const data = event.data;
        if (
          !event.isTrusted ||
          event.source !== parent ||
          data?.channel !== channel ||
          data.session !== session ||
          !handlers.has(data.type)
        )
          return;
        event.stopImmediatePropagation();
        const payload = data.payload || {};
        try {
          beforeCommand();
          await handlers.get(data.type)(payload);
        } catch (error) {
          send('error', { message: clip(error.message, 400), requestId: payload.requestId });
        }
      },
      true,
    );
  }

  return { send, listen };
}
