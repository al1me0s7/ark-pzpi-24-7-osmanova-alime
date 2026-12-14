import { NextFunction, Request, Response } from "express";
import { ZodError } from "zod";
import { HTTP_STATUS, PRISMA_ERROR_CODES } from "../config/constants";

export class AppError extends Error {
  public readonly statusCode: number;

  constructor(statusCode: number, message: string) {
    super(message);
    this.statusCode = statusCode;
    this.name = "AppError";
  }
}

interface PrismaKnownErrorLike {
  code?: string;
  meta?: { target?: string[] };
}

/**
 * Centralized Express error middleware translating validation, ORM, and domain errors
 * into consistent JSON responses.
 */
export function errorHandler(
  err: unknown,
  _req: Request,
  res: Response,
  _next: NextFunction
): void {
  if (err instanceof AppError) {
    res.status(err.statusCode).json({ error: err.message });
    return;
  }

  if (err instanceof ZodError) {
    res.status(HTTP_STATUS.BAD_REQUEST).json({
      error: "Validation failed",
      details: err.errors.map((issue) => ({
        path: issue.path.join("."),
        message: issue.message,
      })),
    });
    return;
  }

  const prismaErr = err as PrismaKnownErrorLike;
  if (prismaErr && typeof prismaErr.code === "string") {
    if (prismaErr.code === PRISMA_ERROR_CODES.UNIQUE_CONSTRAINT_VIOLATION) {
      res.status(HTTP_STATUS.CONFLICT).json({
        error: "Resource already exists (unique constraint violation)",
        fields: prismaErr.meta?.target ?? [],
      });
      return;
    }
    if (prismaErr.code === PRISMA_ERROR_CODES.RECORD_NOT_FOUND) {
      res.status(HTTP_STATUS.NOT_FOUND).json({ error: "Requested record not found" });
      return;
    }
    if (prismaErr.code === PRISMA_ERROR_CODES.FOREIGN_KEY_VIOLATION) {
      res.status(HTTP_STATUS.BAD_REQUEST).json({ error: "Referenced entity does not exist" });
      return;
    }
  }

  res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({
    error: "Internal server error",
  });
}
