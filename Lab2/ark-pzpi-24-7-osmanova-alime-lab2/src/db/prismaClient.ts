import { PrismaClient } from "@prisma/client";

/**
 * Shared Prisma ORM client factory and singleton instance.
 */
export function createPrismaClient(): PrismaClient {
  return new PrismaClient({
    log: process.env.NODE_ENV === "development" ? ["warn", "error"] : ["error"],
  });
}

export const prisma: PrismaClient = createPrismaClient();
