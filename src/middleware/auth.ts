import { Request, Response, NextFunction } from "express";
import jwt from "jsonwebtoken";
import { query } from "../db/pool.js";

export type RoleId = "student" | "admin";
export type SubscriptionTier = "free" | "starter" | "pro" | "enterprise";

export const TIER_RANK: Record<SubscriptionTier, number> = {
  free: 0,
  starter: 1,
  pro: 2,
  enterprise: 3,
};

export interface AuthUser {
  id: string;
  email: string;
  name: string;
  role: RoleId;
  subscriptionTier: SubscriptionTier;
  isTrialActive: boolean;
  trialEndsAt: string | null;
  stripeCustomerId: string | null;
  enterpriseOwnerId: string | null;
  enterpriseOwnerName?: string | null;
  enterpriseAccessActive?: boolean;
}

declare global {
  namespace Express {
    interface Request {
      user?: AuthUser;
    }
  }
}

if(!process.env.JWT_ACCESS_SECRET||!process.env.JWT_REFRESH_SECRET)throw Error("JWT configuration missing");
const ACCESS_SECRET=process.env.JWT_ACCESS_SECRET;

export function signAccessToken(payload: { userId: string; role: RoleId }): string {
  return jwt.sign(payload, ACCESS_SECRET, {
    expiresIn: (process.env.JWT_ACCESS_EXPIRES_IN || "15m") as jwt.SignOptions["expiresIn"],
  });
}

export function signRefreshToken(payload: { userId: string }): string {
  const refreshSecret = process.env.JWT_REFRESH_SECRET || "dev-astra-refresh-secret-change-me";
  return jwt.sign(payload, refreshSecret, {
    expiresIn: (process.env.JWT_REFRESH_EXPIRES_IN || "7d") as jwt.SignOptions["expiresIn"],
  });
}

function extractToken(req: Request): string | null {
  const authHeader = req.headers.authorization;
  if (authHeader && authHeader.startsWith("Bearer ")) {
    return authHeader.slice(7).trim();
  }
  if (req.cookies?.astra_access_token) {
    return req.cookies.astra_access_token;
  }
  return null;
}

async function resolveUserFromToken(token: string): Promise<AuthUser | null> {
  try {
    const decoded = jwt.verify(token, ACCESS_SECRET) as { userId: string };
    const result = await query<{
      id: string;
      email: string;
      name: string;
      role_id: RoleId;
      subscription_tier: SubscriptionTier;
      is_trial_active: boolean;
      trial_ends_at: string | null;
      stripe_customer_id: string | null;
      enterprise_owner_id: string | null;
      status: string;
    }>(
      `SELECT id, email, name, role_id, subscription_tier, is_trial_active, trial_ends_at, stripe_customer_id, enterprise_owner_id, status
       FROM users WHERE id = $1 LIMIT 1`,
      [decoded.userId]
    );
    const row = result.rows[0];
    if (!row || row.status !== "active") return null;

    if(!["student","admin"].includes(row.role_id))return null;
    const membership=await query("select 1 from platform_memberships where user_id=$1 and product='learn' and status='active' and until_at>now()",[row.id]);
    const tier=membership.rowCount||row.role_id==="admin"?"pro":"free";
    const isTrial=false,enterpriseOwnerName=null,enterpriseAccessActive=false;
    return {
      id: row.id,
      email: row.email,
      name: row.name,
      role: row.role_id,
      subscriptionTier: tier,
      isTrialActive: isTrial,
      trialEndsAt: row.trial_ends_at,
      stripeCustomerId: row.stripe_customer_id,
      enterpriseOwnerId:null,
      enterpriseOwnerName,
      enterpriseAccessActive,
    };
  } catch {
    return null;
  }
}

export async function optionalAuth(req: Request, _res: Response, next: NextFunction) {
  const token = extractToken(req);
  if (token) {
    const user = await resolveUserFromToken(token);
    if (user) req.user = user;
  }
  next();
}

export async function requireAuth(req: Request, res: Response, next: NextFunction) {
  const token = extractToken(req);
  if (!token) {
    res.status(401).json({ success: false, message: "Authentication required" });
    return;
  }
  const user = await resolveUserFromToken(token);
  if (!user) {
    res.status(401).json({ success: false, message: "Invalid or expired session" });
    return;
  }
  req.user = user;
  next();
}

export function requireRole(...allowedRoles: RoleId[]) {
  return (req: Request, res: Response, next: NextFunction) => {
    if (!req.user) {
      res.status(401).json({ success: false, message: "Authentication required" });
      return;
    }
    if (!allowedRoles.includes(req.user.role)) {
      res.status(403).json({
        success: false,
        message: `Forbidden: requires one of roles [${allowedRoles.join(", ")}]`,
      });
      return;
    }
    next();
  };
}

export function requirePermission(permissionCode: string) {
  return async (req: Request, res: Response, next: NextFunction) => {
    if (!req.user) {
      res.status(401).json({ success: false, message: "Authentication required" });
      return;
    }
    if (req.user.role === "admin") {
      next();
      return;
    }
    const perm = await query(
      `SELECT 1 FROM role_permissions rp
       JOIN permissions p ON p.id = rp.permission_id
       WHERE rp.role_id = $1 AND p.code = $2 LIMIT 1`,
      [req.user.role, permissionCode]
    );
    if (perm.rowCount === 0) {
      res.status(403).json({
        success: false,
        message: `Forbidden: missing permission '${permissionCode}'`,
      });
      return;
    }
    next();
  };
}

export function hasTierAccess(
  user: AuthUser | undefined,
  requiredTier: SubscriptionTier
): boolean {
  if (requiredTier === "free") return true;
  if (!user) return false;
  if (user.role === "admin") return true;
  return user.subscriptionTier==="pro";
}
