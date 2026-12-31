import { useState, useMemo } from "react";
import { useNavigate } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { useInsuranceCompanies, useCreateInsuranceCompany } from "../../hooks/useInsuranceCompanies.js";
import { PageHeader } from "../../components/shared/PageHeader.js";
import { DataTable } from "../../components/shared/DataTable.js";
import { LoadingSpinner } from "../../components/shared/LoadingSpinner.js";
import { AutocompleteInput } from "../../components/shared/AutocompleteInput.js";
import { Button } from "../../components/ui/button.js";
import { Input } from "../../components/ui/input.js";
import { PhoneInput } from "../../components/ui/PhoneInput.js";
import { formatPhone } from "../../lib/phone.js";
import { Label } from "../../components/ui/label.js";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "../../components/ui/dialog.js";
import { toast } from "../../hooks/use-toast.js";
import { getApiErrorMessage } from "../../lib/api.js";
import { Plus, ChevronLeft, ChevronRight } from "lucide-react";

const PAGE_SIZE = 25;

export function InsuranceCompaniesPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [showInactive, setShowInactive] = useState(false);
  const { data, isLoading } = useInsuranceCompanies({ limit: "500", ...(showInactive ? { include_inactive: "true" } : {}) });
  const create = useCreateInsuranceCompany();
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState({ name: "", phone: "", email: "" });
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(0);

  const allCompanies = (data?.data ?? []) as Array<{ id: string; name: string; phone?: string | null; email?: string | null; is_active?: boolean } & Record<string, unknown>>;

  const searchOptions = useMemo(() => {
    const seen = new Set<string>();
    const opts: { value: string; label: string }[] = [];
    for (const c of allCompanies) {
      if (c.name && !seen.has(c.name)) { seen.add(c.name); opts.push({ value: c.name, label: c.name }); }
    }
    return opts;
  }, [allCompanies]);

  const filteredCompanies = useMemo(() => {
    if (!search.trim()) return allCompanies;
    const q = search.toLowerCase();
    return allCompanies.filter((c) =>
      c.name?.toLowerCase().includes(q) ||
      c.phone?.toLowerCase().includes(q) ||
      c.email?.toLowerCase().includes(q)
    );
  }, [allCompanies, search]);

  const totalPages = Math.max(1, Math.ceil(filteredCompanies.length / PAGE_SIZE));
  const safePage = Math.min(page, totalPages - 1);
  const pagedCompanies = filteredCompanies.slice(safePage * PAGE_SIZE, (safePage + 1) * PAGE_SIZE);

  async function handleCreate() {
    try {
      const payload: Record<string, string> = { name: form.name };
      if (form.phone) payload.phone = form.phone;
      if (form.email) payload.email = form.email;
      const created = await create.mutateAsync(payload) as { id: string };
      toast({ title: t("insurance_companies.created") });
      setOpen(false);
      setForm({ name: "", phone: "", email: "" });
      navigate(`/insurance-companies/${created.id}`);
    } catch (err) {
      toast({ title: t("common.error"), description: getApiErrorMessage(err), variant: "destructive" });
    }
  }

  const columns = [
    {
      key: "name",
      header: t("insurance_companies.name"),
      render: (row: typeof allCompanies[number]) => (
        <span className="flex items-center gap-2">
          {row.name}
          {row.is_active === false && (
            <span className="inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium" style={{ background: "#fee2e2", color: "#b91c1c" }}>
              {t("insurance_companies.deactivated")}
            </span>
          )}
        </span>
      ),
    },
    { key: "phone", header: t("insurance_companies.phone"), render: (row: typeof allCompanies[number]) => formatPhone(row.phone) },
    { key: "email", header: t("insurance_companies.email") },
  ];

  return (
    <div>
      <PageHeader
        title={t("insurance_companies.title")}
        actions={
          <Button onClick={() => setOpen(true)}>
            <Plus className="mr-2 h-4 w-4" /> {t("insurance_companies.new")}
          </Button>
        }
      />
      <div className="mb-4 flex items-center gap-4">
        <div className="max-w-sm flex-1">
          <AutocompleteInput
            options={searchOptions}
            value={search}
            onChange={(v) => { setSearch(v); setPage(0); }}
            placeholder={t("insurance_companies.search")}
            freeText
          />
        </div>
        <label className="flex cursor-pointer items-center gap-2 text-sm text-muted-foreground select-none">
          <div
            role="switch"
            aria-checked={showInactive}
            onClick={() => { setShowInactive((v) => !v); setPage(0); }}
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
          {t("insurance_companies.show_inactive")}
        </label>
      </div>
      {isLoading ? (
        <LoadingSpinner />
      ) : (
        <>
          <DataTable
            columns={columns as never}
            data={pagedCompanies}
            onRowClick={(row) => navigate(`/insurance-companies/${row.id}`)}
            emptyMessage={t("insurance_companies.empty")}
            rowStyle={(row) => row.is_active === false ? { backgroundColor: "#fef2f2" } : {}}
          />
          {totalPages > 1 && (
            <div className="mt-4 flex items-center justify-between text-sm text-muted-foreground">
              <span>
                {t("common.page")} {safePage + 1} {t("common.of")} {totalPages}
                {" · "}
                {filteredCompanies.length} {t("common.total")}
              </span>
              <div className="flex gap-2">
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => setPage((p) => Math.max(0, p - 1))}
                  disabled={safePage === 0}
                >
                  <ChevronLeft className="h-4 w-4" />
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => setPage((p) => Math.min(totalPages - 1, p + 1))}
                  disabled={safePage >= totalPages - 1}
                >
                  <ChevronRight className="h-4 w-4" />
                </Button>
              </div>
            </div>
          )}
        </>
      )}

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <form onSubmit={(e) => { e.preventDefault(); handleCreate(); }}>
            <DialogHeader><DialogTitle>{t("insurance_companies.new")}</DialogTitle></DialogHeader>
            <div className="space-y-3 py-4">
              <div className="space-y-1">
                <Label>{t("insurance_companies.name")}</Label>
                <Input value={form.name} onChange={(e) => setForm(s => ({ ...s, name: e.target.value }))} />
              </div>
              <div className="space-y-1">
                <Label>{t("insurance_companies.phone")}</Label>
                <PhoneInput value={form.phone} onChange={(v) => setForm(s => ({ ...s, phone: v }))} />
              </div>
              <div className="space-y-1">
                <Label>{t("insurance_companies.email")}</Label>
                <Input type="email" value={form.email} onChange={(e) => setForm(s => ({ ...s, email: e.target.value }))} />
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
