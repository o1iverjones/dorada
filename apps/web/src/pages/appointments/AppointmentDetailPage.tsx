import { useState, useEffect, useRef } from "react";
import { useParams, useNavigate } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { getSocket } from "../../lib/socket.js";
import { useAppointment, useCancelAppointment, useReactivateAppointment, useOfferAppointment, useUpdateAppointment, useAppointmentActivity, useAppointmentNotes, useAddAppointmentNote, useUploadAppointmentNoteImage, usePatchClockTimes, useAppointmentMedia, useManualConfirm, useUnassignInterpreter, usePatchBilling, usePatchPayRate, useToggleNeedsUpdate, useDeleteOffer, useInterpreterConflicts, type BillingFields, type InterpreterConflictsMap } from "../../hooks/useAppointments.js";
import { useInterpreters } from "../../hooks/useInterpreters.js";
import { useClinic, useClinics, useClinicDoctors } from "../../hooks/useClinics.js";
import { useAgencies } from "../../hooks/useAgencies.js";
import { usePatients, useUpdatePatient } from "../../hooks/usePatients.js";
import { useDebouncedSearch } from "../../hooks/useDebouncedSearch.js";
import { useOrgTimezone, useSystemSettings, useInterpreterRates, useShowLanguage } from "../../hooks/useSettings.js";
import { formatInTz, toTzDateTimeInput, fromTzDateTimeInput } from "../../lib/timezone.js";
import { PageHeader } from "../../components/shared/PageHeader.js";
import { LoadingSpinner } from "../../components/shared/LoadingSpinner.js";
import { NoteInput } from "../../components/shared/NoteInput.js";
import { StatusBadge } from "../../components/shared/StatusBadge.js";
import { AutocompleteInput } from "../../components/shared/AutocompleteInput.js";
import { Card, CardContent, CardHeader, CardTitle } from "../../components/ui/card.js";
import { Button } from "../../components/ui/button.js";
import { Input } from "../../components/ui/input.js";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from "../../components/ui/dialog.js";
import { toast } from "../../hooks/use-toast.js";
import { getApiErrorMessage } from "../../lib/api.js";
import { MapPin, ParkingCircle, ExternalLink, ClipboardList, StickyNote, Copy, Pencil, FileCheck, Images, AlertTriangle, UserX } from "lucide-react";
import { DateTimePicker } from "../../components/ui/date-time-picker.js";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../../components/ui/select.js";
import { DurationInput } from "../../components/shared/DurationInput.js";
import { PhoneLink } from "../../components/shared/PhoneLink.js";

const LANGUAGES = ["Spanish", "French", "Tagalog", "Russian", "Mandarin"];

function formatDuration(minutes: number): string {
  const hrs = parseFloat((minutes / 60).toFixed(2));
  return `${hrs} ${hrs === 1 ? "hr" : "hrs"}`;
}

type FormState = {
  date_time: string;
  duration_minutes: number;
  certification_id: string;
  language: string;
  interpreter_type_required: "certified" | "qualified";
  appointment_activity_type_id: string | null;
  clinic_id: string;
  agency_id: string;
  patient_id: string;
  referring_physician: string;
  po_number: string;
  billing_interpreter: string;
  interpreter_b_id: string;
  pre_auth_amount: number;
  pre_auth_mileage: number;
  dob: string; // "YYYY-MM-DD" or ""
  status: string;
};

function ClinicConfirmedToggle({ appointmentId, confirmed, label }: { appointmentId: string; confirmed: boolean; label: string }) {
  const patch = usePatchBilling(appointmentId);
  return (
    <div className="flex items-center justify-between text-sm">
      <span className="text-muted-foreground">{label}</span>
      <div className="flex rounded-md border overflow-hidden text-xs font-medium">
        <button
          type="button"
          onClick={() => patch.mutate({ clinic_confirmed: false })}
          disabled={patch.isPending}
          className={`px-3 py-1.5 transition-colors ${!confirmed ? "bg-primary text-primary-foreground" : "bg-background text-muted-foreground hover:bg-muted"}`}
        >
          Not Confirmed
        </button>
        <button
          type="button"
          onClick={() => patch.mutate({ clinic_confirmed: true })}
          disabled={patch.isPending}
          className={`px-3 py-1.5 transition-colors ${confirmed ? "bg-green-600 text-white" : "bg-background text-muted-foreground hover:bg-muted"}`}
        >
          Confirmed
        </button>
      </div>
    </div>
  );
}

function NeedsUpdateButton({ appointmentId, needsUpdate }: { appointmentId: string; needsUpdate: boolean }) {
  const { t } = useTranslation();
  const toggle = useToggleNeedsUpdate(appointmentId);
  return (
    <div className="flex items-center justify-between text-sm">
      <span className="text-muted-foreground">{t("appointments.needs_update")}</span>
      <button
        type="button"
        onClick={() => toggle.mutate()}
        disabled={toggle.isPending}
        className={`px-4 py-1.5 rounded-md text-xs font-medium border transition-colors ${
          needsUpdate
            ? "bg-red-100 border-red-300 text-red-700 hover:bg-red-200"
            : "bg-muted border-input text-muted-foreground hover:bg-accent"
        }`}
      >
        {t("appointments.update_btn")}
      </button>
    </div>
  );
}

export function AppointmentDetailPage() {
  const { id } = useParams<{ id: string }>();
  const { t } = useTranslation();
  const navigate = useNavigate();
  const tz = useOrgTimezone();
  const showLanguage = useShowLanguage();
  const { data: settingsData } = useSystemSettings();
  const allowManualConfirm = (settingsData as Record<string, unknown>)?.allow_manual_confirm as boolean ?? false;
  const [selectedInterpreters, setSelectedInterpreters] = useState<string[]>([]);
  const [editing, setEditing] = useState(false);
  const [form, setForm] = useState<FormState>({} as FormState);
  const [noteText, setNoteText] = useState("");
  const [editingClockIn, setEditingClockIn] = useState(false);
  const [editingPatientArrived, setEditingPatientArrived] = useState(false);
  const [editingClockOut, setEditingClockOut] = useState(false);
  const [clockInForm, setClockInForm] = useState("");
  const [patientArrivedForm, setPatientArrivedForm] = useState("");
  const [clockOutForm, setClockOutForm] = useState("");
  const [debouncedPatientSearch, handlePatientSearch] = useDebouncedSearch();
  const [confirmUnassign, setConfirmUnassign] = useState(false);
  const [editingPayRate, setEditingPayRate] = useState(false);
  const [payRateForm, setPayRateForm] = useState("");
  const [pendingAgencyId, setPendingAgencyId] = useState<string | null>(null);
  const [activityPage, setActivityPage] = useState(0);
  const [highlightPo, setHighlightPo] = useState(false);
  const poRef = useRef<HTMLDivElement>(null);
  const [conflictWarning, setConflictWarning] = useState<{ interpreterIds: string[]; conflicts: Array<{ name: string; date_time: string; clinic_name: string }> } | null>(null);

  const { data: appt, isLoading, refetch } = useAppointment(id!);

  useEffect(() => {
    const socket = getSocket();
    const handler = (data: { appointmentId: string }) => {
      if (data.appointmentId === id) refetch();
    };
    socket.on("appointment:offer_updated", handler);
    return () => { socket.off("appointment:offer_updated", handler); };
  }, [id, refetch]);

  const cancel = useCancelAppointment(id!);
  const reactivate = useReactivateAppointment(id!);
  const offer = useOfferAppointment(id!);
  const update = useUpdateAppointment(id!);
  const patchClock = usePatchClockTimes(id!);
  const patientId = ((appt as Record<string, unknown>)?.patient as Record<string, unknown> | null | undefined)?.id as string | undefined;
  const updatePatient = useUpdatePatient(patientId ?? "");
  const { data: activityLog } = useAppointmentActivity(id!);
  const { data: adminNotes } = useAppointmentNotes(id!);
  const addNote = useAddAppointmentNote(id!);
  const uploadNoteImage = useUploadAppointmentNoteImage(id!);
  const { data: mediaData } = useAppointmentMedia(id!);
  const manualConfirm = useManualConfirm(id!);
  const unassign = useUnassignInterpreter(id!);
  const patchPayRate = usePatchPayRate(id!);
  const deleteOffer = useDeleteOffer(id!);
  const toggleNeedsUpdate = useToggleNeedsUpdate(id!);

  // Lookup data for edit mode
  const { data: clinicsData } = useClinics({ limit: "500" });
  const { data: agenciesData } = useAgencies({ limit: "500" });
  const { data: patientsData } = usePatients({
    limit: "50",
    ...(debouncedPatientSearch ? { search: debouncedPatientSearch } : {}),
  });
  const { data: settings } = useSystemSettings();
  const { data: ratesData } = useInterpreterRates();

  const clinicOptions = ((clinicsData?.data ?? []) as Array<{ id: string; name: string }>).map((c) => ({ value: c.id, label: c.name }));
  const agencyOptions = ((agenciesData?.data ?? []) as Array<{ id: string; name: string }>).map((a) => ({ value: a.id, label: a.name }));
  const patientOptions = ((patientsData?.data ?? []) as Array<{ id: string; name: string }>).map((p) => ({ value: p.id, label: p.name }));
  const certifications = ((settings as Record<string, unknown> | undefined)?.certifications ?? []) as Array<{ id: string; name: string }>;
  const certQualTypes = certifications.filter((c) => c.name === "Certified" || c.name === "Qualified");
  const activityTypes = ((settings as Record<string, unknown> | undefined)?.appointment_activity_types ?? []) as Array<{ id: string; name: string }>;
  const interpreterRates = ratesData?.data ?? [];

  const a = appt as Record<string, unknown> | undefined;
  const isCertified = a?.interpreter_type_required === "certified";
  const apptDateTime = a?.date_time as string | undefined;
  const isPastAppointment = apptDateTime ? new Date(apptDateTime) < new Date() : false;

  const { data: interpreters } = useInterpreters({
    limit: "100",
    ...(isCertified ? { type: "certified" } : {}),
    ...(apptDateTime ? { check_availability_on: apptDateTime } : {}),
    ...(isPastAppointment ? { include_inactive: "true" } : {}),
  });

  const apptDuration = a?.duration_minutes as number | undefined;
  const { data: interpreterConflicts } = useInterpreterConflicts(apptDateTime, apptDuration, id);

  const clinicId = (a?.clinic as Record<string, unknown>)?.id as string | undefined;
  // In edit mode, track which clinic is selected so provider list updates immediately
  const editClinicId = editing ? form.clinic_id : (clinicId ?? "");
  const { data: clinicDoctors } = useClinicDoctors(editClinicId);
  const providerOptions = ((clinicDoctors ?? []) as Array<{ id: string; name: string }>)
    .map((d) => ({ value: d.name, label: d.name }));
  const { data: clinicData } = useClinic(clinicId ?? "");
  const excludedFromClinic = new Set(
    ((clinicData as Record<string, unknown>)?.interpreters_not_allowed as Array<{ id: string }> ?? []).map((i) => i.id),
  );

  const clinicRaw = clinicData as Record<string, unknown> | undefined;
  const clinicCityRaw = (clinicRaw?.city as string | null | undefined)?.trim()
    || extractCityFromAddress(clinicRaw?.address as string | null | undefined);
  const clinicCity = clinicCityRaw?.toLowerCase() ?? null;
  const clinicCityDisplay = clinicCityRaw ?? null;
  const allInterpreterList = (interpreters?.data ?? []) as Array<Record<string, unknown>>;
  const cityMatchedIds = new Set(
    clinicCity
      ? allInterpreterList
          .filter((i) =>
            ((i.preferred_cities as string[] | undefined) ?? []).some(
              (c) => c.trim().toLowerCase() === clinicCity,
            ),
          )
          .map((i) => i.id as string)
      : allInterpreterList.map((i) => i.id as string),
  );
  const interpretersForOffer = [...allInterpreterList].sort((a, b) => {
    const aMatch = cityMatchedIds.has(a.id as string) ? 0 : 1;
    const bMatch = cityMatchedIds.has(b.id as string) ? 0 : 1;
    return aMatch - bMatch;
  });

  if (isLoading) return <LoadingSpinner />;
  if (!appt || !a) return <p>{t("common.not_found")}</p>;

  function startEdit() {
    setForm({
      date_time: toTzDateTimeInput(a!.date_time as string, tz),
      duration_minutes: a!.duration_minutes as number,
      certification_id: (a!.certification as Record<string, unknown>)?.id as string ?? "",
      language: a!.language as string ?? "",
      interpreter_type_required: (a!.interpreter_type_required as string)?.toLowerCase() as "certified" | "qualified",
      appointment_activity_type_id: (a!.appointment_activity_type_id as string | null) ?? null,
      clinic_id: (a!.clinic as Record<string, unknown>)?.id as string ?? "",
      agency_id: (a!.agency as Record<string, unknown>)?.id as string ?? "",
      patient_id: (a!.patient as Record<string, unknown>)?.id as string ?? "",
      referring_physician: a!.referring_physician as string ?? "",
      po_number: a!.po_number as string ?? "",
      billing_interpreter: a!.billing_interpreter as string ?? "",
      interpreter_b_id: (a!.interpreter_b_id as string) ?? "",
      pre_auth_amount: Number(a!.pre_auth_amount ?? 0),
      pre_auth_mileage: Number(a!.pre_auth_mileage ?? 0),
      dob: ((a!.patient as Record<string, unknown>)?.date_of_birth as string | null)?.slice(0, 10) ?? "",
      status: a!.status as string,
    });
    setEditing(true);
  }

  function set<K extends keyof FormState>(key: K, value: FormState[K]) {
    setForm((f) => ({ ...f, [key]: value }));
  }

  async function save() {
    try {
      await update.mutateAsync({
        date_time: fromTzDateTimeInput(form.date_time, tz),
        duration_minutes: form.duration_minutes,
        ...(form.certification_id ? { certification_id: form.certification_id } : {}),
        ...(form.language ? { language: form.language } : {}),
        ...(form.interpreter_type_required ? { interpreter_type_required: form.interpreter_type_required } : {}),
        appointment_activity_type_id: form.appointment_activity_type_id || null,
        ...(form.clinic_id ? { clinic_id: form.clinic_id } : {}),
        ...(form.agency_id ? { agency_id: form.agency_id } : {}),
        ...(form.patient_id ? { patient_id: form.patient_id } : {}),
        referring_physician: form.referring_physician || undefined,
        po_number: form.po_number || undefined,
        billing_interpreter: form.interpreter_b_id
          ? ((allInterpreterList.find((i) => i.id === form.interpreter_b_id)?.name as string) ?? (form.billing_interpreter || null))
          : null,
        interpreter_b_id: form.interpreter_b_id || null,
        pre_auth_amount: form.pre_auth_amount,
        pre_auth_mileage: Math.round(form.pre_auth_mileage),
        ...(form.status !== (a!.status as string) ? { status: form.status as import("@dorada/types").AppointmentStatus } : {}),
      });
    } catch (err) {
      console.error("[save] appointment update failed:", err);
      const msg = err instanceof Error ? err.message : "";
      const code = (err as Record<string, unknown>)?.code as string | undefined;
      toast({ title: msg || t("common.error"), description: code, variant: "destructive" });
      return;
    }
    if (patientId) {
      try {
        await updatePatient.mutateAsync({ date_of_birth: form.dob || null });
      } catch {
        // DOB update failure is non-fatal; appointment was already saved
      }
    }
    toast({ title: t("appointments.updated") });
    setEditing(false);
  }

  async function handleCancel() {
    try {
      await cancel.mutateAsync(undefined);
      toast({ title: t("appointments.cancelled") });
    } catch (err) {
      toast({ title: t("common.error"), description: getApiErrorMessage(err), variant: "destructive" });
    }
  }

  async function handleReactivate() {
    try {
      await reactivate.mutateAsync(undefined);
      toast({ title: t("appointments.reactivated") });
    } catch (err) {
      toast({ title: t("common.error"), description: getApiErrorMessage(err), variant: "destructive" });
    }
  }

  async function handleOffer() {
    if (!selectedInterpreters.length) return;

    if (interpreterConflicts && apptDateTime && apptDuration) {
      const apptStart = new Date(apptDateTime).getTime();
      const apptEnd = apptStart + (apptDuration as number) * 60_000;
      const warnings: Array<{ name: string; date_time: string; clinic_name: string }> = [];
      const warningIds: string[] = [];

      for (const iid of selectedInterpreters) {
        const conflicts = interpreterConflicts[iid];
        if (!conflicts?.length) continue;
        for (const c of conflicts) {
          const cStart = new Date(c.date_time).getTime();
          const cEnd = cStart + c.duration_minutes * 60_000;
          const overlapStart = Math.max(apptStart, cStart);
          const overlapEnd = Math.min(apptEnd, cEnd);
          const overlapMinutes = Math.max(0, (overlapEnd - overlapStart) / 60_000);
          if (overlapMinutes > 60) {
            const interpName = (allInterpreterList.find((i) => i.id === iid)?.name as string) ?? iid;
            warnings.push({ name: interpName, date_time: c.date_time, clinic_name: c.clinic_name });
            if (!warningIds.includes(iid)) warningIds.push(iid);
          }
        }
      }

      if (warnings.length > 0) {
        setConflictWarning({ interpreterIds: selectedInterpreters, conflicts: warnings });
        return;
      }
    }

    await doOffer(selectedInterpreters);
  }

  async function doOffer(interpreterIds: string[]) {
    try {
      await offer.mutateAsync({ interpreter_ids: interpreterIds });
      toast({ title: t("appointments.offered") });
      setSelectedInterpreters([]);
      setConflictWarning(null);
    } catch (err) {
      const message = (err instanceof Error && err.message) ? err.message : t("common.error");
      const code = (err as Record<string, unknown>)?.code as string | undefined;
      toast({ title: message, description: code ?? undefined, variant: "destructive" });
    }
  }

  return (
    <div className="space-y-6">
      <PageHeader
        title={t("appointments.detail_title")}
        actions={
          <div className="flex gap-2">
            {editing ? (
              <>
                <Button onClick={save} disabled={update.isPending}>{t("common.save")}</Button>
                <Button variant="outline" onClick={() => setEditing(false)}>{t("common.cancel")}</Button>
              </>
            ) : (
              <>
                <Button variant="outline" onClick={startEdit}>{t("common.edit")}</Button>
                <Button variant="outline" onClick={() => navigate("/appointments/new", {
                  state: {
                    prefill: {
                      duration_minutes: a.duration_minutes,
                      certification_id: a.certification_id,
                      language: a.language,
                      interpreter_type_required: a.interpreter_type_required,
                      appointment_activity_type_id: a.appointment_activity_type_id,
                      clinic_id: (a.clinic as Record<string, unknown>)?.id,
                      agency_id: (a.agency as Record<string, unknown>)?.id,
                      patient_id: (a.patient as Record<string, unknown>)?.id,
                      referring_physician: a.referring_physician,
                      pre_auth_amount: a.pre_auth_amount,
                      pre_auth_mileage: a.pre_auth_mileage,
                    },
                  },
                })}>
                  <Copy className="h-4 w-4 mr-1.5" />{t("appointments.duplicate")}
                </Button>
                {a.status !== "completed" && a.status !== "cancelled" && (
                  <Button variant="destructive" onClick={handleCancel} disabled={cancel.isPending}>
                    {t("appointments.cancel")}
                  </Button>
                )}
                {a.status === "cancelled" && (
                  <Button onClick={handleReactivate} disabled={reactivate.isPending}>
                    {t("appointments.reactivate")}
                  </Button>
                )}
              </>
            )}
          </div>
        }
      />

      <div className="grid gap-6 lg:grid-cols-2">
        {/* ── LEFT COLUMN ── */}
        <div className="space-y-6">
          {/* Patient Details */}
          <Card>
            <CardHeader>
              <CardTitle>{t("appointments.patient_details")}</CardTitle>
            </CardHeader>
            <CardContent className="text-sm p-0 pb-2">
              {/* Patient */}
              <div className="px-6 py-2.5 even:bg-muted/40">
                {editing ? (
                  <InlineRow label={t("appointments.patient")}>
                    <AutocompleteInput options={patientOptions} value={form.patient_id} onChange={(v) => set("patient_id", v)} onSearchChange={handlePatientSearch} placeholder={t("common.search")} />
                  </InlineRow>
                ) : (
                  <Field label={t("appointments.patient")} value={
                    <button onClick={() => navigate(`/patients/${(a.patient as Record<string, unknown>)?.id as string}`)} className="font-bold text-primary hover:underline text-base">
                      {((a.patient as Record<string, unknown>)?.name as string ?? "—").toUpperCase()}
                    </button>
                  } />
                )}
              </div>

              {/* DOB */}
              <div className="px-6 py-2.5 even:bg-muted/40">
                {editing ? (
                  <InlineRow label={t("appointments.dob")}>
                    <Input type="date" className="h-7 text-sm" value={form.dob} onChange={(e) => set("dob", e.target.value)} />
                  </InlineRow>
                ) : (
                  <Field label={t("appointments.dob")} value={
                    (a.patient as Record<string, unknown>)?.date_of_birth
                      ? new Date((a.patient as Record<string, unknown>).date_of_birth as string).toLocaleDateString([], { year: "numeric", month: "long", day: "numeric", timeZone: "UTC" })
                      : "—"
                  } />
                )}
              </div>

              {/* Agency */}
              <div className="px-6 py-2.5 even:bg-muted/40">
                {editing ? (
                  <InlineRow label={t("appointments.agency")}>
                    <AutocompleteInput options={agencyOptions} value={form.agency_id} onChange={(v) => { if (v) { setPendingAgencyId(v); } else { set("agency_id", v); } }} placeholder={t("common.search")} />
                  </InlineRow>
                ) : (
                  <Field label={t("appointments.agency")} value={
                    (a.agency as Record<string, unknown>)?.id
                      ? <button type="button" className="text-primary hover:underline font-medium text-left" onClick={() => navigate(`/agencies/${(a.agency as Record<string, unknown>).id}`)}>{(a.agency as Record<string, unknown>).name as string}</button>
                      : "—"
                  } />
                )}
              </div>

              {/* PO Number */}
              <div ref={poRef} className={`px-6 py-2.5 even:bg-muted/40 transition-colors duration-300 ${highlightPo ? "ring-2 ring-inset ring-destructive bg-destructive/5" : ""}`}>
                {editing ? (
                  <InlineRow label={t("appointments.po_number")}>
                    <Input className="h-7 text-sm" value={form.po_number} onChange={(e) => set("po_number", e.target.value)} placeholder="—" />
                  </InlineRow>
                ) : (
                  <Field label={t("appointments.po_number")} value={(a.po_number as string) ?? "—"} />
                )}
              </div>
            </CardContent>
          </Card>

          {/* Interpreter Details */}
          <Card>
            <CardHeader>
              <CardTitle>{t("appointments.interpreter_details")}</CardTitle>
            </CardHeader>
            <CardContent className="text-sm p-0 pb-2">
              {/* Interpreter */}
              <div className="px-6 py-2.5 even:bg-muted/40">
                {editing ? (
                  <InlineRow label={t("appointments.interpreter")}>
                    <div className="flex items-center gap-2">
                      {(a.interpreter as Record<string, unknown>)?.name ? (
                        <>
                          <span className="font-bold text-sm">
                            {(a.interpreter as Record<string, unknown>)?.name as string}
                          </span>
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            className="h-7 text-destructive border-destructive hover:bg-destructive/10"
                            onClick={() => setConfirmUnassign(true)}
                          >
                            <UserX className="h-3.5 w-3.5 mr-1" />
                            {t("appointments.unassign")}
                          </Button>
                        </>
                      ) : (
                        <span className="text-sm text-muted-foreground">{t("appointments.unassigned")} — {t("appointments.select_interpreters_below", { defaultValue: "use the card below to assign" })}</span>
                      )}
                    </div>
                  </InlineRow>
                ) : (
                  <Field label={t("appointments.interpreter")} value={
                    (a.interpreter as Record<string, unknown>)?.id ? (
                      <button
                        type="button"
                        className="font-bold text-primary hover:underline text-left"
                        onClick={() => navigate(`/interpreters/${(a.interpreter as Record<string, unknown>).id}`)}
                      >
                        {(a.interpreter as Record<string, unknown>).name as string}
                      </button>
                    ) : (
                      <span className="font-bold">{t("appointments.unassigned")}</span>
                    )
                  } />
                )}
              </div>

              {/* Cert number */}
              {a.interpreter && (a.interpreter as Record<string, unknown>).certificate_number && (
                <div className="px-6 py-2.5 even:bg-muted/40">
                  <Field label={t("appointments.cert_number")} value={(a.interpreter as Record<string, unknown>).certificate_number as string} />
                </div>
              )}

              {/* Pay rate */}
              {a.interpreter && (
                <div className="px-6 py-2.5 even:bg-muted/40">
                  {editingPayRate ? (
                    <div className="flex items-center gap-2">
                      <span className="text-muted-foreground min-w-[120px]">{t("interpreters.pay_rate")}</span>
                      <span className="text-muted-foreground">$</span>
                      <Input
                        type="number"
                        step="0.01"
                        min="0"
                        className="w-24 h-7 text-sm"
                        value={payRateForm}
                        onChange={(e) => setPayRateForm(e.target.value)}
                        autoFocus
                      />
                      <span className="text-muted-foreground text-sm">/hr</span>
                      <Button size="sm" variant="default" className="h-7 text-xs" disabled={patchPayRate.isPending}
                        onClick={async () => {
                          const val = parseFloat(payRateForm);
                          if (isNaN(val) || val < 0) return;
                          try {
                            await patchPayRate.mutateAsync(val);
                            setEditingPayRate(false);
                            toast({ title: t("common.saved") });
                          } catch (err) { toast({ title: t("common.error"), description: getApiErrorMessage(err), variant: "destructive" }); }
                        }}
                      >{t("common.save")}</Button>
                      <Button size="sm" variant="ghost" className="h-7 text-xs" onClick={() => setEditingPayRate(false)}>{t("common.cancel")}</Button>
                    </div>
                  ) : (
                    <div className="flex items-baseline gap-2">
                      <Field label={t("interpreters.pay_rate")} value={
                        a.pay_rate != null
                          ? <span className="font-semibold">${Number(a.pay_rate).toFixed(2)}/hr <span className="text-xs text-muted-foreground font-normal">(override)</span></span>
                          : (a.interpreter as Record<string, unknown>).pay_rate != null
                            ? `$${Number((a.interpreter as Record<string, unknown>).pay_rate).toFixed(2)}/hr`
                            : "—"
                      } />
                      <button type="button" className="text-xs text-primary hover:underline ml-1"
                        onClick={() => {
                          setPayRateForm(a.pay_rate != null ? Number(a.pay_rate).toFixed(2) : (a.interpreter as Record<string, unknown>).pay_rate != null ? Number((a.interpreter as Record<string, unknown>).pay_rate).toFixed(2) : "");
                          setEditingPayRate(true);
                        }}
                      >{t("appointments.pay_rate_override")}</button>
                      {a.pay_rate != null && (
                        <button type="button" className="text-xs text-destructive hover:underline"
                          onClick={async () => {
                            try {
                              await patchPayRate.mutateAsync(null);
                              toast({ title: t("common.saved") });
                            } catch (err) { toast({ title: t("common.error"), description: getApiErrorMessage(err), variant: "destructive" }); }
                          }}
                        >{t("appointments.pay_rate_clear")}</button>
                      )}
                    </div>
                  )}
                </div>
              )}

              {/* Interpreter B */}
              <div className="px-6 py-2.5 even:bg-muted/40">
                {editing ? (
                  <InlineRow label={t("appointments.billing_interpreter")}>
                    <AutocompleteInput
                      options={allInterpreterList.map((i) => ({ value: i.id as string, label: i.name as string }))}
                      value={form.interpreter_b_id}
                      onChange={(v) => set("interpreter_b_id", v)}
                      placeholder="—"
                    />
                  </InlineRow>
                ) : (
                  <Field label={t("appointments.billing_interpreter")} value={
                    (a.interpreter_b as Record<string, unknown>)?.name as string ?? (a.billing_interpreter as string) ?? "—"
                  } />
                )}
              </div>

              {/* Interpreter B Cert number */}
              {(a.interpreter_b as Record<string, unknown>)?.certificate_number && (
                <div className="px-6 py-2.5 even:bg-muted/40">
                  <Field label={t("appointments.cert_number")} value={(a.interpreter_b as Record<string, unknown>).certificate_number as string} />
                </div>
              )}

              {/* Interpreter B Pay rate */}
              {(a.interpreter_b as Record<string, unknown>)?.pay_rate != null && (
                <div className="px-6 py-2.5 even:bg-muted/40">
                  <Field label={t("interpreters.pay_rate")} value={`$${Number((a.interpreter_b as Record<string, unknown>).pay_rate).toFixed(2)}/hr`} />
                </div>
              )}

              {/* Interpreter Type */}
              <div className="px-6 py-2.5 even:bg-muted/40">
                {editing ? (
                  <div className="space-y-1.5">
                    <span className="text-muted-foreground">{t("appointments.type")}</span>
                    <div className="flex gap-2">
                      {certQualTypes.map((ty) => (
                        <button key={ty.id} type="button" onClick={() => { set("certification_id", ty.id); set("interpreter_type_required", ty.name.toLowerCase() as "certified" | "qualified"); }}
                          className={`rounded-full border px-3 py-0.5 text-xs transition-colors ${form.certification_id === ty.id ? "border-primary bg-primary text-primary-foreground" : "border-input hover:bg-accent"}`}>
                          {ty.name}
                        </button>
                      ))}
                    </div>
                  </div>
                ) : (
                  <Field label={t("appointments.interpreter_type")} value={t(`interpreters.${a.interpreter_type_required as string}`, { defaultValue: a.interpreter_type_required as string })} />
                )}
              </div>

              {/* Status */}
              <div className="px-6 py-2.5 even:bg-muted/40">
                {editing ? (
                  <InlineRow label={t("appointments.status")} wide>
                    <Select value={form.status} onValueChange={(v) => set("status", v)}>
                      <SelectTrigger className="h-7 text-sm">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {[
                          "unassigned", "pending_offer", "accepted", "in_progress", "completed",
                          "cancelled", "late_cancellation", "no_show", "rescheduled",
                          "double_booking", "pt_speaks_eng", "dr_speaks_es",
                        ].map((s) => (
                          <SelectItem key={s} value={s}>
                            {t(`appointment.status.${s}`, { defaultValue: s.replace(/_/g, " ") })}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </InlineRow>
                ) : (
                  <Field label={t("appointments.status")} value={<StatusBadge status={a.status as string} />} />
                )}
              </div>
            </CardContent>
          </Card>
        </div>

        {/* ── RIGHT COLUMN ── */}
        <div className="space-y-6">
          {/* Appointment (location + scheduling) */}
          <AppointmentCard
            clinic={a.clinic as Record<string, unknown>}
            appointment={a}
            editing={editing}
            form={form}
            set={set}
            showLanguage={showLanguage}
            clinicOptions={clinicOptions}
            providerOptions={providerOptions}
            activityTypes={activityTypes}
            tz={tz}
            navigate={navigate}
            t={t}
          />
          <BillingCard appointmentId={id!} appointment={a} editing={editing} />
        </div>

        {a.shift_notes && (
          <Card>
            <CardHeader><CardTitle>{t("appointments.shift_notes")}</CardTitle></CardHeader>
            <CardContent><p className="text-sm">{a.shift_notes as string}</p></CardContent>
          </Card>
        )}
      </div>

      {(() => {
        const invoice = a.invoice as Record<string, unknown> | null | undefined;
        if (!invoice) return null;
        return (
          <Card className="border-orange-200 bg-orange-50">
            <CardContent className="flex items-center justify-between gap-4 py-4">
              <div className="flex items-center gap-3">
                <FileCheck className="h-5 w-5 shrink-0 text-orange-600" />
                <div>
                  <p className="font-semibold text-orange-900">{t("invoices.invoice_submitted")}</p>
                  <p className="text-sm text-orange-700">
                    ${Number(invoice.amount).toFixed(2)} · {t(`invoices.status_${invoice.status as string}`)} · {formatInTz(invoice.submitted_at as string, { dateStyle: "medium" }, tz)}
                  </p>
                </div>
              </div>
              <Button variant="outline" className="shrink-0 border-orange-300 bg-white text-orange-800 hover:bg-orange-100" onClick={() => navigate("/invoices")}>
                {t("invoices.review_and_approve")}
              </Button>
            </CardContent>
          </Card>
        );
      })()}

      {((a.offers as Array<Record<string, unknown>>) ?? []).some((o) => o.status === "pending" || o.status === "declined") && (
        <Card>
          <CardHeader><CardTitle>{t("appointments.pending_offers")}</CardTitle></CardHeader>
          <CardContent className="space-y-2">
            {((a.offers as Array<Record<string, unknown>>) ?? [])
              .filter((o) => o.status === "pending" || o.status === "declined")
              .map((o) => {
                const isDeclined = o.status === "declined";
                return (
                  <div
                    key={o.id as string}
                    className={`flex items-center justify-between rounded-md border p-3 text-sm ${
                      isDeclined
                        ? "bg-red-50 border-red-200 opacity-75"
                        : "bg-yellow-50 border-yellow-300"
                    }`}
                  >
                    <div className="flex items-center gap-2">
                      <span className={`font-medium ${isDeclined ? "text-muted-foreground line-through" : "text-yellow-900"}`}>
                        {(o.interpreter as Record<string, unknown>)?.name as string}
                      </span>
                      {o.message && (
                        <span className="rounded bg-amber-100 border border-amber-300 px-1.5 py-0.5 text-[11px] font-semibold text-amber-800">
                          {o.message as string}
                        </span>
                      )}
                    </div>
                    <div className="flex items-center gap-3">
                      {isDeclined ? (
                        <span className="rounded-full bg-red-100 border border-red-300 px-2.5 py-0.5 text-xs font-semibold text-red-700">
                          {t("appointments.offer_declined")}
                        </span>
                      ) : (
                        <>
                          <span className="text-yellow-700 text-xs font-medium">{t("appointments.offer_pending")}</span>
                          {allowManualConfirm && (
                            <label className="flex items-center gap-1.5 cursor-pointer select-none text-xs text-muted-foreground hover:text-foreground">
                              <input
                                type="checkbox"
                                className="h-4 w-4 rounded border-gray-300 accent-primary cursor-pointer"
                                disabled={manualConfirm.isPending}
                                onChange={() => {
                                  manualConfirm.mutate((o.interpreter as Record<string, unknown>)?.id as string, {
                                    onSuccess: () => toast({ title: t("appointments.manually_accepted") }),
                                    onError: (err) => toast({ title: t("common.error"), description: getApiErrorMessage(err), variant: "destructive" }),
                                  });
                                }}
                              />
                              {t("appointments.manually_confirm")}
                            </label>
                          )}
                          <button
                            type="button"
                            disabled={deleteOffer.isPending}
                            onClick={() => deleteOffer.mutate(o.id as string, {
                              onSuccess: () => toast({ title: "Offer deleted" }),
                              onError: (err) => toast({ title: t("common.error"), description: getApiErrorMessage(err), variant: "destructive" }),
                            })}
                            className="text-xs font-medium text-red-600 hover:text-red-800 hover:underline disabled:opacity-40"
                          >
                            Delete offer
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                );
              })}
          </CardContent>
        </Card>
      )}

      {/* Show whenever no interpreter is assigned — any status, including completed/cancelled,
          so an interpreter can be assigned to an old appointment for billing / records. */}
      {!(a.interpreter as Record<string, unknown>)?.id && (
        <Card>
          <CardHeader className="flex flex-row items-center justify-between gap-4">
            <div>
              <CardTitle>{t("appointments.select_interpreters")}</CardTitle>
              {clinicCityDisplay && (
                <p className="text-xs text-muted-foreground mt-1">
                  {t("appointments.city_filter_active").replace("{{city}}", clinicCityDisplay)}
                </p>
              )}
            </div>
            <Button onClick={handleOffer} disabled={offer.isPending || !selectedInterpreters.length} className="shrink-0">
              {t("appointments.offer_to_interpreters")}
            </Button>
          </CardHeader>
          <CardContent>
            <InterpreterSearch
              interpreters={interpretersForOffer}
              offers={(a.offers as Array<Record<string, unknown>>) ?? []}
              excludedFromClinic={excludedFromClinic}
              cityMatchedIds={cityMatchedIds}
              selectedInterpreters={selectedInterpreters}
              setSelectedInterpreters={setSelectedInterpreters}
              interpreterConflicts={interpreterConflicts ?? {}}
              tz={tz}
              t={t}
            />
          </CardContent>
        </Card>
      )}

      {/* Time tracking is available for every appointment (any status, incl.
          completed/cancelled) so all appointments can be billed / reported. */}
      <Card>
        <CardHeader>
          <CardTitle>{t("appointments.time_tracking")}</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4 text-sm">
          {/* Clock in row */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <span className="text-muted-foreground">{t("appointments.clock_in")}</span>
              {editingClockIn ? (
                <div className="flex gap-2">
                  <Button size="sm" disabled={patchClock.isPending} onClick={async () => {
                    try {
                      await patchClock.mutateAsync({ clock_in_time: clockInForm ? fromTzDateTimeInput(clockInForm, tz) : undefined });
                      await refetch();
                      toast({ title: t("common.saved") });
                      setEditingClockIn(false);
                    } catch (err) {
                      console.error("Clock-in save error:", err);
                      toast({ title: t("common.error"), description: (err as Error).message, variant: "destructive" });
                    }
                  }}>{t("common.save")}</Button>
                  <Button size="sm" variant="outline" onClick={() => setEditingClockIn(false)}>{t("common.cancel")}</Button>
                </div>
              ) : (
                <Button size="sm" variant="outline" onClick={() => {
                  setClockInForm(toTzDateTimeInput(new Date().toISOString(), tz));
                  setEditingClockIn(true);
                }}>
                  <Pencil className="mr-1.5 h-3.5 w-3.5" />{t("common.edit")}
                </Button>
              )}
            </div>
            {editingClockIn ? (
              <DateTimePicker value={clockInForm} onChange={setClockInForm} />
            ) : (
              <span className="font-medium">{a.clock_in_time ? formatInTz(a.clock_in_time as string, { dateStyle: "medium", timeStyle: "short" }, tz) : "—"}</span>
            )}
          </div>

          <div className="border-t" />

          {/* Patient arrived row */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <span className="text-muted-foreground">{t("appointments.patient_arrived")}</span>
              {editingPatientArrived ? (
                <div className="flex gap-2">
                  <Button size="sm" disabled={patchClock.isPending} onClick={async () => {
                    try {
                      await patchClock.mutateAsync({ patient_arrived_at: patientArrivedForm ? fromTzDateTimeInput(patientArrivedForm, tz) : undefined });
                      await refetch();
                      toast({ title: t("common.saved") });
                      setEditingPatientArrived(false);
                    } catch (err) {
                      toast({ title: t("common.error"), description: getApiErrorMessage(err), variant: "destructive" });
                    }
                  }}>{t("common.save")}</Button>
                  <Button size="sm" variant="outline" onClick={() => setEditingPatientArrived(false)}>{t("common.cancel")}</Button>
                </div>
              ) : (
                <Button size="sm" variant="outline" onClick={() => {
                  setPatientArrivedForm(toTzDateTimeInput(new Date().toISOString(), tz));
                  setEditingPatientArrived(true);
                }}>
                  <Pencil className="mr-1.5 h-3.5 w-3.5" />{t("common.edit")}
                </Button>
              )}
            </div>
            {editingPatientArrived ? (
              <DateTimePicker value={patientArrivedForm} onChange={setPatientArrivedForm} />
            ) : (
              <span className="font-medium">{a.patient_arrived_at ? formatInTz(a.patient_arrived_at as string, { dateStyle: "medium", timeStyle: "short" }, tz) : "—"}</span>
            )}
          </div>

          <div className="border-t" />

          {/* Clock out row */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <span className="text-muted-foreground">{t("appointments.clock_out")}</span>
              {editingClockOut ? (
                <div className="flex gap-2">
                  <Button size="sm" disabled={patchClock.isPending} onClick={async () => {
                    try {
                      await patchClock.mutateAsync({ clock_out_time: clockOutForm ? fromTzDateTimeInput(clockOutForm, tz) : undefined });
                      await refetch();
                      toast({ title: t("common.saved") });
                      setEditingClockOut(false);
                    } catch (err) {
                      toast({ title: t("common.error"), description: getApiErrorMessage(err), variant: "destructive" });
                    }
                  }}>{t("common.save")}</Button>
                  <Button size="sm" variant="outline" onClick={() => setEditingClockOut(false)}>{t("common.cancel")}</Button>
                </div>
              ) : (
                <Button size="sm" variant="outline" onClick={() => {
                  setClockOutForm(toTzDateTimeInput(new Date().toISOString(), tz));
                  setEditingClockOut(true);
                }}>
                  <Pencil className="mr-1.5 h-3.5 w-3.5" />{t("common.edit")}
                </Button>
              )}
            </div>
            {editingClockOut ? (
              <DateTimePicker value={clockOutForm} onChange={setClockOutForm} />
            ) : (
              <span className="font-medium">{a.clock_out_time ? formatInTz(a.clock_out_time as string, { dateStyle: "medium", timeStyle: "short" }, tz) : "—"}</span>
            )}
          </div>

          {a.clock_in_lat != null && (
            <>
              <div className="border-t" />
              <div className="space-y-1">
                <span className="text-muted-foreground text-sm">{t("appointments.clock_in_location")}</span>
                {(() => {
                  const distMi = a.clock_in_distance_miles as number | null;
                  const lat = a.clock_in_lat as number;
                  const lng = a.clock_in_lng as number;
                  const mapsUrl = `https://www.google.com/maps?q=${lat},${lng}`;
                  const isFar = distMi != null && distMi > 1;
                  return (
                    <div className="flex items-center gap-2 flex-wrap">
                      <a
                        href={mapsUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-sm font-medium text-primary hover:underline tabular-nums"
                      >
                        {lat.toFixed(5)}, {lng.toFixed(5)}
                      </a>
                      {distMi != null && (
                        <span className={`inline-flex items-center gap-1 text-xs font-medium rounded-full border px-2 py-0.5 ${
                          isFar
                            ? "bg-red-50 border-red-300 text-red-700"
                            : "bg-green-50 border-green-300 text-green-700"
                        }`}>
                          {isFar && <AlertTriangle className="h-3 w-3" />}
                          {distMi.toFixed(2)} mi from clinic
                        </span>
                      )}
                    </div>
                  );
                })()}
              </div>
            </>
          )}
          {(a.actual_duration_minutes || a.billable_duration_minutes) && (
            <>
              <div className="border-t" />
              <div className="space-y-2">
                {a.actual_duration_minutes && <Field label={t("appointments.actual_duration")} value={formatDuration(a.actual_duration_minutes as number)} />}
                {a.billable_duration_minutes && <Field label={t("appointments.billable_duration")} value={formatDuration(a.billable_duration_minutes as number)} />}
              </div>
            </>
          )}
        </CardContent>
      </Card>

      {((mediaData as Array<Record<string, unknown>>) ?? []).length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Images className="h-4 w-4" /> {t("appointments.photos")}
            </CardTitle>
          </CardHeader>
          <CardContent>
            <div className="flex flex-wrap gap-3">
              {(mediaData as Array<{ id: string; public_url: string; filename: string; mime_type: string; uploaded_at: string; interpreter: { name: string } }>).map((m) => (
                <a key={m.id} href={m.public_url} target="_blank" rel="noopener noreferrer" className="group relative">
                  <img
                    src={m.public_url}
                    alt={m.filename}
                    className="h-28 w-28 rounded-lg object-cover border border-border group-hover:opacity-90 transition-opacity"
                  />
                  <div className="absolute bottom-0 left-0 right-0 rounded-b-lg bg-black/50 px-2 py-1 opacity-0 group-hover:opacity-100 transition-opacity">
                    <p className="text-[10px] text-white truncate">{m.interpreter?.name}</p>
                  </div>
                </a>
              ))}
            </div>
          </CardContent>
        </Card>
      )}

      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <StickyNote className="h-4 w-4" /> {t("appointments.admin_notes")}
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <NoteInput
              value={noteText}
              onChange={setNoteText}
              onSave={async (imgUrl) => { await addNote.mutateAsync({ content: noteText.trim(), image_url: imgUrl }); setNoteText(""); }}
              isSaving={addNote.isPending}
              onUploadImage={async (file) => { const res = await uploadNoteImage.mutateAsync(file); return res.url; }}
              placeholder={t("appointments.admin_notes_placeholder")}
              saveLabel={t("common.save")}
            />
            {((adminNotes as Array<Record<string, unknown>>) ?? []).length > 0 && (
              <div className="space-y-3 border-t pt-3">
                {(adminNotes as Array<Record<string, unknown>>).map((n) => (
                  <div key={n.id as string} className="space-y-1">
                    <div className="flex items-center gap-2 text-xs text-muted-foreground">
                      <span className="font-medium text-foreground">{n.admin_name as string}</span>
                      <span>·</span>
                      <span>{formatInTz(n.created_at as string, { dateStyle: "medium", timeStyle: "short" }, tz)}</span>
                    </div>
                    <p className="text-sm whitespace-pre-wrap">{n.content as string}</p>
                    {n.image_url && (
                      <a href={n.image_url as string} target="_blank" rel="noopener noreferrer">
                        <img src={n.image_url as string} alt="note attachment" className="mt-1 max-h-48 w-auto rounded-md border object-cover hover:opacity-90 transition-opacity" />
                      </a>
                    )}
                  </div>
                ))}
              </div>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <ClipboardList className="h-4 w-4" /> {t("appointments.activity_log")}
            </CardTitle>
          </CardHeader>
          <CardContent>
            {!((activityLog as Array<Record<string, unknown>>) ?? []).length ? (
              <p className="text-sm text-muted-foreground">{t("appointments.no_activity")}</p>
            ) : (() => {
              const allEntries = activityLog as Array<Record<string, unknown>>;
              const PAGE_SIZE = 15;
              const totalPages = Math.ceil(allEntries.length / PAGE_SIZE);
              const pageEntries = allEntries.slice(activityPage * PAGE_SIZE, (activityPage + 1) * PAGE_SIZE);
              return (
                <>
                  <ol className="relative border-l border-border ml-2 space-y-4">
                    {pageEntries.map((entry) => (
                      <li key={entry.id as string} className="ml-4">
                        <div className="absolute -left-1.5 mt-1.5 h-3 w-3 rounded-full border bg-background border-border" />
                        <p className="text-xs text-muted-foreground">
                          {formatInTz(entry.created_at as string, { dateStyle: "medium", timeStyle: "short" }, tz)}
                          {" · "}
                          <span className="font-medium text-foreground">{entry.admin_name as string}</span>
                        </p>
                        <p className="text-sm mt-0.5 capitalize">{t(`appointments.activity_${entry.action as string}`, { defaultValue: entry.action as string })}
                          {entry.detail ? <span className="text-muted-foreground"> — {entry.detail as string}</span> : null}
                        </p>
                      </li>
                    ))}
                  </ol>
                  {totalPages > 1 && (
                    <div className="flex items-center justify-between mt-4 pt-3 border-t border-border">
                      <button
                        type="button"
                        onClick={() => setActivityPage((p) => Math.max(0, p - 1))}
                        disabled={activityPage === 0}
                        className="flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground disabled:opacity-40 disabled:cursor-not-allowed"
                      >
                        ← Previous
                      </button>
                      <span className="text-xs text-muted-foreground">
                        {activityPage + 1} / {totalPages}
                      </span>
                      <button
                        type="button"
                        onClick={() => setActivityPage((p) => Math.min(totalPages - 1, p + 1))}
                        disabled={activityPage === totalPages - 1}
                        className="flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground disabled:opacity-40 disabled:cursor-not-allowed"
                      >
                        Next →
                      </button>
                    </div>
                  )}
                </>
              );
            })()}
          </CardContent>
        </Card>
      </div>

      {/* Unassign interpreter confirmation dialog */}
      <Dialog open={confirmUnassign} onOpenChange={setConfirmUnassign}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("appointments.unassign_confirm_title")}</DialogTitle>
          </DialogHeader>
          <p className="text-sm text-muted-foreground">
            {t("appointments.unassign_confirm_body", {
              name: ((appt as Record<string, unknown>)?.interpreter as Record<string, unknown>)?.name as string ?? "",
            })}
          </p>
          <DialogFooter>
            <Button variant="outline" onClick={() => setConfirmUnassign(false)} disabled={unassign.isPending}>
              {t("common.cancel")}
            </Button>
            <Button
              variant="destructive"
              disabled={unassign.isPending}
              onClick={async () => {
                try {
                  await unassign.mutateAsync();
                  toast({ title: t("appointments.interpreter_unassigned") });
                  setConfirmUnassign(false);
                  setEditing(false);
                } catch (err) {
                  console.error("unassign failed", err);
                  const msg = err instanceof Error ? err.message : t("common.error");
                  toast({ title: t("common.error"), description: msg, variant: "destructive" });
                }
              }}
            >
              {t("appointments.unassign")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Interpreter conflict warning dialog */}
      <Dialog open={conflictWarning !== null} onOpenChange={(open) => { if (!open) setConflictWarning(null); }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("appointments.interpreter_conflict_title")}</DialogTitle>
          </DialogHeader>
          <div className="space-y-2 text-sm">
            {conflictWarning?.conflicts.map((c, i) => (
              <p key={i} className="text-muted-foreground">
                <span className="font-medium text-foreground">{c.name}</span>{" "}
                {t("appointments.interpreter_conflict_detail")
                  .replace("{{time}}", formatInTz(c.date_time, { timeStyle: "short" }, tz))
                  .replace("{{clinic}}", c.clinic_name)}
              </p>
            ))}
          </div>
          <p className="text-sm text-muted-foreground">{t("appointments.interpreter_conflict_confirm")}</p>
          <DialogFooter>
            <Button variant="outline" onClick={() => setConflictWarning(null)}>{t("common.cancel")}</Button>
            <Button onClick={() => { if (conflictWarning) doOffer(conflictWarning.interpreterIds); }}>{t("common.ok")}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={pendingAgencyId !== null} onOpenChange={(open) => { if (!open) setPendingAgencyId(null); }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("appointments.agency")}</DialogTitle>
            <DialogDescription>{t("appointments.agency_order_check")}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setPendingAgencyId(null)}>{t("common.no")}</Button>
            <Button onClick={() => { set("agency_id", pendingAgencyId!); setPendingAgencyId(null); }}>{t("common.yes")}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

const BILLING_STATUSES = [
  "Pending Approval",
  "Approved",
  "Invoiced",
  "Billed",
  "Payment Under Claim",
  "Lost",
  "Not Paid",
  "Retro",
  "Paid",
];

function BillingCard({ appointmentId, appointment, editing }: { appointmentId: string; appointment: Record<string, unknown>; editing: boolean }) {
  const { t } = useTranslation();
  const patch = usePatchBilling(appointmentId);

  const b = appointment as unknown as BillingFields & Record<string, unknown>;
  const rawAmount = b.billing_amount as unknown as string | number | null;
  const initialAmount = rawAmount != null && Number(rawAmount) !== 0 ? String(rawAmount) : "";
  const [amountInput, setAmountInput] = useState(initialAmount);
  const [statusOpen, setStatusOpen] = useState(false);
  const [statusSearch, setStatusSearch] = useState("");
  const statusRef = useRef<HTMLDivElement>(null);

  const currentStatus = (b.billing_status as string) ?? "";
  const filteredStatuses = statusSearch.trim()
    ? BILLING_STATUSES.filter((s) => s.toLowerCase().includes(statusSearch.toLowerCase()))
    : BILLING_STATUSES;

  function saveAmount() {
    const val = amountInput.trim() === "" ? null : parseFloat(amountInput);
    if (val !== null && isNaN(val)) return;
    patch.mutate({ billing_amount: val });
  }

  function selectStatus(status: string) {
    patch.mutate({ billing_status: status });
    setStatusOpen(false);
    setStatusSearch("");
  }

  useEffect(() => {
    function handleClickOutside(e: MouseEvent) {
      if (statusRef.current && !statusRef.current.contains(e.target as Node)) {
        setStatusOpen(false);
        setStatusSearch("");
      }
    }
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, []);

  const statusColorClass =
    currentStatus === "Paid" ? "text-green-700 font-bold" :
    currentStatus === "Lost" ? "text-red-700 font-bold" :
    "font-bold";

  return (
    <Card>
      <CardHeader className="pb-2 pt-4 px-4">
        <CardTitle>{t("appointments.billing")}</CardTitle>
      </CardHeader>
      <CardContent className="px-4 pb-4 space-y-4">
        {/* Billing amount */}
        <div className="flex items-center justify-between text-sm">
          <span className="text-muted-foreground">{t("appointments.billing_amount")}</span>
          {editing ? (
            <div className="flex items-center gap-1">
              <span className="text-muted-foreground">$</span>
              <input
                type="number"
                min="0"
                step="0.01"
                className="w-28 rounded-md border px-2 py-1.5 text-sm text-right bg-background"
                value={amountInput}
                onChange={(e) => setAmountInput(e.target.value)}
                onBlur={saveAmount}
                onKeyDown={(e) => { if (e.key === "Enter") { e.currentTarget.blur(); } }}
                disabled={patch.isPending}
                placeholder="0.00"
              />
            </div>
          ) : (
            <span>{rawAmount != null && Number(rawAmount) !== 0 ? `$${Number(rawAmount).toFixed(2)}` : "—"}</span>
          )}
        </div>

        <div className="border-t" />

        {/* Billing status */}
        <div className="flex items-center justify-between text-sm">
          <span className="text-muted-foreground">{t("appointments.billing_status")}</span>
          {editing ? (
            <div ref={statusRef} className="relative w-48">
              <button
                type="button"
                onClick={() => { setStatusOpen(!statusOpen); setStatusSearch(""); }}
                disabled={patch.isPending}
                className={`w-full rounded-md border px-3 py-1.5 text-sm text-left bg-background hover:bg-muted transition-colors ${
                  currentStatus === "Paid" ? "border-green-500 text-green-700 font-medium" :
                  currentStatus === "Lost" ? "border-red-300 text-red-700 font-medium" :
                  ""
                }`}
              >
                {currentStatus || <span className="text-muted-foreground">{t("common.select")}</span>}
              </button>
              {statusOpen && (
                <div className="absolute z-50 right-0 mt-1 w-full rounded-md border bg-popover shadow-md">
                  <input
                    type="text"
                    value={statusSearch}
                    onChange={(e) => setStatusSearch(e.target.value)}
                    placeholder={t("common.search")}
                    className="w-full border-b px-3 py-2 text-sm bg-background outline-none"
                    autoFocus
                  />
                  <ul className="max-h-52 overflow-y-auto">
                    {filteredStatuses.map((s) => (
                      <li
                        key={s}
                        onMouseDown={(e) => { e.preventDefault(); selectStatus(s); }}
                        className={`cursor-pointer px-3 py-2 text-sm ${
                          s === currentStatus ? "bg-accent text-accent-foreground font-medium" : "hover:bg-muted"
                        }`}
                      >
                        {s}
                      </li>
                    ))}
                    {filteredStatuses.length === 0 && (
                      <li className="px-3 py-2 text-sm text-muted-foreground">{t("common.no_results")}</li>
                    )}
                  </ul>
                </div>
              )}
            </div>
          ) : (
            <span className={statusColorClass}>{currentStatus || "—"}</span>
          )}
        </div>
      </CardContent>
    </Card>
  );
}

function AppointmentCard({
  clinic,
  appointment: a,
  editing,
  form,
  set,
  showLanguage,
  clinicOptions,
  providerOptions,
  activityTypes,
  tz,
  navigate,
  t,
}: {
  clinic: Record<string, unknown>;
  appointment: Record<string, unknown>;
  editing: boolean;
  form: FormState;
  set: <K extends keyof FormState>(key: K, value: FormState[K]) => void;
  showLanguage: boolean;
  clinicOptions: Array<{ value: string; label: string }>;
  providerOptions: Array<{ value: string; label: string }>;
  activityTypes: Array<{ id: string; name: string }>;
  tz: string;
  navigate: (path: string) => void;
  t: (key: string, opts?: Record<string, unknown>) => string;
}) {
  const address = clinic?.address as string | null;
  const parking = clinic?.parking as string | null;
  const clinicName = clinic?.name as string;
  const mapsUrl = address ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(address)}` : null;
  const embedUrl = address ? `https://maps.google.com/maps?q=${encodeURIComponent(address)}&output=embed&zoom=15` : null;

  return (
    <Card>
      <CardHeader className="flex flex-row items-center justify-between pb-2 pt-4 px-4">
        <CardTitle>{t("appointments.appointment")}</CardTitle>
        {mapsUrl && (
          <a href={mapsUrl} target="_blank" rel="noopener noreferrer" className="text-muted-foreground hover:text-foreground">
            <ExternalLink className="h-4 w-4" />
          </a>
        )}
      </CardHeader>
      <CardContent className="px-4 pb-4 space-y-4">
        {/* Map — full width at top */}
        {embedUrl ? (
          <div className="overflow-hidden rounded-md border">
            <iframe src={embedUrl} width="100%" height="160" style={{ border: 0 }} loading="lazy" referrerPolicy="no-referrer-when-downgrade" title={clinicName} />
          </div>
        ) : (
          <div className="flex h-16 items-center justify-center rounded-md border bg-muted text-xs text-muted-foreground">
            {t("appointments.no_address")}
          </div>
        )}

        {/* Two columns below the map */}
        <div className="flex gap-6 text-sm">
          {/* Left: scheduling fields */}
          <div className="flex-1 space-y-3">
            {/* Date/Time */}
            {editing ? (
              <InlineRow label={t("appointments.date_time")} wide>
                <DateTimePicker value={form.date_time} onChange={(v) => set("date_time", v)} />
              </InlineRow>
            ) : (
              <Field label={t("appointments.date_time")} value={formatInTz(a.date_time as string, { dateStyle: "medium", timeStyle: "short" }, tz)} />
            )}

            {/* Duration */}
            {editing ? (
              <InlineRow label={t("appointments.duration")}>
                <DurationInput value={form.duration_minutes} onChange={(mins) => set("duration_minutes", mins)} className="h-7 text-sm" />
              </InlineRow>
            ) : (
              <Field label={t("appointments.duration")} value={formatDuration(a.duration_minutes as number)} />
            )}

            {/* Appointment Type */}
            {editing ? (
              <InlineRow label={t("appointments.appointment_type")}>
                <select
                  className="w-full rounded-md border border-input bg-background px-2 py-1 text-sm"
                  value={form.appointment_activity_type_id ?? ""}
                  onChange={(e) => set("appointment_activity_type_id", e.target.value || null)}
                >
                  <option value="">{t("common.select")}</option>
                  {activityTypes.map((at) => (
                    <option key={at.id} value={at.id}>{at.name}</option>
                  ))}
                </select>
              </InlineRow>
            ) : (
              <Field label={t("appointments.appointment_type")} value={(a.activityType as Record<string, unknown> | null)?.name as string ?? "—"} />
            )}
          </div>

          {/* Right: clinic info */}
          <div className="flex-1 space-y-1.5">
            <p className="font-semibold">{clinicName}</p>
            {address && (
              <div className="flex gap-1.5 text-muted-foreground">
                <MapPin className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                <span className="leading-snug">
                  {formatUSAddress(address).map((line, i) => (
                    <span key={i} className="block">{line}</span>
                  ))}
                </span>
              </div>
            )}
            {(clinic?.phone as string) && (
              <div className="text-muted-foreground">
                <PhoneLink phone={clinic.phone as string} />
              </div>
            )}
          </div>
        </div>

        <div className="border-t" />

        {/* Additional appointment fields */}
        <div className="text-sm space-y-3">
          {/* Language */}
          {showLanguage && (
            editing ? (
              <div className="space-y-1.5">
                <span className="text-muted-foreground">{t("appointments.language")}</span>
                <div className="flex flex-wrap gap-1.5">
                  {LANGUAGES.map((lang) => (
                    <button key={lang} type="button" onClick={() => set("language", lang)}
                      className={`rounded-full border px-3 py-0.5 text-xs transition-colors ${form.language === lang ? "border-primary bg-primary text-primary-foreground" : "border-input hover:bg-accent"}`}>
                      {lang}
                    </button>
                  ))}
                </div>
              </div>
            ) : (
              <Field label={t("appointments.language")} value={a.language as string} />
            )
          )}

          {/* Clinic (edit mode) */}
          {editing && (
            <InlineRow label={t("appointments.clinic")}>
              <AutocompleteInput options={clinicOptions} value={form.clinic_id} onChange={(v) => { set("clinic_id", v); set("referring_physician", ""); }} placeholder={t("common.search")} />
            </InlineRow>
          )}

          {/* Parking */}
          {!editing && parking && (
            <div className="flex items-center gap-1.5 text-muted-foreground">
              <ParkingCircle className="h-3.5 w-3.5 shrink-0" />
              <p>{parking}</p>
            </div>
          )}

          {/* Provider */}
          {editing ? (
            <InlineRow label={t("appointments.provider")}>
              <AutocompleteInput options={providerOptions} value={form.referring_physician} onChange={(v) => set("referring_physician", v)} placeholder={t("common.search")} freeText />
            </InlineRow>
          ) : (
            <Field label={t("appointments.provider")} value={(a.referring_physician as string) || "—"} />
          )}

          {/* Clinic / Patient Confirmed toggle */}
          {!editing && (
            <ClinicConfirmedToggle appointmentId={a.id as string} confirmed={a.clinic_confirmed as boolean ?? false} label={t("appointments.clinic_confirmed")} />
          )}

          {/* Needs Update toggle */}
          {!editing && (
            <NeedsUpdateButton appointmentId={a.id as string} needsUpdate={a.needs_update as boolean ?? false} />
          )}
        </div>
      </CardContent>
    </Card>
  );
}

function formatUSAddress(address: string): string[] {
  const parts = address.split(", ").map((p) => p.trim());
  const lines: string[] = [];
  if (parts[0]) lines.push(parts[0]);
  const cityStateZip = [parts[1], parts[2] && parts[3] ? `${parts[2]} ${parts[3]}` : parts[2] ?? ""].filter(Boolean).join(", ");
  if (cityStateZip) lines.push(cityStateZip);
  if (parts[4]) lines.push(parts[4]);
  return lines.length ? lines : [address];
}

function Field({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="flex justify-between gap-4">
      <span className="text-muted-foreground shrink-0">{label}</span>
      <span className="text-right font-medium">{value}</span>
    </div>
  );
}

function InterpreterSearch({
  interpreters,
  offers,
  excludedFromClinic,
  cityMatchedIds,
  selectedInterpreters,
  setSelectedInterpreters,
  interpreterConflicts,
  tz,
  t,
}: {
  interpreters: Array<Record<string, unknown>>;
  offers: Array<Record<string, unknown>>;
  excludedFromClinic: Set<string>;
  cityMatchedIds: Set<string>;
  selectedInterpreters: string[];
  setSelectedInterpreters: React.Dispatch<React.SetStateAction<string[]>>;
  interpreterConflicts: InterpreterConflictsMap;
  tz: string;
  t: (key: string) => string;
}) {
  const [search, setSearch] = useState("");
  const filtered = search.trim()
    ? interpreters.filter((interp) =>
        (interp.name as string).toLowerCase().includes(search.toLowerCase()),
      )
    : interpreters;

  return (
    <>
      <Input
        value={search}
        onChange={(e) => setSearch(e.target.value)}
        placeholder={t("appointments.search_interpreters")}
        autoComplete="off"
      />
      <div className="max-h-60 space-y-2 overflow-y-auto">
        {filtered.length === 0 ? (
          <p className="py-4 text-center text-sm text-muted-foreground">{t("common.no_results")}</p>
        ) : (
          filtered
            .filter((interp) => !offers.some((o) => o.interpreter_id === interp.id && o.status === "declined"))
            .map((interp) => {
            const alreadyOffered = offers.some(
              (o) => o.interpreter_id === interp.id && o.status === "pending",
            );
            const unavailable = interp.is_available === false;
            const excluded = excludedFromClinic.has(interp.id as string);
            const conflicts = interpreterConflicts[interp.id as string];
            const hasConflict = conflicts && conflicts.length > 0;
            const disabled = alreadyOffered || unavailable || excluded;
            return (
              <label
                key={interp.id as string}
                className={`flex items-center gap-3 rounded-md border p-3 ${
                  disabled
                    ? "cursor-not-allowed opacity-50"
                    : "cursor-pointer"
                }`}
              >
                <input
                  type="checkbox"
                  disabled={disabled}
                  checked={selectedInterpreters.includes(interp.id as string)}
                  onChange={(e) =>
                    setSelectedInterpreters(
                      e.target.checked
                        ? [...selectedInterpreters, interp.id as string]
                        : selectedInterpreters.filter((i) => i !== interp.id),
                    )
                  }
                />
                <span className="text-sm font-medium">{interp.name as string}</span>
                <span className="text-sm text-muted-foreground capitalize">{interp.type as string}</span>
                {!cityMatchedIds.has(interp.id as string) && (
                  <span className="inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium bg-gray-100 text-gray-500 border border-gray-200">{t("appointments.outside_preferred_area")}</span>
                )}
                {interp.is_active === false && (
                  <span className="inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium bg-red-100 text-red-700">{t("common.inactive")}</span>
                )}
                {hasConflict && (
                  <span className="inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium bg-orange-100 text-orange-700 border border-orange-200" title={conflicts.map((c) => `${formatInTz(c.date_time, { timeStyle: "short" }, tz)} @ ${c.clinic_name}`).join(", ")}>
                    {t("appointments.existing_appointment")} · {formatInTz(conflicts[0].date_time, { timeStyle: "short" }, tz)}
                  </span>
                )}
                {alreadyOffered && (
                  <span className="ml-auto text-xs text-muted-foreground">{t("appointments.offer_pending")}</span>
                )}
                {excluded && (
                  <span className="ml-auto text-xs font-medium text-destructive">{t("clinics.excluded_from_clinic")}</span>
                )}
                {unavailable && !alreadyOffered && !excluded && (
                  <span className="ml-auto text-xs font-medium text-amber-600">{t("appointments.unavailable")}</span>
                )}
              </label>
            );
          })
        )}
      </div>
    </>
  );
}

/** Best-effort city extraction from a US address string like
 *  "Street, City, CA, 93940" or "Street, City, IL 62701" */
function extractCityFromAddress(address: string | null | undefined): string | null {
  if (!address) return null;
  const parts = address.split(",").map((s) => s.trim()).filter(Boolean);
  if (parts.length < 2) return null;
  const last = parts[parts.length - 1];
  // "IL 62701" or "CA 93940" — state + zip combined
  if (/^[A-Za-z]{2}\s+\d{5}(-\d{4})?$/.test(last)) {
    return parts[parts.length - 2] ?? null;
  }
  // Pure zip "93940"
  if (/^\d{5}(-\d{4})?$/.test(last) && parts.length >= 3) {
    return parts[parts.length - 3] ?? null;
  }
  // State-only last part (e.g. "California" or "CA")
  if (/^[A-Za-z]+$/.test(last) && parts.length >= 2) {
    return parts[parts.length - 2] ?? null;
  }
  return null;
}

function InlineRow({ label, children, wide }: { label: string; children: React.ReactNode; wide?: boolean }) {
  return (
    <div className="flex items-center justify-between gap-4">
      <span className="text-muted-foreground shrink-0 text-sm">{label}</span>
      <div className={wide ? "shrink-0" : "w-52 shrink-0"}>{children}</div>
    </div>
  );
}
