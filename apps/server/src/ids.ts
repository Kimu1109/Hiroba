import { createHash, randomBytes } from "node:crypto";

/** 16-char URL-safe random id (96 bits). */
export const newId = () => randomBytes(12).toString("base64url");
/** 32-byte URL-safe random token for cookies and invite links. */
export const newToken = () => randomBytes(32).toString("base64url");
export const sha256 = (s: string | Buffer) => createHash("sha256").update(s).digest("hex");
