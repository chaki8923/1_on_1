import { isIP } from 'node:net';
import { HttpError } from './supabase.mjs';

export const OFFICE_IP = '152.165.118.149';
const localAddresses = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);

export function officeAccess(production, remoteAddress, proxyIp) {
  if (!localAddresses.has(remoteAddress)) return false;
  return !production || (isIP(proxyIp ?? '') === 4 && proxyIp === OFFICE_IP);
}

export function readAllowedIps(value = '') {
  const ips = value.split(',').map(ip => ip.trim());
  return new Set(ips.every(ip => isIP(ip) === 4) ? ips : []);
}

export function accessLayer(config, db) {
  const pendingRefresh = new Map();
  const prefix = config.production ? '__Host-' : '';
  const cookieNames = [prefix + '1on1_access', prefix + '1on1_refresh'];
  const options = { httpOnly: true, secure: config.production, sameSite: 'strict', path: '/' };

  function cookies(req) {
    const pairs = (req.headers.cookie ?? '').split(';').map(pair => pair.trim().split('='));
    const lookup = new Map(pairs);
    return cookieNames.map(name => lookup.get(name));
  }

  function clearCookies(res) {
    for (const name of cookieNames) res.clearCookie(name, options);
  }

  function setCookies(res, auth) {
    res.cookie(cookieNames[0], auth.access_token, { ...options, maxAge: Number(auth.expires_in) * 1000 });
    res.cookie(cookieNames[1], auth.refresh_token, { ...options, maxAge: 86_400_000 });
  }

  async function requireUser(req, res, next) {
    const [accessToken, refreshToken] = cookies(req);
    if (accessToken) {
      try {
        const user = await db.auth('user', undefined, accessToken);
        if (!user.id || user.is_anonymous) throw new HttpError(401, 'ログインしてください。');
        req.account = { id: user.id, email: user.email, token: accessToken };
        return next();
      } catch (error) {
        if (![401, 403, 422].includes(error.status)) throw error;
      }
    }
    if (refreshToken) {
      try {
        let refresh = pendingRefresh.get(refreshToken);
        if (!refresh) {
          refresh = db.auth('token?grant_type=refresh_token', { refresh_token: refreshToken });
          pendingRefresh.set(refreshToken, refresh);
          const forget = () => {
            const timer = setTimeout(() => pendingRefresh.delete(refreshToken), 7_000);
            timer.unref();
          };
          refresh.then(forget, forget);
        }
        const auth = await refresh;
        if (!auth.user?.id || auth.user.is_anonymous) throw new HttpError(401, 'ログインしてください。');
        setCookies(res, auth);
        req.account = { id: auth.user.id, email: auth.user.email, token: auth.access_token };
        return next();
      } catch (error) {
        if (![400, 401, 403, 422].includes(error.status)) throw error;
      }
    }
    clearCookies(res);
    throw new HttpError(401, 'ログインしてください。');
  }

  function network(req, res, next) {
    const proxyIp = req.headers['x-1on1-source-ip'];
    const allowed = config.vercel
      ? config.allowedIps?.has(req.headers['x-vercel-forwarded-for'])
      : officeAccess(config.production, req.socket.remoteAddress, proxyIp);
    if (!allowed) {
      return res.status(403).type('text/plain').send('社内ネットワークからアクセスしてください。');
    }
    req.sourceIp = config.vercel ? req.headers['x-vercel-forwarded-for']
      : config.production ? proxyIp : req.socket.remoteAddress;
    next();
  }

  function origin(req, _res, next) {
    if (!['GET', 'HEAD'].includes(req.method) && req.headers.origin !== config.origin) {
      throw new HttpError(403, 'この操作はアプリのページから行ってください。');
    }
    next();
  }

  return { requireUser, setCookies, clearCookies, network, origin };
}
