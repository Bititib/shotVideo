import { Router, Request, Response } from 'express';
import { AuthService } from '../services/authService.js';
import { canPredict } from '../services/predictionAccess.js';
import { authMiddleware, AuthRequest } from '../middleware/auth.js';
import rateLimit, { ipKeyGenerator } from 'express-rate-limit';

export function createLoginLimiters(options?: {
  windowMs?: number;
  maxPerIp?: number;
  maxPerAccount?: number;
}) {
  const windowMs = options?.windowMs ?? 15 * 60 * 1000;
  const maxPerIp = options?.maxPerIp ?? 15;
  const maxPerAccount = options?.maxPerAccount ?? 8;

  const loginIpLimiter = rateLimit({
    windowMs,
    max: maxPerIp,
    skipSuccessfulRequests: true,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: '登录尝试过于频繁，请稍后再试' },
  });

  const loginAccountLimiter = rateLimit({
    windowMs,
    max: maxPerAccount,
    skipSuccessfulRequests: true,
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator: (req: Request) => {
      const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
      if (email) return `email:${email}`;
      return `ip:${ipKeyGenerator(req.ip || req.socket.remoteAddress || 'unknown')}`;
    },
    message: { error: '该账号登录失败次数过多，请稍后再试' },
  });

  return { loginIpLimiter, loginAccountLimiter };
}

export const { loginIpLimiter, loginAccountLimiter } = createLoginLimiters();

export const registrationLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 10,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: '注册尝试过于频繁，请稍后再试' },
});

export function createAuthRouter(deps?: {
  loginIpLimiter?: ReturnType<typeof rateLimit>;
  loginAccountLimiter?: ReturnType<typeof rateLimit>;
  loginFn?: typeof AuthService.login;
}) {
  const router = Router();
  const ipLimiter = deps?.loginIpLimiter ?? loginIpLimiter;
  const accountLimiter = deps?.loginAccountLimiter ?? loginAccountLimiter;
  const loginFn = deps?.loginFn ?? AuthService.login.bind(AuthService);

  router.post('/logout', (_req,res) => { res.clearCookie('media_session',{path:'/'}); res.json({success:true}); });

  router.post('/register', registrationLimiter, async (req: Request, res: Response) => {
    try {
      const { email, username, password } = req.body || {};
      res.status(201).json(await AuthService.register({ email, username, password }));
    } catch (error: any) { res.status(error.status || 500).json({ error: error.message || '注册失败' }); }
  });

  // 登录（IP + 账号双桶失败限流）
  router.post('/login', ipLimiter, accountLimiter, async (req: Request, res: Response) => {
    try {
      const { email, password } = req.body || {};

      if (!email || !password) {
        return res.status(400).json({ error: '邮箱和密码不能为空' });
      }

      const result = await loginFn({ email, password });
      res.json(result);
    } catch (err: any) {
      res.status(err.status || 500).json({ error: err.message || '登录失败' });
    }
  });

  // 获取当前用户信息
  router.get('/me', authMiddleware, async (req: AuthRequest, res: Response) => {
    try {
      const profile = await AuthService.getProfile(req.userId!);
      res.json(canPredict(req.userId, req.userRole) ? { ...profile, predictionAccess: true } : profile);
    } catch (err: any) {
      res.status(err.status || 500).json({ error: err.message || '获取用户信息失败' });
    }
  });

  // 修改密码
  router.put('/change-password', authMiddleware, async (req: AuthRequest, res: Response) => {
    try {
      const { oldPassword, newPassword } = req.body;
      if (!oldPassword || !newPassword) {
        return res.status(400).json({ error: '旧密码和新密码不能为空' });
      }
      const result = await AuthService.changePassword(req.userId!, oldPassword, newPassword);
      res.json(result);
    } catch (err: any) {
      res.status(err.status || 500).json({ error: err.message || '修改密码失败' });
    }
  });

  // Credit can only be issued by an authenticated administrator or a verified payment callback.
  router.post('/recharge', authMiddleware, (_req, res) => {
    res.status(403).json({ error: '自助模拟充值已关闭，请联系管理员充值' });
  });

  return router;
}

export default createAuthRouter();
