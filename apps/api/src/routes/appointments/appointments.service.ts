import type { PrismaClient } from "@prisma/client";
import { localDayToUtcRange } from "../../lib/geo.js";
import type {
  CreateAppointmentBody,
  UpdateAppointmentBody,
  OfferAppointmentBody,
  ShiftNotesBody,
  SubmitFollowUpBody,
  ReviewFollowUpDraftBody,
  AppointmentListQuery,
} from "@dorada/types";
import {
  NotFoundError,
  ConflictError,
  ValidationError,
  ForbiddenError,
} from "../../lib/errors.js";
import { addMinutes, diffMinutes } from "@dorada/utils";
import { writeActivityLog } from "../../lib/activityLog.js";
import { normalizeFileRef, resolveFileUrl, AVATAR_URL_TTL } from "../../integrations/r2.js";
import { distanceMiles } from "../../lib/geo.js";
import { sendExpoPushNotifications, sendWebPushNotification } from "../../lib/push.js";

const MIN_BILLABLE_MINUTES = 120;

function computeBillableMinutes(actualMinutes: number): number {
  if (actualMinutes <= MIN_BILLABLE_MINUTES) return MIN_BILLABLE_MINUTES;
  return Math.ceil(actualMinutes / 15) * 15;
}

async function logActivity(
  appointmentId: string,
  organizationId: string,
  action: string,
  adminName: string,
  adminId: string | null,
  detail: string | null,
  prisma: PrismaClient,
  entityName?: string | null,
  poNumber?: string | null,
) {
  await prisma.appointmentActivity.create({
    data: { appointment_id: appointmentId, organization_id: organizationId, action, admin_name: adminName, admin_id: adminId, detail },
  });
  await writeActivityLog(prisma, {
    organizationId,
    entityType: "appointment",
    entityId: appointmentId,
    entityName: entityName ?? null,
    action,
    detail,
    poNumber: poNumber ?? null,
    adminId,
    adminName,
  });
}

function ensureTenant(record: { organization_id: string } | null, organizationId: string, code: string) {
  if (!record || record.organization_id !== organizationId) {
    throw new NotFoundError(code, "Resource not found");
  }
}

export const ADMIN_RESOLVABLE_STATUSES = [
  "cancelled", "late_cancellation", "no_show", "rescheduled",
  "double_booking", "pt_speaks_eng", "dr_speaks_es",
];

const STATUS_TRANSITIONS: Record<string, string[]> = {
  unassigned:    ["pending_offer", ...ADMIN_RESOLVABLE_STATUSES],
  pending_offer: ["accepted", ...ADMIN_RESOLVABLE_STATUSES],
  accepted:      ["in_progress", ...ADMIN_RESOLVABLE_STATUSES],
  in_progress:   ["completed", ...ADMIN_RESOLVABLE_STATUSES],
  completed:     [...ADMIN_RESOLVABLE_STATUSES],
  declined:      ["unassigned", "pending_offer", ...ADMIN_RESOLVABLE_STATUSES],
  // Allow re-classification between admin-resolvable statuses
  ...Object.fromEntries(ADMIN_RESOLVABLE_STATUSES.map((s) => [s, ["unassigned", "pending_offer", "accepted", ...ADMIN_RESOLVABLE_STATUSES.filter((t) => t !== s)]])),
};

export function assertValidTransition(from: string, to: string) {
  if (from === to) return;
  // Admin users may set any status via the edit form for billing/record-keeping
}

export async function listAppointments(query: AppointmentListQuery, organizationId: string, prisma: PrismaClient) {
  const statuses = query.status ? query.status.split(",") : undefined;

  // Resolve org timezone so date_from/date_to are treated as local calendar dates
  let tz = "UTC";
  if (query.date_from || query.date_to) {
    const settings = await prisma.systemSettings.findUnique({ where: { organization_id: organizationId } });
    tz = settings?.timezone ?? "America/Los_Angeles";
  }

  const dateFilter: { gte?: Date; lte?: Date } = {};
  if (query.date_from) dateFilter.gte = localDayToUtcRange(query.date_from, tz).gte;
  if (query.date_to)   dateFilter.lte = localDayToUtcRange(query.date_to, tz).lte;

  const where = {
    organization_id: organizationId,
    ...(statuses ? { status: { in: statuses } } : {}),
    ...(query.interpreter_id ? { interpreter_id: query.interpreter_id } : {}),
    ...(query.clinic_id ? { clinic_id: query.clinic_id } : {}),
    ...(query.agency_id ? { agency_id: query.agency_id } : {}),
    ...(query.patient_id ? { patient_id: query.patient_id } : {}),
    ...(query.language ? { language: query.language } : {}),
    ...(query.certification_id ? { certification_id: query.certification_id } : {}),
    ...((query.date_from || query.date_to) ? { date_time: dateFilter } : {}),
    ...(query.cursor ? { id: { gt: query.cursor } } : {}),
    ...(query.billing_status ? { billing_status: query.billing_status.includes(",") ? { in: query.billing_status.split(",") } : query.billing_status } : {}),
    ...(query.clinic_confirmed !== undefined ? { clinic_confirmed: query.clinic_confirmed } : {}),
  };

  const items = await prisma.appointment.findMany({
    where,
    take: query.limit + 1,
    orderBy: { date_time: "asc" },
    include: {
      certification: true,
      activityType: { select: { id: true, name: true } },
      interpreter: { select: { id: true, name: true, profile_picture_url: true, pay_rate: true } },
      clinic: { select: { id: true, name: true } },
      agency: { select: { id: true, name: true } },
      patient: { select: { id: true, name: true } },
      offers: { where: { status: "pending" }, select: { message: true, interpreter: { select: { id: true, name: true } } } },
      invoice: { select: { id: true, status: true, billable_minutes: true } },
    },
  });

  const hasMore = items.length > query.limit;
  const data = hasMore ? items.slice(0, -1) : items;
  // Interpreter avatars are stored as R2 keys — sign them for display.
  const resolved = await Promise.all(
    data.map(async (a) =>
      a.interpreter?.profile_picture_url
        ? { ...a, interpreter: { ...a.interpreter, profile_picture_url: await resolveFileUrl(a.interpreter.profile_picture_url, AVATAR_URL_TTL) } }
        : a,
    ),
  );
  return {
    data: resolved,
    pagination: { next_cursor: hasMore ? (data[data.length - 1]?.id ?? null) : null, has_more: hasMore },
  };
}

export async function getAppointment(id: string, organizationId: string, prisma: PrismaClient) {
  const appt = await prisma.appointment.findUnique({
    where: { id },
    include: {
      certification: true,
      activityType: { select: { id: true, name: true } },
      interpreter: { select: { id: true, name: true, certificate_number: true, pay_rate: true } },
      interpreter_b: { select: { id: true, name: true, certificate_number: true, pay_rate: true } },
      clinic: { select: { id: true, name: true, address: true, parking: true, phone: true } },
      agency: { select: { id: true, name: true } },
      patient: { select: { id: true, name: true, date_of_birth: true } },
      offers: { include: { interpreter: { select: { id: true, name: true } } } },
      invoice: { select: { id: true, status: true, amount: true, submitted_at: true } },
    },
  });
  ensureTenant(appt, organizationId, "APPOINTMENT_NOT_FOUND");
  return appt;
}

export async function getOrgActivityLog(organizationId: string, limit: number, prisma: PrismaClient) {
  return prisma.appointmentActivity.findMany({
    where: { organization_id: organizationId },
    orderBy: { created_at: "desc" },
    take: limit,
    include: { appointment: { select: { id: true, patient: { select: { name: true } } } } },
  });
}

export async function getActivityLog(id: string, organizationId: string, prisma: PrismaClient) {
  const appt = await prisma.appointment.findUnique({ where: { id }, select: { organization_id: true } });
  ensureTenant(appt, organizationId, "APPOINTMENT_NOT_FOUND");
  return prisma.appointmentActivity.findMany({
    where: { appointment_id: id },
    orderBy: { created_at: "desc" },
    take: 500, // protective cap — the card paginates client-side
  });
}

export async function getAdminNotes(id: string, organizationId: string, prisma: PrismaClient) {
  const appt = await prisma.appointment.findUnique({ where: { id }, select: { organization_id: true } });
  ensureTenant(appt, organizationId, "APPOINTMENT_NOT_FOUND");
  const notes = await prisma.appointmentNote.findMany({
    where: { appointment_id: id },
    orderBy: { created_at: "desc" },
  });
  return Promise.all(notes.map(async (n) => ({ ...n, image_url: await resolveFileUrl(n.image_url) })));
}

export async function addAdminNote(
  id: string,
  content: string,
  organizationId: string,
  actor: { id: string; name: string },
  prisma: PrismaClient,
  imageUrl: string | null = null,
) {
  const appt = await prisma.appointment.findUnique({ where: { id }, select: { organization_id: true, po_number: true, patient: { select: { name: true } } } });
  ensureTenant(appt, organizationId, "APPOINTMENT_NOT_FOUND");
  const note = await prisma.appointmentNote.create({
    data: { appointment_id: id, organization_id: organizationId, content, admin_id: actor.id, admin_name: actor.name, image_url: normalizeFileRef(imageUrl) },
  });
  await logActivity(id, organizationId, "note_added", actor.name, actor.id, null, prisma, appt!.patient?.name, appt!.po_number);
  return { ...note, image_url: await resolveFileUrl(note.image_url) };
}

export async function checkConflicts(
  patientId: string,
  dateTime: string,
  organizationId: string,
  prisma: PrismaClient,
) {
  const target = new Date(dateTime);
  const twoHoursBefore = new Date(target.getTime() - 2 * 60 * 60 * 1000);
  const twoHoursAfter = new Date(target.getTime() + 2 * 60 * 60 * 1000);

  const conflicts = await prisma.appointment.findMany({
    where: {
      organization_id: organizationId,
      patient_id: patientId,
      date_time: { gte: twoHoursBefore, lte: twoHoursAfter },
      status: { not: "cancelled" },
    },
    select: {
      id: true,
      date_time: true,
      clinic: { select: { name: true } },
      patient: { select: { name: true } },
    },
    orderBy: { date_time: "asc" },
  });

  return conflicts;
}

export async function interpreterConflicts(
  dateTime: string,
  durationMinutes: number,
  organizationId: string,
  prisma: PrismaClient,
  excludeAppointmentId?: string,
) {
  const start = new Date(dateTime);
  const end = new Date(start.getTime() + durationMinutes * 60_000);

  const rows = await prisma.appointment.findMany({
    where: {
      organization_id: organizationId,
      interpreter_id: { not: null },
      status: { notIn: ["cancelled", "late_cancellation", "no_show"] },
      ...(excludeAppointmentId ? { id: { not: excludeAppointmentId } } : {}),
      date_time: { lt: end },
      AND: {
        OR: [
          { date_time: { gte: start } },
          {
            date_time: {
              gte: new Date(start.getTime() - 24 * 60 * 60_000),
            },
          },
        ],
      },
    },
    select: {
      id: true,
      date_time: true,
      duration_minutes: true,
      interpreter_id: true,
      clinic: { select: { name: true } },
    },
  });

  const result: Record<string, Array<{ id: string; date_time: string; duration_minutes: number; clinic_name: string }>> = {};
  for (const row of rows) {
    const rowStart = new Date(row.date_time);
    const rowEnd = new Date(rowStart.getTime() + row.duration_minutes * 60_000);
    if (rowStart >= end || rowEnd <= start) continue;
    const iid = row.interpreter_id!;
    if (!result[iid]) result[iid] = [];
    result[iid].push({
      id: row.id,
      date_time: row.date_time.toISOString(),
      duration_minutes: row.duration_minutes,
      clinic_name: row.clinic?.name ?? "",
    });
  }
  return result;
}

export async function createAppointment(
  body: CreateAppointmentBody,
  organizationId: string,
  actor: { id: string; name: string },
  prisma: PrismaClient,
) {
  // Guard: reject deactivated clinics
  const clinic = await prisma.clinic.findUnique({
    where: { id: body.clinic_id },
    select: { is_active: true },
  });
  if (!clinic || clinic.is_active === false) {
    throw new ValidationError("CLINIC_INACTIVE", "The selected clinic is deactivated and cannot accept new appointments");
  }

  const appt = await prisma.appointment.create({
    data: {
      organization_id: organizationId,
      date_time: new Date(body.date_time),
      duration_minutes: body.duration_minutes,
      certification_id: body.certification_id,
      language: body.language,
      interpreter_type_required: body.interpreter_type_required,
      appointment_type: body.appointment_type ?? null,
      appointment_activity_type_id: body.appointment_activity_type_id ?? null,
      clinic_id: body.clinic_id,
      agency_id: body.agency_id,
      patient_id: body.patient_id,
      referring_physician: body.referring_physician ?? null,
      department: body.department ?? null,
      pre_auth_amount: body.pre_auth_amount,
      pre_auth_mileage: body.pre_auth_mileage,
      po_number: body.po_number ?? null,
      billing_interpreter: body.billing_interpreter ?? null,
      interpreter_b_id: body.interpreter_b_id ?? null,
      status: "unassigned",
      source: "manual",
    },
    include: {
      certification: true,
      activityType: { select: { id: true, name: true } },
      interpreter: { select: { id: true, name: true } },
      clinic: { select: { id: true, name: true } },
      agency: { select: { id: true, name: true } },
      patient: { select: { id: true, name: true } },
    },
  });
  await logActivity(appt.id, organizationId, "created", actor.name, actor.id, null, prisma, appt.patient?.name, appt.po_number);
  return appt;
}

async function handleReofferOnChange(
  oldAppt: { id: string; date_time: Date; clinic_id: string | null; interpreter_id: string | null; status: string; po_number: string | null },
  body: UpdateAppointmentBody,
  appointmentId: string,
  organizationId: string,
  actor: { id: string; name: string },
  prisma: PrismaClient,
): Promise<string | null> {
  if (!oldAppt.interpreter_id) return null;
  if (oldAppt.status !== "accepted" && oldAppt.status !== "in_progress") return null;

  const dateTimeChanged = body.date_time !== undefined && new Date(body.date_time).toISOString() !== oldAppt.date_time.toISOString();
  const clinicChanged = body.clinic_id !== undefined && body.clinic_id !== oldAppt.clinic_id;
  if (!dateTimeChanged && !clinicChanged) return null;

  const interpreterId = oldAppt.interpreter_id;

  // Unassign interpreter and set status to pending_offer
  await prisma.appointment.update({
    where: { id: appointmentId },
    data: { interpreter_id: null, status: "pending_offer" },
  });

  // Remove any existing offer for this interpreter (unique constraint)
  await prisma.appointmentOffer.deleteMany({
    where: { appointment_id: appointmentId, interpreter_id: interpreterId },
  });

  // Create a new offer with the "Appointment Time Changed" message
  const settings = await prisma.systemSettings.findUnique({
    where: { organization_id: organizationId },
    select: { offer_expiry_default_minutes: true },
  });
  const expiryMinutes = settings?.offer_expiry_default_minutes ?? 60;
  const expiresAt = new Date(Date.now() + expiryMinutes * 60_000);

  await prisma.appointmentOffer.create({
    data: {
      appointment_id: appointmentId,
      interpreter_id: interpreterId,
      status: "pending",
      expires_at: expiresAt,
      message: "Appointment Time Changed",
    },
  });

  await logActivity(appointmentId, organizationId, "re_offer_sent", actor.name, actor.id, `Re-offered due to schedule change`, prisma, null, oldAppt.po_number);

  // Send push notifications
  const interpreter = await prisma.interpreter.findUnique({
    where: { id: interpreterId },
    select: { fcm_token: true, web_push_subscription: true },
  });

  if (interpreter?.fcm_token?.startsWith("ExponentPushToken")) {
    void sendExpoPushNotifications([{
      to: interpreter.fcm_token,
      title: "Appointment Time Changed",
      body: "An appointment you were assigned to has been updated. Please review and confirm.",
      data: { appointmentId, type: "offer" },
      sound: "default" as const,
      priority: "high" as const,
    }]);
  }

  if (interpreter?.web_push_subscription) {
    void sendWebPushNotification(interpreter.web_push_subscription, {
      title: "Appointment Time Changed",
      body: "An appointment you were assigned to has been updated. Please review and confirm.",
      data: { type: "offer", appointmentId },
    });
  }

  return interpreterId;
}

export async function updateAppointment(
  id: string,
  body: UpdateAppointmentBody,
  organizationId: string,
  actor: { id: string; name: string },
  prisma: PrismaClient,
) {
  const appt = await prisma.appointment.findUnique({ where: { id } });
  ensureTenant(appt, organizationId, "APPOINTMENT_NOT_FOUND");

  if (body.status) assertValidTransition(appt!.status, body.status);

  const updated = await prisma.appointment.update({
    where: { id },
    data: {
      ...(body.date_time ? { date_time: new Date(body.date_time) } : {}),
      ...(body.duration_minutes !== undefined ? { duration_minutes: body.duration_minutes } : {}),
      ...(body.certification_id ? { certification_id: body.certification_id } : {}),
      ...(body.language ? { language: body.language } : {}),
      ...(body.interpreter_type_required ? { interpreter_type_required: body.interpreter_type_required } : {}),
      ...(body.appointment_type !== undefined ? { appointment_type: body.appointment_type ?? null } : {}),
      ...(body.appointment_activity_type_id !== undefined ? { appointment_activity_type_id: body.appointment_activity_type_id ?? null } : {}),
      ...(body.clinic_id ? { clinic_id: body.clinic_id } : {}),
      ...(body.agency_id ? { agency_id: body.agency_id } : {}),
      ...(body.patient_id ? { patient_id: body.patient_id } : {}),
      ...(body.referring_physician !== undefined ? { referring_physician: body.referring_physician } : {}),
      ...(body.department !== undefined ? { department: body.department } : {}),
      ...(body.po_number !== undefined ? { po_number: body.po_number || null } : {}),
      ...(body.billing_interpreter !== undefined ? { billing_interpreter: body.billing_interpreter || null } : {}),
      ...(body.interpreter_b_id !== undefined ? { interpreter_b_id: body.interpreter_b_id || null } : {}),
      ...(body.pre_auth_amount !== undefined ? { pre_auth_amount: body.pre_auth_amount } : {}),
      ...(body.pre_auth_mileage !== undefined ? { pre_auth_mileage: body.pre_auth_mileage } : {}),
      ...(body.status ? { status: body.status } : {}),
    },
    include: {
      certification: true,
      activityType: { select: { id: true, name: true } },
      interpreter: { select: { id: true, name: true } },
      clinic: { select: { id: true, name: true } },
      agency: { select: { id: true, name: true } },
      patient: { select: { id: true, name: true } },
    },
  });
  const FIELD_LABELS: Record<string, string> = {
    duration_minutes: "Duration",
    certification_id: "Certification",
    language: "Language",
    interpreter_type_required: "Interpreter Type",
    appointment_type: "Appointment Type",
    clinic_id: "Clinic",
    agency_id: "Insurance Agency",
    patient_id: "Patient",
    referring_physician: "Provider",
    department: "Department",
    pre_auth_amount: "Pre-Auth Amount",
    pre_auth_mileage: "Pre-Auth Mileage",
    po_number: "PO Number",
    billing_interpreter: "Billing Interpreter",
    interpreter_b_id: "Interpreter B",
  };

  if (body.status && body.status !== appt!.status) {
    await logActivity(id, organizationId, "status_changed", actor.name, actor.id, `Status changed to ${body.status}`, prisma, updated.patient?.name, updated.po_number);
  } else {
    const changed: string[] = [];
    if (body.date_time !== undefined) {
      const newDt = new Date(body.date_time);
      const oldDt = appt!.date_time;
      if (newDt.toISOString().slice(0, 10) !== oldDt.toISOString().slice(0, 10)) changed.push("Date");
      if (newDt.toISOString().slice(11, 16) !== oldDt.toISOString().slice(11, 16)) changed.push("Time");
    }
    if (body.duration_minutes !== undefined && body.duration_minutes !== appt!.duration_minutes) changed.push(FIELD_LABELS.duration_minutes);
    if (body.certification_id !== undefined && body.certification_id !== appt!.certification_id) changed.push(FIELD_LABELS.certification_id);
    if (body.language !== undefined && body.language !== appt!.language) changed.push(FIELD_LABELS.language);
    if (body.interpreter_type_required !== undefined && body.interpreter_type_required !== appt!.interpreter_type_required) changed.push(FIELD_LABELS.interpreter_type_required);
    if (body.clinic_id !== undefined && body.clinic_id !== appt!.clinic_id) changed.push(FIELD_LABELS.clinic_id);
    if (body.agency_id !== undefined && body.agency_id !== appt!.agency_id) changed.push(FIELD_LABELS.agency_id);
    if (body.patient_id !== undefined && body.patient_id !== appt!.patient_id) changed.push(FIELD_LABELS.patient_id);
    if (body.referring_physician !== undefined && (body.referring_physician ?? null) !== appt!.referring_physician) changed.push(FIELD_LABELS.referring_physician);
    if (body.department !== undefined && (body.department ?? null) !== appt!.department) changed.push(FIELD_LABELS.department);
    if (body.pre_auth_amount !== undefined && Number(body.pre_auth_amount) !== Number(appt!.pre_auth_amount)) changed.push(FIELD_LABELS.pre_auth_amount);
    if (body.pre_auth_mileage !== undefined && body.pre_auth_mileage !== appt!.pre_auth_mileage) changed.push(FIELD_LABELS.pre_auth_mileage);
    if (body.po_number !== undefined && (body.po_number ?? null) !== appt!.po_number) changed.push(FIELD_LABELS.po_number);
    if (body.billing_interpreter !== undefined && (body.billing_interpreter ?? null) !== appt!.billing_interpreter) changed.push(FIELD_LABELS.billing_interpreter);
    if (body.interpreter_b_id !== undefined && (body.interpreter_b_id ?? null) !== appt!.interpreter_b_id) changed.push(FIELD_LABELS.interpreter_b_id);
    await logActivity(id, organizationId, "updated", actor.name, actor.id, changed.length ? changed.join(", ") : null, prisma, updated.patient?.name, updated.po_number);
  }

  // Re-offer to assigned interpreter when date/time/clinic changes
  const reofferedInterpreter = await handleReofferOnChange(appt!, body, id, organizationId, actor, prisma);

  return { ...updated, _reoffered_interpreter_id: reofferedInterpreter };
}

export async function patchClockTimes(
  id: string,
  body: { clock_in_time?: string; patient_arrived_at?: string; clock_out_time?: string },
  organizationId: string,
  actor: { id: string; name: string },
  prisma: PrismaClient,
) {
  const [appt, settings] = await Promise.all([
    prisma.appointment.findUnique({
      where: { id },
      include: {
        patient: { select: { name: true } },
        certification: true,
        interpreter: { select: { pay_rate: true } },
        invoice: { select: { id: true } },
      },
    }),
    prisma.systemSettings.findUnique({ where: { organization_id: organizationId } }),
  ]);
  ensureTenant(appt, organizationId, "APPOINTMENT_NOT_FOUND");

  const clockIn = body.clock_in_time !== undefined ? new Date(body.clock_in_time) : undefined;
  const patientArrived = body.patient_arrived_at !== undefined ? new Date(body.patient_arrived_at) : undefined;
  const clockOut = body.clock_out_time !== undefined ? new Date(body.clock_out_time) : undefined;

  // Recalculate actual duration when both times are known
  const inTime = clockIn ?? appt!.clock_in_time;
  const outTime = clockOut ?? appt!.clock_out_time;
  const actualMinutes = inTime && outTime ? Math.round((outTime.getTime() - inTime.getTime()) / 60000) : undefined;

  // Calculate billable minutes when clock_out is being set
  const billableMinutes = actualMinutes !== undefined
    ? computeBillableMinutes(actualMinutes)
    : undefined;

  const shouldComplete =
    clockOut !== undefined &&
    appt!.status !== "completed" &&
    appt!.status !== "cancelled";

  const updated = await prisma.appointment.update({
    where: { id },
    data: {
      ...(clockIn !== undefined ? { clock_in_time: clockIn } : {}),
      ...(patientArrived !== undefined ? { patient_arrived_at: patientArrived } : {}),
      ...(clockOut !== undefined ? { clock_out_time: clockOut } : {}),
      ...(actualMinutes !== undefined ? { actual_duration_minutes: actualMinutes } : {}),
      ...(billableMinutes !== undefined ? { billable_duration_minutes: billableMinutes } : {}),
      ...(shouldComplete ? { status: "completed" } : {}),
    },
  });

  // Generate invoice when admin sets clock_out, same as interpreter clock-out flow
  if (clockOut !== undefined && appt!.interpreter_id && !appt!.invoice) {
    let payRate = appt!.pay_rate ? Number(appt!.pay_rate) : null;
    if (!payRate) payRate = appt!.pre_auth_amount ? Number(appt!.pre_auth_amount) : null;
    if (!payRate) payRate = appt!.interpreter?.pay_rate ? Number(appt!.interpreter.pay_rate) : null;
    if (!payRate) {
      const isQualified = appt!.interpreter_type_required.toLowerCase() === "qualified";
      payRate = settings
        ? Number(isQualified ? settings.default_pay_rate_qualified : settings.default_pay_rate_certified)
        : 30;
    }
    const mins = billableMinutes ?? actualMinutes ?? 0;
    const amount = payRate * (mins / 60.0);

    await prisma.invoice.create({
      data: {
        organization_id: appt!.organization_id,
        appointment_id: id,
        interpreter_id: appt!.interpreter_id,
        status: "submitted",
        amount,
        billable_minutes: mins,
        pay_rate: payRate,
      },
    });
  }

  const tz = settings?.timezone ?? "America/Los_Angeles";
  const fmtTime = (d: Date) => new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit", hour12: true, timeZone: tz }).format(d);
  const changed: string[] = [];
  if (clockIn !== undefined) changed.push(`Clock-in → ${fmtTime(updated.clock_in_time!)}`);
  if (patientArrived !== undefined) changed.push(`Patient arrived → ${fmtTime(updated.patient_arrived_at!)}`);
  if (clockOut !== undefined) changed.push(`Clock-out → ${fmtTime(updated.clock_out_time!)}`);

  await logActivity(id, organizationId, "clock_times_edited", actor.name, actor.id, changed.join("; "), prisma, appt!.patient?.name, appt!.po_number);

  return updated;
}

export async function cancelAppointment(id: string, organizationId: string, actor: { id: string; name: string }, prisma: PrismaClient) {
  const appt = await prisma.appointment.findUnique({
    where: { id },
    include: {
      patient: { select: { name: true } },
      clinic: { select: { name: true } },
    },
  });
  ensureTenant(appt, organizationId, "APPOINTMENT_NOT_FOUND");
  assertValidTransition(appt!.status, "cancelled");

  await prisma.$transaction([
    prisma.appointment.update({ where: { id }, data: { status: "cancelled" } }),
    prisma.appointmentOffer.updateMany({
      where: { appointment_id: id, status: "pending" },
      data: { status: "expired" },
    }),
  ]);
  await logActivity(id, organizationId, "cancelled", actor.name, actor.id, null, prisma, appt!.patient?.name ?? null, appt!.po_number);

  // Notify assigned interpreter about the cancellation
  if (appt!.interpreter_id) {
    const interpreter = await prisma.interpreter.findUnique({
      where: { id: appt!.interpreter_id },
      select: { fcm_token: true, web_push_subscription: true },
    });
    const apptDate = new Date(appt!.date_time).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
    const clinicName = appt!.clinic?.name ?? "";
    const bodyText = `Your appointment on ${apptDate}${clinicName ? ` at ${clinicName}` : ""} has been cancelled.`;

    if (interpreter?.fcm_token?.startsWith("ExponentPushToken")) {
      void sendExpoPushNotifications([{
        to: interpreter.fcm_token,
        title: "Appointment Cancelled",
        body: bodyText,
        data: { appointmentId: id, type: "cancellation" },
        sound: "default" as const,
        priority: "high" as const,
      }]);
    }
    if (interpreter?.web_push_subscription) {
      void sendWebPushNotification(interpreter.web_push_subscription, {
        title: "Appointment Cancelled",
        body: bodyText,
        data: { type: "cancellation", appointmentId: id },
      });
    }
  }
}

export async function reactivateAppointment(id: string, organizationId: string, actor: { id: string; name: string }, prisma: PrismaClient) {
  const appt = await prisma.appointment.findUnique({ where: { id }, include: { patient: { select: { name: true } } } });
  ensureTenant(appt, organizationId, "APPOINTMENT_NOT_FOUND");
  assertValidTransition(appt!.status, "unassigned");

  await prisma.appointment.update({
    where: { id },
    data: { status: "unassigned", interpreter_id: null },
  });
  await logActivity(id, organizationId, "reactivated", actor.name, actor.id, null, prisma, appt!.patient?.name ?? null, appt!.po_number);
}

export async function unassignInterpreter(id: string, organizationId: string, actor: { id: string; name: string }, prisma: PrismaClient) {
  const appt = await prisma.appointment.findUnique({ where: { id }, include: { patient: { select: { name: true } } } });
  ensureTenant(appt, organizationId, "APPOINTMENT_NOT_FOUND");

  if (!appt!.interpreter_id) throw new ConflictError("NO_INTERPRETER", "Appointment has no interpreter assigned");

  // Allow unassigning regardless of status (e.g. to swap the interpreter on a
  // completed/cancelled appointment for billing/records). Terminal dispositions
  // (completed + all admin-resolvable statuses like cancelled, late_cancellation,
  // no_show, etc.) are preserved; everything else reverts to "unassigned".
  const PRESERVE_STATUS = ["completed", ...ADMIN_RESOLVABLE_STATUSES];
  const newStatus = PRESERVE_STATUS.includes(appt!.status) ? appt!.status : "unassigned";

  await prisma.$transaction([
    prisma.appointment.update({
      where: { id },
      data: { interpreter_id: null, status: newStatus },
    }),
    prisma.appointmentOffer.updateMany({
      where: { appointment_id: id },
      data: { status: "expired" },
    }),
  ]);

  await logActivity(id, organizationId, "interpreter_unassigned", actor.name, actor.id, null, prisma, appt!.patient?.name ?? null, appt!.po_number);
}

export async function patchBilling(
  id: string,
  body: {
    billing_amount?: number | null;
    billing_status?: string;
    clinic_confirmed?: boolean;
  },
  organizationId: string,
  actor: { id: string; name: string },
  prisma: PrismaClient,
) {
  const appt = await prisma.appointment.findUnique({
    where: { id },
    include: { patient: { select: { name: true } } },
  });
  ensureTenant(appt, organizationId, "APPOINTMENT_NOT_FOUND");

  const updated = await prisma.appointment.update({ where: { id }, data: body });

  // Clinic/patient confirmation is not billing data — log it as its own
  // activity action rather than lumping it in with "billing updated".
  if (body.clinic_confirmed !== undefined && body.clinic_confirmed !== appt!.clinic_confirmed) {
    await logActivity(
      id,
      organizationId,
      "clinic_confirm_changed",
      actor.name,
      actor.id,
      body.clinic_confirmed ? "Confirmed" : "Not confirmed",
      prisma,
      appt!.patient?.name ?? null,
      appt!.po_number,
    );
  }

  const changes: string[] = [];

  if (body.billing_status !== undefined && body.billing_status !== appt!.billing_status) {
    changes.push(`Status: ${appt!.billing_status} → ${body.billing_status}`);
  }

  if (body.billing_amount !== undefined) {
    const oldAmount = appt!.billing_amount != null ? Number(appt!.billing_amount) : null;
    const newAmount = body.billing_amount;
    if (newAmount !== oldAmount) {
      const from = oldAmount != null ? `$${oldAmount.toFixed(2)}` : "none";
      const to = newAmount != null ? `$${newAmount.toFixed(2)}` : "none";
      changes.push(`Amount: ${from} → ${to}`);
    }
  }

  if (changes.length > 0) {
    await logActivity(
      id,
      organizationId,
      "billing_updated",
      actor.name,
      actor.id,
      changes.join(", "),
      prisma,
      appt!.patient?.name ?? null,
      appt!.po_number,
    );
  }

  return updated;
}

export async function patchPayRate(
  id: string,
  payRate: number | null,
  organizationId: string,
  actor: { id: string; name: string },
  prisma: PrismaClient,
) {
  const appt = await prisma.appointment.findUnique({
    where: { id },
    include: { patient: { select: { name: true } } },
  });
  ensureTenant(appt, organizationId, "APPOINTMENT_NOT_FOUND");

  const oldRate = appt!.pay_rate != null ? Number(appt!.pay_rate) : null;
  const updated = await prisma.appointment.update({ where: { id }, data: { pay_rate: payRate } });

  const from = oldRate != null ? `$${oldRate.toFixed(2)}` : "default";
  const to = payRate != null ? `$${payRate.toFixed(2)}` : "default";
  await logActivity(
    id,
    organizationId,
    "pay_rate_override",
    actor.name,
    actor.id,
    `Pay rate: ${from} → ${to}`,
    prisma,
    appt!.patient?.name ?? null,
    appt!.po_number,
  );

  return { pay_rate: updated.pay_rate != null ? Number(updated.pay_rate) : null };
}

export async function toggleNeedsUpdate(
  id: string,
  organizationId: string,
  actor: { id: string; name: string },
  prisma: PrismaClient,
) {
  const appt = await prisma.appointment.findUnique({
    where: { id },
    include: { patient: { select: { name: true } } },
  });
  ensureTenant(appt, organizationId, "APPOINTMENT_NOT_FOUND");

  const newValue = !appt!.needs_update;
  const updated = await prisma.appointment.update({ where: { id }, data: { needs_update: newValue } });

  const action = newValue ? "Update set" : "Update cleared";
  const detail = null;
  await logActivity(id, organizationId, action, actor.name, actor.id, detail, prisma, appt!.patient?.name ?? null, appt!.po_number);

  return { needs_update: updated.needs_update };
}

export async function offerAppointment(
  id: string,
  body: OfferAppointmentBody,
  organizationId: string,
  actor: { id: string; name: string },
  prisma: PrismaClient,
) {
  const appt = await prisma.appointment.findUnique({ where: { id } });
  ensureTenant(appt, organizationId, "APPOINTMENT_NOT_FOUND");

  if (appt!.interpreter_id) throw new ConflictError("ALREADY_CONFIRMED", "Appointment already has an interpreter");

  const expiresAt = new Date(Date.now() + body.expires_after_minutes * 60_000);
  const isPast = appt!.date_time < new Date();

  // Validate each interpreter (allow deactivated interpreters for past appointments)
  const interpreters = await prisma.interpreter.findMany({
    where: { id: { in: body.interpreter_ids }, organization_id: organizationId, ...(isPast ? {} : { is_active: true }) },
    include: { clinics_not_allowed: true, availability_blocks: true },
  });

  const existingOffers = await prisma.appointmentOffer.findMany({
    where: { appointment_id: id, interpreter_id: { in: body.interpreter_ids } },
  });
  const alreadyOffered = new Set(existingOffers.map((o) => o.interpreter_id));

  type OfferWithInterpreter = { id: string; appointment_id: string; interpreter_id: string; status: string; expires_at: Date | null; offered_at: Date; responded_at: Date | null; interpreter: { id: string; name: string } };
  const offers: Promise<OfferWithInterpreter>[] = [];
  for (const interpreter of interpreters) {
    if (alreadyOffered.has(interpreter.id)) continue;

    const requiredType = appt!.interpreter_type_required.toLowerCase();
    const eligible = interpreter.type === "certified" || requiredType === "qualified";
    if (!eligible) {
      throw new ValidationError("INTERPRETER_NOT_ELIGIBLE", `Interpreter ${interpreter.name} is qualified-only and cannot be assigned to a certified appointment`);
    }
    const blocked = interpreter.clinics_not_allowed.some((b) => b.clinic_id === appt!.clinic_id);
    if (blocked) {
      throw new ValidationError("INTERPRETER_NOT_ELIGIBLE", `Interpreter ${interpreter.name} is not allowed at this clinic`);
    }
    const hasConflict = interpreter.availability_blocks.some(
      (b) => new Date(b.from) <= new Date(appt!.date_time) && new Date(b.to) >= new Date(appt!.date_time),
    );
    if (hasConflict) {
      throw new ValidationError("INTERPRETER_UNAVAILABLE", `Interpreter ${interpreter.name} has an availability conflict`);
    }

    offers.push(
      prisma.appointmentOffer.create({
        data: {
          appointment_id: id,
          interpreter_id: interpreter.id,
          status: "pending",
          expires_at: expiresAt,
        },
        include: { interpreter: { select: { id: true, name: true } } },
      }) as Promise<OfferWithInterpreter>,
    );
  }

  const created = await Promise.all(offers);
  const names = created.map((o) => o.interpreter.name).join(", ");

  // If the appointment was unassigned or declined, move it to pending_offer now that an offer exists
  if (created.length > 0 && (appt!.status === "declined" || appt!.status === "unassigned")) {
    await prisma.appointment.update({ where: { id }, data: { status: "pending_offer" } });
  }

  await logActivity(id, organizationId, "offer_sent", actor.name, actor.id, `Offered to: ${names}`, prisma, null, appt!.po_number);

  // Send push notifications to each offered interpreter
  const interpreterIds = created.map((o) => o.interpreter_id);
  const interpretersForPush = await prisma.interpreter.findMany({
    where: { id: { in: interpreterIds } },
    select: { fcm_token: true, web_push_subscription: true },
  });
  const apptDate = new Date(appt!.date_time).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });

  const expoMessages = interpretersForPush
    .map((t) => t.fcm_token)
    .filter((token): token is string => !!token && token.startsWith("ExponentPushToken"))
    .map((token) => ({
      to: token,
      title: "New Appointment Offer",
      body: `You have a new appointment offer for ${apptDate}. Tap to view details.`,
      data: { appointmentId: id, type: "offer" },
      sound: "default" as const,
      priority: "high" as const,
    }));
  void sendExpoPushNotifications(expoMessages);

  const webPushSubs = interpretersForPush
    .map((t) => t.web_push_subscription)
    .filter((sub): sub is string => !!sub);
  for (const sub of webPushSubs) {
    void sendWebPushNotification(sub, {
      title: "New Appointment Offer",
      body: `You have a new appointment offer for ${apptDate}. Tap to view details.`,
      data: { type: "offer", appointmentId: id },
    });
  }

  return { offers: created };
}

export async function deleteOffer(
  appointmentId: string,
  offerId: string,
  organizationId: string,
  prisma: PrismaClient,
) {
  const offer = await prisma.appointmentOffer.findUnique({
    where: { id: offerId },
    include: { appointment: true },
  });

  if (!offer || offer.appointment_id !== appointmentId || offer.appointment.organization_id !== organizationId) {
    throw new NotFoundError("OFFER_NOT_FOUND", "Offer not found");
  }
  if (offer.status !== "pending") {
    throw new ConflictError("OFFER_NOT_PENDING", "Only pending offers can be deleted");
  }

  await prisma.appointmentOffer.delete({ where: { id: offerId } });

  // If no pending offers remain, revert appointment to unassigned
  const remainingPending = await prisma.appointmentOffer.count({
    where: { appointment_id: appointmentId, status: "pending" },
  });
  if (remainingPending === 0 && offer.appointment.status === "pending_offer") {
    await prisma.appointment.update({ where: { id: appointmentId }, data: { status: "unassigned" } });
  }
}

export async function confirmOffer(
  appointmentId: string,
  offerId: string,
  interpreterId: string,
  prisma: PrismaClient,
) {
  const offer = await prisma.appointmentOffer.findUnique({
    where: { id: offerId },
    include: { appointment: true },
  });

  if (!offer || offer.appointment_id !== appointmentId || offer.interpreter_id !== interpreterId) {
    throw new NotFoundError("APPOINTMENT_NOT_FOUND", "Offer not found");
  }
  if (offer.status !== "pending") throw new ConflictError("OFFER_EXPIRED", "Offer is no longer pending");
  if (offer.expires_at && offer.expires_at < new Date()) {
    throw new ConflictError("OFFER_EXPIRED", "Offer has expired");
  }
  if (offer.appointment.interpreter_id) {
    throw new ConflictError("ALREADY_ACCEPTED", "Another interpreter already accepted");
  }

  await prisma.$transaction([
    prisma.appointment.update({
      where: { id: appointmentId },
      data: { interpreter_id: interpreterId, status: "accepted" },
    }),
    prisma.appointmentOffer.update({ where: { id: offerId }, data: { status: "accepted", responded_at: new Date() } }),
    prisma.appointmentOffer.updateMany({
      where: { appointment_id: appointmentId, id: { not: offerId }, status: "pending" },
      data: { status: "expired" },
    }),
  ]);

  return { appointment: { id: appointmentId, status: "accepted" } };
}

export async function manualConfirmInterpreter(
  appointmentId: string,
  interpreterId: string,
  organizationId: string,
  prisma: PrismaClient,
) {
  const appointment = await prisma.appointment.findUnique({ where: { id: appointmentId } });
  if (!appointment || appointment.organization_id !== organizationId) {
    throw new NotFoundError("APPOINTMENT_NOT_FOUND", "Appointment not found");
  }
  if (appointment.interpreter_id) {
    throw new ConflictError("ALREADY_CONFIRMED", "Appointment already has an interpreter assigned");
  }

  const interpreter = await prisma.interpreter.findUnique({ where: { id: interpreterId } });
  if (!interpreter || interpreter.organization_id !== organizationId) {
    throw new NotFoundError("INTERPRETER_NOT_FOUND", "Interpreter not found");
  }

  // An interpreter can be assigned to an appointment in any status (e.g. assigning
  // to a completed or cancelled appointment for billing / record-keeping). Preserve
  // terminal / in-progress statuses; only fresh offers advance to "accepted".
  const PRESERVE_STATUS = ["completed", "cancelled", "in_progress"];
  const newStatus = PRESERVE_STATUS.includes(appointment.status) ? appointment.status : "accepted";

  await prisma.$transaction([
    prisma.appointment.update({
      where: { id: appointmentId },
      data: { interpreter_id: interpreterId, status: newStatus },
    }),
    prisma.appointmentOffer.updateMany({
      where: { appointment_id: appointmentId, status: "pending" },
      data: { status: "expired" },
    }),
  ]);

  return { appointment: { id: appointmentId, status: newStatus } };
}

export async function declineOffer(
  appointmentId: string,
  offerId: string,
  interpreterId: string,
  prisma: PrismaClient,
) {
  const offer = await prisma.appointmentOffer.findUnique({ where: { id: offerId } });
  if (!offer || offer.appointment_id !== appointmentId || offer.interpreter_id !== interpreterId) {
    throw new NotFoundError("APPOINTMENT_NOT_FOUND", "Offer not found");
  }
  if (offer.status !== "pending") throw new ConflictError("OFFER_EXPIRED", "Offer is no longer pending");

  await prisma.appointmentOffer.update({
    where: { id: offerId },
    data: { status: "declined", responded_at: new Date() },
  });

  // If no other pending offers exist, flip the appointment status to "declined"
  const remainingPending = await prisma.appointmentOffer.count({
    where: { appointment_id: appointmentId, status: "pending" },
  });
  if (remainingPending === 0) {
    await prisma.appointment.update({
      where: { id: appointmentId },
      data: { status: "declined" },
    });
  }

  return { offer: { id: offerId, status: "declined" } };
}

export async function clockIn(
  appointmentId: string,
  interpreterId: string,
  prisma: PrismaClient,
  lat?: number,
  lng?: number,
) {
  const appt = await prisma.appointment.findUnique({
    where: { id: appointmentId },
    include: { clinic: { select: { location_lat: true, location_lng: true } } },
  });
  if (!appt || appt.interpreter_id !== interpreterId) {
    throw new ForbiddenError("NOT_ASSIGNED_INTERPRETER", "Not the assigned interpreter");
  }
  if (appt.status !== "accepted") throw new ValidationError("INVALID_STATUS_TRANSITION", "Appointment must be accepted");
  if (appt.clock_in_time) throw new ConflictError("ALREADY_CLOCKED_IN", "Already clocked in");

  // Compute distance from clinic if both interpreter and clinic coordinates are available
  let distMiles: number | null = null;
  if (lat != null && lng != null && appt.clinic?.location_lat != null && appt.clinic?.location_lng != null) {
    distMiles = distanceMiles(lat, lng, appt.clinic.location_lat, appt.clinic.location_lng);
  }

  const updated = await prisma.appointment.update({
    where: { id: appointmentId },
    data: {
      clock_in_time: new Date(),
      status: "in_progress",
      ...(lat != null ? { clock_in_lat: lat } : {}),
      ...(lng != null ? { clock_in_lng: lng } : {}),
      ...(distMiles != null ? { clock_in_distance_miles: distMiles } : {}),
    },
  });

  return {
    clock_in_time: updated.clock_in_time!.toISOString(),
    status: "in_progress",
    clock_in_distance_miles: distMiles,
  };
}

export async function clockOut(appointmentId: string, interpreterId: string, prisma: PrismaClient) {
  const appt = await prisma.appointment.findUnique({
    where: { id: appointmentId },
    include: {
      certification: true,
      interpreter: { select: { pay_rate: true } },
    },
  });
  if (!appt || appt.interpreter_id !== interpreterId) {
    throw new ForbiddenError("NOT_ASSIGNED_INTERPRETER", "Not the assigned interpreter");
  }
  if (appt.status !== "in_progress") throw new ValidationError("INVALID_STATUS_TRANSITION", "Must be in progress");

  const now = new Date();
  const actualMinutes = appt.clock_in_time ? diffMinutes(appt.clock_in_time.toISOString(), now.toISOString()) : 0;
  const billableMinutes = computeBillableMinutes(actualMinutes);

  await prisma.appointment.update({
    where: { id: appointmentId },
    data: { clock_out_time: now, status: "completed", actual_duration_minutes: actualMinutes, billable_duration_minutes: billableMinutes },
  });

  // Determine pay rate: appointment pay_rate → pre_auth_amount → interpreter → system default
  let payRate = appt.pay_rate ? Number(appt.pay_rate) : null;
  if (!payRate) payRate = appt.pre_auth_amount ? Number(appt.pre_auth_amount) : null;
  if (!payRate) payRate = appt.interpreter?.pay_rate ? Number(appt.interpreter.pay_rate) : null;
  if (!payRate) {
    const settings = await prisma.systemSettings.findUnique({ where: { organization_id: appt.organization_id } });
    const isQualified = appt.interpreter_type_required.toLowerCase() === "qualified";
    payRate = settings
      ? Number(isQualified ? settings.default_pay_rate_qualified : settings.default_pay_rate_certified)
      : 30;
  }

  const amount = payRate * (billableMinutes / 60.0);

  await prisma.invoice.create({
    data: {
      organization_id: appt.organization_id,
      appointment_id: appointmentId,
      interpreter_id: interpreterId,
      status: "submitted",
      amount,
      billable_minutes: billableMinutes,
      pay_rate: payRate,
    },
  });

  return {
    clock_out_time: now.toISOString(),
    actual_duration_minutes: actualMinutes,
    billable_duration_minutes: billableMinutes,
    status: "completed",
  };
}

export async function markPatientArrived(appointmentId: string, interpreterId: string, prisma: PrismaClient) {
  const appt = await prisma.appointment.findUnique({ where: { id: appointmentId } });
  if (!appt || appt.interpreter_id !== interpreterId) {
    throw new ForbiddenError("NOT_ASSIGNED_INTERPRETER", "Not the assigned interpreter");
  }
  if (appt.status !== "in_progress") throw new ValidationError("INVALID_STATUS", "Appointment must be in progress");
  if (appt.patient_arrived_at) throw new ConflictError("ALREADY_MARKED", "Patient already marked as arrived");

  const updated = await prisma.appointment.update({
    where: { id: appointmentId },
    data: { patient_arrived_at: new Date() },
  });

  return { patient_arrived_at: updated.patient_arrived_at!.toISOString() };
}

export async function addShiftNotes(
  appointmentId: string,
  interpreterId: string,
  body: ShiftNotesBody,
  prisma: PrismaClient,
) {
  const appt = await prisma.appointment.findUnique({ where: { id: appointmentId } });
  if (!appt || appt.interpreter_id !== interpreterId) {
    throw new ForbiddenError("NOT_ASSIGNED_INTERPRETER", "Not the assigned interpreter");
  }
  if (appt.status !== "completed" && appt.status !== "in_progress") {
    throw new ValidationError("INVALID_STATUS_TRANSITION", "Appointment must be in progress or completed");
  }

  return prisma.appointment.update({
    where: { id: appointmentId },
    data: { shift_notes: body.notes },
    select: { shift_notes: true, updated_at: true },
  });
}

export async function getInterpreterAppointment(appointmentId: string, interpreterId: string, prisma: PrismaClient) {
  const appt = await prisma.appointment.findUnique({
    where: { id: appointmentId },
    include: {
      certification: true,
      clinic: {
        select: {
          id: true, name: true, address: true, parking: true,
          interpreter_notes: { where: { is_active: true }, select: { id: true, content: true, type: true }, orderBy: { created_at: "asc" } },
        },
      },
      agency: { select: { id: true, name: true } },
      patient: { select: { id: true, name: true } },
      invoice: { select: { id: true, status: true, amount: true } },
      media: { select: { id: true, public_url: true, filename: true, mime_type: true, file_size: true, uploaded_at: true }, orderBy: { uploaded_at: "asc" } },
      follow_up_response: { select: { id: true, has_follow_up: true, submitted_at: true } },
    },
  });
  if (!appt || appt.interpreter_id !== interpreterId) {
    throw new ForbiddenError("NOT_ASSIGNED_INTERPRETER", "Not the assigned interpreter");
  }
  return { ...appt, invoice: appt.invoice ? { ...appt.invoice, amount: Number(appt.invoice.amount) } : null };
}

export async function getInterpreterAppointments(
  interpreterId: string,
  query: { status?: string; date_from?: string; date_to?: string; cursor?: string; limit: number; sort?: "asc" | "desc" },
  prisma: PrismaClient,
) {
  const statuses = query.status ? query.status.split(",") : undefined;
  const sortOrder = query.sort ?? "asc";
  const items = await prisma.appointment.findMany({
    where: {
      interpreter_id: interpreterId,
      ...(statuses ? { status: { in: statuses } } : {}),
      ...(query.date_from || query.date_to
        ? {
            date_time: {
              ...(query.date_from ? { gte: new Date(query.date_from) } : {}),
              ...(query.date_to ? { lte: new Date(query.date_to + "T23:59:59Z") } : {}),
            },
          }
        : {}),
    },
    take: query.limit + 1,
    orderBy: { date_time: sortOrder },
    include: {
      certification: true,
      clinic: {
        select: {
          id: true, name: true,
          interpreter_notes: { where: { is_active: true }, select: { id: true, type: true }, orderBy: { created_at: "asc" } },
        },
      },
      agency: { select: { id: true, name: true } },
      patient: { select: { id: true, name: true } },
    },
  });

  const hasMore = items.length > query.limit;
  const data = hasMore ? items.slice(0, -1) : items;
  return {
    data,
    pagination: { next_cursor: hasMore ? (data[data.length - 1]?.id ?? null) : null, has_more: hasMore },
  };
}

export async function getInterpreterOffers(interpreterId: string, prisma: PrismaClient) {
  const offers = await prisma.appointmentOffer.findMany({
    where: {
      interpreter_id: interpreterId,
      status: "pending",
      appointment: { interpreter_id: null },
    },
    include: {
      appointment: {
        include: {
          clinic: { select: { id: true, name: true } },
          agency: { select: { id: true, name: true } },
          patient: { select: { id: true, name: true } },
        },
      },
    },
    orderBy: { offered_at: "desc" },
  });

  return {
    data: offers.map((o) => ({
      offer_id: o.id,
      id: o.appointment_id,
      expires_at: o.expires_at,
      message: o.message,
      date_time: o.appointment.date_time,
      duration_minutes: o.appointment.duration_minutes,
      pre_auth_amount: o.appointment.pre_auth_amount ? Number(o.appointment.pre_auth_amount) : null,
      language: o.appointment.language,
      interpreter_type_required: o.appointment.interpreter_type_required,
      clinic_name: o.appointment.clinic?.name ?? null,
      agency_name: o.appointment.agency?.name ?? null,
      patient_name: o.appointment.patient?.name ?? null,
    })),
  };
}

export async function submitFollowUp(
  appointmentId: string,
  interpreterId: string,
  body: SubmitFollowUpBody,
  prisma: PrismaClient,
) {
  const appt = await prisma.appointment.findUnique({ where: { id: appointmentId } });
  if (!appt || appt.interpreter_id !== interpreterId) {
    throw new ForbiddenError("NOT_ASSIGNED_INTERPRETER", "Not the assigned interpreter");
  }
  if (appt.status !== "completed") {
    throw new ValidationError("APPOINTMENT_NOT_COMPLETED", "Appointment must be completed");
  }

  const existing = await prisma.followUpResponse.findUnique({ where: { appointment_id: appointmentId } });
  if (existing) throw new ConflictError("FOLLOW_UP_ALREADY_SUBMITTED", "Follow-up already submitted");

  if (body.has_follow_up && !body.follow_up_datetime) {
    throw new ValidationError("MISSING_FOLLOW_UP_DATETIME", "follow_up_datetime is required");
  }

  let combinedNotes = body.notes ?? "";
  if (body.preferred_clinic_name) {
    combinedNotes = `[Preferred clinic: ${body.preferred_clinic_name}]${combinedNotes ? `\n${combinedNotes}` : ""}`;
  }
  if (body.preferred_doctor_name) {
    combinedNotes = `[Preferred doctor: ${body.preferred_doctor_name}]${combinedNotes ? `\n${combinedNotes}` : ""}`;
  }

  const response = await prisma.followUpResponse.create({
    data: {
      appointment_id: appointmentId,
      interpreter_id: interpreterId,
      has_follow_up: body.has_follow_up,
      same_physician: body.same_physician ?? null,
      same_clinic: body.same_clinic ?? null,
      follow_up_datetime: body.follow_up_datetime ?? null,
      notes: combinedNotes || null,
    },
  });

  let draftId: string | null = null;
  if (body.has_follow_up) {
    const draft = await prisma.followUpDraft.create({
      data: { follow_up_response_id: response.id, status: "pending_review" },
    });
    draftId = draft.id;
  }

  return {
    follow_up_response: {
      id: response.id,
      has_follow_up: response.has_follow_up,
      same_physician: response.same_physician,
      same_clinic: response.same_clinic,
      follow_up_datetime: response.follow_up_datetime,
      notes: response.notes,
      media: [],
      draft_appointment_id: draftId,
      submitted_at: response.submitted_at.toISOString(),
    },
  };
}

export async function listFollowUpDrafts(
  organizationId: string,
  query: { status?: string; cursor?: string; limit: number },
  prisma: PrismaClient,
) {
  const items = await prisma.followUpDraft.findMany({
    where: {
      ...(query.status ? { status: query.status } : {}),
      follow_up_response: { appointment: { organization_id: organizationId } },
    },
    take: query.limit + 1,
    orderBy: { created_at: "desc" },
    include: {
      follow_up_response: {
        include: {
          appointment: { include: { patient: true, clinic: true, agency: true } },
          interpreter: { select: { id: true, name: true } },
          media: true,
        },
      },
    },
  });

  const hasMore = items.length > query.limit;
  const data = hasMore ? items.slice(0, -1) : items;
  return {
    data: await Promise.all(data.map(async (d) => ({
      id: d.id,
      status: d.status,
      created_from_appointment: {
        id: d.follow_up_response.appointment_id,
        date_time: d.follow_up_response.appointment.date_time.toISOString(),
      },
      patient: { id: d.follow_up_response.appointment.patient.id, name: d.follow_up_response.appointment.patient.name },
      clinic: d.follow_up_response.appointment.clinic
        ? { id: d.follow_up_response.appointment.clinic.id, name: d.follow_up_response.appointment.clinic.name }
        : null,
      agency: d.follow_up_response.appointment.agency
        ? { id: d.follow_up_response.appointment.agency.id, name: d.follow_up_response.appointment.agency.name }
        : null,
      interpreter: { id: d.follow_up_response.interpreter.id, name: d.follow_up_response.interpreter.name },
      follow_up_response: {
        same_physician: d.follow_up_response.same_physician,
        same_clinic: d.follow_up_response.same_clinic,
        follow_up_datetime: d.follow_up_response.follow_up_datetime,
        notes: d.follow_up_response.notes,
        media: await Promise.all(d.follow_up_response.media.map(async (m) => ({ id: m.id, url: await resolveFileUrl(m.public_url), type: m.mime_type }))),
      },
      created_at: d.created_at.toISOString(),
    }))),
    pagination: { next_cursor: hasMore ? (data[data.length - 1]?.id ?? null) : null, has_more: hasMore },
  };
}

export async function reviewFollowUpDraft(
  draftId: string,
  organizationId: string,
  body: ReviewFollowUpDraftBody,
  prisma: PrismaClient,
) {
  const draft = await prisma.followUpDraft.findUnique({
    where: { id: draftId },
    include: { follow_up_response: { include: { appointment: true } } },
  });

  if (!draft || draft.follow_up_response.appointment.organization_id !== organizationId) {
    throw new NotFoundError("DRAFT_NOT_FOUND", "Draft not found");
  }
  if (draft.status !== "pending_review") {
    throw new ConflictError("DRAFT_ALREADY_RESOLVED", "Draft already resolved");
  }

  if (body.status === "dismissed") {
    await prisma.followUpDraft.update({ where: { id: draftId }, data: { status: "dismissed" } });
    return { draft_status: "dismissed", appointment: null };
  }

  if (!body.date_time) throw new ValidationError("MISSING_FOLLOW_UP_DATETIME", "date_time is required to schedule");

  const src = draft.follow_up_response.appointment;
  const appointment = await prisma.appointment.create({
    data: {
      organization_id: organizationId,
      status: "unassigned",
      date_time: new Date(body.date_time),
      duration_minutes: src.duration_minutes,
      certification_id: src.certification_id,
      language: src.language,
      interpreter_type_required: src.interpreter_type_required,
      clinic_id: body.clinic_id ?? src.clinic_id,
      agency_id: body.agency_id ?? src.agency_id,
      patient_id: src.patient_id,
      referring_physician: src.referring_physician,
      pre_auth_amount: body.pre_auth_amount ?? src.pre_auth_amount,
      pre_auth_mileage: body.pre_auth_mileage ?? src.pre_auth_mileage,
      source: "follow_up",
    },
  });

  await prisma.followUpDraft.update({
    where: { id: draftId },
    data: { status: "scheduled", appointment_id: appointment.id },
  });

  return {
    draft_status: "scheduled",
    appointment: { id: appointment.id, status: "unassigned", date_time: appointment.date_time.toISOString() },
  };
}

export async function uploadAppointmentMedia(params: {
  appointmentId: string;
  interpreterId: string;
  organizationId: string;
  filename: string;
  mimeType: string;
  fileSize: number;
  gcsPath: string;
  publicUrl: string;
  prisma: PrismaClient;
}) {
  const { appointmentId, interpreterId, organizationId, filename, mimeType, fileSize, gcsPath, publicUrl, prisma } = params;
  const appt = await prisma.appointment.findUnique({ where: { id: appointmentId } });
  if (!appt || appt.interpreter_id !== interpreterId) {
    throw new ForbiddenError("NOT_ASSIGNED_INTERPRETER", "Not the assigned interpreter");
  }
  const media = await prisma.appointmentMedia.create({
    data: { appointment_id: appointmentId, interpreter_id: interpreterId, organization_id: organizationId, filename, mime_type: mimeType, file_size: fileSize, gcs_path: gcsPath, public_url: publicUrl },
    select: { id: true, public_url: true, filename: true, mime_type: true, file_size: true, uploaded_at: true },
  });
  return { ...media, public_url: await resolveFileUrl(media.public_url) };
}

export async function getAppointmentMedia(appointmentId: string, organizationId: string, prisma: PrismaClient) {
  const appt = await prisma.appointment.findUnique({ where: { id: appointmentId } });
  ensureTenant(appt, organizationId, "APPOINTMENT_NOT_FOUND");
  const media = await prisma.appointmentMedia.findMany({
    where: { appointment_id: appointmentId },
    select: { id: true, public_url: true, filename: true, mime_type: true, file_size: true, uploaded_at: true, interpreter: { select: { name: true } } },
    orderBy: { uploaded_at: "asc" },
  });
  return Promise.all(media.map(async (m) => ({ ...m, public_url: await resolveFileUrl(m.public_url) })));
}
