import { createApp } from "./app";
import { SERVER_CONFIG } from "./config/constants";
import { prisma } from "./db/prismaClient";

const port = Number(process.env.PORT ?? SERVER_CONFIG.DEFAULT_PORT);
const app = createApp(prisma);

const server = app.listen(port, () => {
  console.log(`DoseGuard Lab 3 API listening on http://localhost:${port}${SERVER_CONFIG.API_PREFIX}`);
});

async function shutdown(): Promise<void> {
  server.close();
  await prisma.$disconnect();
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
