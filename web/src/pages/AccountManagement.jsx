import { useCallback, useEffect, useMemo, useState } from "react";
import api from "../services/api";
import PageHeader from "../components/PageHeader";
import "./AccountManagement.css";

function formatTimestamp(value) {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  return date.toLocaleString();
}

function statusBadgeClass(status) {
  switch (status) {
    case "PENDING":
      return "acct-badge acct-badge-pending";
    case "ACCEPTED":
      return "acct-badge acct-badge-accepted";
    case "REVOKED":
      return "acct-badge acct-badge-revoked";
    case "EXPIRED":
      return "acct-badge acct-badge-expired";
    default:
      return "acct-badge";
  }
}

function AccountManagement() {
  const currentUser = JSON.parse(localStorage.getItem("user") || "null");

  const [inviteEmail, setInviteEmail] = useState("");
  const [creatingInvite, setCreatingInvite] = useState(false);
  const [generatedInvite, setGeneratedInvite] = useState(null);
  const [copied, setCopied] = useState(false);

  const [invitations, setInvitations] = useState([]);
  const [members, setMembers] = useState([]);
  const [activities, setActivities] = useState([]);
  const [inviteFilter, setInviteFilter] = useState("ALL");
  const [selectedMember, setSelectedMember] = useState(null);

  const [deleteTarget, setDeleteTarget] = useState(null);
  const [deleteConfirmUsername, setDeleteConfirmUsername] = useState("");
  const [deleteReason, setDeleteReason] = useState("");
  const [deleteError, setDeleteError] = useState("");

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [actionMessage, setActionMessage] = useState("");
  const [busyKey, setBusyKey] = useState("");

  const loadData = useCallback(async () => {
    try {
      setLoading(true);
      setError("");
      const [invRes, memRes, actRes] = await Promise.all([
        api.get("/admin/accounts/invitations"),
        api.get("/admin/accounts/members"),
        api.get("/admin/accounts/activity?limit=50"),
      ]);
      setInvitations(invRes.data?.data || []);
      setMembers(memRes.data?.data || []);
      setActivities(actRes.data?.data || []);
    } catch (err) {
      setError(
        err.response?.data?.message ||
          "Failed to load account management data."
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const filteredInvitations = useMemo(() => {
    if (inviteFilter === "ALL") return invitations;
    return invitations.filter((inv) => inv.status === inviteFilter);
  }, [invitations, inviteFilter]);

  function isEligibleForDeletion(member) {
    if (!member) return false;
    if (member.account_role !== "NORMAL_MEMBER") return false;
    if (member.is_active) return false;
    if (currentUser?.id && Number(currentUser.id) === Number(member.id)) return false;
    return true;
  }

  async function handleCreateInvitation(event) {
    event.preventDefault();
    setError("");
    setActionMessage("");
    setCopied(false);

    if (!inviteEmail.trim()) {
      setError("Please enter the invited member's email address.");
      return;
    }

    setCreatingInvite(true);
    try {
      const res = await api.post("/admin/accounts/invitations", {
        email: inviteEmail.trim(),
      });
      setGeneratedInvite(res.data?.data || null);
      setInviteEmail("");
      setActionMessage("Invitation created. Copy and share the link manually.");
      await loadData();
    } catch (err) {
      setError(err.response?.data?.message || "Failed to generate invitation.");
    } finally {
      setCreatingInvite(false);
    }
  }

  async function handleCopyLink() {
    if (!generatedInvite?.invitationUrl) return;
    try {
      await navigator.clipboard.writeText(generatedInvite.invitationUrl);
      setCopied(true);
    } catch {
      setError("Clipboard access was blocked. Please copy the link manually.");
    }
  }

  async function handleRevokeInvitation(invitationId) {
    setError("");
    setActionMessage("");
    setBusyKey(`revoke-${invitationId}`);
    try {
      await api.post(`/admin/accounts/invitations/${invitationId}/revoke`);
      setActionMessage("Invitation revoked.");
      await loadData();
    } catch (err) {
      setError(err.response?.data?.message || "Failed to revoke invitation.");
    } finally {
      setBusyKey("");
    }
  }

  async function handleSuspendMember(memberId) {
    setError("");
    setActionMessage("");
    setBusyKey(`suspend-${memberId}`);
    try {
      await api.post(`/admin/accounts/members/${memberId}/suspend`);
      setActionMessage("Member account suspended.");
      await loadData();
    } catch (err) {
      setError(err.response?.data?.message || "Failed to suspend member.");
    } finally {
      setBusyKey("");
    }
  }

  async function handleReactivateMember(memberId) {
    setError("");
    setActionMessage("");
    setBusyKey(`reactivate-${memberId}`);
    try {
      await api.post(`/admin/accounts/members/${memberId}/reactivate`);
      setActionMessage("Member account reactivated.");
      await loadData();
    } catch (err) {
      setError(err.response?.data?.message || "Failed to reactivate member.");
    } finally {
      setBusyKey("");
    }
  }

  function openDeleteDialog(member) {
    setDeleteTarget(member);
    setDeleteConfirmUsername("");
    setDeleteReason("");
    setDeleteError("");
  }

  function closeDeleteDialog() {
    if (busyKey.startsWith("delete-")) return;
    setDeleteTarget(null);
    setDeleteConfirmUsername("");
    setDeleteReason("");
    setDeleteError("");
  }

  async function handleConfirmDelete(event) {
    event.preventDefault();
    if (!deleteTarget) return;

    const typed = deleteConfirmUsername.trim();
    if (typed !== deleteTarget.username) {
      setDeleteError(`Type "${deleteTarget.username}" exactly to confirm deletion.`);
      return;
    }

    setError("");
    setActionMessage("");
    setDeleteError("");
    setBusyKey(`delete-${deleteTarget.id}`);

    try {
      await api.delete(`/account-management/members/${deleteTarget.id}`, {
        data: {
          confirmUsername: typed,
          reason: deleteReason.trim() || undefined,
        },
      });
      if (selectedMember?.id === deleteTarget.id) {
        setSelectedMember(null);
      }
      const deletedName = deleteTarget.username;
      setDeleteTarget(null);
      setDeleteConfirmUsername("");
      setDeleteReason("");
      setActionMessage(
        `Account @${deletedName} permanently deleted. Historical business records and audit logs remain preserved.`
      );
      await loadData();
    } catch (err) {
      const status = err.response?.status;
      const msg =
        err.response?.data?.message || "Failed to permanently delete member.";
      if (status === 404) {
        setDeleteTarget(null);
        setError("This account has already been deleted or is no longer available.");
        await loadData();
      } else {
        setDeleteError(msg);
      }
    } finally {
      setBusyKey("");
    }
  }

  return (
    <div className="accounts-page">
      <PageHeader
        eyebrow="Super Admin"
        title="Account Management"
        description="Invite new family members, manage pending invitations, and control member account access."
        theme="profile"
      />

      {error && (
        <div className="alert alert-error" role="alert">
          {error}
        </div>
      )}
      {actionMessage && (
        <div className="alert alert-success" role="status">
          {actionMessage}
        </div>
      )}

      <section className="accounts-card">
        <h2>Invite Member</h2>
        <p className="accounts-card-sub">
          Generate a single-use invitation bound to one email address (expires in 24 hours).
        </p>
        <form className="form-stack" onSubmit={handleCreateInvitation}>
          <label htmlFor="inviteEmailInput">
            Invited Member Email <span className="required">*</span>
            <input
              id="inviteEmailInput"
              type="email"
              value={inviteEmail}
              onChange={(e) => setInviteEmail(e.target.value)}
              placeholder="member@gmail.com"
              required
            />
          </label>
          <div>
            <button type="submit" disabled={creatingInvite}>
              {creatingInvite ? "Generating Invitation..." : "Generate Invitation"}
            </button>
          </div>
        </form>

        {generatedInvite && (
          <div className="invite-link-box" role="region" aria-label="Generated invitation link">
            <div className="invite-link-meta">
              <span>
                <strong>Invited:</strong> {generatedInvite.invitation?.email}
              </span>
              <span className={statusBadgeClass(generatedInvite.invitation?.status)}>
                {generatedInvite.invitation?.status || "PENDING"}
              </span>
            </div>
            <div className="invite-link-url" data-testid="generated-invitation-url">
              {generatedInvite.invitationUrl}
            </div>
            <div className="invite-link-meta">
              <span>Expires: {formatTimestamp(generatedInvite.invitation?.expires_at)}</span>
              <button
                type="button"
                className="acct-btn-secondary"
                onClick={handleCopyLink}
              >
                {copied ? "Copied!" : "Copy Invitation Link"}
              </button>
            </div>
          </div>
        )}
      </section>

      <section className="accounts-card">
        <h2>Invitations</h2>
        <p className="accounts-card-sub">
          Review pending, accepted, expired, and revoked member invitations.
        </p>

        <div className="acct-filter-row" role="tablist" aria-label="Filter invitations">
          {["ALL", "PENDING", "ACCEPTED", "EXPIRED", "REVOKED"].map((status) => (
            <button
              key={status}
              type="button"
              className={`acct-filter-btn ${inviteFilter === status ? "is-active" : ""}`}
              onClick={() => setInviteFilter(status)}
            >
              {status}
            </button>
          ))}
        </div>

        {loading ? (
          <p className="accounts-card-sub">Loading invitations...</p>
        ) : filteredInvitations.length === 0 ? (
          <p className="accounts-card-sub">No invitations found.</p>
        ) : (
          <div className="accounts-table-wrap">
            <table className="accounts-table">
              <thead>
                <tr>
                  <th>Email</th>
                  <th>Status</th>
                  <th>Created</th>
                  <th>Expires</th>
                  <th>Accepted</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {filteredInvitations.map((inv) => (
                  <tr key={inv.id}>
                    <td>{inv.email}</td>
                    <td>
                      <span className={statusBadgeClass(inv.status)}>{inv.status}</span>
                    </td>
                    <td>{formatTimestamp(inv.created_at)}</td>
                    <td>{formatTimestamp(inv.expires_at)}</td>
                    <td>
                      {inv.accepted_at
                        ? `${formatTimestamp(inv.accepted_at)}${
                            inv.accepted_by_username ? ` (@${inv.accepted_by_username})` : ""
                          }`
                        : "—"}
                    </td>
                    <td>
                      {inv.status === "PENDING" ? (
                        <button
                          type="button"
                          className="acct-btn-danger"
                          disabled={busyKey === `revoke-${inv.id}`}
                          onClick={() => handleRevokeInvitation(inv.id)}
                        >
                          {busyKey === `revoke-${inv.id}` ? "Revoking..." : "Revoke"}
                        </button>
                      ) : (
                        "—"
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="accounts-card">
        <h2>Family Members</h2>
        <p className="accounts-card-sub">
          View member accounts, suspend or reactivate access, and permanently delete suspended normal members.
        </p>

        {loading ? (
          <p className="accounts-card-sub">Loading members...</p>
        ) : members.length === 0 ? (
          <p className="accounts-card-sub">No family members found.</p>
        ) : (
          <div className="accounts-table-wrap">
            <table className="accounts-table">
              <thead>
                <tr>
                  <th>Member</th>
                  <th>Email</th>
                  <th>Role</th>
                  <th>Status</th>
                  <th>Created</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {members.map((member) => (
                  <tr key={member.id}>
                    <td>
                      <strong>{member.full_name}</strong>
                      <div style={{ fontSize: "0.78rem", color: "#64748b" }}>
                        @{member.username}
                      </div>
                    </td>
                    <td>{member.email || "—"}</td>
                    <td>
                      <span
                        className={`acct-badge ${
                          member.account_role === "SUPER_ADMIN"
                            ? "acct-badge-admin"
                            : ""
                        }`}
                      >
                        {member.account_role}
                      </span>
                    </td>
                    <td>
                      <span
                        className={`acct-badge ${
                          member.is_active ? "acct-badge-active" : "acct-badge-suspended"
                        }`}
                      >
                        {member.is_active ? "ACTIVE" : "SUSPENDED"}
                      </span>
                    </td>
                    <td>{formatTimestamp(member.created_at)}</td>
                    <td style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
                      <button
                        type="button"
                        className="acct-btn-secondary"
                        onClick={() =>
                          setSelectedMember(
                            selectedMember?.id === member.id ? null : member
                          )
                        }
                      >
                        {selectedMember?.id === member.id ? "Hide" : "Details"}
                      </button>
                      {member.account_role !== "SUPER_ADMIN" &&
                        (member.is_active ? (
                          <button
                            type="button"
                            className="acct-btn-danger"
                            disabled={Boolean(busyKey)}
                            onClick={() => handleSuspendMember(member.id)}
                          >
                            {busyKey === `suspend-${member.id}`
                              ? "Suspending..."
                              : "Suspend"}
                          </button>
                        ) : (
                          <>
                            <button
                              type="button"
                              className="acct-btn-success"
                              disabled={Boolean(busyKey)}
                              onClick={() => handleReactivateMember(member.id)}
                            >
                              {busyKey === `reactivate-${member.id}`
                                ? "Reactivating..."
                                : "Reactivate"}
                            </button>
                            {isEligibleForDeletion(member) && (
                              <button
                                type="button"
                                className="acct-btn-danger"
                                disabled={Boolean(busyKey)}
                                onClick={() => openDeleteDialog(member)}
                              >
                                Delete Account
                              </button>
                            )}
                          </>
                        ))}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {selectedMember && (
          <div className="invite-link-box" style={{ background: "#f8fafc", borderColor: "#cbd5e1" }}>
            <strong>Member Details — {selectedMember.full_name}</strong>
            <div style={{ fontSize: "0.84rem", color: "#334155", display: "grid", gap: "4px" }}>
              <span>Username: @{selectedMember.username}</span>
              <span>Email: {selectedMember.email || "Not provided"}</span>
              <span>Phone: {selectedMember.phone || "Not provided"}</span>
              <span>Role: {selectedMember.account_role}</span>
              <span>Status: {selectedMember.is_active ? "Active" : "Suspended"}</span>
              <span>Created: {formatTimestamp(selectedMember.created_at)}</span>
              {selectedMember.suspended_at && (
                <span>Suspended At: {formatTimestamp(selectedMember.suspended_at)}</span>
              )}
            </div>
          </div>
        )}
      </section>

      <section className="accounts-card">
        <h2>Account Management Activity</h2>
        <p className="accounts-card-sub">
          Audit log of invitations, registrations, and account status changes.
        </p>

        {loading ? (
          <p className="accounts-card-sub">Loading account activity...</p>
        ) : activities.length === 0 ? (
          <p className="accounts-card-sub">No account management activity recorded yet.</p>
        ) : (
          <div className="accounts-table-wrap">
            <table className="accounts-table">
              <thead>
                <tr>
                  <th>Action</th>
                  <th>Actor</th>
                  <th>Target</th>
                  <th>Details</th>
                  <th>Timestamp</th>
                </tr>
              </thead>
              <tbody>
                {activities.map((entry) => (
                  <tr key={entry.id}>
                    <td>
                      <strong>{entry.action}</strong>
                    </td>
                    <td>{entry.actor_name || entry.actor_username || "System"}</td>
                    <td>{entry.target_name || entry.target_username || "—"}</td>
                    <td style={{ fontSize: "0.8rem", color: "#475569" }}>
                      {entry.details ? JSON.stringify(entry.details) : "—"}
                    </td>
                    <td>{formatTimestamp(entry.created_at)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {deleteTarget && (
        <div className="acct-modal-backdrop" role="presentation">
          <div
            className="acct-modal-card"
            role="dialog"
            aria-modal="true"
            aria-labelledby="delete-dialog-title"
          >
            <h2 id="delete-dialog-title" style={{ margin: 0, color: "#dc4545" }}>
              Permanently Delete Account
            </h2>
            <p style={{ margin: 0, fontSize: "0.9rem", color: "#334155", lineHeight: 1.5 }}>
              You are about to permanently delete <strong>{deleteTarget.full_name}</strong>{" "}
              (<code>@{deleteTarget.username}</code>). This action cannot be undone, clears their
              personal details and login credentials, and invalidates all active sessions.
            </p>
            <p style={{ margin: 0, fontSize: "0.84rem", color: "#475569", lineHeight: 1.45 }}>
              Historical business records (customers, orders, financial movements, notes) and audit
              logs will remain intact.
            </p>

            {deleteError && (
              <div className="alert alert-error" role="alert">
                {deleteError}
              </div>
            )}

            <form className="form-stack" onSubmit={handleConfirmDelete}>
              <label htmlFor="confirmDeleteUsername">
                Type <strong>{deleteTarget.username}</strong> to confirm{" "}
                <span className="required">*</span>
                <input
                  id="confirmDeleteUsername"
                  type="text"
                  value={deleteConfirmUsername}
                  onChange={(e) => setDeleteConfirmUsername(e.target.value)}
                  placeholder={deleteTarget.username}
                  autoComplete="off"
                  required
                />
              </label>

              <label htmlFor="deleteReasonInput">
                Reason <span className="muted">(optional)</span>
                <input
                  id="deleteReasonInput"
                  type="text"
                  value={deleteReason}
                  onChange={(e) => setDeleteReason(e.target.value)}
                  placeholder="Optional administrative reason"
                />
              </label>

              <div className="acct-modal-actions">
                <button
                  type="button"
                  className="acct-btn-secondary"
                  disabled={busyKey === `delete-${deleteTarget.id}`}
                  onClick={closeDeleteDialog}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="acct-btn-delete-confirm"
                  disabled={
                    busyKey === `delete-${deleteTarget.id}` ||
                    deleteConfirmUsername.trim() !== deleteTarget.username
                  }
                >
                  {busyKey === `delete-${deleteTarget.id}`
                    ? "Deleting Account..."
                    : "Permanently Delete"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}

export default AccountManagement;
