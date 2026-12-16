import { useForm, Controller } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { useNavigate, useLocation } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { useCreateAppointment, useCheckConflicts } from "../../hooks/useAppointments.js";
import { useOrgTimezone, useShowLanguage } from "../../hooks/useSettings.js";
import { fromTzDateTimeInput } from "../../lib/timezone.js";
import { useClinics, useClinicDoctors } from "../../hooks/useClinics.js";
import { useAgencies } from "../../hooks/useAgencies.js";
import { usePatient, usePatients } from "../../hooks/usePatients.js";
import { useSystemSettings, useInterpreterRates } from "../../hooks/useSettings.js";
import { PageHeader } from "../../components/shared/PageHeader.js";
import { AutocompleteInput } from "../../components/shared/AutocompleteInput.js";
import { DurationInput } from "../../components/shared/DurationInput.js";
import { Card, CardContent } from "../../components/ui/card.js";
import { Button } from "../../components/ui/button.js";
import { Input } from "../../components/ui/input.js";
import { Label } from "../../components/ui/label.js";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "../../components/ui/dialog.js";
import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "../../hooks/use-toast.js";
import { DateTimePicker } from "../../components/ui/date-time-picker.js";
import { formatInTz } from "../../lib/timezone.js";

const LANGUAGES = ["Spanish", "French", "Tagalog", "Russian", "Mandarin"];

const schema = z.object({
  date_time: z.string().min(1),
  duration_minutes: z.coerce.number().min(15),
  type_id: z.string().min(1),
  language: z.string().min(1),
  interpreter_type_required: z.enum(["certified", "qualified"]),
  appointment_type: z.enum(["in_person", "telemed", "qme", "pt"]).nullish(),
  clinic_id: z.string().min(1),
  agency_id: z.string().min(1),
  patient_id: z.string().min(1),
  referring_physician: z.string().optional(),
  po_number: z.string().optional(),
  pre_auth_amount: z.coerce.number().default(0),
  pre_auth_mileage: z.coerce.number().default(0),
});

type FormData = z.infer<typeof schema>;

export function NewAppointmentPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const location = useLocation();
  const prefill = (location.state as { prefill?: Partial<FormData> } | null)?.prefill;
  const tz = useOrgTimezone();
  const showLanguage = useShowLanguage();
  const create = useCreateAppointment();
  const checkConflicts = useCheckConflicts();
  const [conflictDialog, setConflictDialog] = useState<{
    open: boolean;
    conflicts: Array<{ date_time: string; clinic: { name: string }; patient: { name: string } }>;
    pendingData: FormData | null;
  }>({ open: false, conflicts: [], pendingData: null });

  const { data: clinics } = useClinics({ limit: "500" });
  const { data: agencies } = useAgencies({ limit: "500" });
  const { data: prefillPatient } = usePatient(prefill?.patient_id ?? "");
  const [debouncedPatientSearch, setDebouncedPatientSearch] = useState("");
  const patientSearchSeeded = useRef(false);
  useEffect(() => {
    if (prefillPatient && !patientSearchSeeded.current) {
      const name = (prefillPatient as Record<string, unknown>).name as string;
      if (name) setDebouncedPatientSearch(name);
      patientSearchSeeded.current = true;
    }
  }, [prefillPatient]);
  const patientDebounceRef = useRef<ReturnType<typeof setTimeout>>(undefined);
  const handlePatientSearch = useCallback((text: string) => {
    clearTimeout(patientDebounceRef.current);
    patientDebounceRef.current = setTimeout(() => setDebouncedPatientSearch(text), 250);
  }, []);
  const { data: patients } = usePatients({
    limit: "50",
    ...(debouncedPatientSearch ? { search: debouncedPatientSearch } : {}),
  });
  const { data: settings } = useSystemSettings();
  const { data: ratesData } = useInterpreterRates();

  const [selectedClinicId, setSelectedClinicId] = useState<string>(prefill?.clinic_id ?? "");
  const { data: clinicDoctors } = useClinicDoctors(selectedClinicId);

  const apptTypes = ((settings as Record<string, unknown> | undefined)?.appointment_types ?? []) as Array<{ id: string; name: string }>;
  const certQualTypes = apptTypes.filter((ty) => ty.name === "Certified" || ty.name === "Qualified");
  const interpreterRates = ratesData?.data ?? [];

  const clinicOptions = ((clinics?.data ?? []) as Array<{ id: string; name: string; is_active?: boolean }>)
    .filter((c) => c.is_active !== false)
    .map((c) => ({ value: c.id, label: c.name }));
  const agencyOptions = ((agencies?.data ?? []) as Array<{ id: string; name: string }>)
    .map((a) => ({ value: a.id, label: a.name }));
  const patientOptions = ((patients?.data ?? []) as Array<{ id: string; name: string }>)
    .map((p) => ({ value: p.id, label: p.name }));
  const providerOptions = ((clinicDoctors ?? []) as Array<{ id: string; name: string }>)
    .map((d) => ({ value: d.name, label: d.name }));

  const { register, control, handleSubmit, setValue, formState: { errors, isSubmitting } } = useForm<FormData>({
    resolver: zodResolver(schema),
    defaultValues: {
      interpreter_type_required: "qualified",
      duration_minutes: 120,
      pre_auth_amount: 0,
      pre_auth_mileage: 0,
      language: "Spanish",
      ...prefill,
    },
  });

  // Once settings load, pre-select the Qualified appointment type (skip if duplicating — type already set)
  useEffect(() => {
    if (prefill?.type_id) return;
    const qualifiedType = certQualTypes.find((ty) => ty.name === "Qualified");
    if (qualifiedType) setValue("type_id", qualifiedType.id);
  }, [settings]); // intentionally omitting other deps

  // When language is hidden, auto-select the first available language so the form can still submit
  useEffect(() => {
    if (!showLanguage && !prefill?.language) {
      setValue("language", LANGUAGES[0]);
    }
  }, [showLanguage]); // intentionally omitting other deps

  async function doCreate(data: FormData) {
    try {
      const appt = await create.mutateAsync({
        ...data,
        date_time: fromTzDateTimeInput(data.date_time, tz),
        pre_auth_mileage: Math.round(data.pre_auth_mileage),
      }) as { id: string };
      toast({ title: t("appointments.created") });
      navigate(`/appointments/${appt.id}`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : t("common.error");
      toast({ title: msg, variant: "destructive" });
    }
  }

  async function onSubmit(data: FormData) {
    try {
      const conflicts = await checkConflicts.mutateAsync({
        patient_id: data.patient_id,
        date_time: fromTzDateTimeInput(data.date_time, tz),
      });
      if (conflicts.length > 0) {
        setConflictDialog({ open: true, conflicts, pendingData: data });
        return;
      }
    } catch {
      // If conflict check fails, proceed with creation anyway
    }
    await doCreate(data);
  }

  return (
    <div>
      <PageHeader title={prefill ? t("appointments.duplicate_title") : t("appointments.new")} />
      <Card>
        <CardContent className="pt-6">
          <form onSubmit={handleSubmit(onSubmit)} className="grid gap-4 sm:grid-cols-2">
            <FormField label={t("appointments.date_time")} error={errors.date_time?.message}>
              <Controller name="date_time" control={control} render={({ field }) => (
                <DateTimePicker value={field.value ?? ""} onChange={field.onChange} />
              )} />
            </FormField>

            <FormField label={t("appointments.duration")} error={errors.duration_minutes?.message}>
              <Controller name="duration_minutes" control={control} render={({ field }) => (
                <DurationInput value={field.value ?? 120} onChange={field.onChange} />
              )} />
            </FormField>

            <div className="space-y-2">
              <Label>{t("appointments.type")}</Label>
              {errors.type_id && <p className="text-sm text-destructive">{errors.type_id.message}</p>}
              <Controller name="type_id" control={control} render={({ field }) => (
                <div className="flex gap-2">
                  {certQualTypes.map((ty) => (
                    <button
                      key={ty.id}
                      type="button"
                      onClick={() => {
                        field.onChange(ty.id);
                        setValue("interpreter_type_required", ty.name.toLowerCase() as "certified" | "qualified");
                      }}
                      className={`rounded-full border px-4 py-1 text-sm transition-colors ${
                        field.value === ty.id
                          ? "border-primary bg-primary text-primary-foreground"
                          : "border-input hover:bg-accent"
                      }`}
                    >
                      {ty.name}
                    </button>
                  ))}
                </div>
              )} />
            </div>

            <FormField label={t("appointments.appointment_type")}>
              <Controller name="appointment_type" control={control} render={({ field }) => (
                <select
                  className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
                  value={field.value ?? ""}
                  onChange={(e) => field.onChange(e.target.value || null)}
                >
                  <option value="">{t("common.select")}</option>
                  <option value="in_person">{t("appointments.appointment_type_in_person")}</option>
                  <option value="telemed">{t("appointments.appointment_type_telemed")}</option>
                  <option value="qme">{t("appointments.appointment_type_qme")}</option>
                  <option value="pt">{t("appointments.appointment_type_pt")}</option>
                </select>
              )} />
            </FormField>

            {showLanguage && (
              <div className="col-span-full space-y-2">
                <Label>{t("appointments.language")}</Label>
                {errors.language && <p className="text-sm text-destructive">{errors.language.message}</p>}
                <Controller name="language" control={control} render={({ field }) => (
                  <div className="flex flex-wrap gap-2">
                    {LANGUAGES.map((lang) => (
                      <button
                        key={lang}
                        type="button"
                        onClick={() => field.onChange(lang)}
                        className={`rounded-full border px-3 py-1 text-sm transition-colors ${
                          field.value === lang
                            ? "border-primary bg-primary text-primary-foreground"
                            : "border-input hover:bg-accent"
                        }`}
                      >
                        {lang}
                      </button>
                    ))}
                  </div>
                )} />
              </div>
            )}


<FormField label={t("appointments.clinic")} error={errors.clinic_id?.message}>
              <Controller name="clinic_id" control={control} render={({ field }) => (
                <AutocompleteInput
                  options={clinicOptions}
                  value={field.value ?? ""}
                  onChange={(v) => { field.onChange(v); setSelectedClinicId(v); setValue("referring_physician", ""); }}
                  placeholder={t("common.search")}
                />
              )} />
            </FormField>

            <FormField label={t("appointments.agency")} error={errors.agency_id?.message}>
              <Controller name="agency_id" control={control} render={({ field }) => (
                <AutocompleteInput
                  options={agencyOptions}
                  value={field.value ?? ""}
                  onChange={(v) => field.onChange(v)}
                  placeholder={t("common.search")}
                />
              )} />
            </FormField>

            <FormField label={t("appointments.patient")} error={errors.patient_id?.message}>
              <Controller name="patient_id" control={control} render={({ field }) => (
                <AutocompleteInput
                  options={patientOptions}
                  value={field.value ?? ""}
                  onChange={field.onChange}
                  onSearchChange={handlePatientSearch}
                  placeholder={t("common.search")}
                />
              )} />
            </FormField>

            <FormField label={t("appointments.provider")} error={errors.referring_physician?.message}>
              <Controller name="referring_physician" control={control} render={({ field }) => (
                <AutocompleteInput
                  options={providerOptions}
                  value={field.value ?? ""}
                  onChange={field.onChange}
                  placeholder={selectedClinicId ? t("common.search") : t("appointments.select_clinic_first")}
                  freeText
                />
              )} />
            </FormField>

            <FormField label={t("appointments.po_number")} error={errors.po_number?.message}>
              <Input {...register("po_number")} placeholder="—" />
            </FormField>

            <FormField label={t("settings.interpreter_rates")} error={errors.pre_auth_amount?.message}>
              <Controller name="pre_auth_amount" control={control} render={({ field }) => (
                <select
                  className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
                  value={field.value ?? ""}
                  onChange={(e) => field.onChange(parseFloat(e.target.value) || 0)}
                >
                  <option value="">{t("common.select")}</option>
                  {interpreterRates.map((r) => (
                    <option key={r.id} value={r.amount}>
                      {r.title} — ${r.amount.toFixed(2)}
                    </option>
                  ))}
                </select>
              )} />
            </FormField>

            <FormField label={t("appointments.pre_auth_mileage")} error={errors.pre_auth_mileage?.message}>
              <Input type="number" step="0.1" min={0} {...register("pre_auth_mileage")} />
            </FormField>

            <div className="col-span-full flex justify-end gap-2 pt-2">
              <Button type="button" variant="outline" onClick={() => navigate(-1)}>{t("common.cancel")}</Button>
              <Button type="submit" disabled={isSubmitting}>{isSubmitting ? t("common.saving") : t("common.create")}</Button>
            </div>
          </form>
        </CardContent>
      </Card>

      <Dialog open={conflictDialog.open} onOpenChange={(v) => { if (!v) setConflictDialog((s) => ({ ...s, open: false })); }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("appointments.conflict_title")}</DialogTitle>
          </DialogHeader>
          <div className="space-y-2 py-2 text-sm">
            {conflictDialog.conflicts.map((c, i) => (
              <p key={i}>
                {t("appointments.conflict_message", {
                  patient: c.patient.name,
                  clinic: c.clinic.name,
                  time: formatInTz(c.date_time, { hour: "numeric", minute: "2-digit", hour12: true }, tz),
                })}
              </p>
            ))}
            <p className="text-muted-foreground">{t("appointments.conflict_confirm")}</p>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setConflictDialog((s) => ({ ...s, open: false }))}>{t("common.cancel")}</Button>
            <Button onClick={async () => {
              setConflictDialog((s) => ({ ...s, open: false }));
              if (conflictDialog.pendingData) await doCreate(conflictDialog.pendingData);
            }}>{t("common.ok")}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function FormField({ label, error, children }: { label: string; error?: string; children: React.ReactNode }) {
  return (
    <div className="space-y-1">
      <Label>{label}</Label>
      {children}
      {error && <p className="text-sm text-destructive">{error}</p>}
    </div>
  );
}
