import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { api, getApiErrorMessage } from "../../lib/api.js";
import { PageHeader } from "../../components/shared/PageHeader.js";
import { LoadingSpinner } from "../../components/shared/LoadingSpinner.js";
import { Button } from "../../components/ui/button.js";
import { Input } from "../../components/ui/input.js";
import { Label } from "../../components/ui/label.js";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "../../components/ui/dialog.js";
import { toast } from "../../hooks/use-toast.js";
import { Plus, Pencil, Trash2, Lock } from "lucide-react";

const PERMISSIONS = [
  "manage_appointments",
  "manage_interpreters",
  "manage_clinics",
  "manage_admin_users",
  "manage_invoices",
  "view_reports",
  "manage_system_settings",
] as const;

interface Role {
  id: string;
  name: string;
  is_system: boolean;
  permissions: string[];
  user_count: number;
}

export function RolesPage() {
  const { t } = useTranslation();
  const qc = useQueryClient();

  const [createOpen, setCreateOpen] = useState(false);
  const [createForm, setCreateForm] = useState({ name: "", permissions: {} as Record<string, boolean> });

  const [renameTarget, setRenameTarget] = useState<Role | null>(null);
  const [renameName, setRenameName] = useState("");

  const [deleteTarget, setDeleteTarget] = useState<Role | null>(null);

  const { data: rolesData, isLoading } = useQuery({
    queryKey: ["roles"],
    queryFn: () => api.get<{ data: Role[] }>("/roles"),
  });

  const roles = rolesData?.data ?? [];

  const create = useMutation({
    mutationFn: (body: unknown) => api.post("/roles", body),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["roles"] });
      setCreateOpen(false);
      setCreateForm({ name: "", permissions: {} });
    },
  });

  const update = useMutation({
    mutationFn: ({ id, body }: { id: string; body: unknown }) => api.patch(`/roles/${id}`, body),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["roles"] }); },
  });

  const remove = useMutation({
    mutationFn: (id: string) => api.delete(`/roles/${id}`),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["roles"] });
      setDeleteTarget(null);
    },
  });

  async function handleCreate() {
    try {
      await create.mutateAsync({
        name: createForm.name,
        permissions: Object.entries(createForm.permissions).filter(([, v]) => v).map(([k]) => k),
      });
      toast({ title: t("roles.created") });
    } catch (err) {
      toast({ title: t("common.error"), description: getApiErrorMessage(err), variant: "destructive" });
    }
  }

  async function handleTogglePermission(role: Role, perm: string) {
    const has = role.permissions.includes(perm);
    const newPerms = has ? role.permissions.filter((p) => p !== perm) : [...role.permissions, perm];
    try {
      await update.mutateAsync({ id: role.id, body: { permissions: newPerms } });
    } catch (err: unknown) {
      const msg = (err as { message?: string })?.message ?? t("common.error");
      toast({ title: msg, variant: "destructive" });
    }
  }

  async function handleRename() {
    if (!renameTarget) return;
    try {
      await update.mutateAsync({ id: renameTarget.id, body: { name: renameName } });
      toast({ title: t("roles.updated") });
      setRenameTarget(null);
    } catch (err) {
      toast({ title: t("common.error"), description: getApiErrorMessage(err), variant: "destructive" });
    }
  }

  async function handleDelete() {
    if (!deleteTarget) return;
    try {
      await remove.mutateAsync(deleteTarget.id);
      toast({ title: t("roles.deleted") });
    } catch (err: unknown) {
      const msg = (err as { message?: string })?.message ?? t("common.error");
      toast({ title: msg, variant: "destructive" });
    }
  }

  function isLocked(role: Role, perm: string) {
    if (perm !== "manage_system_settings") return false;
    if (!role.permissions.includes("manage_system_settings")) return false;
    const otherRolesWithSettings = roles.filter(
      (r) => r.id !== role.id && r.permissions.includes("manage_system_settings"),
    );
    return otherRolesWithSettings.length === 0;
  }

  if (isLoading) return <LoadingSpinner />;

  return (
    <div className="space-y-6">
      <PageHeader
        title={t("roles.title")}
        actions={
          <Button onClick={() => setCreateOpen(true)}>
            <Plus className="mr-2 h-4 w-4" /> {t("roles.new")}
          </Button>
        }
      />

      <div className="rounded-md border overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b bg-muted/50">
              <th className="px-4 py-3 text-left font-medium text-muted-foreground min-w-[200px]">
                {t("roles.permissions")}
              </th>
              {roles.map((role) => (
                <th key={role.id} className="px-4 py-3 text-center font-medium min-w-[140px]">
                  <div className="flex flex-col items-center gap-1">
                    <div className="flex items-center gap-1">
                      <span>{role.name}</span>
                      {role.is_system && (
                        <span className="text-[10px] text-muted-foreground font-normal">({t("roles.system")})</span>
                      )}
                    </div>
                    <span className="text-xs text-muted-foreground font-normal">
                      {t("roles.user_count", { count: role.user_count })}
                    </span>
                    <div className="flex items-center gap-1 mt-1">
                      <button
                        type="button"
                        onClick={() => { setRenameTarget(role); setRenameName(role.name); }}
                        className="text-muted-foreground hover:text-foreground p-0.5"
                        title={t("roles.rename")}
                      >
                        <Pencil className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => setDeleteTarget(role)}
                        className="text-muted-foreground hover:text-destructive p-0.5"
                        title={t("roles.delete")}
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {PERMISSIONS.map((perm) => (
              <tr key={perm} className="border-b last:border-0">
                <td className="px-4 py-3 text-muted-foreground">
                  {t(`permissions.${perm}`)}
                </td>
                {roles.map((role) => {
                  const has = role.permissions.includes(perm);
                  const locked = isLocked(role, perm);
                  return (
                    <td key={role.id} className="px-4 py-3 text-center">
                      {locked ? (
                        <div className="flex items-center justify-center gap-1" title={t("roles.locked_permission")}>
                          <input
                            type="checkbox"
                            checked={has}
                            disabled
                            className="h-4 w-4 rounded border cursor-not-allowed opacity-60"
                          />
                          <Lock className="h-3 w-3 text-muted-foreground" />
                        </div>
                      ) : (
                        <input
                          type="checkbox"
                          checked={has}
                          onChange={() => handleTogglePermission(role, perm)}
                          disabled={update.isPending}
                          className="h-4 w-4 rounded border cursor-pointer"
                        />
                      )}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {/* Create role dialog */}
      <Dialog open={createOpen} onOpenChange={setCreateOpen}>
        <DialogContent>
          <form onSubmit={(e) => { e.preventDefault(); handleCreate(); }}>
            <DialogHeader><DialogTitle>{t("roles.new")}</DialogTitle></DialogHeader>
            <div className="space-y-4 py-4">
              <div className="space-y-1">
                <Label>{t("roles.name")}</Label>
                <Input value={createForm.name} onChange={(e) => setCreateForm(s => ({ ...s, name: e.target.value }))} />
              </div>
              <div className="space-y-2">
                <Label>{t("roles.permissions")}</Label>
                {PERMISSIONS.map((perm) => (
                  <label key={perm} className="flex cursor-pointer items-center gap-2 text-sm">
                    <input
                      type="checkbox"
                      checked={!!createForm.permissions[perm]}
                      onChange={(e) => setCreateForm(s => ({ ...s, permissions: { ...s.permissions, [perm]: e.target.checked } }))}
                    />
                    {t(`permissions.${perm}`)}
                  </label>
                ))}
              </div>
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setCreateOpen(false)}>{t("common.cancel")}</Button>
              <Button type="submit" disabled={create.isPending || !createForm.name}>{t("common.create")}</Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Rename role dialog */}
      <Dialog open={!!renameTarget} onOpenChange={(v) => { if (!v) setRenameTarget(null); }}>
        <DialogContent>
          <form onSubmit={(e) => { e.preventDefault(); handleRename(); }}>
            <DialogHeader><DialogTitle>{t("roles.rename")}</DialogTitle></DialogHeader>
            <div className="space-y-1 py-4">
              <Label>{t("roles.name")}</Label>
              <Input value={renameName} onChange={(e) => setRenameName(e.target.value)} />
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setRenameTarget(null)}>{t("common.cancel")}</Button>
              <Button type="submit" disabled={update.isPending || !renameName || renameName === renameTarget?.name}>{t("common.save_changes")}</Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Delete role dialog */}
      <Dialog open={!!deleteTarget} onOpenChange={(v) => { if (!v) setDeleteTarget(null); }}>
        <DialogContent>
          <DialogHeader><DialogTitle>{t("roles.delete_confirm_title")}</DialogTitle></DialogHeader>
          {deleteTarget && deleteTarget.user_count > 0 ? (
            <p className="py-2 text-sm text-muted-foreground">
              {t("roles.delete_blocked_users", { count: deleteTarget.user_count, name: deleteTarget.name })}
            </p>
          ) : (
            <p className="py-2 text-sm text-muted-foreground">
              {t("roles.delete_confirm_body", { name: deleteTarget?.name ?? "" })}
            </p>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setDeleteTarget(null)}>{t("common.cancel")}</Button>
            <Button
              type="button"
              variant="destructive"
              disabled={remove.isPending || (deleteTarget?.user_count ?? 0) > 0}
              onClick={handleDelete}
            >
              {t("common.delete")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
