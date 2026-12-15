// OpenAI-compatible chat client (Ollama, Lemonade, llama.cpp... on the box). Uses built-in fetch; no SDK.
// `key` is this project's own key; `onUsage({prompt_tokens, completion_tokens}, ms)` feeds the usage log.

async function post(url, key, body, signal) {
  const res = await fetch(`${url}/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${key || 'none'}` },
    body: JSON.stringify(body),
    signal,
  });
  if (!res.ok) throw new Error(`LLM HTTP ${res.status}: ${(await res.text()).slice(0, 300)}`);
  return res;
}

// Yields {content} deltas, then one {done, content, toolCalls}.
export async function* streamChat({ url, key, model, messages, tools, signal, onUsage }) {
  const t0 = Date.now();
  const res = await post(url, key, { model, messages, tools, stream: true, stream_options: { include_usage: true } }, signal);
  const dec = new TextDecoder();
  const calls = [];
  let buf = '', content = '', usage = null;
  for await (const chunk of res.body) {
    buf += dec.decode(chunk, { stream: true });
    let nl;
    while ((nl = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line.startsWith('data:')) continue;
      const data = line.slice(5).trim();
      if (data === '[DONE]') continue;
      const json = JSON.parse(data);
      if (json.usage) usage = json.usage;
      const delta = json.choices?.[0]?.delta ?? {};
      if (delta.content) { content += delta.content; yield { content: delta.content }; }
      for (const tc of delta.tool_calls ?? []) {
        const c = (calls[tc.index ?? calls.length] ??= { id: '', name: '', args: '' });
        if (tc.id) c.id = tc.id;
        if (tc.function?.name) c.name += tc.function.name;
        if (tc.function?.arguments) c.args += tc.function.arguments;
      }
    }
  }
  onUsage?.(usage, Date.now() - t0);
  const toolCalls = calls.filter(Boolean).map((c, i) => ({ id: c.id || `call_${i}`, name: c.name, args: c.args }));
  yield { done: true, content, toolCalls };
}

// One-shot, non-streaming (used for the vision model).
export async function chat({ url, key, model, messages, signal, onUsage }) {
  const t0 = Date.now();
  const json = await (await post(url, key, { model, messages, stream: false }, signal)).json();
  onUsage?.(json.usage ?? null, Date.now() - t0);
  return json.choices?.[0]?.message?.content ?? '';
}
