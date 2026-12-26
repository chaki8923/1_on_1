export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export function supabase(config) {
  async function request(path, { key = config.publicKey, token, headers, ...init } = {}) {
    return fetch(config.supabaseUrl + path, {
      ...init,
      signal: init.signal ?? AbortSignal.timeout(30_000),
      headers: {
        apikey: key,
        ...(token ? { Authorization: 'Bearer ' + token } : {}),
        ...headers,
      },
    });
  }

  async function json(response) {
    if (!response.ok) {
      const diagnostic = await response.json().catch(() => ({}));
      const error = new HttpError(response.status, '保存先と通信できませんでした。');
      error.providerCode = diagnostic.code ?? diagnostic.error_code;
      throw error;
    }
    return response.status === 204 ? null : response.json();
  }

  async function auth(path, body, token) {
    return json(await request('/auth/v1/' + path, {
      ...(body === undefined ? {} : {
        method: 'POST',
        body: JSON.stringify(body),
        headers: { 'Content-Type': 'application/json' },
      }),
      token,
    }));
  }

  async function data(table, query, { token, service = false, method = 'GET', body, upsert = false } = {}) {
    return json(await request('/rest/v1/oneonone_' + table + '?' + new URLSearchParams(query), {
      key: service ? config.secretKey : config.publicKey,
      token: service && config.secretKey.startsWith('eyJ') ? config.secretKey : token,
      method,
      headers: {
        'x-1on1-gateway': config.gatewayToken,
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        ...(method === 'GET' ? {} : { Prefer: upsert ? 'resolution=merge-duplicates,return=representation' : 'return=representation' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    }));
  }

  async function rpc(name, body) {
    return json(await request('/rest/v1/rpc/oneonone_' + name, {
      key: config.secretKey,
      token: config.secretKey.startsWith('eyJ') ? config.secretKey : undefined,
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }));
  }

  async function storage(key, { method = 'GET', body, type, range } = {}) {
    const target = key.split('/').map(encodeURIComponent).join('/');
    const prefix = method === 'GET' ? '/object/authenticated/' : '/object/';
    const bucketPath = prefix + 'oneonone-recordings';
    const result = await request('/storage/v1' + bucketPath + (method === 'DELETE' ? '' : '/' + target), {
      key: config.secretKey,
      token: config.secretKey.startsWith('eyJ') ? config.secretKey : undefined,
      method,
      body: method === 'DELETE' ? JSON.stringify({ prefixes: [key] }) : body,
      headers: {
        ...(method === 'DELETE' ? { 'Content-Type': 'application/json' } : {}),
        ...(type ? { 'Content-Type': type, 'x-upsert': 'false' } : {}),
        ...(range ? { Range: range } : {}),
      },
      signal: AbortSignal.timeout(180_000),
    });
    if (method === 'GET' && result.status === 416) return result;
    if (!result.ok) await json(result);
    return result;
  }

  return { auth, data, rpc, storage };
}
