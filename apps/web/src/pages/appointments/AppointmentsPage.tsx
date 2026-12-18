import { useState, useRef, useEffect, useCallback } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { useAppointments } from "../../hooks/useAppointments.js";
import { useInterpreters } from "../../hooks/useInterpreters.js";
import { useClinics } from "../../hooks/useClinics.js";
import { useOrgTimezone, useShowLanguage, useLongAppointmentThreshold } from "../../hooks/useSettings.js";
import { formatInTz } from "../../lib/timezone.js";
import { PageHeader } from "../../components/shared/PageHeader.js";
import { DataTable } from "../../components/shared/DataTable.js";
import { StatusBadge } from "../../components/shared/StatusBadge.js";
import { AutocompleteInput } from "../../components/shared/AutocompleteInput.js";
import { LoadingSpinner } from "../../components/shared/LoadingSpinner.js";
import { Button } from "../../components/ui/button.js";
import { Input } from "../../components/ui/input.js";
import { Plus, TriangleAlert, Clock, UserRound, ChevronDown } from "lucide-react";

const STORAGE_KEY = "appointments_filters";

const STATUS_OPTIONS = [
  { value: "unassigned", labelKey: "calendar.status_unassigned" },
  { value: "pending_offer", labelKey: "calendar.status_pending_offer" },
  { value: "accepted", labelKey: "calendar.status_accepted" },
  { value: "in_progress", labelKey: "calendar.status_in_progress" },
  { value: "completed", labelKey: "calendar.status_completed" },
  { value: "cancelled", labelKey: "calendar.status_cancelled" },
  { value: "declined", labelKey: "calendar.status_declined" },
  { value: "late_cancellation", labelKey: "appointment.status.late_cancellation" },
  { value: "no_show", labelKey: "appointment.status.no_show" },
  { value: "rescheduled", labelKey: "appointment.status.rescheduled" },
];

function loadFilters(searchParams: URLSearchParams) {
  if (searchParams.get("date_from") || searchParams.get("status")) {
    return {
      dateFilter:        searchParams.get("date_from") ?? "",
      interpreterFilter: "",
      clinicFilter:      "all",
      statusFilters:     searchParams.get("status")?.split(",") ?? [] as string[],
    };
  }
  try {
    const saved = sessionStorage.getItem(STORAGE_KEY);
    if (saved) {
      const parsed = JSON.parse(saved);
      if (parsed.statusFilter && !parsed.statusFilters) {
        const sf = parsed.statusFilter as string;
        parsed.statusFilters = sf === "all" ? [] : sf === "not_completed" ? ["unassigned", "pending_offer", "accepted", "in_progress", "cancelled", "declined"] : [sf];
        delete parsed.statusFilter;
      }
      return parsed as { dateFilter: string; interpreterFilter: string; clinicFilter: string; statusFilters: string[] };
    }
  } catch { /* ignore */ }
  return { dateFilter: "", interpreterFilter: "", clinicFilter: "all", statusFilters: [] as string[] };
}

export function AppointmentsPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const tz = useOrgTimezone();
  const showLanguage = useShowLanguage();
  const longThresholdMs = useLongAppointmentThreshold() * 60_000;
  const [searchParams] = useSearchParams();

  const todayStr = new Date().toLocaleDateString("en-CA", { timeZone: tz });

  const initial = loadFilters(searchParams);
  const [dateFilter, setDateFilter] = useState(initial.dateFilter);
  const [interpreterFilter, setInterpreterFilter] = useState(initial.interpreterFilter);
  const [clinicFilter, setClinicFilter] = useState(initial.clinicFilter);
  const [statusFilters, setStatusFilters] = useState<string[]>(initial.statusFilters);

  const saveFilters = (updates: Partial<{ dateFilter: string; interpreterFilter: string; clinicFilter: string; statusFilters: string[] }>) => {
    const current = { dateFilter, interpreterFilter, clinicFilter, statusFilters, ...updates };
    try { sessionStorage.setItem(STORAGE_KEY, JSON.stringify(current)); } catch { /* ignore */ }
  };

  const toggleStatus = useCallback((value: string) => {
    setStatusFilters((prev) => {
      const next = prev.includes(value) ? prev.filter((s) => s !== value) : [...prev, value];
      saveFilters({ statusFilters: next });
      return next;
    });
  }, [dateFilter, interpreterFilter, clinicFilter]);

  const params: Record<string, string> = { limit: "100" };
  if (statusFilters.length > 0) params.status = statusFilters.join(",");
  if (dateFilter) { params.date_from = dateFilter; params.date_to = dateFilter; }
  else { params.date_from = todayStr; }
  if (interpreterFilter) params.interpreter_id = interpreterFilter;
  if (clinicFilter !== "all") params.clinic_id = clinicFilter;

  const { data, isLoading } = useAppointments(params);
  const { data: interpretersData } = useInterpreters({ limit: "500" });
  const { data: clinicsData } = useClinics({ limit: "200" });

  const interpreterOptions = ((interpretersData?.data ?? []) as Array<{ id: string; name: string }>).map((i) => ({
    value: i.id,
    label: i.name,
  }));
  const clinicOptions = ((clinicsData?.data ?? []) as Array<{ id: string; name: string }>).map((c) => ({
    value: c.id,
    label: c.name,
  }));

  const hasFilters = !!(dateFilter || interpreterFilter || clinicFilter !== "all" || statusFilters.length > 0);

  const columns = [
    {
      key: "date_time",
      header: t("appointments.date_time"),
      className: "w-32",
      render: (row: Record<string, unknown>) => (
        <div className="flex flex-col gap-0.5">
          <span className="font-medium leading-tight">{formatInTz(row.date_time as string, { dateStyle: "medium" }, tz)}</span>
          <span className="text-xs text-muted-foreground">{formatInTz(row.date_time as string, { timeStyle: "short" }, tz)}</span>
        </div>
      ),
    },
    {
      key: "patient_po",
      header: "Patient & PO",
      className: "w-44",
      render: (row: Record<string, unknown>) => (
        <div className="flex flex-col gap-0.5">
          <span className="font-bold leading-tight">{(row.patient as Record<string, unknown>)?.name as string ?? "—"}</span>
          <span className="text-xs text-muted-foreground">{(row.po_number as string) ?? "—"}</span>
        </div>
      ),
    },
    {
      key: "clinic_agency",
      header: "Clinic & Agency",
      className: "w-56",
      render: (row: Record<string, unknown>) => (
        <div className="flex flex-col gap-0.5">
          <span className="font-medium leading-tight">{(row.clinic as Record<string, unknown>)?.name as string ?? "—"}</span>
          <span className="text-xs text-muted-foreground">{(row.agency as Record<string, unknown>)?.name as string ?? "—"}</span>
        </div>
      ),
    },
    {
      key: "interpreter",
      header: t("appointments.interpreter"),
      className: "w-36",
      render: (row: Record<string, unknown>) => {
        const assigned = (row.interpreter as Record<string, unknown> | null)?.name as string | undefined;
        if (assigned) return assigned;
        const offers = (row.offers as Array<{ interpreter: { name: string } }>) ?? [];
        if (offers.length === 0) return (
          <span className="flex items-center gap-1.5 text-amber-600">
            <TriangleAlert className="h-4 w-4 shrink-0" />
            <span>{t("appointments.no_offer")}</span>
          </span>
        );
        if (offers.length === 1) return offers[0].interpreter.name;
        return t("common.multiple");
      },
    },
    ...(showLanguage ? [{ key: "language", header: t("appointments.language"), className: "w-24" }] : []),
    {
      key: "status",
      header: t("common.status"),
      className: "w-20",
      render: (row: Record<string, unknown>) => <StatusBadge status={row.status as string} />,
    },
    {
      key: "time_tracking",
      header: t("appointments.time_tracking"),
      className: "w-36",
      render: (row: Record<string, unknown>) => {
        const fmt = (iso: unknown) => iso ? formatInTz(iso as string, { timeStyle: "short" }, tz) : null;
        const clockIn = fmt(row.clock_in_time);
        const arrived = fmt(row.patient_arrived_at);
        const clockOut = fmt(row.clock_out_time);
        if (!clockIn && !arrived && !clockOut) return <span className="text-muted-foreground text-xs">—</span>;

        // Running long: clocked in, not yet clocked out, elapsed > threshold
        const isRunningLong = !!(
          row.clock_in_time && !row.clock_out_time &&
          Date.now() - new Date(row.clock_in_time as string).getTime() > longThresholdMs
        );
        const pillClass = isRunningLong
          ? "rounded bg-orange-100 px-1.5 py-0.5 font-medium text-orange-700"
          : "rounded bg-muted px-1.5 py-0.5 font-medium";
        const iconClass = isRunningLong ? "h-3 w-3 shrink-0 text-orange-500" : "h-3 w-3 shrink-0 text-muted-foreground";

        return (
          <div className="flex flex-col gap-0.5 text-xs">
            {(clockIn || clockOut) && (
              <span className="flex items-center gap-1">
                <Clock className={iconClass} />
                <span className={pillClass}>{clockIn ?? "—"}</span>
                <span className="text-muted-foreground">–</span>
                <span className={pillClass}>{clockOut ?? "—"}</span>
              </span>
            )}
            {arrived && (
              <span className="flex items-center gap-1">
                <UserRound className="h-3 w-3 shrink-0 text-muted-foreground" />
                <span className="rounded bg-muted px-1.5 py-0.5 font-medium">{arrived}</span>
              </span>
            )}
          </div>
        );
      },
    },
  ];

  return (
    <div>
      <PageHeader
        title={t("appointments.title")}
        actions={
          <Button onClick={() => navigate("/appointments/new")}>
            <Plus className="mr-2 h-4 w-4" /> {t("appointments.new")}
          </Button>
        }
      />

      <div className="mb-4 flex flex-wrap items-center gap-3">
        {/* Date picker */}
        <Input
          type="date"
          value={dateFilter}
          onChange={(e) => { setDateFilter(e.target.value); saveFilters({ dateFilter: e.target.value }); }}
          className="w-40"
          title={t("appointments.date_time")}
        />
        <Button
          variant="outline"
          size="sm"
          onClick={() => { setDateFilter(""); saveFilters({ dateFilter: "" }); }}
          className={dateFilter ? "" : "opacity-40 cursor-default"}
        >
          {t("calendar.today")}
        </Button>

        {/* Interpreter filter */}
        <div className="w-52">
          <AutocompleteInput
            options={interpreterOptions}
            value={interpreterFilter}
            onChange={(v) => { setInterpreterFilter(v); saveFilters({ interpreterFilter: v }); }}
            placeholder={t("appointments.filter_interpreter")}
          />
        </div>

        {/* Clinic filter */}
        <div className="w-52">
          <AutocompleteInput
            options={clinicOptions}
            value={clinicFilter === "all" ? "" : clinicFilter}
            onChange={(v) => { const val = v || "all"; setClinicFilter(val); saveFilters({ clinicFilter: val }); }}
            placeholder={t("appointments.clinic")}
          />
        </div>

        {/* Status multi-select */}
        <StatusMultiSelect
          selected={statusFilters}
          onToggle={toggleStatus}
          t={t}
        />

        {/* Clear filters */}
        <Button
          variant="outline"
          size="sm"
          onClick={() => { setDateFilter(""); setInterpreterFilter(""); setClinicFilter("all"); setStatusFilters([]); saveFilters({ dateFilter: "", interpreterFilter: "", clinicFilter: "all", statusFilters: [] }); }}
          className={hasFilters
            ? "border-green-600 text-green-700 bg-green-50 hover:bg-green-100"
            : "opacity-40 cursor-default"}
        >
          {t("common.clear")}
        </Button>
      </div>

      {isLoading ? (
        <LoadingSpinner />
      ) : (
        <DataTable
          columns={columns as never}
          data={(data?.data ?? []) as Array<{ id: string } & Record<string, unknown>>}
          onRowClick={(row) => navigate(`/appointments/${row.id}`)}
          emptyMessage={t("appointments.empty")}
        />
      )}
    </div>
  );
}

function StatusMultiSelect({
  selected,
  onToggle,
  t,
}: {
  selected: string[];
  onToggle: (value: string) => void;
  t: (key: string, opts?: Record<string, unknown>) => string;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    function handleDown(e: MouseEvent) {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    }
    document.addEventListener("mousedown", handleDown);
    return () => document.removeEventListener("mousedown", handleDown);
  }, []);

  const label = selected.length === 0
    ? t("common.all")
    : selected.length === 1
    ? t(STATUS_OPTIONS.find((o) => o.value === selected[0])?.labelKey ?? selected[0], { defaultValue: selected[0].replace(/_/g, " ") })
    : `${selected.length} ${t("common.status").toLowerCase()}`;

  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="flex h-9 w-48 items-center justify-between rounded-md border border-input bg-background px-3 text-sm hover:bg-muted transition-colors"
      >
        <span className="truncate">{label}</span>
        <ChevronDown className="h-4 w-4 shrink-0 text-muted-foreground" />
      </button>
      {open && (
        <div className="absolute z-50 mt-1 w-48 rounded-md border bg-popover shadow-md">
          <ul className="max-h-64 overflow-y-auto py-1">
            {STATUS_OPTIONS.map((opt) => {
              const checked = selected.includes(opt.value);
              return (
                <li key={opt.value}>
                  <label className="flex items-center gap-2 px-3 py-1.5 text-sm cursor-pointer hover:bg-muted transition-colors">
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => onToggle(opt.value)}
                      className="h-4 w-4 rounded border-gray-300 accent-primary cursor-pointer"
                    />
                    {t(opt.labelKey, { defaultValue: opt.value.replace(/_/g, " ") })}
                  </label>
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </div>
  );
}
