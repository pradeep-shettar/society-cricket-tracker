import { useState } from "react";
import { errorMessage, put, useApi } from "../api";
import { ErrorNote, FormError, Loading } from "../components/ui";
import type { Role } from "../types";

interface UserRow {
  id: string;
  email: string;
  googleName: string | null;
  role: Role;
  status: string;
  subscriberName: string | null;
  version: number;
}

const STATUS_LABEL: Record<string, string> = {
  active: "Approved",
  pending: "Waiting for approval",
  unlinked: "Hasn't picked a name",
  rejected: "Rejected",
  inactive: "Deactivated",
};

export function MembersPage() {
  const { data, error, loading, reload } = useApi<{ users: UserRow[] }>("/api/users");
  const [actionError, setActionError] = useState<string | null>(null);

  const act = async (fn: () => Promise<unknown>) => {
    setActionError(null);
    try {
      await fn();
      await reload();
    } catch (e) {
      setActionError(errorMessage(e));
    }
  };

  if (error) return <ErrorNote message={error} onRetry={reload} />;
  if (loading && !data) return <Loading />;

  return (
    <div>
      <h1 className="text-4xl">Members and roles</h1>
      <p className="mt-2 mb-4 text-muted">
        Admins can add and edit records. Only you can make someone an admin or take it away, and it takes effect on their next tap.
      </p>
      <FormError message={actionError} />
      <ul className="panel">
        {(data?.users ?? []).map((u) => (
          <li key={u.id} className="list-row flex-wrap">
            <div className="min-w-0 flex-1">
              <p className="font-semibold">
                {u.subscriberName ?? u.googleName ?? u.email}
                {u.role !== "viewer" && (
                  <span className="ml-2 rounded-full bg-board px-2 py-0.5 text-xs font-semibold text-white">{u.role === "owner" ? "Owner" : "Admin"}</span>
                )}
              </p>
              <p className="truncate text-sm text-muted">
                {u.email} · {STATUS_LABEL[u.status] ?? u.status}
              </p>
            </div>
            {u.role !== "owner" && (
              <div className="flex gap-1">
                {u.status === "active" &&
                  (u.role === "admin" ? (
                    <button className="btn btn-secondary btn-small" onClick={() => act(() => put(`/api/users/${u.id}/role`, { role: "viewer", version: u.version }))}>
                      Remove admin
                    </button>
                  ) : (
                    <button className="btn btn-primary btn-small" onClick={() => act(() => put(`/api/users/${u.id}/role`, { role: "admin", version: u.version }))}>
                      Make admin
                    </button>
                  ))}
                {u.status === "inactive" ? (
                  <button className="btn btn-secondary btn-small" onClick={() => act(() => put(`/api/users/${u.id}/status`, { status: "active", version: u.version }))}>
                    Reactivate
                  </button>
                ) : (
                  <button className="btn btn-danger btn-small" onClick={() => act(() => put(`/api/users/${u.id}/status`, { status: "inactive", version: u.version }))}>
                    Deactivate
                  </button>
                )}
              </div>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}
