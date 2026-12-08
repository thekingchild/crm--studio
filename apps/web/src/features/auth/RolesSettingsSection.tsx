import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, Copy, Plus, Save, Search, Shield, ShieldAlert, Trash2, Users } from 'lucide-react';
import { useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  CUSTOM_ROLE_PRESETS,
  PERMISSION_CATALOG,
  type Permission,
  type PermissionCatalogEntry,
  type RoleDto,
} from '@crm-studio/shared';
import { useToast } from '../../components/ui.js';
import { apiFetch } from '../../lib/api.js';
import { BOOTSTRAP_KEY } from '../pm/useWorkspace.js';
import { useAuth } from './AuthContext.js';

interface RolesApiResponse {
  roles: RoleDto[];
  permissionCatalog?: PermissionCatalogEntry[];
  presets?: typeof CUSTOM_ROLE_PRESETS;
}

export function RolesSettingsSection() {
  const { can, refresh } = useAuth();
  const canManageRoles = can('roles:manage') || can('members:manage');
  const { toast } = useToast();
  const qc = useQueryClient();

  const rolesQuery = useQuery<RolesApiResponse>({
    queryKey: ['workspace-roles'],
    queryFn: () => apiFetch<RolesApiResponse>('/api/v1/roles'),
  });

  const roles = rolesQuery.data?.roles ?? [];
  const catalog = rolesQuery.data?.permissionCatalog ?? PERMISSION_CATALOG;
  const presets = rolesQuery.data?.presets ?? CUSTOM_ROLE_PRESETS;

  const [selectedRoleId, setSelectedRoleId] = useState<string>('');
  const [editName, setEditName] = useState('');
  const [editDesc, setEditDesc] = useState('');
  const [editPerms, setEditPerms] = useState<Permission[]>([]);
  const [search, setSearch] = useState('');

  // Create custom role modal/form state
  const [showCreate, setShowCreate] = useState(false);
  const [newName, setNewName] = useState('');
  const [newDesc, setNewDesc] = useState('');
  const [newPerms, setNewPerms] = useState<Permission[]>([]);
  const [cloneRoleId, setCloneRoleId] = useState('');

  // Delete role reassignment state
  const [deletingRole, setDeletingRole] = useState<RoleDto | null>(null);
  const [reassignRoleId, setReassignRoleId] = useState('');

  const selectedRole = useMemo(() => roles.find(r => r.id === selectedRoleId) ?? roles[0] ?? null, [roles, selectedRoleId]);

  useEffect(() => {
    if (!selectedRole) return;
    if (!selectedRoleId) setSelectedRoleId(selectedRole.id);
    setEditName(selectedRole.name);
    setEditDesc(selectedRole.description);
    setEditPerms([...selectedRole.permissions]);
  }, [selectedRole?.id, selectedRole?.updatedAt]);

  const groupedCatalog = useMemo(() => {
    const q = search.trim().toLowerCase();
    const map = new Map<string, PermissionCatalogEntry[]>();
    for (const item of catalog) {
      if (q && !item.label.toLowerCase().includes(q) && !item.key.toLowerCase().includes(q) && !item.group.toLowerCase().includes(q) && !item.description.toLowerCase().includes(q)) {
        continue;
      }
      const list = map.get(item.group) ?? [];
      list.push(item);
      map.set(item.group, list);
    }
    return Array.from(map.entries());
  }, [catalog, search]);

  const isDirty = useMemo(() => {
    if (!selectedRole || selectedRole.key === 'owner') return false;
    const origSet = new Set(selectedRole.permissions);
    if (origSet.size !== editPerms.length || editPerms.some(p => !origSet.has(p))) return true;
    if (!selectedRole.isSystem && editName.trim() !== selectedRole.name) return true;
    if (editDesc.trim() !== selectedRole.description) return true;
    return false;
  }, [selectedRole, editName, editDesc, editPerms]);

  const createMut = useMutation({
    mutationFn: () =>
      apiFetch<{ role: RoleDto }>('/api/v1/roles', {
        method: 'POST',
        body: JSON.stringify({
          name: newName.trim(),
          description: newDesc.trim(),
          permissions: newPerms,
          ...(cloneRoleId ? { cloneFromRoleId: cloneRoleId } : {}),
        }),
      }),
    onSuccess: res => {
      void qc.invalidateQueries({ queryKey: ['workspace-roles'] });
      void qc.invalidateQueries({ queryKey: BOOTSTRAP_KEY });
      setShowCreate(false);
      setNewName('');
      setNewDesc('');
      setNewPerms([]);
      setCloneRoleId('');
      setSelectedRoleId(res.role.id);
      toast(`Custom role "${res.role.name}" created`);
    },
    onError: err => toast(err instanceof Error ? err.message : 'Unable to create role'),
  });

  const saveMut = useMutation({
    mutationFn: () =>
      apiFetch<{ role: RoleDto }>(`/api/v1/roles/${selectedRole!.id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          ...(selectedRole && !selectedRole.isSystem ? { name: editName.trim() } : {}),
          description: editDesc.trim(),
          permissions: editPerms,
        }),
      }),
    onSuccess: async res => {
      void qc.invalidateQueries({ queryKey: ['workspace-roles'] });
      void qc.invalidateQueries({ queryKey: BOOTSTRAP_KEY });
      await refresh();
      toast(`Permissions saved for "${res.role.name}"`);
    },
    onError: err => toast(err instanceof Error ? err.message : 'Unable to update role'),
  });

  const deleteMut = useMutation({
    mutationFn: ({ id, reassign }: { id: string; reassign?: string }) =>
      apiFetch(`/api/v1/roles/${id}`, {
        method: 'DELETE',
        body: JSON.stringify(reassign ? { reassignRoleId: reassign } : {}),
      }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['workspace-roles'] });
      void qc.invalidateQueries({ queryKey: BOOTSTRAP_KEY });
      setDeletingRole(null);
      setReassignRoleId('');
      setSelectedRoleId('');
      toast('Custom role deleted');
    },
    onError: err => toast(err instanceof Error ? err.message : 'Unable to delete role'),
  });

  function togglePerm(perm: Permission) {
    if (!canManageRoles || selectedRole?.key === 'owner') return;
    setEditPerms(prev => (prev.includes(perm) ? prev.filter(p => p !== perm) : [...prev, perm]));
  }

  function toggleGroup(entries: PermissionCatalogEntry[], selectAll: boolean) {
    if (!canManageRoles || selectedRole?.key === 'owner') return;
    const keys = entries.map(e => e.key);
    setEditPerms(prev => {
      if (selectAll) {
        return Array.from(new Set([...prev, ...keys]));
      }
      return prev.filter(p => !keys.includes(p));
    });
  }

  function applyPresetToCreate(preset: (typeof CUSTOM_ROLE_PRESETS)[number]) {
    setNewName(preset.name);
    setNewDesc(preset.description);
    setNewPerms([...preset.permissions]);
    setCloneRoleId('');
  }

  function handleCreateSubmit(e: FormEvent) {
    e.preventDefault();
    if (!newName.trim()) return;
    createMut.mutate();
  }

  return (
    <div className="col" style={{ gap: 16 }}>
      <div className="row" style={{ alignItems: 'flex-start', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
        <div>
          <h2 style={{ margin: 0, fontSize: 18 }}>Roles &amp; Granular Permissions</h2>
          <p className="muted" style={{ margin: '4px 0 0', fontSize: 13 }}>
            Create custom roles and control exact module-level read, write, send, approve, refund, and delete permissions.
          </p>
        </div>
        {canManageRoles && (
          <button type="button" className="btn btn-primary btn-sm" onClick={() => setShowCreate(v => !v)}>
            <Plus size={14} /> New Custom Role
          </button>
        )}
      </div>

      {showCreate && canManageRoles && (
        <form onSubmit={handleCreateSubmit} className="panel" style={{ padding: 16 }}>
          <div className="row" style={{ marginBottom: 10 }}>
            <strong>Create Custom Role</strong>
            <span className="sp" />
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => setShowCreate(false)}>
              Cancel
            </button>
          </div>
          <div style={{ marginBottom: 12 }}>
            <div className="faint" style={{ fontSize: 11.5, marginBottom: 6 }}>
              Quick role templates:
            </div>
            <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
              {presets.map(p => (
                <button key={p.name} type="button" className="btn btn-secondary btn-sm" onClick={() => applyPresetToCreate(p)}>
                  {p.name}
                </button>
              ))}
            </div>
          </div>
          <div className="grid2" style={{ gap: 10 }}>
            <div className="field">
              <label className="label">Role Name *</label>
              <input className="input" placeholder="e.g. Finance Controller" value={newName} onChange={e => setNewName(e.target.value)} required />
            </div>
            <div className="field">
              <label className="label">Or clone permissions from existing role</label>
              <select
                className="input"
                value={cloneRoleId}
                onChange={e => {
                  const id = e.target.value;
                  setCloneRoleId(id);
                  const found = roles.find(r => r.id === id);
                  if (found) setNewPerms([...found.permissions]);
                }}
              >
                <option value="">Start from selected template ({newPerms.length} permissions)</option>
                {roles.map(r => (
                  <option key={r.id} value={r.id}>
                    Clone: {r.name} ({r.permissions.length} permissions)
                  </option>
                ))}
              </select>
            </div>
          </div>
          <div className="field" style={{ marginTop: 10 }}>
            <label className="label">Description</label>
            <input
              className="input"
              placeholder="Describe what team members in this role can manage"
              value={newDesc}
              onChange={e => setNewDesc(e.target.value)}
            />
          </div>
          <div className="row" style={{ marginTop: 12, gap: 8 }}>
            <button type="submit" className="btn btn-primary btn-sm" disabled={createMut.isPending}>
              <Plus size={13} /> Create Role ({newPerms.length} permissions)
            </button>
            <span className="faint" style={{ fontSize: 12 }}>
              You can fine-tune individual permissions immediately after creating.
            </span>
          </div>
        </form>
      )}

      <div style={{ display: 'grid', gridTemplateColumns: 'minmax(220px, 260px) minmax(0, 1fr)', gap: 16, alignItems: 'start' }} className="roles-layout">
        <style>{`@media(max-width:860px){.roles-layout{grid-template-columns:minmax(0,1fr)!important}}`}</style>

        {/* Left Role Selector List */}
        <div className="panel" style={{ overflow: 'hidden' }}>
          <div className="panel-h">
            <h2 style={{ fontSize: 13.5 }}>Workspace Roles ({roles.length})</h2>
          </div>
          <div className="col" style={{ padding: 6, gap: 4 }}>
            {roles.map(r => {
              const active = selectedRole?.id === r.id;
              return (
                <button
                  key={r.id}
                  type="button"
                  onClick={() => setSelectedRoleId(r.id)}
                  style={{
                    textAlign: 'left',
                    padding: '10px 12px',
                    borderRadius: 8,
                    border: active ? '1px solid var(--accent)' : '1px solid transparent',
                    background: active ? 'var(--surface-2)' : 'transparent',
                    cursor: 'pointer',
                    width: '100%',
                  }}
                >
                  <div className="row" style={{ gap: 6 }}>
                    <Shield size={13} style={{ color: active ? 'var(--accent)' : 'var(--text-3)' }} />
                    <strong style={{ fontSize: 13 }}>{r.name}</strong>
                    <span className="sp" />
                    <span className={`badge ${r.isSystem ? '' : 'green'}`} style={{ fontSize: 10 }}>
                      {r.isSystem ? 'System' : 'Custom'}
                    </span>
                  </div>
                  <div className="row faint" style={{ fontSize: 11.5, marginTop: 4, gap: 10 }}>
                    <span className="row" style={{ gap: 4 }}>
                      <Users size={11} /> {r.memberCount ?? 0} member{(r.memberCount ?? 0) === 1 ? '' : 's'}
                    </span>
                    <span>{r.permissions.length} perms</span>
                  </div>
                </button>
              );
            })}
          </div>
        </div>

        {/* Right Granular Permission Matrix */}
        {selectedRole && (
          <div className="panel" style={{ padding: 18 }}>
            <div className="row" style={{ gap: 10, flexWrap: 'wrap', marginBottom: 14 }}>
              <div className="grow">
                <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
                  {!selectedRole.isSystem && canManageRoles ? (
                    <input
                      className="input"
                      style={{ maxWidth: 260, fontWeight: 600 }}
                      value={editName}
                      onChange={e => setEditName(e.target.value)}
                    />
                  ) : (
                    <h3 style={{ margin: 0, fontSize: 16 }}>{selectedRole.name}</h3>
                  )}
                  <code style={{ fontSize: 11.5 }}>{selectedRole.key}</code>
                  {selectedRole.key === 'owner' && <span className="badge green">Full Access (Immutable)</span>}
                  {isDirty && <span className="badge amber">Unsaved changes</span>}
                </div>
                {canManageRoles && selectedRole.key !== 'owner' ? (
                  <input
                    className="input"
                    style={{ marginTop: 8, fontSize: 12.5 }}
                    placeholder="Role description…"
                    value={editDesc}
                    onChange={e => setEditDesc(e.target.value)}
                  />
                ) : (
                  <p className="muted" style={{ margin: '4px 0 0', fontSize: 12.5 }}>
                    {selectedRole.description || 'Workspace role'}
                  </p>
                )}
              </div>

              {canManageRoles && selectedRole.key !== 'owner' && (
                <div className="row" style={{ gap: 8 }}>
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={() => {
                      setShowCreate(true);
                      setNewName(`${selectedRole.name} Copy`);
                      setNewDesc(selectedRole.description);
                      setNewPerms([...selectedRole.permissions]);
                    }}
                  >
                    <Copy size={13} /> Duplicate
                  </button>
                  {!selectedRole.isSystem && (
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      onClick={() => {
                        setDeletingRole(selectedRole);
                        const fallback = roles.find(r => r.key === 'member' && r.id !== selectedRole.id) ?? roles.find(r => r.key !== 'owner' && r.id !== selectedRole.id);
                        setReassignRoleId(fallback?.id ?? '');
                      }}
                    >
                      <Trash2 size={13} /> Delete
                    </button>
                  )}
                  <button type="button" className="btn btn-primary btn-sm" disabled={!isDirty || saveMut.isPending} onClick={() => saveMut.mutate()}>
                    <Save size={13} /> Save Permissions
                  </button>
                </div>
              )}
            </div>

            {deletingRole && deletingRole.id === selectedRole.id && (
              <div
                className="panel"
                style={{ padding: 12, marginBottom: 14, borderColor: 'var(--red)', background: 'rgba(178,60,48,0.06)' }}
              >
                <div className="col" style={{ gap: 8 }}>
                  <strong style={{ color: 'var(--red)', fontSize: 13 }}>Delete custom role &ldquo;{deletingRole.name}&rdquo;?</strong>
                  {(deletingRole.memberCount ?? 0) > 0 && (
                    <div className="field" style={{ margin: 0 }}>
                      <label className="label">Reassign {deletingRole.memberCount} member(s) to:</label>
                      <select className="input" value={reassignRoleId} onChange={e => setReassignRoleId(e.target.value)}>
                        {roles
                          .filter(r => r.id !== deletingRole.id && r.key !== 'owner')
                          .map(r => (
                            <option key={r.id} value={r.id}>
                              {r.name}
                            </option>
                          ))}
                      </select>
                    </div>
                  )}
                  <div className="row" style={{ gap: 8 }}>
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      disabled={deleteMut.isPending}
                      onClick={() => deleteMut.mutate({ id: deletingRole.id, reassign: (deletingRole.memberCount ?? 0) > 0 ? reassignRoleId : undefined })}
                    >
                      Confirm Delete
                    </button>
                    <button type="button" className="btn btn-secondary btn-sm" onClick={() => setDeletingRole(null)}>
                      Cancel
                    </button>
                  </div>
                </div>
              </div>
            )}

            <div className="row" style={{ gap: 8, marginBottom: 14, flexWrap: 'wrap' }}>
              <div className="inwrap grow" style={{ maxWidth: 320 }}>
                <Search size={14} style={{ position: 'absolute', left: 10, color: 'var(--text-3)' }} />
                <input
                  className="input"
                  style={{ paddingLeft: 32 }}
                  placeholder="Filter permissions…"
                  value={search}
                  onChange={e => setSearch(e.target.value)}
                />
              </div>
              <span className="faint" style={{ fontSize: 12 }}>
                {editPerms.length} of {catalog.length} permissions granted
              </span>
            </div>

            <div className="col" style={{ gap: 14 }}>
              {groupedCatalog.map(([groupName, entries]) => {
                const grantedInGroup = entries.filter(e => selectedRole.key === 'owner' || editPerms.includes(e.key)).length;
                const allSelected = grantedInGroup === entries.length;
                return (
                  <div key={groupName} style={{ border: '1px solid var(--border)', borderRadius: 10, overflow: 'hidden' }}>
                    <div
                      className="row"
                      style={{
                        padding: '8px 12px',
                        background: 'var(--surface-2)',
                        borderBottom: '1px solid var(--border)',
                        gap: 8,
                      }}
                    >
                      <strong style={{ fontSize: 12.5 }}>{groupName}</strong>
                      <span className="badge" style={{ fontSize: 10.5 }}>
                        {grantedInGroup}/{entries.length}
                      </span>
                      <span className="sp" />
                      {canManageRoles && selectedRole.key !== 'owner' && (
                        <button
                          type="button"
                          className="link"
                          style={{ fontSize: 11.5 }}
                          onClick={() => toggleGroup(entries, !allSelected)}
                        >
                          {allSelected ? 'Clear group' : 'Select all'}
                        </button>
                      )}
                    </div>
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(260px, 1fr))', gap: 1, background: 'var(--border)' }}>
                      {entries.map(entry => {
                        const checked = selectedRole.key === 'owner' || editPerms.includes(entry.key);
                        const disabled = !canManageRoles || selectedRole.key === 'owner';
                        return (
                          <label
                            key={entry.key}
                            style={{
                              display: 'flex',
                              alignItems: 'flex-start',
                              gap: 9,
                              padding: '10px 12px',
                              background: 'var(--surface)',
                              cursor: disabled ? 'default' : 'pointer',
                            }}
                          >
                            <input
                              type="checkbox"
                              checked={checked}
                              disabled={disabled}
                              onChange={() => togglePerm(entry.key)}
                              style={{ marginTop: 2 }}
                            />
                            <div style={{ minWidth: 0 }}>
                              <div className="row" style={{ gap: 5 }}>
                                <span style={{ fontSize: 12.5, fontWeight: 500 }}>{entry.label}</span>
                                {entry.risk === 'elevated' && (
                                  <span title="Elevated administrative permission" style={{ color: 'var(--amber)', display: 'inline-flex' }}>
                                    <ShieldAlert size={12} />
                                  </span>
                                )}
                              </div>
                              <div className="faint" style={{ fontSize: 11, marginTop: 2 }}>
                                {entry.description}
                              </div>
                              <code style={{ fontSize: 10, opacity: 0.7 }}>{entry.key}</code>
                            </div>
                            {checked && (
                              <span style={{ marginLeft: 'auto', color: 'var(--green)', flexShrink: 0 }}>
                                <Check size={13} />
                              </span>
                            )}
                          </label>
                        );
                      })}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
