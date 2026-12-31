import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { api, getApiErrorMessage } from "../../lib/api.js";
import { PageHeader } from "../../components/shared/PageHeader.js";
import { LoadingSpinner } from "../../components/shared/LoadingSpinner.js";
import { Badge } from "../../components/ui/badge.js";
import { Button } from "../../components/ui/button.js";
import { Input } from "../../components/ui/input.js";
import { Label } from "../../components/ui/label.js";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "../../components/ui/dialog.js";
import { toast } from "../../hooks/use-toast.js";
import { Plus, Pencil, Eye, EyeOff, X, ArrowUpDown, ArrowUp, ArrowDown } from "lucide-react";
import { useNavigate } from "react-router-dom";
import { useAuthStore } from "../../store/auth.js";

export function AdminUsersPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const hasPermission = useAuthStore((s) => s.hasPermission);
  const canManageUsers = hasPermission("manage_admin_users");
  const isSuperAdmin = hasPermission("manage_system_settings");
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState({ name: "", email: "", password: "", role_id: "" });
  const [showPassword, setShowPassword] = useState(false);
  const [editUser, setEditUser] = useState<null | { id: string; name: string; email: string; role: { id: string; name: string }; is_active: boolean }>(null);
  const [editForm, setEditForm] = useState({ name: "", email: "", password: "", role_id: "", is_active: true });
  const [showEditPassword, setShowEditPassword] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<null | { id: string; name: string }>(null);
  const [sortKey, setSortKey] = useState<string | null>(null);
  const [sortDir, setSortDir] = useState<"asc" | "desc">("asc");

  const { data: users, isLoading } = useQuery({
    queryKey: ["admin-users"],
    queryFn: () => api.get<{ data: unknown[] }>("/admin-users"),
  });

  const { data: rolesData } = useQuery({
    queryKey: ["roles"],
    queryFn: () => api.get<{ data: Array<{ id: string; name: string; permissions: string[] }> }>("/roles"),
  });

  // Non-admins cannot assign the Admin role (identified by manage_system_settings permission)
  const assignableRoles = (rolesData?.data ?? []).filter(
    (r) => isSuperAdmin || !r.permissions.includes("manage_system_settings"),
  );

  const update = useMutation({
    mutationFn: ({ id, body }: { id: string; body: unknown }) => api.patch(`/admin-users/${id}`, body),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["admin-users"] }); setEditUser(null); setShowEditPassword(false); },
  });

  const remove = useMutation({
    mutationFn: (id: string) => api.delete(`/admin-users/${id}`),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["admin-users"] }); setDeleteTarget(null); },
  });

  function openEdit(user: typeof editUser) {
    if (!user) return;
    setEditUser(user);
    setEditForm({ name: user.name, email: user.email, password: "", role_id: user.role.id, is_active: user.is_active });
    setShowEditPassword(false);
  }

  async function handleEdit() {
    if (!editUser) return;
    try {
      const payload: Record<string, unknown> = {
        name: editForm.name,
        email: editForm.email,
        role_id: editForm.role_id,
        is_active: editForm.is_active,
      };
      if (editForm.password) payload.password = editForm.password;
      await update.mutateAsync({ id: editUser.id, body: payload });
      toast({ title: t("admin_users.updated") });
    } catch (err) {
      toast({ title: t("common.error"), description: getApiErrorMessage(err), variant: "destructive" });
    }
  }

  const create = useMutation({
    mutationFn: (body: unknown) => api.post("/admin-users", body),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["admin-users"] }); setOpen(false); setShowPassword(false); setForm({ name: "", email: "", password: "", role_id: "" }); },
  });

  async function handleCreate() {
    try {
      const payload: Record<string, unknown> = { name: form.name, email: form.email, password: form.password };
      if (form.role_id) payload.role_id = form.role_id;
      await create.mutateAsync(payload);
      toast({ title: t("admin_users.created") });
    } catch (err) {
      toast({ title: t("common.error"), description: getApiErrorMessage(err), variant: "destructive" });
    }
  }

  function toggleSort(key: string) {
    if (sortKey === key) {
      setSortDir((d) => (d === "asc" ? "desc" : "asc"));
    } else {
      setSortKey(key);
      setSortDir("asc");
    }
  }

  function SortIcon({ col }: { col: string }) {
    if (sortKey !== col) return <ArrowUpDown className="ml-1 inline h-3 w-3 opacity-40" />;
    return sortDir === "asc"
      ? <ArrowUp className="ml-1 inline h-3 w-3" />
      : <ArrowDown className="ml-1 inline h-3 w-3" />;
  }

  function sortValue(row: Record<string, unknown>, key: string): string {
    if (key === "role_name") return ((row.role as Record<string, unknown>)?.name as string ?? "").toLowerCase();
    return (String(row[key] ?? "")).toLowerCase();
  }

  const rawUsers = (users?.data ?? []) as Array<{ id: string } & Record<string, unknown>>;
  const sortedUsers = sortKey
    ? [...rawUsers].sort((a, b) => {
        const av = sortValue(a, sortKey);
        const bv = sortValue(b, sortKey);
        const cmp = av.localeCompare(bv);
        return sortDir === "asc" ? cmp : -cmp;
      })
    : rawUsers;

  const columns = [
    { key: "name", header: t("admin_users.name"), sortable: true },
    { key: "email", header: t("admin_users.email"), sortable: true },
    { key: "role_name", header: t("admin_users.role"), sortable: true, render: (r: Record<string, unknown>) => (r.role as Record<string, unknown>)?.name as string ?? "—" },
    { key: "is_active", header: t("common.status"), render: (r: Record<string, unknown>) => (
      <Badge variant={r.is_active ? "success" : "secondary"}>{r.is_active ? t("common.active") : t("common.inactive")}</Badge>
    )},
    { key: "mfa_enabled", header: "2FA", render: (r: Record<string, unknown>) => (
      <Badge variant={r.mfa_enabled ? "success" : "warning"}>{r.mfa_enabled ? t("common.enabled") : t("common.disabled")}</Badge>
    )},
    ...(canManageUsers ? [{
      key: "actions",
      header: "",
      render: (r: Record<string, unknown>) => {
        const role = r.role as { id: string; name: string; permissions?: string[] };
        // Non-admins cannot edit Admin users — check via rolesData
        const fullRole = (rolesData?.data ?? []).find(rd => rd.id === role.id);
        const rowIsElevated = fullRole?.permissions.includes("manage_system_settings") ?? false;
        if (rowIsElevated && !isSuperAdmin) return null;
        return (
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => openEdit(r as typeof editUser)}
              className="text-muted-foreground hover:text-foreground"
            >
              <Pencil className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={() => setDeleteTarget({ id: r.id as string, name: r.name as string })}
              className="text-muted-foreground hover:text-destructive transition-colors"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        );
      },
    }] : []),
  ];

  return (
    <div>
      <PageHeader
        title={t("admin_users.title")}
        actions={
          <div className="flex gap-2">
            {isSuperAdmin && (
              <Button variant="outline" onClick={() => navigate("/admin-users/roles")}>
                {t("admin_users.manage_roles")}
              </Button>
            )}
            {canManageUsers && (
              <Button onClick={() => setOpen(true)}>
                <Plus className="mr-2 h-4 w-4" /> {t("admin_users.new")}
              </Button>
            )}
          </div>
        }
      />

      {isLoading ? (
        <LoadingSpinner />
      ) : (
        <div className="rounded-md border">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b bg-muted/50">
                {columns.map((col) => (
                  <th
                    key={col.key}
                    className={`px-4 py-3 text-left font-medium text-muted-foreground ${(col as { sortable?: boolean }).sortable ? "cursor-pointer select-none hover:text-foreground transition-colors" : ""}`}
                    onClick={() => (col as { sortable?: boolean }).sortable && toggleSort(col.key)}
                  >
                    {col.header}
                    {(col as { sortable?: boolean }).sortable && <SortIcon col={col.key} />}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {sortedUsers.length === 0 ? (
                <tr>
                  <td colSpan={columns.length} className="px-4 py-8 text-center text-muted-foreground">
                    {t("admin_users.empty")}
                  </td>
                </tr>
              ) : (
                sortedUsers.map((row) => (
                  <tr key={row.id} className="border-b last:border-0 transition-colors">
                    {columns.map((col) => (
                      <td key={col.key} className="px-4 py-3">
                        {col.render ? col.render(row) : String(row[col.key] ?? "")}
                      </td>
                    ))}
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      )}

      <Dialog open={!!editUser} onOpenChange={(v) => { if (!v) { setEditUser(null); setShowEditPassword(false); } }}>
        <DialogContent>
          <form onSubmit={(e) => { e.preventDefault(); handleEdit(); }}>
            <DialogHeader><DialogTitle>{t("admin_users.edit")}</DialogTitle></DialogHeader>
            <div className="space-y-3 py-4">
              {(["name", "email"] as const).map((field) => (
                <div key={field} className="space-y-1">
                  <Label>{t(`admin_users.${field}`)}</Label>
                  <Input value={editForm[field]} onChange={(e) => setEditForm(s => ({ ...s, [field]: e.target.value }))} />
                </div>
              ))}
              <div className="space-y-1">
                <Label>{t("admin_users.new_password_optional")}</Label>
                <div className="relative">
                  <Input type={showEditPassword ? "text" : "password"} value={editForm.password} onChange={(e) => setEditForm(s => ({ ...s, password: e.target.value }))} className="pr-10" placeholder={t("admin_users.leave_blank_to_keep")} />
                  <button type="button" onClick={() => setShowEditPassword(s => !s)} className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground">
                    {showEditPassword ? <EyeOff size={16} /> : <Eye size={16} />}
                  </button>
                </div>
              </div>
              <div className="space-y-1">
                <Label>{t("admin_users.role")}</Label>
                <select className="w-full rounded-md border p-2 text-sm" value={editForm.role_id} onChange={(e) => setEditForm(s => ({ ...s, role_id: e.target.value }))}>
                  <option value="">{t("common.select")}</option>
                  {assignableRoles.map(r => (
                    <option key={r.id} value={r.id}>{r.name}</option>
                  ))}
                </select>
              </div>
              <div className="flex items-center gap-2">
                <input
                  type="checkbox"
                  id="edit-active"
                  checked={editForm.is_active}
                  onChange={(e) => setEditForm(s => ({ ...s, is_active: e.target.checked }))}
                  className="h-4 w-4 rounded border"
                />
                <Label htmlFor="edit-active">{t("common.active")}</Label>
              </div>
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => { setEditUser(null); setShowEditPassword(false); }}>{t("common.cancel")}</Button>
              <Button type="submit" disabled={update.isPending || !editForm.name || !editForm.email || (!!editForm.password && editForm.password.length < 10)}>{t("common.save_changes")}</Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <Dialog open={open} onOpenChange={(v) => { setOpen(v); if (!v) setShowPassword(false); }}>
        <DialogContent>
          <form onSubmit={(e) => { e.preventDefault(); handleCreate(); }}>
            <DialogHeader><DialogTitle>{t("admin_users.new")}</DialogTitle></DialogHeader>
            <div className="space-y-3 py-4">
              {(["name", "email"] as const).map((field) => (
                <div key={field} className="space-y-1">
                  <Label>{t(`admin_users.${field}`)}</Label>
                  <Input value={form[field]} onChange={(e) => setForm(s => ({ ...s, [field]: e.target.value }))} />
                </div>
              ))}
              <div className="space-y-1">
                <Label>{t("auth.password")}</Label>
                <div className="relative">
                  <Input type={showPassword ? "text" : "password"} value={form.password} onChange={(e) => setForm(s => ({ ...s, password: e.target.value }))} className="pr-10" />
                  <button type="button" onClick={() => setShowPassword(s => !s)} className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground">
                    {showPassword ? <EyeOff size={16} /> : <Eye size={16} />}
                  </button>
                </div>
                <p className="text-xs text-muted-foreground">Minimum 10 characters</p>
              </div>
              <div className="space-y-1">
                <Label>{t("admin_users.role")}</Label>
                <select className="w-full rounded-md border p-2 text-sm" value={form.role_id} onChange={(e) => setForm(s => ({ ...s, role_id: e.target.value }))}>
                  <option value="">{t("common.select")}</option>
                  {assignableRoles.map(r => (
                    <option key={r.id} value={r.id}>{r.name}</option>
                  ))}
                </select>
              </div>
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setOpen(false)}>{t("common.cancel")}</Button>
              <Button type="submit" disabled={create.isPending || !form.name || !form.email || form.password.length < 10}>{t("common.create")}</Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
      <Dialog open={!!deleteTarget} onOpenChange={(v) => { if (!v) setDeleteTarget(null); }}>
        <DialogContent>
          <DialogHeader><DialogTitle>{t("admin_users.delete_confirm_title")}</DialogTitle></DialogHeader>
          <p className="py-2 text-sm text-muted-foreground">
            {t("admin_users.delete_confirm_body", { name: deleteTarget?.name ?? "" })}
          </p>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setDeleteTarget(null)}>{t("common.cancel")}</Button>
            <Button
              type="button"
              variant="destructive"
              disabled={remove.isPending}
              onClick={async () => {
                try {
                  await remove.mutateAsync(deleteTarget!.id);
                  toast({ title: t("admin_users.deleted") });
                } catch (err) {
                  toast({ title: t("common.error"), description: getApiErrorMessage(err), variant: "destructive" });
                }
              }}
            >
              {t("common.delete")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
