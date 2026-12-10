import type { FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import type { User } from "./auth.ts";

export class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message?: string,
  ) {
    super(message ?? code);
  }
}

export const fail = (status: number, code: string, message?: string): never => {
  throw new HttpError(status, code, message);
};

export function parse<T extends z.ZodTypeAny>(schema: T, data: unknown): z.infer<T> {
  const r = schema.safeParse(data);
  if (!r.success) {
    const i = r.error.issues[0];
    throw new HttpError(400, "invalid_input", `${i?.path.join(".") || "body"}: ${i?.message}`);
  }
  return r.data;
}

export function requireUser(req: FastifyRequest): User {
  if (!req.user) throw new HttpError(401, "login_required");
  return req.user;
}

declare module "fastify" {
  interface FastifyRequest {
    user: User | null;
  }
}

export type Reply = FastifyReply;
