import { useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { useShowLanguage } from "../../hooks/useSettings.js";
import { usePatients, useCreatePatient } from "../../hooks/usePatients.js";
import { PageHeader } from "../../components/shared/PageHeader.js";
import { DataTable } from "../../components/shared/DataTable.js";
import { LoadingSpinner } from "../../components/shared/LoadingSpinner.js";
import { Button } from "../../components/ui/button.js";
import { Input } from "../../components/ui/input.js";
import { Label } from "../../components/ui/label.js";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "../../components/ui/dialog.js";
import { toast } from "../../hooks/use-toast.js";
import { getApiErrorMessage } from "../../lib/api.js";
import { Plus, ChevronLeft, ChevronRight } from "lucide-react";
import { PhoneInput } from "../../components/ui/PhoneInput.js";
import { formatPhone } from "../../lib/phone.js";

export function PatientsPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const showLanguage = useShowLanguage();
  const [searchParams, setSearchParams] = useSearchParams();
  const search = searchParams.get("q") ?? "";
  const page = Number(searchParams.get("page") ?? "1") || 1;
  const showInactive = searchParams.get("inactive") === "1";

  const [open, setOpen] = useState(false);
  const [form, setForm] = useState({ name: "", phone: "", email: "", preferred_language: "" });

  function setSearch(value: string) {
    setSearchParams((prev) => {
      const next = new URLSearchParams(prev);
      if (value) next.set("q", value); else next.delete("q");
      next.delete("page");
      return next;
    }, { replace: true });
  }

  function setPage(p: number | ((prev: number) => number)) {
    setSearchParams((prev) => {
      const next = new URLSearchParams(prev);
      const resolved = typeof p === "function" ? p(Number(next.get("page") ?? "1") || 1) : p;
      if (resolved > 1) next.set("page", String(resolved)); else next.delete("page");
      return next;
    }, { replace: true });
  }

  function setShowInactive(v: boolean | ((prev: boolean) => boolean)) {
    setSearchParams((prev) => {
      const next = new URLSearchParams(prev);
      const resolved = typeof v === "function" ? v(next.get("inactive") === "1") : v;
      if (resolved) next.set("inactive", "1"); else next.delete("inactive");
      next.delete("page");
      return next;
    }, { replace: true });
  }

  const params: Record<string, string> = { limit: "50", page: String(page) };
  if (search) params.search = search;
  if (showInactive) params.include_inactive = "true";

  const { data, isLoading } = usePatients(params);
  const pagination = data?.pagination;
  const create = useCreatePatient();

  async function handleCreate() {
    try {
      const payload = Object.fromEntries(Object.entries(form).filter(([, v]) => v !== ""));
      const created = await create.mutateAsync(payload) as { id: string };
      toast({ title: t("patients.created") });
      setOpen(false);
      navigate(`/patients/${created.id}`);
    } catch (err) {
      toast({ title: t("common.error"), description: getApiErrorMessage(err), variant: "destructive" });
    }
  }

  const columns = [
    {
      key: "name",
      header: t("patients.name"),
      render: (r: Record<string, unknown>) => (
        <span className="flex items-center gap-2">
          {r.name as string}
          {r.is_active === false && (
            <span className="inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium" style={{ background: "#fee2e2", color: "#b91c1c" }}>
              {t("common.inactive")}
            </span>
          )}
        </span>
      ),
    },
    { key: "phone", header: t("patients.phone"), render: (r: Record<string, unknown>) => formatPhone(r.phone as string) },
    {
      key: "date_of_birth",
      header: t("patients.date_of_birth"),
      render: (r: Record<string, unknown>) => {
        const dob = r.date_of_birth as string | null;
        return dob ? new Date(dob).toLocaleDateString([], { year: "numeric", month: "short", day: "numeric", timeZone: "UTC" }) : "—";
      },
    },
    {
      key: "claims_case",
      header: t("patients.case_numbers"),
      render: (r: Record<string, unknown>) => {
        const claims = r.claims as Array<{ case_number: string }> | undefined;
        return claims?.length ? claims.map((c) => c.case_number).join(", ") : "—";
      },
    },
    {
      key: "claims_injury",
      header: t("patients.injury"),
      render: (r: Record<string, unknown>) => {
        const claims = r.claims as Array<{ injury: string | null }> | undefined;
        const injuries = claims?.map((c) => c.injury).filter(Boolean) as string[] | undefined;
        return injuries?.length ? injuries.join(", ") : "—";
      },
    },
    {
      key: "preferred_interpreter",
      header: t("patients.preferred_interpreter"),
      render: (r: Record<string, unknown>) => {
        const interp = r.preferred_interpreter as { name: string } | null;
        return interp?.name ?? "—";
      },
    },
  ];

  return (
    <div>
      <PageHeader
        title={t("patients.title")}
        actions={
          <Button onClick={() => setOpen(true)}>
            <Plus className="mr-2 h-4 w-4" /> {t("patients.new")}
          </Button>
        }
      />

      <div className="mb-4 flex items-center gap-4">
        <Input
          placeholder={t("common.search")}
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          className="max-w-sm"
        />
        <label className="flex cursor-pointer items-center gap-2 text-sm text-muted-foreground select-none">
          <div
            role="switch"
            aria-checked={showInactive}
            onClick={() => setSearchParams((prev) => {
              const next = new URLSearchParams(prev);
              const wasInactive = next.get("inactive") === "1";
              if (wasInactive) next.delete("inactive"); else next.set("inactive", "1");
              next.delete("page");
              return next;
            }, { replace: true })}
            className={`relative inline-flex h-5 w-9 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors focus-visible:outline-none ${
              showInactive ? "bg-primary" : "bg-input"
            }`}
          >
            <span
              className={`pointer-events-none inline-block h-4 w-4 rounded-full bg-white shadow-lg ring-0 transition-transform ${
                showInactive ? "translate-x-4" : "translate-x-0"
              }`}
            />
          </div>
          {t("patients.show_inactive")}
        </label>
      </div>

      <PaginationBar page={page} totalPages={pagination?.total_pages} hasMore={!!pagination?.has_more} hasPrev={page > 1} onNext={() => setPage(p => p + 1)} onPrev={() => setPage(p => p - 1)} />

      {isLoading ? (
        <LoadingSpinner />
      ) : (
        <DataTable
          key={page}
          columns={columns as never}
          data={(data?.data ?? []) as Array<{ id: string } & Record<string, unknown>>}
          onRowClick={(row) => navigate(`/patients/${row.id}`)}
          emptyMessage={t("patients.empty")}
          rowStyle={(row) => (row as Record<string, unknown>).is_active === false ? { backgroundColor: "#fef2f2" } : {}}
        />
      )}

      <PaginationBar page={page} totalPages={pagination?.total_pages} hasMore={!!pagination?.has_more} hasPrev={page > 1} onNext={() => setPage(p => p + 1)} onPrev={() => setPage(p => p - 1)} />

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <form onSubmit={(e) => { e.preventDefault(); handleCreate(); }}>
            <DialogHeader><DialogTitle>{t("patients.new")}</DialogTitle></DialogHeader>
            <div className="space-y-3 py-4">
              {([
                { key: "name", label: t("patients.name") },
                { key: "email", label: t("patients.email") },
                ...(showLanguage ? [{ key: "preferred_language" as const, label: t("patients.preferred_language") }] : []),
              ] as const).map(({ key, label }) => (
                <div key={key} className="space-y-1">
                  <Label>{label}</Label>
                  <Input value={form[key]} onChange={(e) => setForm(s => ({ ...s, [key]: e.target.value }))} />
                </div>
              ))}
              <div className="space-y-1">
                <Label>{t("patients.phone")}</Label>
                <PhoneInput value={form.phone} onChange={(v) => setForm(s => ({ ...s, phone: v }))} />
              </div>
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setOpen(false)}>{t("common.cancel")}</Button>
              <Button type="submit" disabled={create.isPending || !form.name}>{t("common.create")}</Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function PaginationBar({ page, totalPages, hasMore, hasPrev, onNext, onPrev }: {
  page: number; totalPages?: number; hasMore: boolean; hasPrev: boolean; onNext: () => void; onPrev: () => void;
}) {
  const { t } = useTranslation();
  return (
    <div className="flex items-center justify-between py-2">
      <Button variant="outline" size="sm" onClick={onPrev} disabled={!hasPrev}>
        <ChevronLeft className="mr-1 h-4 w-4" /> {t("common.previous")}
      </Button>
      <span className="text-sm text-muted-foreground">
        {t("common.page")} {page}{totalPages ? ` / ${totalPages}` : ""}
      </span>
      <Button variant="outline" size="sm" onClick={onNext} disabled={!hasMore}>
        {t("common.next")} <ChevronRight className="ml-1 h-4 w-4" />
      </Button>
    </div>
  );
}
