import { useEffect, useState } from "react";
import api from "../services/api";
import PageHeader from "../components/PageHeader";
import "./Profile.css";

function Profile() {
  const [profile, setProfile] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  // Edit personal profile state
  const [fullNameInput, setFullNameInput] = useState("");
  const [phoneInput, setPhoneInput] = useState("");
  const [savingProfile, setSavingProfile] = useState(false);
  const [profileFeedback, setProfileFeedback] = useState({ type: "", message: "" });

  // Change password state
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [savingPassword, setSavingPassword] = useState(false);
  const [passwordFeedback, setPasswordFeedback] = useState({ type: "", message: "" });

  useEffect(() => {
    async function fetchProfile() {
      try {
        setLoading(true);
        const response = await api.get("/auth/me");
        if (response.data?.success && response.data?.data) {
          const data = response.data.data;
          setProfile(data);
          setFullNameInput(data.full_name || "");
          setPhoneInput(data.phone || "");
          localStorage.setItem("user", JSON.stringify(data));
        } else {
          throw new Error("Failed to load user profile");
        }
      } catch (err) {
        console.error("Profile load error:", err);
        setError(
          err.response?.data?.message || "Failed to load authenticated profile."
        );
      } finally {
        setLoading(false);
      }
    }

    fetchProfile();
  }, []);

  async function handleSaveProfile(event) {
    event.preventDefault();
    setProfileFeedback({ type: "", message: "" });

    if (!fullNameInput.trim()) {
      setProfileFeedback({ type: "error", message: "Full name is required." });
      return;
    }

    setSavingProfile(true);
    try {
      const res = await api.patch("/auth/me", {
        fullName: fullNameInput.trim(),
        phone: phoneInput.trim() || null,
      });
      const updated = res.data?.data;
      if (updated) {
        setProfile(updated);
        setFullNameInput(updated.full_name || "");
        setPhoneInput(updated.phone || "");
        localStorage.setItem("user", JSON.stringify(updated));
      }
      setProfileFeedback({
        type: "success",
        message: "Personal details updated successfully.",
      });
    } catch (err) {
      setProfileFeedback({
        type: "error",
        message: err.response?.data?.message || "Failed to update personal details.",
      });
    } finally {
      setSavingProfile(false);
    }
  }

  async function handleChangePassword(event) {
    event.preventDefault();
    setPasswordFeedback({ type: "", message: "" });

    if (!currentPassword) {
      setPasswordFeedback({
        type: "error",
        message: "Enter your current password.",
      });
      return;
    }
    if (!newPassword || newPassword.length < 4) {
      setPasswordFeedback({
        type: "error",
        message: "New password must be at least 4 characters.",
      });
      return;
    }
    if (newPassword !== confirmPassword) {
      setPasswordFeedback({
        type: "error",
        message: "New password and confirmation do not match.",
      });
      return;
    }

    setSavingPassword(true);
    try {
      const res = await api.patch("/auth/me/password", {
        currentPassword,
        newPassword,
      });
      if (res.data?.data?.token) {
        localStorage.setItem("token", res.data.data.token);
      }
      setCurrentPassword("");
      setNewPassword("");
      setConfirmPassword("");
      setPasswordFeedback({
        type: "success",
        message: "Password updated successfully.",
      });
    } catch (err) {
      setPasswordFeedback({
        type: "error",
        message: err.response?.data?.message || "Failed to update password.",
      });
    } finally {
      setSavingPassword(false);
    }
  }

  if (loading) {
    return (
      <div className="profile-container p-6">
        <div className="profile-loading-card">
          <div className="profile-spinner" aria-hidden="true" />
          <p>Loading user profile...</p>
        </div>
      </div>
    );
  }

  if (error) {
    return (
      <div className="profile-container p-6">
        <div className="alert alert-error profile-alert-error" role="alert">
          <svg
            className="profile-field-icon"
            style={{ color: "#DC4545" }}
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <circle cx="12" cy="12" r="10" />
            <line x1="12" y1="8" x2="12" y2="12" />
            <line x1="12" y1="16" x2="12.01" y2="16" />
          </svg>
          <span>{error}</span>
        </div>
      </div>
    );
  }

  return (
    <div className="profile-page p-6 max-w-2xl mx-auto">
      <PageHeader
        eyebrow="Account Details"
        title="Profile"
        description="Manage your personal information and account settings."
        theme="profile"
      />

      {profile && (
        <>
          <div className="card profile-card bg-white p-6 rounded-lg shadow-sm border border-gray-100">
            <div className="flex items-center space-x-4 mb-6 profile-card-header">
              <div className="w-16 h-16 rounded-full bg-emerald-100 text-emerald-800 flex items-center justify-center text-xl font-bold profile-avatar profile-hero-avatar">
                {profile.full_name ? profile.full_name.charAt(0).toUpperCase() : "U"}
              </div>
              <div className="profile-identity">
                <h2 className="text-xl font-bold">{profile.full_name}</h2>
                <div style={{ display: "flex", gap: "8px", flexWrap: "wrap", alignItems: "center" }}>
                  <span
                    className={`profile-status-badge inline-block px-3 py-1 text-xs rounded-full font-medium ${
                      profile.is_active
                        ? "status-active bg-emerald-50 text-emerald-700"
                        : "status-inactive"
                    }`}
                  >
                    <span className="profile-status-dot" aria-hidden="true" />
                    {profile.is_active ? "Active Member" : "Inactive Account"}
                  </span>
                  <span
                    className="profile-status-badge"
                    style={{
                      background: profile.account_role === "SUPER_ADMIN" ? "#EFF6FF" : "#F8FAFC",
                      color: profile.account_role === "SUPER_ADMIN" ? "#17324D" : "#475569",
                      border: "1px solid #CBD5E1",
                    }}
                  >
                    {profile.account_role === "SUPER_ADMIN" ? "Super Admin" : "Normal Member"}
                  </span>
                </div>
              </div>
            </div>

            <dl className="grid grid-cols-1 gap-4 sm:grid-cols-2 profile-details-grid">
              <div className="p-3 bg-gray-50 rounded profile-field-item">
                <dt className="text-xs text-gray-500 font-medium profile-field-label">
                  1. Full Name
                </dt>
                <dd className="text-sm font-semibold text-gray-900 mt-1 profile-field-value">
                  {profile.full_name || "Not provided"}
                </dd>
              </div>

              <div className="p-3 bg-gray-50 rounded profile-field-item">
                <dt className="text-xs text-gray-500 font-medium profile-field-label">
                  2. Phone Number
                </dt>
                <dd
                  className={`text-sm font-semibold text-gray-900 mt-1 profile-field-value ${
                    !profile.phone ? "is-empty" : ""
                  }`}
                >
                  {profile.phone || "Not provided"}
                </dd>
              </div>

              <div className="p-3 bg-gray-50 rounded profile-field-item">
                <dt className="text-xs text-gray-500 font-medium profile-field-label">
                  3. Google Account Email
                </dt>
                <dd
                  className={`text-sm font-semibold text-gray-900 mt-1 profile-field-value ${
                    !profile.email ? "is-empty" : ""
                  }`}
                >
                  {profile.email || "Not provided"}
                </dd>
              </div>

              <div className="p-3 bg-gray-50 rounded profile-field-item">
                <dt className="text-xs text-gray-500 font-medium profile-field-label">
                  4. Username
                </dt>
                <dd className="text-sm font-semibold text-gray-900 mt-1 profile-field-value">
                  {profile.username}
                </dd>
              </div>

              <div className="p-3 bg-gray-50 rounded sm:col-span-2 profile-field-item profile-field-full">
                <dt className="text-xs text-gray-500 font-medium profile-field-label">
                  Account ID
                </dt>
                <dd className="text-sm font-mono text-gray-700 mt-1 profile-field-value">
                  <span className="profile-field-id-badge">FM-{profile.id}</span>
                </dd>
              </div>
            </dl>
          </div>

          <div className="card profile-card" style={{ padding: "26px 32px" }}>
            <h3 style={{ margin: "0 0 6px", fontSize: "1.05rem", color: "#172B3A" }}>
              Edit Personal Information
            </h3>
            <p style={{ margin: "0 0 18px", fontSize: "0.86rem", color: "#64748B" }}>
              Update your name and phone number. Email, username, and account role are locked.
            </p>
            {profileFeedback.message && (
              <div
                className={`alert ${
                  profileFeedback.type === "error" ? "alert-error" : "alert-success"
                }`}
                role={profileFeedback.type === "error" ? "alert" : "status"}
                style={{ marginBottom: "14px" }}
              >
                {profileFeedback.message}
              </div>
            )}
            <form className="form-stack" onSubmit={handleSaveProfile}>
              <label htmlFor="editFullName">
                Full Name <span className="required">*</span>
                <input
                  id="editFullName"
                  type="text"
                  value={fullNameInput}
                  onChange={(e) => setFullNameInput(e.target.value)}
                  required
                />
              </label>
              <label htmlFor="editPhone">
                Phone Number <span className="muted">(optional)</span>
                <input
                  id="editPhone"
                  type="tel"
                  value={phoneInput}
                  onChange={(e) => setPhoneInput(e.target.value)}
                  placeholder="e.g. 0911..."
                />
              </label>
              <button type="submit" disabled={savingProfile}>
                {savingProfile ? "Saving Changes..." : "Save Profile Changes"}
              </button>
            </form>
          </div>

          <div className="card profile-card" style={{ padding: "26px 32px" }}>
            <h3 style={{ margin: "0 0 6px", fontSize: "1.05rem", color: "#172B3A" }}>
              Change Password
            </h3>
            <p style={{ margin: "0 0 18px", fontSize: "0.86rem", color: "#64748B" }}>
              Verify your current password to set a new password.
            </p>
            {passwordFeedback.message && (
              <div
                className={`alert ${
                  passwordFeedback.type === "error" ? "alert-error" : "alert-success"
                }`}
                role={passwordFeedback.type === "error" ? "alert" : "status"}
                style={{ marginBottom: "14px" }}
              >
                {passwordFeedback.message}
              </div>
            )}
            <form className="form-stack" onSubmit={handleChangePassword}>
              <label htmlFor="currentPassword">
                Current Password <span className="required">*</span>
                <input
                  id="currentPassword"
                  type="password"
                  value={currentPassword}
                  onChange={(e) => setCurrentPassword(e.target.value)}
                  autoComplete="current-password"
                  required
                />
              </label>
              <label htmlFor="newPassword">
                New Password <span className="required">*</span>
                <input
                  id="newPassword"
                  type="password"
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  placeholder="At least 4 characters"
                  autoComplete="new-password"
                  required
                />
              </label>
              <label htmlFor="confirmPassword">
                Confirm New Password <span className="required">*</span>
                <input
                  id="confirmPassword"
                  type="password"
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  autoComplete="new-password"
                  required
                />
              </label>
              <button type="submit" disabled={savingPassword}>
                {savingPassword ? "Updating Password..." : "Update Password"}
              </button>
            </form>
          </div>
        </>
      )}
    </div>
  );
}

export default Profile;
