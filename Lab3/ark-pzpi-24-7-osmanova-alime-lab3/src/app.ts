import express, { Express } from "express";
import { PrismaClient } from "@prisma/client";
import { SERVER_CONFIG } from "./config/constants";
import { prisma as defaultPrisma } from "./db/prismaClient";
import { errorHandler } from "./middleware/errorHandler";
import { securityHeaders } from "./middleware/security";
import { createLab3Router } from "./routes/lab3Router";

export function createApp(prismaClient: PrismaClient = defaultPrisma): Express {
  const app = express();
  app.disable("x-powered-by");
  app.use(securityHeaders);
  app.use(express.json({ limit: SERVER_CONFIG.JSON_BODY_LIMIT }));
  app.use(SERVER_CONFIG.API_PREFIX, createLab3Router(prismaClient));
  app.use(errorHandler);
  return app;
}
