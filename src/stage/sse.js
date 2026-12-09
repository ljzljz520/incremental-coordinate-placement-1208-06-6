/**
 * Minimal SSE frame parser for `fetch` responses (Node 20+ and browsers).
 * The server emits `event:`/`data:` frames separated by blank lines.
 */

export async function consumeSse(response, onMessage, { signal = null } = {}) {
  if (!response || !response.body) throw new Error('response has no body');
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  const handleFrame = (frame) => {
    const dataLines = [];
    let event = 'message';
    for (const rawLine of frame.split(/\r?\n/)) {
      const line = rawLine.replace(/\r$/, '');
      if (line.startsWith(':')) continue;
      if (line.startsWith('event:')) {
        event = line.slice(6).trim();
      } else if (line.startsWith('data:')) {
        dataLines.push(line.slice(5).trimStart());
      }
    }
    if (dataLines.length === 0) return;
    const payload = dataLines.join('\n');
    let data;
    try {
      data = JSON.parse(payload);
    } catch {
      data = payload;
    }
    onMessage?.({ event, data });
  };

  try {
    for (;;) {
      if (signal?.aborted) break;
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let boundary;
      while ((boundary = buffer.indexOf('\n\n')) >= 0) {
        const frame = buffer.slice(0, boundary).replace(/\r\n/g, '\n');
        buffer = buffer.slice(boundary + 2);
        handleFrame(frame);
      }
    }
    if (buffer.trim() !== '') handleFrame(buffer);
  } finally {
    try {
      reader.releaseLock();
    } catch {
      // reader may already be released
    }
  }
}
