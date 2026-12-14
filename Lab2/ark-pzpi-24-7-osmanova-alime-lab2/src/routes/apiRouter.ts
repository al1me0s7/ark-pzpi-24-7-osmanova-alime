import { Router } from "express";
import swaggerUi from "swagger-ui-express";
import { DoseGuardController } from "../controllers";
import { openApiDocument } from "../docs/openapi";

export function createApiRouter(controller: DoseGuardController): Router {
  const router = Router();

  router.get("/health", controller.health);
  router.get("/openapi.json", (_req, res) => res.json(openApiDocument));
  router.use("/docs", swaggerUi.serve, swaggerUi.setup(openApiDocument));

  router.post("/users", controller.createUser);
  router.get("/users", controller.listUsers);
  router.get("/users/:id", controller.getUserById);
  router.patch("/users/:id", controller.updateUser);
  router.delete("/users/:id", controller.deleteUser);

  router.post("/devices", controller.createDevice);
  router.get("/devices", controller.listDevices);

  router.post("/compartments", controller.createCompartment);
  router.get("/compartments", controller.listCompartments);

  router.post("/schedules", controller.createSchedule);
  router.get("/schedules", controller.listSchedules);
  router.delete("/schedules/:id", controller.deleteSchedule);

  router.post("/intake-events", controller.createIntakeEvent);
  router.get("/intake-events", controller.listIntakeEvents);
  router.patch("/intake-events/:id", controller.updateIntakeEvent);

  router.post("/caregiver-links", controller.createCaregiverLink);
  router.get("/caregiver-links", controller.listCaregiverLinks);

  router.get("/audit-logs", controller.listAuditLogs);
  router.post("/certificates", controller.createCertificate);
  router.get("/certificates", controller.listCertificates);

  return router;
}
