export function createEventHub() {
  const listeners = new Set();

  return {
    publish(type, data) {
      const message = `event: feed\ndata: ${JSON.stringify({ type, data })}\n\n`;
      for (const listener of listeners) listener(message);
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    }
  };
}
