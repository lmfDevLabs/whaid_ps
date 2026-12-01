import {getAuth} from "firebase-admin/auth";

// Dependency injection keeps authorization testable without real credentials.
export const createBlogPublisherAuth = (verifyToken = (token) =>
  getAuth().verifyIdToken(token, true)) => async (req, res, next) => {
  const match = /^Bearer ([^\s]+)$/i.exec(req.get("authorization") || "");
  if (!match) {
    return res.status(401).json({ok: false, code: "UNAUTHENTICATED"});
  }

  let claims;
  try {
    claims = await verifyToken(match[1]);
  } catch (error) {
    const invalidTokenCodes = [
      "auth/argument-error", "auth/invalid-argument", "auth/invalid-id-token",
      "auth/id-token-expired", "auth/id-token-revoked", "auth/user-disabled",
      "auth/user-not-found",
    ];
    if (invalidTokenCodes.includes(error.code)) {
      return res.status(401).json({ok: false, code: "UNAUTHENTICATED"});
    }
    console.error("Blog authentication unavailable", error.code);
    return res.status(503).json({ok: false, code: "AUTH_UNAVAILABLE"});
  }

  if (claims.blogPublisher !== true) {
    return res.status(403).json({ok: false, code: "FORBIDDEN"});
  }
  req.blogPublisherUid = claims.uid;
  return next();
};
