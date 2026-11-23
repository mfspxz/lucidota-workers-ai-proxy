// lucidota-ai-proxy: secret-gated Cloudflare Workers AI proxy.
// POST /v1/chat       {messages:[...], model?, max_tokens?}  with x-proxy-key header.
// POST /v1/embeddings {input: string | string[], model?}     with x-proxy-key header.
//   OpenAI-compatible response shape. Models allowlisted to @cf/baai/bge-*
//   (small 384d / base 768d / large 1024d / m3 1024d; default m3 — 1024d
//   matches the Mistral/Cohere fallback outputs, cheapest neurons at
//   1075/M input tokens). BGE inputs truncate silently past ~512 tokens.
//   qwen3-embedding-0.6b (1024d, 8,192-token context, 1075 neurons/M) is
//   the long-chunk alternative — no 512-token truncation.
// GET  / -> health check (no key needed).
export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (req.method === "GET" && url.pathname === "/") {
      return new Response("lucidota-ai-proxy ok", { status: 200 });
    }
    if (req.method !== "POST" || (url.pathname !== "/v1/chat" && url.pathname !== "/v1/embeddings")) {
      return new Response("not found", { status: 404 });
    }
    const key = req.headers.get("x-proxy-key");
    if (!key || !env.PROXY_KEY || key !== env.PROXY_KEY) {
      return new Response("unauthorized", { status: 401 });
    }
    let body;
    try {
      body = await req.json();
    } catch {
      return new Response("bad json", { status: 400 });
    }
    if (url.pathname === "/v1/embeddings") {
      const EMBED_MODELS = {
        "@cf/baai/bge-small-en-v1.5": 384,
        "@cf/baai/bge-base-en-v1.5": 768,
        "@cf/baai/bge-large-en-v1.5": 1024,
        "@cf/baai/bge-m3": 1024,
        "@cf/qwen/qwen3-embedding-0.6b": 1024,
      };
      const model = body.model || "@cf/baai/bge-m3";
      if (!(model in EMBED_MODELS)) {
        return Response.json({ error: { message: "unsupported embedding model: " + model, type: "invalid_request_error" } }, { status: 400 });
      }
      const raw = body.input !== undefined ? body.input : body.text;
      const texts = typeof raw === "string" ? [raw] : raw;
      if (!Array.isArray(texts) || texts.length === 0 || !texts.every((t) => typeof t === "string")) {
        return Response.json({ error: { message: "input must be a string or array of strings", type: "invalid_request_error" } }, { status: 400 });
      }
      if (texts.length > 100) {
        return Response.json({ error: { message: "max 100 inputs per request (proxy guard)", type: "invalid_request_error" } }, { status: 400 });
      }
      let out;
      try {
        out = await env.AI.run(model, { text: texts });
      } catch (e) {
        return Response.json({ error: "ai_run_failed", message: String(e && e.message || e) }, { status: 500 });
      }
      const data = Array.isArray(out) ? out : out.data;
      if (!Array.isArray(data)) {
        return Response.json({ error: "unexpected_ai_response", message: JSON.stringify(out).slice(0, 500) }, { status: 502 });
      }
      const resp = {
        object: "list",
        data: data.map((embedding, index) => ({ object: "embedding", index, embedding })),
        model,
        dims: EMBED_MODELS[model],
      };
      if (out.usage !== undefined) resp.usage = out.usage;
      if (out.shape !== undefined) resp.shape = out.shape;
      return Response.json(resp);
    }
    if (!Array.isArray(body.messages)) {
      return new Response("messages required", { status: 400 });
    }
    if (url.pathname === "/v1/github-models") {
      // Relay to GitHub Models inference (unreachable from the sandbox egress proxy).
      if (!env.GITHUB_PAT) {
        return Response.json({ error: "github_pat_missing" }, { status: 500 });
      }
      const ghModel = body.model || "openai/gpt-4o-mini";
      let gh;
      try {
        gh = await fetch("https://models.github.ai/inference/chat/completions", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "Authorization": "Bearer " + env.GITHUB_PAT,
          },
          body: JSON.stringify({
            model: ghModel,
            messages: body.messages,
            max_tokens: body.max_tokens || 512,
          }),
        });
      } catch (e) {
        return Response.json({ error: "github_relay_failed", message: String(e && e.message || e) }, { status: 502 });
      }
      const ghText = await gh.text();
      if (!gh.ok) {
        return Response.json({ error: "github_models_error", status: gh.status, body: ghText.slice(0, 500) }, { status: 502 });
      }
      return Response.json({ model: ghModel, response: ghText });
    }
    const model = body.model || "@cf/google/gemma-4-26b-a4b-it";
    let out;
    try {
      out = await env.AI.run(model, {
        messages: body.messages,
        max_tokens: body.max_tokens || 512,
      });
    } catch (e) {
      return Response.json({ error: "ai_run_failed", message: String(e && e.message || e) }, { status: 500 });
    }
    return Response.json({ model, response: out.response !== undefined ? out.response : out });
  },
};
