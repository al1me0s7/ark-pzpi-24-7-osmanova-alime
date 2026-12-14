import express, { Express } from "express";
import { PrismaClient } from "@prisma/client";
import { SERVER_CONFIG } from "./config/constants";
import { DoseGuardController } from "./controllers";
import { prisma as defaultPrisma } from "./db/prismaClient";
import { errorHandler } from "./middleware/errorHandler";
import { DoseGuardRepository } from "./repositories";
import { createApiRouter } from "./routes/apiRouter";

/**
 * Builds an Express application bound to the supplied Prisma ORM client.
 */
export function createApp(prismaClient: PrismaClient = defaultPrisma): Express {
  const app = express();
  app.use(express.json({ limit: SERVER_CONFIG.JSON_BODY_LIMIT }));

  const repo = new DoseGuardRepository(prismaClient);
  const controller = new DoseGuardController(repo);
  app.use(SERVER_CONFIG.API_PREFIX, createApiRouter(controller));

  app.use(errorHandler);
  return app;
}
