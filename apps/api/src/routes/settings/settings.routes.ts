import type { FastifyInstance } from "fastify";
import {
  UpdateSystemSettingsBodySchema,
  CreateCertificationBodySchema,
  UpdateCertificationBodySchema,
  CreateAppointmentActivityTypeBodySchema,
  UpdateAppointmentActivityTypeBodySchema,
  UpdateLanguageListBodySchema,
  UpdateLocalizationStringsBodySchema,
} from "@dorada/types";
import { authenticateAdmin } from "../../middleware/auth.js";
import { requirePermission } from "../../middleware/rbac.js";
import type { JwtPayload } from "../../middleware/auth.js";
import {
  getSettings, updateSettings, createCertification, updateCertification,
  deactivateCertification, createAppointmentActivityType, updateAppointmentActivityType,
  deactivateAppointmentActivityType, updateLanguages, getLocalizationStrings, updateLocalizationStrings,
  listInterpreterRates, createInterpreterRate, deleteInterpreterRate,
  listReminderConfigs, createReminderConfig, updateReminderConfig, deleteReminderConfig,
} from "./settings.service.js";

export default async function settingsRoutes(fastify: FastifyInstance) {
  const preHandler = [authenticateAdmin, requirePermission("manage_system_settings")];

  fastify.get("/", { preHandler }, async (req, reply) => {
    const payload = req.user as JwtPayload;
    return reply.send(await getSettings(payload.organization_id, fastify.prisma));
  });

  fastify.patch("/", { preHandler }, async (req, reply) => {
    const body = UpdateSystemSettingsBodySchema.parse(req.body);
    const payload = req.user as JwtPayload;
    return reply.send(await updateSettings(body, payload.organization_id, fastify.prisma));
  });

  fastify.post("/certifications", { preHandler }, async (req, reply) => {
    const body = CreateCertificationBodySchema.parse(req.body);
    const payload = req.user as JwtPayload;
    return reply.status(201).send(await createCertification(body, payload.organization_id, fastify.prisma));
  });

  fastify.patch("/certifications/:id", { preHandler }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const body = UpdateCertificationBodySchema.parse(req.body);
    const payload = req.user as JwtPayload;
    return reply.send(await updateCertification(id, body, payload.organization_id, fastify.prisma));
  });

  fastify.delete("/certifications/:id", { preHandler }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const payload = req.user as JwtPayload;
    await deactivateCertification(id, payload.organization_id, fastify.prisma);
    return reply.status(204).send();
  });

  fastify.post("/activity-types", { preHandler }, async (req, reply) => {
    const body = CreateAppointmentActivityTypeBodySchema.parse(req.body);
    const payload = req.user as JwtPayload;
    return reply.status(201).send(await createAppointmentActivityType(body, payload.organization_id, fastify.prisma));
  });

  fastify.patch("/activity-types/:id", { preHandler }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const body = UpdateAppointmentActivityTypeBodySchema.parse(req.body);
    const payload = req.user as JwtPayload;
    return reply.send(await updateAppointmentActivityType(id, body, payload.organization_id, fastify.prisma));
  });

  fastify.delete("/activity-types/:id", { preHandler }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const payload = req.user as JwtPayload;
    await deactivateAppointmentActivityType(id, payload.organization_id, fastify.prisma);
    return reply.status(204).send();
  });

  fastify.patch("/languages", { preHandler }, async (req, reply) => {
    const body = UpdateLanguageListBodySchema.parse(req.body);
    const payload = req.user as JwtPayload;
    return reply.send(await updateLanguages(body, payload.organization_id, fastify.prisma));
  });

  fastify.get("/interpreter-rates", { preHandler: [authenticateAdmin] }, async (req, reply) => {
    const payload = req.user as JwtPayload;
    return reply.send(await listInterpreterRates(payload.organization_id, fastify.prisma));
  });

  fastify.post("/interpreter-rates", { preHandler }, async (req, reply) => {
    const { title, amount } = req.body as { title: string; amount: number };
    const payload = req.user as JwtPayload;
    return reply.status(201).send(await createInterpreterRate({ title, amount }, payload.organization_id, fastify.prisma));
  });

  fastify.delete("/interpreter-rates/:id", { preHandler }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const payload = req.user as JwtPayload;
    await deleteInterpreterRate(id, payload.organization_id, fastify.prisma);
    return reply.status(204).send();
  });

  // ─── Interpreter reminder configs ────────────────────────────────────────────

  fastify.get("/reminder-configs", { preHandler }, async (req, reply) => {
    const payload = req.user as JwtPayload;
    return reply.send(await listReminderConfigs(payload.organization_id, fastify.prisma));
  });

  fastify.post("/reminder-configs", { preHandler }, async (req, reply) => {
    const { offset_minutes, label } = req.body as { offset_minutes: number; label: string };
    const payload = req.user as JwtPayload;
    return reply.status(201).send(await createReminderConfig({ offset_minutes, label }, payload.organization_id, fastify.prisma));
  });

  fastify.patch("/reminder-configs/:id", { preHandler }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const body = req.body as { offset_minutes?: number; label?: string };
    const payload = req.user as JwtPayload;
    return reply.send(await updateReminderConfig(id, body, payload.organization_id, fastify.prisma));
  });

  fastify.delete("/reminder-configs/:id", { preHandler }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const payload = req.user as JwtPayload;
    await deleteReminderConfig(id, payload.organization_id, fastify.prisma);
    return reply.status(204).send();
  });

  fastify.get("/localization/:locale", { preHandler }, async (req, reply) => {
    const { locale } = req.params as { locale: string };
    const payload = req.user as JwtPayload;
    return reply.send(await getLocalizationStrings(locale, payload.organization_id, fastify.prisma));
  });

  fastify.patch("/localization/:locale", { preHandler }, async (req, reply) => {
    const { locale } = req.params as { locale: string };
    const body = UpdateLocalizationStringsBodySchema.parse(req.body);
    const payload = req.user as JwtPayload;
    return reply.send(await updateLocalizationStrings(locale, body, payload.organization_id, fastify.prisma));
  });
}
